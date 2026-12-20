import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { CaseId, FigureId, PdirDocument } from '@deepseek-ai/dsh-patent-core'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import {
  ASSEMBLY_PAYLOAD_SCHEMA,
  CIRCUIT_PAYLOAD_SCHEMA,
  ELECTRICAL_CIRCUIT_PLUGIN,
  ELECTRICAL_MECHANICAL_PLUGINS,
  MECHANICAL_ASSEMBLY_PLUGIN,
  MECHANICAL_PLOT_PLUGIN,
  MECHANICAL_SECTION_PLUGIN,
  MECHANICAL_STRUCTURE_PLUGIN,
  PdirCompileError,
  PdirPayloadSchemaError,
  PLOT_PAYLOAD_SCHEMA,
  SECTION_PAYLOAD_SCHEMA,
  STRUCTURE_PAYLOAD_SCHEMA,
  assertPayloadMatchesSchema,
} from '../src/figure/pdir/index.ts'
import type { CircuitPayload, SectionPayload, StructurePayload } from '../src/figure/pdir/index.ts'
import type { AssemblyPayload } from '../src/figure/pdir/index.ts'
import type { FigureTypeCompileResult } from '../src/figure/pdir.ts'
import { buildCircuitDiagram } from '../src/figure/circuit-diagram.ts'
import type { CircuitSymbolKind } from '../src/figure/circuit-diagram.ts'
import { buildPlotDiagram } from '../src/figure/plot-diagram.ts'
import type { PlotDiagramInput } from '../src/figure/plot-diagram.ts'
import {
  buildRelations,
  optionalInteger,
  optionalNumber,
  optionalPoint,
  optionalVector,
  readPoint,
  readVector,
  requireInteger,
  requireNumber,
} from '../src/figure/pdir/shared.ts'

/** M1-2：电路、曲线、剖视与结构线稿的 payload、compile 与 projectLegacy。 */

const FIGURE_ID = 'fig-2' as FigureId

/** 读取 JSON 对象。 */
function recordOf(value: unknown): Record<string, JsonValue> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('expected JSON object')
  }
  return value as Record<string, JsonValue>
}

/** 读取 JSON 数组。 */
function arrayOf(value: unknown): JsonValue[] {
  if (!Array.isArray(value)) throw new Error('expected JSON array')
  return value as JsonValue[]
}

/** 读取字符串字段。 */
function stringOf(record: Record<string, JsonValue>, key: string): string {
  const value = record[key]
  if (typeof value !== 'string') throw new Error(`expected string field ${key}`)
  return value
}

/** 读取数字字段。 */
function numberOf(record: Record<string, JsonValue>, key: string): number {
  const value = record[key]
  if (typeof value !== 'number') throw new Error(`expected number field ${key}`)
  return value
}

/** 把 JSON 点收窄为二元组。 */
function pointOf(value: JsonValue | undefined): [number, number] {
  const point = arrayOf(value)
  return [point[0] as number, point[1] as number]
}

/** 为单图编译结果建立案件文档。 */
function documentOf(result: FigureTypeCompileResult): PdirDocument {
  return {
    version: 1,
    caseId: 'case-2' as CaseId,
    applicationType: 'invention',
    components: result.components,
    relations: result.relations,
    sources: [],
  }
}

/** M1-2 登记的图型插件联合。 */
type ElectricalMechanicalPlugin = (typeof ELECTRICAL_MECHANICAL_PLUGINS)[number]

/** 断言 compile 以 PdirCompileError 拒绝，且消息包含负向表给出的期望片段。 */
function expectCompileFailure(
  plugin: ElectricalMechanicalPlugin,
  input: JsonValue,
  message: string,
): void {
  try {
    plugin.compile({ figureId: FIGURE_ID, figureNumber: 1, input })
    expect.unreachable('compile 应拒绝该输入')
  } catch (error) {
    if (!(error instanceof PdirCompileError)) throw error
    expect(error.message).toContain(message)
  }
}

/** 编译并按图型插件投影。 */
function roundTrip(
  plugin: ElectricalMechanicalPlugin,
  input: JsonValue,
): { result: FigureTypeCompileResult; projected: JsonValue } {
  const result = plugin.compile({ figureId: FIGURE_ID, figureNumber: 1, input })
  const projected = plugin.projectLegacy(result.figure, documentOf(result))
  return { result, projected }
}

const CIRCUIT_INPUT = {
  figure_type: 'circuit',
  view_name: ' 电源电路 ',
  numerals: { r1: '10', c1: '12' },
  circuit: {
    components: [
      { id: 'r1', kind: 'resistor', label: 'R1', col: 0, row: 0 },
      { id: 'c1', kind: 'capacitor', label: 'C1', col: 1, row: 0 },
      { id: 'gnd', kind: 'ground', col: 1, row: 1 },
    ],
    connections: [
      { from: 'r1', to: 'c1', label: '节点' },
      { from: 'c1', to: 'gnd' },
    ],
    cell_width_mm: 20,
    cell_height_mm: 15,
  },
}

const PLOT_INPUT = {
  figure_type: 'plot',
  plot: {
    series: [
      { name: '温度', points: [[0, 20], [1, 30]] },
      { points: [[0, 5], [1, 8]], marker: 'none' },
    ],
    x_label: '时间',
    y_label: '温度',
    x_unit: 's',
    y_unit: '℃',
    x_range: [0, 10],
    y_range: [0, 40],
    tick_count: 6,
    show_grid: true,
    data_source: '实验记录',
    width_mm: 150,
    height_mm: 90,
  },
}

const SECTION_INPUT = {
  figure_type: 'cross_section',
  view_name: 'A-A',
  sections: {
    outline: [[0, 0], [30, 0], [30, 10], [0, 10]],
    parts: [
      {
        label: '1',
        part_group: 'shell',
        outline: [[1, 1], [9, 1], [9, 9], [1, 9]],
        anchor: [5, 5],
        holes: [[[4, 4], [6, 4], [6, 6], [4, 6]]],
        hatch_segments: [{ from: [1, 5], to: [9, 5] }],
        hatch: { angle_deg: 30, spacing_mm: 2, direction: 'backward' },
        stroke_width_mm: 0.6,
      },
      { label: '2', outline: [[11, 1], [19, 1], [19, 9], [11, 9]] },
      { label: '3', outline: [[21, 1], [29, 1], [29, 9], [21, 9]], hatch: 'none' },
    ],
    source: {
      model_path: '/tmp/part.step',
      plane: { origin: [0, 0, 0], normal: [1, 0, 0], reference: [0, 1, 0] },
      scale: 2,
      part_size_mm: [20, 10, 5],
    },
    labels: [{ text: '1', at: [10, 10], from: [5, 5] }],
    centerlines: [{ from: [0, 5], to: [30, 5] }],
    cutting_marks: [{ id: 'A', from: [0, 0], to: [0, 10], arrow: 'right' }],
    break_lines: [{ from: [0, 0], to: [0, 2], style: 'wavy', amplitude_mm: 2, teeth: 4 }],
    label_font_size_mm: 3.2,
    stroke_width_mm: 0.5,
    thin_stroke_width_mm: 0.25,
    padding_mm: 4,
  },
}

const STRUCTURE_INPUT = {
  model_paths: ['/tmp/a.step', '/tmp/b.step'],
  views: ['front', 'top'],
  scale: 0.5,
  show_hidden: true,
  line_width_mm: 0.35,
  hidden_line_style: 'dashed',
  exploded: false,
  callouts: [
    { numeral: '1', label: '壳体', point3d: [0, 0, 0], model: 0 },
    { numeral: '2', point3d: [1, 1, 1], model: 1 },
  ],
  details: [{ base: 'front', center: [0, 0, 0], radius_mm: 2, scale: 3, reference: 'Ⅰ' }],
  centerlines: [{ view: 'top', from: [0, 0], to: [10, 0] }],
}

/** 电路投影收窄为渲染器输入。 */
function circuitOf(value: JsonValue): {
  components: { id: string; kind: string; label?: string; col: number; row: number }[]
  connections: { from: string; to: string; label?: string }[]
  cellWidthMm?: number
  cellHeightMm?: number
} {
  const circuit = recordOf(recordOf(value).circuit)
  return {
    components: arrayOf(circuit.components).map((entry) => {
      const component = recordOf(entry)
      return {
        id: stringOf(component, 'id'),
        kind: stringOf(component, 'kind'),
        ...(component.label === undefined ? {} : { label: stringOf(component, 'label') }),
        col: numberOf(component, 'col'),
        row: numberOf(component, 'row'),
      }
    }),
    connections: arrayOf(circuit.connections).map((entry) => {
      const connection = recordOf(entry)
      return {
        from: stringOf(connection, 'from'),
        to: stringOf(connection, 'to'),
        ...(connection.label === undefined ? {} : { label: stringOf(connection, 'label') }),
      }
    }),
    ...(circuit.cell_width_mm === undefined ? {} : { cellWidthMm: circuit.cell_width_mm as number }),
    ...(circuit.cell_height_mm === undefined ? {} : { cellHeightMm: circuit.cell_height_mm as number }),
  }
}

/** 曲线投影收窄为渲染器输入。 */
function plotOf(value: JsonValue): PlotDiagramInput {
  const plot = recordOf(recordOf(value).plot)
  return {
    series: arrayOf(plot.series).map((entry) => {
      const series = recordOf(entry)
      return {
        ...(series.name === undefined ? {} : { name: stringOf(series, 'name') }),
        points: arrayOf(series.points).map(pointOf),
        marker: stringOf(series, 'marker') as NonNullable<PlotDiagramInput['series'][number]['marker']>,
      }
    }),
    xLabel: stringOf(plot, 'x_label'),
    yLabel: stringOf(plot, 'y_label'),
    ...(plot.x_unit === undefined ? {} : { xUnit: stringOf(plot, 'x_unit') }),
    ...(plot.y_unit === undefined ? {} : { yUnit: stringOf(plot, 'y_unit') }),
    ...(plot.x_range === undefined ? {} : { xRange: pointOf(plot.x_range) }),
    ...(plot.y_range === undefined ? {} : { yRange: pointOf(plot.y_range) }),
    ...(plot.tick_count === undefined ? {} : { tickCount: plot.tick_count as number }),
    ...(plot.show_grid === undefined ? {} : { showGrid: plot.show_grid as boolean }),
    ...(plot.width_mm === undefined ? {} : { widthMm: plot.width_mm as number }),
    ...(plot.height_mm === undefined ? {} : { heightMm: plot.height_mm as number }),
  }
}

/** 剖视投影收窄为渲染器输入。 */
function sectionsOf(value: JsonValue): Record<string, JsonValue> {
  return recordOf(recordOf(value).sections)
}

describe('figure PDIR electrical and mechanical payloads', () => {
  it('compiles a circuit into components, electrical relations and grid payload', () => {
    const { result, projected } = roundTrip(ELECTRICAL_CIRCUIT_PLUGIN, CIRCUIT_INPUT)

    expect(result.components.map(component => component.id)).toEqual(['r1', 'c1', 'gnd'])
    expect(result.components.map(component => component.numeral)).toEqual(['10', '12', undefined])
    expect(result.relations.map(relation => relation.kind)).toEqual(['electrical', 'electrical'])
    expect(result.relations.map(relation => relation.direction)).toEqual(['undirected', 'undirected'])
    expect(result.relations.map(relation => relation.label)).toEqual(['节点', undefined])
    expect(result.figure.views[0]?.name).toBe('电源电路')
    expect(result.figure.payload).toEqual({
      version: 1,
      circuit: {
        components: [
          { componentId: 'r1', kind: 'resistor', col: 0, row: 0 },
          { componentId: 'c1', kind: 'capacitor', col: 1, row: 0 },
          { componentId: 'gnd', kind: 'ground', col: 1, row: 1 },
        ],
        cellWidthMm: 20,
        cellHeightMm: 15,
      },
    })

    const circuit = circuitOf(projected)
    expect(circuit.components).toEqual([
      { id: 'r1', kind: 'resistor', label: 'R1', col: 0, row: 0 },
      { id: 'c1', kind: 'capacitor', label: 'C1', col: 1, row: 0 },
      { id: 'gnd', kind: 'ground', col: 1, row: 1 },
    ])
    expect(circuit.connections).toEqual([
      { from: 'r1', to: 'c1', label: '节点' },
      { from: 'c1', to: 'gnd' },
    ])
    expect(circuit.cellWidthMm).toBe(20)
    expect(circuit.cellHeightMm).toBe(15)

    const regenerated = buildCircuitDiagram({
      components: circuit.components.map(component => ({
        ...component,
        kind: component.kind as CircuitSymbolKind,
      })),
      connections: circuit.connections,
      ...(circuit.cellWidthMm === undefined ? {} : { cellWidthMm: circuit.cellWidthMm }),
      ...(circuit.cellHeightMm === undefined ? {} : { cellHeightMm: circuit.cellHeightMm }),
    })
    const direct = buildCircuitDiagram({
      components: CIRCUIT_INPUT.circuit.components.map(component => ({
        ...component,
        kind: component.kind as CircuitSymbolKind,
      })),
      connections: CIRCUIT_INPUT.circuit.connections,
      cellWidthMm: 20,
      cellHeightMm: 15,
    })
    expect(regenerated.body).toBe(direct.body)
  })

  it('expands plot marker defaults and keeps canvas size out of the payload', () => {
    const { result, projected } = roundTrip(MECHANICAL_PLOT_PLUGIN, PLOT_INPUT)

    expect(result.figure.components).toEqual([])
    expect(result.figure.payload).toEqual({
      version: 1,
      plot: {
        series: [
          { name: '温度', points: [[0, 20], [1, 30]], marker: 'circle' },
          { points: [[0, 5], [1, 8]], marker: 'none' },
        ],
        xLabel: '时间',
        yLabel: '温度',
        xUnit: 's',
        yUnit: '℃',
        xRange: [0, 10],
        yRange: [0, 40],
        tickCount: 6,
        showGrid: true,
        dataSource: '实验记录',
      },
    })

    const plot = plotOf(projected)
    expect(plot.series[0]?.marker).toBe('circle')
    expect(plot.series[1]?.marker).toBe('none')
    expect(plot.widthMm).toBeUndefined()
    expect(plot.heightMm).toBeUndefined()
    expect(recordOf(recordOf(projected).plot).width_mm).toBeUndefined()

    const direct = buildPlotDiagram({
      series: PLOT_INPUT.plot.series.map(series => ({
        ...series,
        points: series.points.map(point => [point[0] as number, point[1] as number] as const),
        marker: series.marker as NonNullable<PlotDiagramInput['series'][number]['marker']>,
      })),
      xLabel: PLOT_INPUT.plot.x_label,
      yLabel: PLOT_INPUT.plot.y_label,
      xUnit: PLOT_INPUT.plot.x_unit,
      yUnit: PLOT_INPUT.plot.y_unit,
      xRange: [0, 10],
      yRange: [0, 40],
      tickCount: 6,
      showGrid: true,
      dataSource: '实验记录',
    })
    const regenerated = buildPlotDiagram(plot)
    expect(regenerated.body).toBe(direct.body)
  })

  it('section numerals target their parts, making the annotation move path reachable', () => {
    const { result } = roundTrip(MECHANICAL_SECTION_PLUGIN, {
      figure_type: 'cross_section',
      numerals: { 'section_part_fig-2_0': '1', 'section_part_fig-2_1': '2' },
      sections: {
        parts: [
          { label: '壳体', outline: [[0, 0], [10, 0], [10, 10], [0, 10]], hatch: 'none' },
          { label: '底座', outline: [[11, 0], [20, 0], [20, 10], [11, 10]], hatch: 'none' },
        ],
        labels: [
          { text: '1', at: [5, 12], from: [5, 5] },
          { text: '2', at: [15, 12], from: [15, 5] },
        ],
      },
    })
    const numerals = result.figure.annotations.filter(annotation => annotation.kind === 'numeral')
    expect(numerals.map(annotation => annotation.target.kind)).toEqual(['component', 'component'])
    expect(numerals[0]?.target).toMatchObject({
      kind: 'component',
      viewId: `view:${FIGURE_ID}`,
      componentId: 'section_part_fig-2_0',
    })
    expect(numerals[1]?.target).toMatchObject({ componentId: 'section_part_fig-2_1' })
  })

  it('compiles section geometry, source, annotations and expands hatch defaults', () => {
    const { result, projected } = roundTrip(MECHANICAL_SECTION_PLUGIN, SECTION_INPUT)
    const payload = result.figure.payload as SectionPayload

    expect(result.components.map(component => component.name)).toEqual(['1', '2', '3'])
    expect(payload.cross_section.parts[0]?.hatch).toEqual({ angleDeg: 30, spacingMm: 2, direction: 'backward' })
    expect(payload.cross_section.parts[0]?.partGroup).toBe('shell')
    expect(payload.cross_section.parts[1]?.hatch).toEqual({ angleDeg: 45, spacingMm: 3, direction: 'forward' })
    expect(payload.cross_section.parts[2]?.hatch).toBe('none')
    expect(payload.cross_section.source).toEqual({
      modelPath: '/tmp/part.step',
      mediaType: 'model/step',
      plane: { origin: [0, 0, 0], normal: [1, 0, 0], reference: [0, 1, 0] },
      scale: 2,
      partSizeMm: [20, 10, 5],
    })
    expect(payload.cross_section.strokeWidthMm).toBe(0.5)
    expect(payload.cross_section.thinStrokeWidthMm).toBe(0.25)

    expect(result.figure.annotations).toHaveLength(3)
    expect(result.figure.annotations[0]).toMatchObject({ kind: 'view-name', text: 'A-A' })
    expect(result.figure.annotations[1]).toMatchObject({
      kind: 'numeral',
      text: '1',
    })
    expect(result.figure.annotations[1]).not.toHaveProperty('anchorHintMm')
    expect(result.figure.annotations[2]).toMatchObject({
      kind: 'text',
      text: 'A',
    })
    expect(result.figure.annotations[2]).not.toHaveProperty('anchorHintMm')
    expect(result.figure.annotations[1]?.groupId).toBe(result.figure.annotations[1]?.id)

    const sections = sectionsOf(projected)
    expect(sections.outline).toEqual([[0, 0], [30, 0], [30, 10], [0, 10]])
    expect(sections.padding_mm).toBeUndefined()
    expect(arrayOf(sections.parts)[1]).toMatchObject({
      label: '2',
      outline: [[11, 1], [19, 1], [19, 9], [11, 9]],
      hatch: { angle_deg: 45, spacing_mm: 3, direction: 'forward' },
    })
    expect(arrayOf(sections.parts)[0]).toMatchObject({
      label: '1',
      part_group: 'shell',
      anchor: [5, 5],
      holes: [[[4, 4], [6, 4], [6, 6], [4, 6]]],
      hatch_segments: [{ from: [1, 5], to: [9, 5] }],
      stroke_width_mm: 0.6,
    })
    expect(arrayOf(sections.parts)[2]).toMatchObject({ label: '3', hatch: 'none' })

    const source = recordOf(sections.source)
    expect(source.model_path).toBe('/tmp/part.step')
    expect(source.scale).toBe(2)
    expect(recordOf(source.plane)).toEqual({
      origin: [0, 0, 0],
      normal: [1, 0, 0],
      reference: [0, 1, 0],
    })
    expect(sections.labels).toEqual([{ text: '1', at: [10, 10], from: [5, 5] }])
    expect(sections.centerlines).toEqual([{ from: [0, 5], to: [30, 5] }])
    expect(sections.cutting_marks).toEqual([{ id: 'A', from: [0, 0], to: [0, 10], arrow: 'right' }])
    expect(sections.break_lines).toEqual([{ from: [0, 0], to: [0, 2], style: 'wavy', amplitude_mm: 2, teeth: 4 }])
    expect(sections.label_font_size_mm).toBe(3.2)
    expect(sections.stroke_width_mm).toBe(0.5)
    expect(sections.thin_stroke_width_mm).toBe(0.25)
  })

  it('compiles section assembly relations and projects them back', () => {
    const { result, projected } = roundTrip(MECHANICAL_SECTION_PLUGIN, {
      figure_type: 'cross_section',
      sections: {
        parts: [
          { label: '1', outline: [[0, 0], [10, 0], [10, 10], [0, 10]], hatch: 'none' },
          { label: '2', outline: [[11, 0], [20, 0], [20, 10], [11, 10]], hatch: 'none' },
        ],
        relations: [
          { from: '1', to: '2', kind: 'supports' },
          { from: '2', to: '1', kind: 'connects', label: '贴合' },
        ],
      },
    })
    expect(result.relations.map(relation => [
      relation.source,
      relation.target,
      relation.kind,
      relation.direction,
      relation.label,
    ])).toEqual([
      ['section_part_fig-2_0', 'section_part_fig-2_1', 'supports', 'directed', undefined],
      ['section_part_fig-2_1', 'section_part_fig-2_0', 'connects', 'undirected', '贴合'],
    ])
    const sections = sectionsOf(projected)
    expect(sections.relations).toEqual([
      { from: '1', to: '2', kind: 'supports' },
      { from: '2', to: '1', kind: 'connects', label: '贴合' },
    ])
  })

  it('rejects section relations with unknown endpoints or unsupported kinds', () => {
    expect(() => roundTrip(MECHANICAL_SECTION_PLUGIN, {
      figure_type: 'cross_section',
      sections: {
        parts: [{ label: '1', outline: [[0, 0], [10, 0], [10, 10], [0, 10]], hatch: 'none' }],
        relations: [{ from: '1', to: '9', kind: 'connects' }],
      },
    })).toThrow(/不存在的零件标签/)
    expect(() => roundTrip(MECHANICAL_SECTION_PLUGIN, {
      figure_type: 'cross_section',
      sections: {
        parts: [{ label: '1', outline: [[0, 0], [10, 0], [10, 10], [0, 10]], hatch: 'none' }],
        relations: [{ from: '1', to: '1', kind: 'electrical' }],
      },
    })).toThrow(/relations\.kind/)
  })

  it('compiles structure model references, view requirements and callouts', () => {
    const { result, projected } = roundTrip(MECHANICAL_STRUCTURE_PLUGIN, STRUCTURE_INPUT)

    expect(result.components.map(component => component.numeral)).toEqual(['1', '2'])
    expect(result.components.map(component => component.name)).toEqual(['壳体', ''])
    expect(result.figure.views.map(view => view.name)).toEqual(['front', 'top', 'Ⅰ'])
    expect(result.figure.views.map(view => view.kind)).toEqual(['primary', 'auxiliary', 'detail'])
    expect(result.figure.views[2]?.baseView).toBe(result.figure.views[0]?.id)
    expect(result.figure.views[2]?.scale).toBe(3)
    expect(result.figure.payload).toMatchObject({
      version: 1,
      structure: {
        modelPaths: ['/tmp/a.step', '/tmp/b.step'],
        views: ['front', 'top'],
        scale: 0.5,
        showHidden: true,
        lineWidthMm: 0.35,
        hiddenLineStyle: 'dashed',
        exploded: false,
        callouts: [
          { point3d: [0, 0, 0], model: 0 },
          { point3d: [1, 1, 1], model: 1 },
        ],
        details: [{ base: 'front', center: [0, 0, 0], radiusMm: 2, scale: 3, reference: 'Ⅰ' }],
        centerlines: [{ view: 'top', from: [0, 0], to: [10, 0] }],
      },
    })
    const structure = recordOf(recordOf(result.figure.payload).structure)
    expect(arrayOf(structure.callouts)[0]).toMatchObject({
      componentId: result.figure.components[0],
    })

    const projectedRecord = recordOf(projected)
    expect(projectedRecord.model_paths).toEqual(['/tmp/a.step', '/tmp/b.step'])
    expect(projectedRecord.views).toEqual(['front', 'top'])
    expect(projectedRecord.scale).toBe(0.5)
    expect(projectedRecord.show_hidden).toBe(true)
    expect(projectedRecord.line_width_mm).toBe(0.35)
    expect(projectedRecord.hidden_line_style).toBe('dashed')
    expect(projectedRecord.exploded).toBe(false)
    expect(projectedRecord.callouts).toEqual([
      { numeral: '1', label: '壳体', point3d: [0, 0, 0], model: 0 },
      { numeral: '2', point3d: [1, 1, 1], model: 1 },
    ])
    expect(projectedRecord.details).toEqual([
      { base: 'front', center: [0, 0, 0], radius_mm: 2, scale: 3, reference: 'Ⅰ' },
    ])
    expect(projectedRecord.centerlines).toEqual([{ view: 'top', from: [0, 0], to: [10, 0] }])
  })

  it('preserves auto_centerlines in the structure payload and round-trips the explicit flag', () => {
    const off = roundTrip(MECHANICAL_STRUCTURE_PLUGIN, { ...STRUCTURE_INPUT, auto_centerlines: false })
    expect((off.result.figure.payload as StructurePayload).structure.autoCenterlines).toBe(false)
    expect(recordOf(off.projected).auto_centerlines).toBe(false)
    const on = roundTrip(MECHANICAL_STRUCTURE_PLUGIN, { ...STRUCTURE_INPUT, auto_centerlines: true })
    expect((on.result.figure.payload as StructurePayload).structure.autoCenterlines).toBe(true)
    expect(recordOf(on.projected).auto_centerlines).toBe(true)
    const absent = roundTrip(MECHANICAL_STRUCTURE_PLUGIN, STRUCTURE_INPUT)
    expect((absent.result.figure.payload as StructurePayload).structure.autoCenterlines).toBeUndefined()
    expect(recordOf(absent.projected).auto_centerlines).toBeUndefined()
  })

  it('compiles assemblies with multi-part model paths and required part ownership', () => {
    const { result, projected } = roundTrip(MECHANICAL_ASSEMBLY_PLUGIN, {
      model_paths: ['/tmp/a.step', '/tmp/b.step'],
      callouts: [
        { numeral: '1', label: '壳体', point3d: [0, 0, 0], model: 0 },
        { numeral: '2', point3d: [1, 1, 1], model: 1 },
      ],
      exploded: true,
    })
    const payload = result.figure.payload as AssemblyPayload
    expect(payload.assembly.modelPaths).toEqual(['/tmp/a.step', '/tmp/b.step'])
    expect(payload.assembly.exploded).toBe(true)
    expect(result.figure.typeId).toBe('mechanical.assembly')
    expect(result.figure.views.map(view => view.name)).toEqual(['iso', 'front', 'top', 'right'])
    const projectedRecord = recordOf(projected)
    expect(projectedRecord.model_paths).toEqual(['/tmp/a.step', '/tmp/b.step'])
    expect(projectedRecord.model_path).toBeUndefined()
    expect(projectedRecord.callouts).toEqual([
      { numeral: '1', label: '壳体', point3d: [0, 0, 0], model: 0 },
      { numeral: '2', point3d: [1, 1, 1], model: 1 },
    ])
  })

  it('rejects duplicate structure view names', () => {
    expect(() => roundTrip(MECHANICAL_STRUCTURE_PLUGIN, { ...STRUCTURE_INPUT, views: ['front', 'front'] }))
      .toThrow(/views/u)
  })

  it('projects a single structure model back to model_path', () => {
    const { projected } = roundTrip(MECHANICAL_STRUCTURE_PLUGIN, { model_path: '/tmp/only.igs' })
    expect(recordOf(projected).model_path).toBe('/tmp/only.igs')
    expect(recordOf(projected).model_paths).toBeUndefined()
  })

  it('projects mutated PDIR instead of echoing the original input', () => {
    const { result } = roundTrip(MECHANICAL_SECTION_PLUGIN, SECTION_INPUT)
    const payload = result.figure.payload as SectionPayload
    const document = documentOf(result)
    const components = document.components.map((component, index) => index === 0
      ? { ...component, name: '改后零件' }
      : component)
    const mutated = {
      ...result.figure,
      payload: {
        ...payload,
        cross_section: {
          ...payload.cross_section,
          labels: [{ text: '99', at: [1, 2] as const }],
        },
      },
    }
    const projected = MECHANICAL_SECTION_PLUGIN.projectLegacy(mutated, { ...document, components })
    const sections = sectionsOf(projected)
    expect(arrayOf(sections.parts)[0]).toMatchObject({ label: '改后零件' })
    expect(sections.labels).toEqual([{ text: '99', at: [1, 2] }])
  })

  it('keeps directed as the relation default', () => {
    const { relations } = buildRelations('fig-x' as FigureId, [{
      source: 'a',
      target: 'b',
      kind: 'data_flow',
    }], new Set(['a', 'b']), 'software.flow')
    expect(relations[0]?.direction).toBe('directed')
  })

  it('rejects malformed and inconsistent inputs', () => {
    const failures: readonly [ElectricalMechanicalPlugin, JsonValue, string][] = [
      [ELECTRICAL_CIRCUIT_PLUGIN, {}, 'circuit'],
      [ELECTRICAL_CIRCUIT_PLUGIN, { circuit: { components: [], connections: [] } }, '至少需要一个元件'],
      [ELECTRICAL_CIRCUIT_PLUGIN, { circuit: { components: [{ id: 'a', kind: 'resistor', col: -1, row: 0 }], connections: [] } }, 'col 必须是非负整数'],
      [ELECTRICAL_CIRCUIT_PLUGIN, { circuit: { components: [{ id: 'a', kind: 'diode', col: 0, row: 0 }], connections: [{ from: 'a', to: 'b' }] } }, '关系终点不存在'],
      [MECHANICAL_PLOT_PLUGIN, { plot: { series: [], x_label: 'x', y_label: 'y' } }, '至少需要一条数据序列'],
      [MECHANICAL_PLOT_PLUGIN, { plot: { series: [{ points: [] }], x_label: 'x', y_label: 'y' } }, '没有数据点'],
      [MECHANICAL_PLOT_PLUGIN, { plot: { series: [{ points: [[0]] }], x_label: 'x', y_label: 'y' } }, '必须是两个有限数'],
      [MECHANICAL_SECTION_PLUGIN, {}, 'sections'],
      [MECHANICAL_SECTION_PLUGIN, { sections: { parts: [] } }, '至少需要一个被剖切零件'],
      [MECHANICAL_SECTION_PLUGIN, { sections: { parts: [{ outline: [[0, 0], [1, 1]] }] } }, '至少需要 3 个点'],
      [MECHANICAL_SECTION_PLUGIN, { sections: { parts: [{ outline: [[0, 0], [10, 0], [10, 10]], part_group: ' ', hatch: { angle_deg: 45, spacing_mm: 3, direction: 'forward' } }] } }, 'part_group 不能为空'],
      [MECHANICAL_SECTION_PLUGIN, { sections: { parts: [{ outline: [[0, 0], [1, 1], [2, 2]] }], source: { model_path: '/tmp/a.txt', plane: { origin: [0, 0, 0], normal: [1, 0, 0] } } } }, '不是受支持的模型文件'],
      [MECHANICAL_STRUCTURE_PLUGIN, {}, '需要 model_path 或 model_paths'],
      [MECHANICAL_STRUCTURE_PLUGIN, { model_path: '/tmp/a.step', model_paths: ['/tmp/b.step'] }, '只能给一个'],
      [MECHANICAL_STRUCTURE_PLUGIN, { model_paths: ['/tmp/a.step'], views: ['up'] }, 'views[0] 非法'],
      [MECHANICAL_STRUCTURE_PLUGIN, { model_paths: ['/tmp/a.step'], details: [{ base: 'front', center: [0, 0, 0] }] }, '缺少 radius_mm'],
      [MECHANICAL_STRUCTURE_PLUGIN, { model_paths: ['/tmp/a.step'], line_width_mm: 0.4 }, 'line_width_mm 非法'],
      [MECHANICAL_STRUCTURE_PLUGIN, { model_paths: ['/tmp/a.step'], callouts: [{ numeral: '' }] }, '件号不能为空'],
    ]
    for (const [plugin, input, message] of failures) {
      expectCompileFailure(plugin, input, message)
    }
  })

  it('rejects payloads that do not match the registered schema', () => {
    expect(() => {
      assertPayloadMatchesSchema(CIRCUIT_PAYLOAD_SCHEMA, {
        version: 1,
        circuit: { components: [{ componentId: 'a', kind: 'resistor', col: 0 }] },
      }, 'electrical.circuit')
    }).toThrow(PdirPayloadSchemaError)
    expect(() => {
      assertPayloadMatchesSchema(PLOT_PAYLOAD_SCHEMA, {
        version: 1,
        plot: { series: [{ points: [[0, 1]], marker: 'dot' }], xLabel: 'x', yLabel: 'y' },
      }, 'mechanical.plot')
    }).toThrow(PdirPayloadSchemaError)
    expect(() => {
      assertPayloadMatchesSchema(SECTION_PAYLOAD_SCHEMA, {
        version: 1,
        cross_section: {
          parts: [{ componentId: 'a', hatch: 'bad' }],
          labels: [],
          centerlines: [],
          cuttingMarks: [],
          breakLines: [],
          strokeWidthMm: 0.5,
          thinStrokeWidthMm: 0.25,
        },
      }, 'mechanical.section')
    }).toThrow(PdirPayloadSchemaError)
    expect(() => {
      assertPayloadMatchesSchema(SECTION_PAYLOAD_SCHEMA, {
        version: 1,
        cross_section: {
          parts: [{ componentId: 'a', hatch: { angleDeg: 45 } }],
          labels: [],
          centerlines: [],
          cuttingMarks: [],
          breakLines: [],
          strokeWidthMm: 0.5,
          thinStrokeWidthMm: 0.25,
        },
      }, 'mechanical.section')
    }).toThrow(PdirPayloadSchemaError)
    expect(() => {
      assertPayloadMatchesSchema(STRUCTURE_PAYLOAD_SCHEMA, {
        version: 1,
        structure: { modelPaths: [], callouts: [], details: [], centerlines: [] },
      }, 'mechanical.structure')
    }).toThrow(PdirPayloadSchemaError)
    expect(() => {
      assertPayloadMatchesSchema(ASSEMBLY_PAYLOAD_SCHEMA, {
        version: 1,
        assembly: { modelPaths: ['/tmp/a.step'], callouts: [], details: [], centerlines: [] },
      }, 'mechanical.assembly')
    }).toThrow(PdirPayloadSchemaError)
  })

  it('matches the coverage matrix payload targets', () => {
    const matrix = readFileSync(new URL('../src/figure/contracts/coverage-matrix.md', import.meta.url), 'utf8')
    const sections = new Map<string, string[]>()
    let current: string | undefined
    for (const line of matrix.split('\n')) {
      const heading = /^## (.+)$/.exec(line)
      if (heading !== null) {
        const name = heading[1]
        if (name === undefined) continue
        current = name
        sections.set(current, [])
        continue
      }
      if (current === undefined) continue
      const row = /^\| `([^`]+)` \| (.*?) \|/.exec(line)
      const target = row?.[2]?.trim().replace(/^`|`$/g, '')
      if (target?.startsWith('PDIR-S payload.')) {
        sections.get(current)?.push(target.slice('PDIR-S payload.'.length))
      }
    }
    const schemaPaths = (schema: JsonValue, prefix: string): string[] => {
      if (typeof schema !== 'object' || schema === null || Array.isArray(schema)) return []
      const properties = schema.properties
      if (typeof properties !== 'object' || properties === null || Array.isArray(properties)) return []
      return Object.entries(properties).flatMap(([key, child]) => {
        const path = prefix === '' ? key : `${prefix}.${key}`
        if (typeof child !== 'object' || child === null || Array.isArray(child)) return [path]
        if (child.type === 'object') return schemaPaths(child, path)
        if (child.type === 'array' && typeof child.items === 'object' && child.items !== null && !Array.isArray(child.items)
          && typeof child.items.properties === 'object' && child.items.properties !== null) {
          return schemaPaths(child.items, `${path}[]`)
        }
        return [path]
      })
    }
    /** 容器行只用于阅读；对比叶子字段时忽略同时是其他目标前缀的条目。 */
    const leafFields = (fields: readonly string[]): string[] =>
      fields.filter(field => !fields.some(other => other !== field
        && (other.startsWith(`${field}.`) || other.startsWith(`${field}[]`))))
    const matrixPayloadFields = (section: string): string[] =>
      [...new Set(leafFields(sections.get(section) ?? []))].sort()
    const schemaFields = (schema: JsonValue): string[] =>
      leafFields(schemaPaths(schema, ''))
        .filter(path => path !== 'version' && !path.endsWith('.componentId') && !path.endsWith('.relationId'))
        .sort()
    expect(schemaFields(CIRCUIT_PAYLOAD_SCHEMA)).toEqual(matrixPayloadFields('circuit'))
    expect(schemaFields(PLOT_PAYLOAD_SCHEMA)).toEqual(matrixPayloadFields('plot'))
    expect(schemaFields(SECTION_PAYLOAD_SCHEMA)).toEqual(matrixPayloadFields('cross_section'))
    expect(schemaFields(STRUCTURE_PAYLOAD_SCHEMA)).toEqual(matrixPayloadFields('structure'))
    expect(schemaFields(ASSEMBLY_PAYLOAD_SCHEMA)).toEqual(matrixPayloadFields('assembly'))
  })

  it('validates shared numeric and point helpers', () => {
    expect(requireNumber({ a: 1 }, 'a', 'test')).toBe(1)
    expect(() => requireNumber({ a: '1' }, 'a', 'test')).toThrow('必须是有限数')
    expect(() => requireNumber({ a: Number.NaN }, 'a', 'test')).toThrow('必须是有限数')
    expect(optionalNumber({}, 'a', 'test')).toBeUndefined()
    expect(optionalNumber({ a: -1 }, 'a', 'test')).toBe(-1)
    expect(() => optionalNumber({ a: '1' }, 'a', 'test')).toThrow('必须是有限数')
    expect(requireInteger({ a: 2 }, 'a', 'test')).toBe(2)
    expect(() => requireInteger({ a: 1.5 }, 'a', 'test')).toThrow('必须是整数')
    expect(optionalInteger({}, 'a', 'test')).toBeUndefined()
    expect(optionalInteger({ a: 2 }, 'a', 'test')).toBe(2)
    expect(() => optionalInteger({ a: 1.5 }, 'a', 'test')).toThrow('必须是整数')
    expect(readPoint([1, 2], 'test', '点')).toEqual([1, 2])
    expect(() => readPoint(1, 'test', '点')).toThrow('必须是两个有限数')
    expect(() => readPoint([1], 'test', '点')).toThrow('必须是两个有限数')
    expect(() => readPoint(['a', 1], 'test', '点')).toThrow('必须是两个有限数')
    expect(optionalPoint(undefined, 'test', '点')).toBeUndefined()
    expect(optionalPoint([1, 2], 'test', '点')).toEqual([1, 2])
    expect(readVector([1, 2, 3], 3, 'test', '向量')).toEqual([1, 2, 3])
    expect(() => readVector([1, 2], 3, 'test', '向量')).toThrow('必须是 3 个有限数')
    expect(() => readVector([1, '2', 3], 3, 'test', '向量')).toThrow('必须是 3 个有限数')
    expect(optionalVector(undefined, 3, 'test', '向量')).toBeUndefined()
    expect(optionalVector([1, 2, 3], 3, 'test', '向量')).toEqual([1, 2, 3])
  })

  it('compiles circuits and plots without optional semantics', () => {
    const circuit = roundTrip(ELECTRICAL_CIRCUIT_PLUGIN, {
      circuit: { components: [{ id: 'lamp', kind: 'lamp', col: 0, row: 0 }], connections: [] },
    })
    expect(circuit.result.components[0]?.name).toBe('')
    expect(recordOf(circuit.result.figure.payload).circuit).not.toHaveProperty('cellWidthMm')
    expect(circuitOf(circuit.projected).components).toEqual([{ id: 'lamp', kind: 'lamp', col: 0, row: 0 }])

    const plot = roundTrip(MECHANICAL_PLOT_PLUGIN, {
      plot: { series: [{ points: [[0, 1], [1, 2]] }], x_label: 'x', y_label: 'y' },
    })
    expect(plot.result.figure.payload).toEqual({
      version: 1,
      plot: { series: [{ points: [[0, 1], [1, 2]], marker: 'circle' }], xLabel: 'x', yLabel: 'y' },
    })
    const projectedPlot = plotOf(plot.projected)
    expect(projectedPlot.xUnit).toBeUndefined()
    expect(projectedPlot.yUnit).toBeUndefined()
    expect(projectedPlot.xRange).toBeUndefined()
    expect(projectedPlot.yRange).toBeUndefined()
    expect(projectedPlot.tickCount).toBeUndefined()
    expect(projectedPlot.showGrid).toBeUndefined()
  })

  it('compiles a section without source or optional annotations', () => {
    const { result, projected } = roundTrip(MECHANICAL_SECTION_PLUGIN, {
      sections: { parts: [{ outline: [[0, 0], [1, 0], [1, 1]] }] },
    })
    const payload = result.figure.payload as SectionPayload
    expect(payload.cross_section.outline).toBeUndefined()
    expect(payload.cross_section.source).toBeUndefined()
    expect(payload.cross_section.labels).toEqual([])
    expect(payload.cross_section.centerlines).toEqual([])
    expect(payload.cross_section.cuttingMarks).toEqual([])
    expect(payload.cross_section.breakLines).toEqual([])
    expect(payload.cross_section.labelFontSizeMm).toBeUndefined()
    expect(result.components[0]?.name).toBe('')
    expect(result.figure.annotations).toEqual([])

    const sections = sectionsOf(projected)
    expect(sections.outline).toBeUndefined()
    expect(sections.source).toBeUndefined()
    expect(sections.label_font_size_mm).toBeUndefined()
    expect(sections.labels).toEqual([])
    expect(arrayOf(sections.parts)[0]).toEqual({
      outline: [[0, 0], [1, 0], [1, 1]],
      hatch: { angle_deg: 45, spacing_mm: 3, direction: 'forward' },
    })
  })

  it('keeps CAD source references and optional annotation hints', () => {
    const { result, projected } = roundTrip(MECHANICAL_SECTION_PLUGIN, {
      sections: {
        parts: [{ anchor: [1, 1] }],
        source: { model_path: '/tmp/a.igs', plane: { origin: [0, 0, 0], normal: [0, 0, 1] } },
        labels: [{ text: '1', at: [2, 2] }],
        break_lines: [{ from: [0, 0], to: [0, 1] }],
      },
    })
    const payload = result.figure.payload as SectionPayload
    expect(payload.cross_section.source?.mediaType).toBe('model/iges')
    expect(payload.cross_section.source?.scale).toBe(1)
    expect(payload.cross_section.source?.plane.reference).toBeUndefined()
    expect(payload.cross_section.parts[0]?.outline).toBeUndefined()

    const sections = sectionsOf(projected)
    expect(recordOf(sections.source).scale).toBe(1)
    expect(recordOf(sections.source).plane).not.toHaveProperty('reference')
    expect(recordOf(arrayOf(sections.parts)[0]).outline).toBeUndefined()
    expect(sections.labels).toEqual([{ text: '1', at: [2, 2] }])
    expect(sections.break_lines).toEqual([{ from: [0, 0], to: [0, 1] }])
    expect(sections.stroke_width_mm).toBe(0.5)
    expect(sections.thin_stroke_width_mm).toBe(0.25)
  })

  it('derives BREP media type and hatch defaults from partial hatch objects', () => {
    const { result, projected } = roundTrip(MECHANICAL_SECTION_PLUGIN, {
      sections: {
        parts: [{ outline: [[0, 0], [1, 0], [1, 1]], hatch: {} }],
        source: { model_path: '/tmp/part.brep', plane: { origin: [0, 0, 0], normal: [1, 0, 0] } },
      },
    })
    const payload = result.figure.payload as SectionPayload
    expect(payload.cross_section.source?.mediaType).toBe('application/octet-stream')
    expect(payload.cross_section.parts[0]?.hatch).toEqual({ angleDeg: 45, spacingMm: 3, direction: 'forward' })
    expect(recordOf(sectionsOf(projected).source).model_path).toBe('/tmp/part.brep')
  })

  it('binds structure details to the default rendered front view when views are omitted', () => {
    const { result, projected } = roundTrip(MECHANICAL_STRUCTURE_PLUGIN, {
      model_path: '/tmp/a.brep',
      details: [{ base: 'front', center: [0, 0, 0], radius_mm: 1 }],
    })
    expect(result.figure.views.map(view => view.name)).toEqual(['iso', 'front', 'top', 'right', 'detail-1'])
    const frontView = result.figure.views.find(view => view.name === 'front')
    expect(result.figure.views[4]?.baseView).toBe(frontView?.id)
    expect(result.figure.views[4]?.scale).toBeUndefined()
    const record = recordOf(projected)
    expect(record.model_path).toBe('/tmp/a.brep')
    expect(record.details).toEqual([{ base: 'front', center: [0, 0, 0], radius_mm: 1 }])
  })

  it('projects structure callouts without optional 3D anchors', () => {
    const { result } = roundTrip(MECHANICAL_STRUCTURE_PLUGIN, {
      model_path: '/tmp/a.step',
      callouts: [{ numeral: '7' }],
    })
    const projected = recordOf(MECHANICAL_STRUCTURE_PLUGIN.projectLegacy(result.figure, documentOf(result)))
    expect(projected.callouts).toEqual([{ numeral: '7' }])
    expect(result.figure.views.map(view => view.name)).toEqual(['iso', 'front', 'top', 'right'])
  })

  it('rejects inconsistent PDIR instead of projecting partial objects', () => {
    const circuit = roundTrip(ELECTRICAL_CIRCUIT_PLUGIN, CIRCUIT_INPUT)
    const circuitPayload = circuit.result.figure.payload as CircuitPayload
    expect(() => ELECTRICAL_CIRCUIT_PLUGIN.projectLegacy({
      ...circuit.result.figure,
      payload: { ...circuitPayload, circuit: { ...circuitPayload.circuit, components: circuitPayload.circuit.components.slice(0, 1) } },
    }, documentOf(circuit.result))).toThrow('payload 元件数与图组件数不符')

    const section = roundTrip(MECHANICAL_SECTION_PLUGIN, SECTION_INPUT)
    const sectionPayload = section.result.figure.payload as SectionPayload
    expect(() => MECHANICAL_SECTION_PLUGIN.projectLegacy({
      ...section.result.figure,
      payload: {
        ...sectionPayload,
        cross_section: {
          ...sectionPayload.cross_section,
          parts: sectionPayload.cross_section.parts.slice(0, 1),
        },
      },
    }, documentOf(section.result))).toThrow('payload 零件数与图组件数不符')

    const structure = roundTrip(MECHANICAL_STRUCTURE_PLUGIN, STRUCTURE_INPUT)
    const structurePayload = structure.result.figure.payload as StructurePayload
    expect(() => MECHANICAL_STRUCTURE_PLUGIN.projectLegacy({
      ...structure.result.figure,
      payload: { ...structurePayload, structure: { ...structurePayload.structure, callouts: [] } },
    }, documentOf(structure.result))).toThrow('payload 件号数与图组件数不符')

    const withoutNumeral = {
      ...documentOf(structure.result),
      components: documentOf(structure.result).components.map((component, index) => {
        if (index !== 0) return component
        const { numeral: _numeral, ...rest } = component
        return rest
      }),
    }
    expect(() => MECHANICAL_STRUCTURE_PLUGIN.projectLegacy(structure.result.figure, withoutNumeral))
      .toThrow('件号缺少组件标号')
  })

  it('compiles and projects section relations with explicit direction and rejects duplicate labels', () => {
    const input = {
      figure_type: 'cross_section',
      sections: {
        parts: [
          { label: '1', outline: [[0, 0], [10, 0], [10, 10], [0, 10]] },
          { label: '2', outline: [[11, 0], [21, 0], [21, 10], [11, 10]] },
          { outline: [[22, 0], [32, 0], [32, 10], [22, 10]] },
        ],
        relations: [
          { from: '1', to: '2', kind: 'connects', direction: 'directed', label: '固定' },
        ],
      },
    }
    const { result, projected } = roundTrip(MECHANICAL_SECTION_PLUGIN, input)
    expect(result.relations[0]).toMatchObject({ kind: 'connects', direction: 'directed', label: '固定' })
    expect(sectionsOf(projected).relations).toEqual([
      { from: '1', to: '2', kind: 'connects', direction: 'directed', label: '固定' },
    ])

    expectCompileFailure(MECHANICAL_SECTION_PLUGIN, {
      sections: {
        parts: [
          { label: '1', outline: [[0, 0], [10, 0], [10, 10], [0, 10]] },
          { label: '1', outline: [[11, 0], [21, 0], [21, 10], [11, 10]] },
        ],
        relations: [{ from: '1', to: '1', kind: 'connects' }],
      },
    }, '零件标签重复')
  })

  it('rejects unsupported section relation kinds and unlabeled endpoints when projecting', () => {
    const input = {
      figure_type: 'cross_section',
      sections: {
        parts: [
          { label: '1', outline: [[0, 0], [10, 0], [10, 10], [0, 10]] },
          { label: '2', outline: [[11, 0], [21, 0], [21, 10], [11, 10]] },
        ],
        relations: [{ from: '1', to: '2', kind: 'connects' }],
      },
    }
    const { result } = roundTrip(MECHANICAL_SECTION_PLUGIN, input)
    const document = documentOf(result)
    const badKind = {
      ...document,
      relations: document.relations.map(relation => ({ ...relation, kind: 'data_flow' as const })),
    }
    expect(() => MECHANICAL_SECTION_PLUGIN.projectLegacy(result.figure, badKind)).toThrow('关系类型不受支持')
    const unlabeled = {
      ...document,
      components: document.components.map((component, index) => index === 0 ? { ...component, name: '' } : component),
    }
    expect(() => MECHANICAL_SECTION_PLUGIN.projectLegacy(result.figure, unlabeled)).toThrow('缺少零件标签')
  })

  it('rejects malformed optional section and structure fields', () => {
    const failures: readonly [ElectricalMechanicalPlugin, JsonValue, string][] = [
      [ELECTRICAL_CIRCUIT_PLUGIN, { circuit: { components: [{ id: 'a', kind: 'lamp', col: 0, row: -1 }], connections: [] } }, 'row 必须是非负整数'],
      [ELECTRICAL_CIRCUIT_PLUGIN, { circuit: { components: [{ id: 'a', kind: 'lamp', col: 1.5, row: 0 }], connections: [] } }, 'col 必须是整数'],
      [MECHANICAL_PLOT_PLUGIN, { plot: { series: [{ points: [['a', 1]] }], x_label: 'x', y_label: 'y' } }, '必须是两个有限数'],
      [MECHANICAL_PLOT_PLUGIN, { plot: { series: [{ points: [[0, 1]] }], x_label: 'x', y_label: 'y', tick_count: 2.5 } }, 'tick_count 必须是整数'],
      [MECHANICAL_PLOT_PLUGIN, { plot: { series: [{ points: [[0, 1]] }], x_label: 'x', y_label: 'y', tick_count: 1 } }, '必须在 2–11 之间'],
      [MECHANICAL_PLOT_PLUGIN, { plot: { series: [{ points: [[0, 1]] }], x_label: 'x', y_label: 'y', tick_count: 12 } }, '必须在 2–11 之间'],
      [MECHANICAL_SECTION_PLUGIN, { sections: { parts: [{ outline: [[0, 0], [1, 0], [1, 1]], hatch: { angle_deg: 45, spacing_mm: 0, direction: 'forward' } }] } }, 'spacing_mm 必须是正有限数'],
      [MECHANICAL_SECTION_PLUGIN, { sections: { parts: [{ outline: [[0, 0], [1, 0], [1, 1]] }], break_lines: [{ from: [0, 0], to: [1, 1], teeth: 0 }] } }, 'teeth 不能小于 1'],
      [MECHANICAL_SECTION_PLUGIN, { sections: { parts: [{ outline: [[0, 0], [1, 0], [1, 1]], holes: {} }] } }, 'holes 必须是数组'],
      [MECHANICAL_SECTION_PLUGIN, { sections: { parts: [{ outline: [[0, 0], [1, 0], [1, 1]], hatch_segments: {} }] } }, 'hatch_segments 必须是数组'],
      [MECHANICAL_SECTION_PLUGIN, { sections: { parts: [{ outline: [[0, 0], [1, 0], [1, 1]] }], source: { model_path: ' ', plane: { origin: [0, 0, 0], normal: [1, 0, 0] } } } }, 'model_path 不能为空'],
      [MECHANICAL_SECTION_PLUGIN, { sections: { parts: [{ outline: [[0, 0], [1, 0], [1, 1]] }], labels: [{ text: '1', at: [1, 2, 3] }] } }, '必须是两个有限数'],
      [MECHANICAL_STRUCTURE_PLUGIN, { model_path: ' ' }, 'model_path 必须是非空字符串'],
      [MECHANICAL_STRUCTURE_PLUGIN, { model_paths: ['/tmp/a.step', ''] }, 'model_paths[1] 必须是非空字符串'],
      [MECHANICAL_STRUCTURE_PLUGIN, { model_paths: ['/tmp/a.step'], callouts: [{ numeral: '1', model: -1 }] }, '件号 model 必须是非负整数'],
      [MECHANICAL_STRUCTURE_PLUGIN, { model_paths: ['/tmp/a.step'], callouts: [{ numeral: '1', point3d: [0, 0] }] }, '必须是 3 个有限数'],
      [MECHANICAL_ASSEMBLY_PLUGIN, { model_path: '/tmp/a.step' }, '只接受 model_paths'],
      [MECHANICAL_ASSEMBLY_PLUGIN, { model_paths: ['/tmp/a.step'] }, '至少两个零件'],
      [MECHANICAL_ASSEMBLY_PLUGIN, { model_paths: ['/tmp/a.step', '/tmp/b.step'], callouts: [{ numeral: '1' }] }, '件号 model 必填'],
      [MECHANICAL_ASSEMBLY_PLUGIN, { model_paths: ['/tmp/a.step', '/tmp/b.step'], callouts: [{ numeral: '1', model: 2 }] }, '件号 model 超出零件范围'],
      [MECHANICAL_ASSEMBLY_PLUGIN, { model_paths: ['/tmp/a.step', '/tmp/b.step'], exploded: true, details: [{ base: 'front', center: [0, 0, 0], radius_mm: 2 }] }, 'exploded 与 details 不能同时使用'],
      [MECHANICAL_STRUCTURE_PLUGIN, { model_path: '/tmp/a.step', exploded: true, details: [{ base: 'front', center: [0, 0, 0], radius_mm: 2 }] }, 'exploded 与 details 不能同时使用'],
      [MECHANICAL_STRUCTURE_PLUGIN, { model_path: '/tmp/a.step', exploded: true }, '至少两个零件模型'],
      [MECHANICAL_STRUCTURE_PLUGIN, { model_path: '/tmp/a.step', views: ['front'], details: [{ base: 'top', center: [0, 0, 0], radius_mm: 2 }] }, '不在本次渲染的视图里'],
      [MECHANICAL_STRUCTURE_PLUGIN, { model_path: '/tmp/a.step', views: ['front'], centerlines: [{ view: 'top', from: [0, 0], to: [1, 1] }] }, '不在本次渲染的视图里'],
    ]
    for (const [plugin, input, message] of failures) {
      expectCompileFailure(plugin, input, message)
    }
  })
})
