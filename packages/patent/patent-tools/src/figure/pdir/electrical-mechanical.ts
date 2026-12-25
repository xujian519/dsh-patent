/**
 * 电气与机械图型插件：电路图、曲线图、剖视图与结构线稿。
 *
 * `compile()` 把旧工具 JSON 提升为案件级 `Component`／`Relation`，并把图型
 * 语义写入版本化 payload；`projectLegacy()` 只从 PDIR 对象重建旧输入，
 * 不读取也不保存旧输入副本。画布尺寸、留白等落版选项属于 `restored:` 字段，
 * 不进入语义载荷。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir/electrical-mechanical
 */

import { brandString } from '@deepseek-ai/dsh-brand'
import type {
  Annotation,
  AnnotationGroupId,
  AnnotationId,
  CadComponentRegistry,
  ComponentId,
  DrawingView,
  FigureId,
  PdirDocument,
  Relation,
  RelationId,
  ViewId,
} from '@deepseek-ai/dsh-patent-core'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { CIRCUIT_SYMBOL_KINDS } from '../circuit-diagram.ts'
import { drawingTypeDefaults } from '../drawing-type.ts'
import { DEFAULT_STRUCTURE_VIEWS, STRUCTURE_VIEWS } from '../freecad-structure-script.ts'
import type { StructureViewName } from '../freecad-structure-script.ts'
import {
  DEFAULT_HATCH,
} from '../style-defaults.ts'
import { STRUCTURE_LINE_WIDTH_SERIES } from '../structure-svg-postprocess.ts'
import type { StructureHiddenLineStyle } from '../structure-svg-postprocess.ts'
import type {
  FigureTypeCompileRequest,
  FigureTypeCompileResult,
  FigureTypePlugin,
  PdirFigure,
} from '../pdir.ts'
import {
  ASSEMBLY_PAYLOAD_SCHEMA,
  CIRCUIT_PAYLOAD_SCHEMA,
  CUTTING_MARK_ARROWS,
  PLOT_MARKERS,
  PLOT_PAYLOAD_SCHEMA,
  PLOT_TICK_COUNT_MAX,
  PLOT_TICK_COUNT_MIN,
  SECTION_BREAK_STYLES,
  SECTION_HATCH_DIRECTIONS,
  SECTION_PAYLOAD_SCHEMA,
  SECTION_TEETH_MIN,
  STRUCTURE_HIDDEN_LINE_STYLES,
  STRUCTURE_PAYLOAD_SCHEMA,
  type AssemblyPayload,
  type CircuitPayload,
  type ProjectionPayloadSemantics,
  type PlotMarker,
  type PlotPayload,
  type SectionHatch,
  type SectionPartPayload,
  type SectionPayload,
  type SectionPoint,
  type SectionSegmentPayload,
  type SectionSourceMediaType,
  type SectionSourcePayload,
  type StructureCalloutPayload,
  type StructurePayload,
} from './payload-electrical-mechanical.ts'
import { assertPayloadMatchesSchema } from './schema.ts'
import { defaultRelationDirection, RELATION_DIRECTIONS, SECTION_RELATION_KINDS } from '../relations.ts'
import type { RelationDirection, SectionRelationKind } from '../relations.ts'
import {
  buildComponents,
  buildFigure,
  buildRelations,
  componentIndex,
  evidenceIssue,
  inputRecord,
  optionalArray,
  optionalBoolean,
  optionalEnum,
  optionalInteger,
  optionalIntegerAtLeast,
  optionalIntegerInRange,
  optionalNumber,
  optionalPoint,
  optionalPositiveNumber,
  optionalString,
  optionalVector,
  primaryView,
  PdirCompileError,
  readExplicitNumerals,
  readPoint,
  readVector,
  requireArray,
  requireComponent,
  requireEnum,
  requireInteger,
  requireRecord,
  requireRelation,
  requireString,
  relationIndex,
  sanitizedId,
  viewAnnotations,
  viewName,
  type RelationInput,
} from './shared.ts'

/** 图型中文名：`view_name` 缺省时作为视图名。 */
const TYPE_TITLES = {
  'electrical.circuit': '电路图',
  'mechanical.plot': '曲线图',
  'mechanical.section': '剖视图',
  'mechanical.assembly': '装配图',
  'mechanical.structure': '结构示意图',
} as const

/** 电路图类型 id。 */
const CIRCUIT_TYPE = 'electrical.circuit'

/** 曲线图类型 id。 */
const PLOT_TYPE = 'mechanical.plot'

/** 剖视图类型 id。 */
const SECTION_TYPE = 'mechanical.section'

/** 结构线稿类型 id。 */
const STRUCTURE_TYPE = 'mechanical.structure'

/** 装配图类型 id：多零件模型共用 TechDraw 投影与件号锚定。 */
const ASSEMBLY_TYPE = 'mechanical.assembly'

/** 结构线稿与装配图的图型 id 联合。 */
type ProjectionTypeId = typeof STRUCTURE_TYPE | typeof ASSEMBLY_TYPE

/** 归一后的电路元件。 */
type CircuitComponentInput = {
  readonly id: string
  readonly kind: (typeof CIRCUIT_SYMBOL_KINDS)[number]
  readonly label?: string
  readonly col: number
  readonly row: number
}

/** 读取电路图输入。 */
function readCircuit(record: Record<string, unknown>): {
  readonly components: readonly CircuitComponentInput[]
  readonly connections: readonly { from: string; to: string; label?: string }[]
  readonly cellWidthMm?: number
  readonly cellHeightMm?: number
} {
  const circuit = requireRecord(record.circuit, CIRCUIT_TYPE, 'circuit')
  const components = requireArray(circuit, 'components', CIRCUIT_TYPE).map((entry, index) => {
    const component = requireRecord(entry, CIRCUIT_TYPE, `第 ${String(index + 1)} 个元件`)
    const col = requireInteger(component, 'col', CIRCUIT_TYPE)
    const row = requireInteger(component, 'row', CIRCUIT_TYPE)
    if (col < 0) throw new PdirCompileError('invalid-input', `${CIRCUIT_TYPE} 的 col 必须是非负整数：${String(col)}`)
    if (row < 0) throw new PdirCompileError('invalid-input', `${CIRCUIT_TYPE} 的 row 必须是非负整数：${String(row)}`)
    return {
      id: requireString(component, 'id', CIRCUIT_TYPE),
      kind: requireEnum(component.kind, CIRCUIT_SYMBOL_KINDS, 'kind', CIRCUIT_TYPE),
      ...(component.label === undefined ? {} : { label: requireString(component, 'label', CIRCUIT_TYPE) }),
      col,
      row,
    }
  })
  if (components.length === 0) throw new PdirCompileError('invalid-input', '电路图至少需要一个元件')
  const connections = requireArray(circuit, 'connections', CIRCUIT_TYPE).map((entry, index) => {
    const connection = requireRecord(entry, CIRCUIT_TYPE, `第 ${String(index + 1)} 条连线`)
    return {
      from: requireString(connection, 'from', CIRCUIT_TYPE),
      to: requireString(connection, 'to', CIRCUIT_TYPE),
      ...(connection.label === undefined ? {} : { label: requireString(connection, 'label', CIRCUIT_TYPE) }),
    }
  })
  const cellWidthMm = optionalPositiveNumber(circuit, 'cell_width_mm', CIRCUIT_TYPE)
  const cellHeightMm = optionalPositiveNumber(circuit, 'cell_height_mm', CIRCUIT_TYPE)
  return {
    components,
    connections,
    ...(cellWidthMm === undefined ? {} : { cellWidthMm }),
    ...(cellHeightMm === undefined ? {} : { cellHeightMm }),
  }
}

/** 把电路图旧输入编译为 PDIR-S。 */
function compileCircuit(request: FigureTypeCompileRequest): FigureTypeCompileResult {
  const record = inputRecord(request.input, CIRCUIT_TYPE)
  const { components: elements, connections, cellWidthMm, cellHeightMm } = readCircuit(record)
  const numerals = readExplicitNumerals(record, CIRCUIT_TYPE)
  const { components, ids } = buildComponents(
    elements.map(element => ({ id: element.id, name: element.label ?? '', kind: 'structure' })),
    numerals,
    CIRCUIT_TYPE,
  )
  const known = new Set(ids.map(id => id as string))
  const relationInputs: RelationInput[] = connections.map(connection => ({
    source: connection.from,
    target: connection.to,
    kind: 'electrical',
    direction: 'undirected',
    ...(connection.label === undefined ? {} : { label: connection.label }),
  }))
  const { relations, ids: relationIds } = buildRelations(request.figureId, relationInputs, known, CIRCUIT_TYPE)
  const payload: CircuitPayload = {
    version: 1,
    circuit: {
      components: elements.map((element, index) => ({
        componentId: ids[index] as ComponentId,
        kind: element.kind,
        col: element.col,
        row: element.row,
      })),
      ...(cellWidthMm === undefined ? {} : { cellWidthMm }),
      ...(cellHeightMm === undefined ? {} : { cellHeightMm }),
    },
  }
  const issues = [evidenceIssue(request.figureId)]
  return {
    figure: buildFigure({
      figureId: request.figureId,
      figureNumber: request.figureNumber,
      typeId: CIRCUIT_TYPE,
      view: primaryView(request.figureId, viewName(record, TYPE_TITLES[CIRCUIT_TYPE], CIRCUIT_TYPE)),
      componentIds: ids,
      relationIds,
      payload,
      annotations: viewAnnotations(request.figureId, record, CIRCUIT_TYPE),
      issues,
    }),
    components,
    relations,
    issues,
  }
}

/** 把 PDIR-S 电路图节点投影回旧工具输入。 */
function projectCircuit(figure: PdirFigure, document: PdirDocument): JsonValue {
  assertPayloadMatchesSchema(CIRCUIT_PAYLOAD_SCHEMA, figure.payload, CIRCUIT_TYPE)
  const payload = figure.payload as CircuitPayload
  if (payload.circuit.components.length !== figure.components.length) {
    throw new PdirCompileError('invalid-pdir', `${CIRCUIT_TYPE} 的 payload 元件数与图组件数不符`)
  }
  const components = componentIndex(document)
  const relations = relationIndex(document)
  const projected = payload.circuit.components.map((entry) => {
    const component = requireComponent(components, entry.componentId, CIRCUIT_TYPE)
    return {
      id: String(entry.componentId),
      kind: entry.kind,
      ...(component.name === '' ? {} : { label: component.name }),
      col: entry.col,
      row: entry.row,
    }
  })
  const connections = figure.relations.map((id) => {
    const relation = requireRelation(relations, id, CIRCUIT_TYPE)
    return {
      from: String(relation.source),
      to: String(relation.target),
      ...(relation.label === undefined ? {} : { label: relation.label }),
    }
  })
  return {
    figure_type: 'circuit',
    circuit: {
      components: projected,
      connections,
      ...(payload.circuit.cellWidthMm === undefined ? {} : { cell_width_mm: payload.circuit.cellWidthMm }),
      ...(payload.circuit.cellHeightMm === undefined ? {} : { cell_height_mm: payload.circuit.cellHeightMm }),
    },
  }
}

/** 归一后的曲线序列。 */
type PlotSeriesInput = {
  readonly name?: string
  readonly points: readonly SectionPoint[]
  readonly marker: PlotMarker
}

/** 读取曲线图输入。 */
function readPlot(record: Record<string, unknown>): {
  readonly series: readonly PlotSeriesInput[]
  readonly xLabel: string
  readonly yLabel: string
  readonly xUnit?: string
  readonly yUnit?: string
  readonly xRange?: SectionPoint
  readonly yRange?: SectionPoint
  readonly tickCount?: number
  readonly showGrid?: boolean
  readonly dataSource?: string
} {
  const plot = requireRecord(record.plot, PLOT_TYPE, 'plot')
  const series = requireArray(plot, 'series', PLOT_TYPE).map((entry, index) => {
    const item = requireRecord(entry, PLOT_TYPE, `第 ${String(index + 1)} 条序列`)
    const points = requireArray(item, 'points', PLOT_TYPE).map((point, pointIndex) =>
      readPoint(point, PLOT_TYPE, `第 ${String(index + 1)} 条序列的第 ${String(pointIndex + 1)} 个数据点`))
    if (points.length === 0) {
      throw new PdirCompileError('invalid-input', `${PLOT_TYPE} 的第 ${String(index + 1)} 条序列没有数据点`)
    }
    const name = optionalString(item, 'name', PLOT_TYPE)
    return {
      ...(name === undefined ? {} : { name }),
      points,
      marker: optionalEnum(item.marker, PLOT_MARKERS, 'marker', PLOT_TYPE, 'circle'),
    }
  })
  if (series.length === 0) throw new PdirCompileError('invalid-input', '曲线图至少需要一条数据序列')
  const xUnit = optionalString(plot, 'x_unit', PLOT_TYPE)
  const yUnit = optionalString(plot, 'y_unit', PLOT_TYPE)
  const tickCount = optionalIntegerInRange(plot, 'tick_count', PLOT_TICK_COUNT_MIN, PLOT_TICK_COUNT_MAX, PLOT_TYPE)
  const showGrid = optionalBoolean(plot, 'show_grid', PLOT_TYPE)
  const dataSource = optionalString(plot, 'data_source', PLOT_TYPE)
  return {
    series,
    xLabel: requireString(plot, 'x_label', PLOT_TYPE),
    yLabel: requireString(plot, 'y_label', PLOT_TYPE),
    ...(xUnit === undefined ? {} : { xUnit }),
    ...(yUnit === undefined ? {} : { yUnit }),
    ...(plot.x_range === undefined ? {} : { xRange: readPoint(plot.x_range, PLOT_TYPE, 'x_range') }),
    ...(plot.y_range === undefined ? {} : { yRange: readPoint(plot.y_range, PLOT_TYPE, 'y_range') }),
    ...(tickCount === undefined ? {} : { tickCount }),
    ...(showGrid === undefined ? {} : { showGrid }),
    ...(dataSource === undefined ? {} : { dataSource }),
  }
}

/** 把曲线图旧输入编译为 PDIR-S。 */
function compilePlot(request: FigureTypeCompileRequest): FigureTypeCompileResult {
  const record = inputRecord(request.input, PLOT_TYPE)
  const plot = readPlot(record)
  const payload: PlotPayload = {
    version: 1,
    plot: {
      series: plot.series.map(series => ({
        ...(series.name === undefined ? {} : { name: series.name }),
        points: series.points,
        marker: series.marker,
      })),
      xLabel: plot.xLabel,
      yLabel: plot.yLabel,
      ...(plot.xUnit === undefined ? {} : { xUnit: plot.xUnit }),
      ...(plot.yUnit === undefined ? {} : { yUnit: plot.yUnit }),
      ...(plot.xRange === undefined ? {} : { xRange: plot.xRange }),
      ...(plot.yRange === undefined ? {} : { yRange: plot.yRange }),
      ...(plot.tickCount === undefined ? {} : { tickCount: plot.tickCount }),
      ...(plot.showGrid === undefined ? {} : { showGrid: plot.showGrid }),
      ...(plot.dataSource === undefined ? {} : { dataSource: plot.dataSource }),
    },
  }
  const issues = [evidenceIssue(request.figureId)]
  return {
    figure: buildFigure({
      figureId: request.figureId,
      figureNumber: request.figureNumber,
      typeId: PLOT_TYPE,
      view: primaryView(request.figureId, viewName(record, TYPE_TITLES[PLOT_TYPE], PLOT_TYPE)),
      componentIds: [],
      relationIds: [],
      payload,
      annotations: viewAnnotations(request.figureId, record, PLOT_TYPE),
      issues,
    }),
    components: [],
    relations: [],
    issues,
  }
}

/** 把 PDIR-S 曲线图节点投影回旧工具输入。 */
function projectPlot(figure: PdirFigure): JsonValue {
  assertPayloadMatchesSchema(PLOT_PAYLOAD_SCHEMA, figure.payload, PLOT_TYPE)
  const payload = figure.payload as PlotPayload
  return {
    figure_type: 'plot',
    plot: {
      series: payload.plot.series.map(series => ({
        ...(series.name === undefined ? {} : { name: series.name }),
        points: series.points.map(point => [point[0], point[1]]),
        marker: series.marker,
      })),
      x_label: payload.plot.xLabel,
      y_label: payload.plot.yLabel,
      ...(payload.plot.xUnit === undefined ? {} : { x_unit: payload.plot.xUnit }),
      ...(payload.plot.yUnit === undefined ? {} : { y_unit: payload.plot.yUnit }),
      ...(payload.plot.xRange === undefined ? {} : { x_range: [payload.plot.xRange[0], payload.plot.xRange[1]] }),
      ...(payload.plot.yRange === undefined ? {} : { y_range: [payload.plot.yRange[0], payload.plot.yRange[1]] }),
      ...(payload.plot.tickCount === undefined ? {} : { tick_count: payload.plot.tickCount }),
      ...(payload.plot.showGrid === undefined ? {} : { show_grid: payload.plot.showGrid }),
      ...(payload.plot.dataSource === undefined ? {} : { data_source: payload.plot.dataSource }),
    },
  }
}

/** 读取剖视轮廓（至少 3 个点）。 */
function readPolygon(value: unknown, what: string): readonly SectionPoint[] {
  if (!Array.isArray(value) || value.length < 3) {
    throw new PdirCompileError('invalid-input', `${SECTION_TYPE} 的${what}至少需要 3 个点`)
  }
  return value.map((point, index) => readPoint(point, SECTION_TYPE, `${what}的第 ${String(index + 1)} 个点`))
}

/** 读取剖面线参数；缺省展开为 45°/3 毫米。 */
function readHatch(value: unknown, subject: string): SectionHatch {
  if (value === undefined) {
    return { angleDeg: DEFAULT_HATCH.angleDeg, spacingMm: DEFAULT_HATCH.spacingMm, direction: 'forward' }
  }
  if (value === 'none' || value === 'solid') return value
  const hatch = requireRecord(value, SECTION_TYPE, `${subject}的 hatch`)
  return {
    angleDeg: optionalNumber(hatch, 'angle_deg', SECTION_TYPE) ?? DEFAULT_HATCH.angleDeg,
    spacingMm: optionalPositiveNumber(hatch, 'spacing_mm', SECTION_TYPE) ?? DEFAULT_HATCH.spacingMm,
    direction: optionalEnum(hatch.direction, SECTION_HATCH_DIRECTIONS, 'direction', SECTION_TYPE, 'forward'),
  }
}

/** 归一后的剖切零件。 */
type SectionPartInput = {
  readonly label?: string
  readonly partGroup?: string
  readonly outline?: readonly SectionPoint[]
  readonly anchor?: SectionPoint
  readonly holes?: readonly (readonly SectionPoint[])[]
  readonly hatchSegments?: readonly SectionSegmentPayload[]
  readonly hatch: SectionHatch
  readonly strokeWidthMm?: number
}

/** 读取剖切零件。 */
function readSectionPart(value: unknown, index: number): SectionPartInput {
  const part = requireRecord(value, SECTION_TYPE, `第 ${String(index + 1)} 个零件`)
  const subject = `第 ${String(index + 1)} 个零件`
  if (part.holes !== undefined && !Array.isArray(part.holes)) {
    throw new PdirCompileError('invalid-input', `${SECTION_TYPE} 的${subject} holes 必须是数组`)
  }
  const holes = part.holes === undefined
    ? undefined
    : part.holes.map((hole, holeIndex) => readPolygon(hole, `${subject}的第 ${String(holeIndex + 1)} 个孔`))
  if (part.hatch_segments !== undefined && !Array.isArray(part.hatch_segments)) {
    throw new PdirCompileError('invalid-input', `${SECTION_TYPE} 的${subject} hatch_segments 必须是数组`)
  }
  const hatchSegments = part.hatch_segments === undefined
    ? undefined
    : part.hatch_segments.map((entry, segmentIndex) => {
      const segment = requireRecord(entry, SECTION_TYPE, `${subject}的第 ${String(segmentIndex + 1)} 条剖面线`)
      return {
        from: readPoint(segment.from, SECTION_TYPE, `${subject}的第 ${String(segmentIndex + 1)} 条剖面线起点`),
        to: readPoint(segment.to, SECTION_TYPE, `${subject}的第 ${String(segmentIndex + 1)} 条剖面线终点`),
      }
    })
  const anchor = optionalPoint(part.anchor, SECTION_TYPE, `${subject}的锚点`)
  const strokeWidthMm = optionalPositiveNumber(part, 'stroke_width_mm', SECTION_TYPE)
  const partGroup = optionalString(part, 'part_group', SECTION_TYPE)
  if (partGroup !== undefined && partGroup.trim() === '') {
    throw new PdirCompileError('invalid-input', `${SECTION_TYPE} 的${subject} part_group 不能为空字符串`)
  }
  return {
    ...(part.label === undefined ? {} : { label: requireString(part, 'label', SECTION_TYPE) }),
    ...(partGroup === undefined ? {} : { partGroup }),
    ...(part.outline === undefined ? {} : { outline: readPolygon(part.outline, `${subject}的轮廓`) }),
    ...(anchor === undefined ? {} : { anchor }),
    ...(holes === undefined ? {} : { holes }),
    ...(hatchSegments === undefined ? {} : { hatchSegments }),
    hatch: readHatch(part.hatch, subject),
    ...(strokeWidthMm === undefined ? {} : { strokeWidthMm }),
  }
}

/** 由扩展名推导模型媒体类型。 */
function modelMediaType(modelPath: string): SectionSourceMediaType {
  const lower = modelPath.toLowerCase()
  if (lower.endsWith('.step') || lower.endsWith('.stp')) return 'model/step'
  if (lower.endsWith('.iges') || lower.endsWith('.igs')) return 'model/iges'
  if (lower.endsWith('.brep')) return 'application/octet-stream'
  throw new PdirCompileError('invalid-input', `${SECTION_TYPE} 的 model_path 不是受支持的模型文件：${modelPath}`)
}

/** 读取剖切来源。 */
function readSectionSource(value: unknown): SectionSourcePayload {
  const source = requireRecord(value, SECTION_TYPE, 'source')
  const modelPath = requireString(source, 'model_path', SECTION_TYPE)
  if (modelPath.trim() === '') throw new PdirCompileError('invalid-input', `${SECTION_TYPE} 的 model_path 不能为空`)
  const plane = requireRecord(source.plane, SECTION_TYPE, 'source.plane')
  const reference = optionalVector(plane.reference, 3, SECTION_TYPE, 'source.plane.reference')
  const partSizeMm = optionalVector(source.part_size_mm, 3, SECTION_TYPE, 'source.part_size_mm')
  return {
    modelPath,
    mediaType: modelMediaType(modelPath),
    plane: {
      origin: readVector(plane.origin, 3, SECTION_TYPE, 'source.plane.origin'),
      normal: readVector(plane.normal, 3, SECTION_TYPE, 'source.plane.normal'),
      ...(reference === undefined ? {} : { reference }),
    },
    scale: optionalPositiveNumber(source, 'scale', SECTION_TYPE) ?? 1,
    ...(partSizeMm === undefined ? {} : { partSizeMm }),
  }
}

/** 读取剖视标注输入。 */
function readSectionAnnotations(sections: Record<string, unknown>): {
  readonly labels: SectionPayload['cross_section']['labels']
  readonly centerlines: readonly SectionSegmentPayload[]
  readonly cuttingMarks: SectionPayload['cross_section']['cuttingMarks']
  readonly breakLines: SectionPayload['cross_section']['breakLines']
} {
  const labels = optionalArray(sections, 'labels', SECTION_TYPE).map((entry, index) => {
    const label = requireRecord(entry, SECTION_TYPE, `第 ${String(index + 1)} 个引线标号`)
    const from = optionalPoint(label.from, SECTION_TYPE, `第 ${String(index + 1)} 个引线标号的起点`)
    return {
      text: requireString(label, 'text', SECTION_TYPE),
      at: readPoint(label.at, SECTION_TYPE, `第 ${String(index + 1)} 个引线标号的落点`),
      ...(from === undefined ? {} : { from }),
    }
  })
  const centerlines = optionalArray(sections, 'centerlines', SECTION_TYPE).map((entry, index) => {
    const line = requireRecord(entry, SECTION_TYPE, `第 ${String(index + 1)} 条中心线`)
    return {
      from: readPoint(line.from, SECTION_TYPE, `第 ${String(index + 1)} 条中心线起点`),
      to: readPoint(line.to, SECTION_TYPE, `第 ${String(index + 1)} 条中心线终点`),
    }
  })
  const cuttingMarks = optionalArray(sections, 'cutting_marks', SECTION_TYPE).map((entry, index) => {
    const mark = requireRecord(entry, SECTION_TYPE, `第 ${String(index + 1)} 个剖切标记`)
    return {
      id: requireString(mark, 'id', SECTION_TYPE),
      from: readPoint(mark.from, SECTION_TYPE, `第 ${String(index + 1)} 个剖切标记起点`),
      to: readPoint(mark.to, SECTION_TYPE, `第 ${String(index + 1)} 个剖切标记终点`),
      arrow: requireEnum(mark.arrow, CUTTING_MARK_ARROWS, 'arrow', SECTION_TYPE),
    }
  })
  const breakLines = optionalArray(sections, 'break_lines', SECTION_TYPE).map((entry, index) => {
    const line = requireRecord(entry, SECTION_TYPE, `第 ${String(index + 1)} 条断裂线`)
    const amplitudeMm = optionalPositiveNumber(line, 'amplitude_mm', SECTION_TYPE)
    const teeth = optionalIntegerAtLeast(line, 'teeth', SECTION_TEETH_MIN, SECTION_TYPE)
    return {
      from: readPoint(line.from, SECTION_TYPE, `第 ${String(index + 1)} 条断裂线起点`),
      to: readPoint(line.to, SECTION_TYPE, `第 ${String(index + 1)} 条断裂线终点`),
      ...(line.style === undefined
        ? {}
        : { style: requireEnum(line.style, SECTION_BREAK_STYLES, 'style', SECTION_TYPE) }),
      ...(amplitudeMm === undefined ? {} : { amplitudeMm }),
      ...(teeth === undefined ? {} : { teeth }),
    }
  })
  return { labels, centerlines, cuttingMarks, breakLines }
}

/** 为剖视标号与剖切字母建立案件级注释；标号文本命中零件标号时挂到该零件。 */
function sectionAnnotations(
  figureId: FigureId,
  viewId: ViewId,
  labels: SectionPayload['cross_section']['labels'],
  cuttingMarks: SectionPayload['cross_section']['cuttingMarks'],
  numeralToComponent: ReadonlyMap<string, ComponentId>,
): readonly Annotation[] {
  const annotations: Annotation[] = []
  labels.forEach((label, index) => {
    const id = brandString<AnnotationId>(`ann:${figureId}:label:${String(index)}`)
    const componentId = numeralToComponent.get(label.text)
    annotations.push({
      id,
      groupId: brandString<AnnotationGroupId>(id),
      kind: 'numeral',
      target: componentId === undefined
        ? { kind: 'figure', figureId }
        : { kind: 'component', viewId, componentId },
      text: label.text,
      evidence: [],
    })
  })
  cuttingMarks.forEach((mark, index) => {
    const id = brandString<AnnotationId>(`ann:${figureId}:mark:${String(index)}`)
    annotations.push({
      id,
      groupId: brandString<AnnotationGroupId>(id),
      kind: 'text',
      target: { kind: 'figure', figureId },
      text: mark.id,
      evidence: [],
    })
  })
  return annotations
}

/** 把剖视图旧输入编译为 PDIR-S。 */
function compileSection(request: FigureTypeCompileRequest): FigureTypeCompileResult {
  const record = inputRecord(request.input, SECTION_TYPE)
  const sections = requireRecord(record.sections, SECTION_TYPE, 'sections')
  const rawParts = requireArray(sections, 'parts', SECTION_TYPE)
  if (rawParts.length === 0) throw new PdirCompileError('invalid-input', '剖视图至少需要一个被剖切零件')
  const parts = rawParts.map((entry, index) => readSectionPart(entry, index))
  const numerals = readExplicitNumerals(record, SECTION_TYPE)
  const prefix = `section_part_${sanitizedId(String(request.figureId), SECTION_TYPE)}`
  const { components, ids } = buildComponents(
    parts.map((part, index) => ({ id: `${prefix}_${String(index)}`, name: part.label ?? '', kind: 'structure' })),
    numerals,
    SECTION_TYPE,
  )
  const source = sections.source === undefined ? undefined : readSectionSource(sections.source)
  const relationInputs = readSectionRelations(sections, parts, ids, request.figureId)
  const annotationInput = readSectionAnnotations(sections)
  const outline = sections.outline === undefined ? undefined : readPolygon(sections.outline, '外轮廓')
  const defaults = drawingTypeDefaults(SECTION_TYPE)
  /* v8 ignore next 3 -- `mechanical.section` 是内置图型；默认表缺失属于内部不变量漂移。 */
  if (defaults === undefined) {
    throw new PdirCompileError('invalid-input', `${SECTION_TYPE} 缺少内置体例默认值`)
  }
  const labelFontSizeMm = optionalPositiveNumber(sections, 'label_font_size_mm', SECTION_TYPE)
  const payload: SectionPayload = {
    version: 1,
    cross_section: {
      ...(outline === undefined ? {} : { outline }),
      parts: parts.map((part, index): SectionPartPayload => ({
        componentId: ids[index] as ComponentId,
        ...(part.partGroup === undefined ? {} : { partGroup: part.partGroup }),
        ...(part.outline === undefined ? {} : { outline: part.outline }),
        ...(part.anchor === undefined ? {} : { anchor: part.anchor }),
        ...(part.holes === undefined ? {} : { holes: part.holes }),
        ...(part.hatchSegments === undefined ? {} : { hatchSegments: part.hatchSegments }),
        hatch: part.hatch,
        ...(part.strokeWidthMm === undefined ? {} : { strokeWidthMm: part.strokeWidthMm }),
      })),
      ...(source === undefined ? {} : { source }),
      labels: annotationInput.labels,
      centerlines: annotationInput.centerlines,
      cuttingMarks: annotationInput.cuttingMarks,
      breakLines: annotationInput.breakLines,
      ...(labelFontSizeMm === undefined ? {} : { labelFontSizeMm }),
      strokeWidthMm: optionalPositiveNumber(sections, 'stroke_width_mm', SECTION_TYPE) ?? defaults.lineWidthsMm.outline,
      thinStrokeWidthMm: optionalPositiveNumber(sections, 'thin_stroke_width_mm', SECTION_TYPE) ?? defaults.lineWidthsMm.thin,
    },
  }
  const issues = [evidenceIssue(request.figureId)]
  const view = primaryView(request.figureId, viewName(record, TYPE_TITLES[SECTION_TYPE], SECTION_TYPE))
  const numeralToComponent = new Map(components.flatMap(component =>
    component.numeral === undefined ? [] : [[component.numeral, component.id] as const]))
  return {
    figure: buildFigure({
      figureId: request.figureId,
      figureNumber: request.figureNumber,
      typeId: SECTION_TYPE,
      view,
      componentIds: ids,
      relationIds: relationInputs.relationIds,
      payload,
      annotations: [
        ...viewAnnotations(request.figureId, record, SECTION_TYPE),
        ...sectionAnnotations(request.figureId, view.id, annotationInput.labels, annotationInput.cuttingMarks, numeralToComponent),
      ],
      issues,
    }),
    components,
    relations: relationInputs.relations,
    issues,
  }
}

/** 剖视装配关系读取结果。 */
type SectionRelations = {
  readonly relations: readonly Relation[]
  readonly relationIds: readonly RelationId[]
}

/**
 * 读取剖视装配关系并把零件标签解析为本图组件 id。
 * @param sections - 剖视图输入对象。
 * @param parts - 已归一零件列表。
 * @param ids - 与零件顺序对齐的组件 id。
 * @param figureId - 本图 id，用于生成关系 id 与错误定位。
 * @returns 案件级关系与关系 id；未给 `relations` 时两者为空数组。
 */
function readSectionRelations(
  sections: Record<string, unknown>,
  parts: readonly { readonly label?: string }[],
  ids: readonly string[],
  figureId: FigureId,
): SectionRelations {
  const raw = optionalArray(sections, 'relations', SECTION_TYPE)
  if (raw.length === 0) return { relations: [], relationIds: [] }
  const labelToId = new Map<string, string>()
  parts.forEach((part, index) => {
    const label = part.label?.trim() ?? ''
    if (label === '') return
    if (labelToId.has(label)) {
      throw new PdirCompileError('invalid-input', `${SECTION_TYPE} 的零件标签重复：${label}，无法解析装配关系端点`)
    }
    labelToId.set(label, ids[index] as string)
  })
  const inputs: RelationInput[] = raw.map((entry, index) => {
    const relation = requireRecord(entry, SECTION_TYPE, `relations 第 ${String(index + 1)} 条`)
    const kind = requireEnum(relation.kind, SECTION_RELATION_KINDS, 'relations.kind', SECTION_TYPE)
    const direction: RelationDirection = optionalEnum(
      relation.direction,
      RELATION_DIRECTIONS,
      'relations.direction',
      SECTION_TYPE,
      defaultRelationDirection(kind),
    )
    const label = optionalString(relation, 'label', SECTION_TYPE)
    const endpoint = (field: 'from' | 'to'): string => {
      const value = requireString(relation, field, SECTION_TYPE).trim()
      const id = labelToId.get(value)
      if (id === undefined) {
        throw new PdirCompileError('invalid-input', `${SECTION_TYPE} 的 relations.${field} 指向不存在的零件标签：${value}`)
      }
      return id
    }
    return {
      source: endpoint('from'),
      target: endpoint('to'),
      kind,
      direction,
      ...(label === undefined ? {} : { label }),
    }
  })
  const { relations, ids: relationIds } = buildRelations(
    figureId,
    inputs,
    new Set(ids),
    SECTION_TYPE,
  )
  return { relations, relationIds }
}

/** 把图面点转成 JSON 数组。 */
function pointJson(point: SectionPoint): number[] {
  return [point[0], point[1]]
}

/** 把只读多边形转成 JSON 数组。 */
function polygonJson(polygon: readonly SectionPoint[]): number[][] {
  return polygon.map(pointJson)
}

/** 把剖视载荷的 hatch 投影为旧工具 JSON。 */
function hatchJson(hatch: SectionHatch): JsonValue {
  if (hatch === 'none' || hatch === 'solid') return hatch
  return {
    angle_deg: hatch.angleDeg,
    spacing_mm: hatch.spacingMm,
    direction: hatch.direction,
  }
}

/** 把 PDIR-S 剖视节点投影回旧工具输入。 */
function projectSection(figure: PdirFigure, document: PdirDocument): JsonValue {
  assertPayloadMatchesSchema(SECTION_PAYLOAD_SCHEMA, figure.payload, SECTION_TYPE)
  const payload = figure.payload as SectionPayload
  if (payload.cross_section.parts.length !== figure.components.length) {
    throw new PdirCompileError('invalid-pdir', `${SECTION_TYPE} 的 payload 零件数与图组件数不符`)
  }
  const components = componentIndex(document)
  const parts = payload.cross_section.parts.map((part) => {
    const component = requireComponent(components, part.componentId, SECTION_TYPE)
    return {
      ...(component.name === '' ? {} : { label: component.name }),
      ...(part.partGroup === undefined ? {} : { part_group: part.partGroup }),
      ...(part.outline === undefined ? {} : { outline: polygonJson(part.outline) }),
      ...(part.anchor === undefined ? {} : { anchor: pointJson(part.anchor) }),
      ...(part.holes === undefined ? {} : { holes: part.holes.map(polygonJson) }),
      ...(part.hatchSegments === undefined ? {} : {
        hatch_segments: part.hatchSegments.map(segment => ({
          from: pointJson(segment.from),
          to: pointJson(segment.to),
        })),
      }),
      hatch: hatchJson(part.hatch),
      ...(part.strokeWidthMm === undefined ? {} : { stroke_width_mm: part.strokeWidthMm }),
    }
  })
  const source = payload.cross_section.source
  const relationIndexById = relationIndex(document)
  const relations = figure.relations.map((id) => {
    const relation = requireRelation(relationIndexById, id, SECTION_TYPE)
    if (!(SECTION_RELATION_KINDS as readonly string[]).includes(relation.kind)) {
      throw new PdirCompileError('invalid-pdir', `${SECTION_TYPE} 的关系类型不受支持：${relation.kind}`)
    }
    const kind = relation.kind as SectionRelationKind
    const endpointLabel = (componentId: ComponentId): string => {
      const component = requireComponent(components, componentId, SECTION_TYPE)
      if (component.name === '') {
        throw new PdirCompileError('invalid-pdir', `${SECTION_TYPE} 的关系端点缺少零件标签：${componentId}`)
      }
      return component.name
    }
    const direction = relation.direction === defaultRelationDirection(kind) ? undefined : relation.direction
    return {
      from: endpointLabel(relation.source),
      to: endpointLabel(relation.target),
      kind,
      ...(direction === undefined ? {} : { direction }),
      ...(relation.label === undefined ? {} : { label: relation.label }),
    }
  })
  return {
    figure_type: 'cross_section',
    sections: {
      ...(payload.cross_section.outline === undefined ? {} : { outline: polygonJson(payload.cross_section.outline) }),
      parts,
      ...(relations.length === 0 ? {} : { relations }),
      ...(source === undefined ? {} : {
        source: {
          model_path: source.modelPath,
          plane: {
            origin: [...source.plane.origin],
            normal: [...source.plane.normal],
            ...(source.plane.reference === undefined ? {} : { reference: [...source.plane.reference] }),
          },
          scale: source.scale,
          ...(source.partSizeMm === undefined ? {} : { part_size_mm: [...source.partSizeMm] }),
        },
      }),
      labels: payload.cross_section.labels.map(label => ({
        text: label.text,
        at: pointJson(label.at),
        ...(label.from === undefined ? {} : { from: pointJson(label.from) }),
      })),
      centerlines: payload.cross_section.centerlines.map(line => ({
        from: pointJson(line.from),
        to: pointJson(line.to),
      })),
      cutting_marks: payload.cross_section.cuttingMarks.map(mark => ({
        id: mark.id,
        from: pointJson(mark.from),
        to: pointJson(mark.to),
        arrow: mark.arrow,
      })),
      break_lines: payload.cross_section.breakLines.map(line => ({
        from: pointJson(line.from),
        to: pointJson(line.to),
        ...(line.style === undefined ? {} : { style: line.style }),
        ...(line.amplitudeMm === undefined ? {} : { amplitude_mm: line.amplitudeMm }),
        ...(line.teeth === undefined ? {} : { teeth: line.teeth }),
      })),
      ...(payload.cross_section.labelFontSizeMm === undefined
        ? {}
        : { label_font_size_mm: payload.cross_section.labelFontSizeMm }),
      stroke_width_mm: payload.cross_section.strokeWidthMm,
      thin_stroke_width_mm: payload.cross_section.thinStrokeWidthMm,
    },
  }
}

/** 归一后的结构线稿件号。 */
type StructureCalloutInput = {
  readonly numeral: string
  readonly label?: string
  readonly point3d?: readonly number[]
  readonly model?: number
}

/** 结构线稿与装配图共用的读取结果。 */
type ProjectionInput = {
  readonly modelPaths: readonly string[]
  readonly views?: readonly StructureViewName[]
  readonly scale?: number
  readonly showHidden?: boolean
  readonly lineWidthMm?: number
  readonly hiddenLineStyle?: StructureHiddenLineStyle
  readonly exploded?: boolean
  readonly autoCenterlines?: boolean
  readonly callouts: readonly StructureCalloutInput[]
  readonly details: ProjectionPayloadSemantics['details']
  readonly centerlines: ProjectionPayloadSemantics['centerlines']
}

/**
 * 读取结构线稿或装配图输入。
 * @param record - 旧工具输入 JSON 对象。
 * @param typeId - 规范图型 id，用于错误定位。
 * @param assembly - 是否按装配图规则校验（仅 model_paths，至少两个零件，件号写明零件下标）。
 * @returns 归一化后的投影输入。
 * @throws PdirCompileError 输入非法时。
 */
function readProjection(
  record: Record<string, unknown>,
  typeId: ProjectionTypeId,
  assembly: boolean,
  allowSingleModel = false,
): ProjectionInput {
  const single = optionalString(record, 'model_path', typeId)
  const many = optionalArray(record, 'model_paths', typeId)
  if (single !== undefined && record.model_paths !== undefined) {
    throw new PdirCompileError('invalid-input', `${typeId} 的 model_path 与 model_paths 只能给一个`)
  }
  if (single !== undefined && single.trim() === '') {
    throw new PdirCompileError('invalid-input', `${typeId} 的 model_path 必须是非空字符串`)
  }
  if (assembly && single !== undefined && !allowSingleModel) {
    throw new PdirCompileError('invalid-input', `${typeId} 只接受 model_paths：装配图需要多个零件模型`)
  }
  const modelPaths = single === undefined
    ? many.map((entry, index) => {
      if (typeof entry !== 'string' || entry.trim() === '') {
        throw new PdirCompileError('invalid-input', `${typeId} 的 model_paths[${String(index)}] 必须是非空字符串`)
      }
      return entry
    })
    : [single]
  if (assembly && modelPaths.length < 2 && !(allowSingleModel && modelPaths.length === 1)) {
    throw new PdirCompileError('invalid-input', `${typeId} 需要 model_paths 传至少两个零件`)
  }
  if (modelPaths.length === 0) throw new PdirCompileError('invalid-input', `${typeId} 需要 model_path 或 model_paths`)
  const rawViews = optionalArray(record, 'views', typeId)
  const views = rawViews.length === 0
    ? undefined
    : rawViews.map((entry, index) => requireEnum(entry, STRUCTURE_VIEWS, `views[${String(index)}]`, typeId))
  if (views !== undefined) {
    // 每个视图名对应一个稳定 id；重复名会编译出两个同 id 的视图，后续按 id 引用
    // 时无法区分，因此在输入阶段拒绝。
    const seen = new Set<string>()
    for (const name of views) {
      if (seen.has(name)) {
        throw new PdirCompileError('invalid-input', `${typeId} 的 views 重复：${name}`)
      }
      seen.add(name)
    }
  }
  const callouts = optionalArray(record, 'callouts', typeId).map((entry, index) => {
    const callout = requireRecord(entry, typeId, `第 ${String(index + 1)} 个件号`)
    const point3d = optionalVector(callout.point3d, 3, typeId, `第 ${String(index + 1)} 个件号的 3D 锚点`)
    const model = optionalInteger(callout, 'model', typeId)
    if (model !== undefined && model < 0) {
      throw new PdirCompileError('invalid-input', `${typeId} 的件号 model 必须是非负整数`)
    }
    if (assembly) {
      if (model === undefined) {
        throw new PdirCompileError('invalid-input', `${typeId} 的件号 model 必填：装配体每个件号都要写明所属零件下标`)
      }
      if (model >= modelPaths.length) {
        throw new PdirCompileError('invalid-input', `${typeId} 的件号 model 超出零件范围：${String(model)}`)
      }
    }
    const numeral = requireString(callout, 'numeral', typeId)
    if (numeral.trim() === '') throw new PdirCompileError('invalid-input', `${typeId} 的件号不能为空`)
    return {
      numeral,
      ...(callout.label === undefined ? {} : { label: requireString(callout, 'label', typeId) }),
      ...(point3d === undefined ? {} : { point3d }),
      ...(model === undefined ? {} : { model }),
    }
  })
  const details = optionalArray(record, 'details', typeId).map((entry, index) => {
    const detail = requireRecord(entry, typeId, `第 ${String(index + 1)} 个放大视图`)
    const scale = optionalPositiveNumber(detail, 'scale', typeId)
    const radiusMm = optionalPositiveNumber(detail, 'radius_mm', typeId)
    if (radiusMm === undefined) {
      throw new PdirCompileError('invalid-input', `${typeId} 的第 ${String(index + 1)} 个放大视图缺少 radius_mm`)
    }
    return {
      base: requireEnum(detail.base, STRUCTURE_VIEWS, 'base', typeId),
      center: readVector(detail.center, 3, typeId, `第 ${String(index + 1)} 个放大视图的圆心`),
      radiusMm,
      ...(scale === undefined ? {} : { scale }),
      ...(detail.reference === undefined ? {} : { reference: requireString(detail, 'reference', typeId) }),
    }
  })
  const centerlines = optionalArray(record, 'centerlines', typeId).map((entry, index) => {
    const line = requireRecord(entry, typeId, `第 ${String(index + 1)} 条中心线`)
    return {
      view: requireEnum(line.view, STRUCTURE_VIEWS, 'view', typeId),
      from: readPoint(line.from, typeId, `第 ${String(index + 1)} 条中心线起点`),
      to: readPoint(line.to, typeId, `第 ${String(index + 1)} 条中心线终点`),
    }
  })
  const hiddenLineStyle = record.hidden_line_style === undefined
    ? undefined
    : requireEnum(record.hidden_line_style, STRUCTURE_HIDDEN_LINE_STYLES, 'hidden_line_style', typeId)
  const scale = optionalPositiveNumber(record, 'scale', typeId)
  const showHidden = optionalBoolean(record, 'show_hidden', typeId)
  let lineWidthMm: number | undefined
  const rawLineWidth = record.line_width_mm
  if (rawLineWidth !== undefined) {
    if (typeof rawLineWidth !== 'number' || !(STRUCTURE_LINE_WIDTH_SERIES as readonly number[]).includes(rawLineWidth)) {
      throw new PdirCompileError('invalid-input', `${typeId} 的 line_width_mm 非法：${JSON.stringify(rawLineWidth)}`)
    }
    lineWidthMm = rawLineWidth
  }
  const exploded = optionalBoolean(record, 'exploded', typeId)
  if (assembly && exploded === true && details.length > 0) {
    throw new PdirCompileError('invalid-input', `${typeId} 的 exploded 与 details 不能同时使用`)
  }
  const autoCenterlines = optionalBoolean(record, 'auto_centerlines', typeId)
  return {
    modelPaths,
    ...(views === undefined ? {} : { views }),
    ...(scale === undefined ? {} : { scale }),
    ...(showHidden === undefined ? {} : { showHidden }),
    ...(lineWidthMm === undefined ? {} : { lineWidthMm }),
    ...(hiddenLineStyle === undefined ? {} : { hiddenLineStyle }),
    ...(exploded === undefined ? {} : { exploded }),
    ...(autoCenterlines === undefined ? {} : { autoCenterlines }),
    callouts,
    details,
    centerlines,
  }
}

/**
 * 把结构线稿或装配图旧输入编译为 PDIR-S。
 * @param request - 图身份与旧输入。
 * @param typeId - 规范图型 id。
 * @param assembly - 是否按装配图规则读取与承载载荷。
 * @returns 单图编译结果。
 */
function compileProjection(
  request: FigureTypeCompileRequest,
  typeId: ProjectionTypeId,
  assembly: boolean,
): FigureTypeCompileResult {
  const record = inputRecord(request.input, typeId)
  const structure = readProjection(record, typeId, assembly, request.cadStateBound === true)
  const effectiveViews = structure.views ?? DEFAULT_STRUCTURE_VIEWS
  if (structure.exploded === true && structure.details.length > 0) {
    throw new PdirCompileError('invalid-input', `${typeId} 的 exploded 与 details 不能同时使用`)
  }
  if (structure.exploded === true && structure.modelPaths.length < 2) {
    throw new PdirCompileError('invalid-input', `${typeId} 的 exploded 需要至少两个零件模型`)
  }
  const prefix = `${assembly ? 'assembly' : 'structure'}_part_${sanitizedId(String(request.figureId), typeId)}`
  const numerals = new Map<string, string>()
  const registered = request.componentRegistry
  let byNumeral: ReadonlyMap<string, CadComponentRegistry['components'][number]> | undefined
  if (registered !== undefined) {
    const assignments = request.numeralAssignments ?? []
    const componentById = new Map(registered.components.map(component => [component.componentId, component]))
    const assignedNumerals = new Map<string, string>()
    const map = new Map<string, CadComponentRegistry['components'][number]>()
    for (const assignment of assignments) {
      const component = componentById.get(assignment.componentId)
      if (component === undefined) {
        throw new PdirCompileError('invalid-input', `${typeId} 的标号分配引用了登记中不存在的部件：${assignment.componentId}`)
      }
      if (component.status !== 'active') {
        throw new PdirCompileError('invalid-input', `${typeId} 的停用部件不能进入附图：${assignment.componentId}`)
      }
      const existingOwner = map.get(assignment.numeral)
      if (existingOwner !== undefined && existingOwner.componentId !== component.componentId) {
        throw new PdirCompileError(
          'invalid-input',
          `${typeId} 的标号 ${assignment.numeral} 同时分配给 ${existingOwner.componentId} 与 ${component.componentId}`,
        )
      }
      const existingNumeral = assignedNumerals.get(component.componentId)
      if (existingNumeral !== undefined && existingNumeral !== assignment.numeral) {
        throw new PdirCompileError(
          'invalid-input',
          `${typeId} 的部件 ${component.componentId} 同时分配了两个标号：${existingNumeral} 与 ${assignment.numeral}`,
        )
      }
      map.set(assignment.numeral, component)
      assignedNumerals.set(component.componentId, assignment.numeral)
    }
    byNumeral = map
  }
  const seenRegistered = new Set<string>()
  const calloutInputs = structure.callouts.map((callout, index) => {
    if (byNumeral !== undefined) {
      const component = byNumeral.get(callout.numeral)
      if (component === undefined) {
        throw new PdirCompileError('invalid-input', `${typeId} 的件号 ${callout.numeral} 未分配到指定登记版本中的稳定部件`)
      }
      if (seenRegistered.has(component.componentId)) {
        throw new PdirCompileError('invalid-input', `${typeId} 的稳定部件 ${component.componentId} 被多个件号重复引用`)
      }
      seenRegistered.add(component.componentId)
      numerals.set(component.componentId, callout.numeral)
      return { id: component.componentId, name: component.name, kind: 'structure' as const }
    }
    const id = `${prefix}_${String(index)}`
    numerals.set(id, callout.numeral)
    return { id, name: callout.label ?? '', kind: 'structure' as const }
  })
  const { components, ids } = buildComponents(calloutInputs, numerals, typeId)
  const views: DrawingView[] = []
  const viewIds = new Map<string, ViewId>()
  // 投影图型的 PDIR-S 必须登记实际投影的视图：缺省视图同样逐视图登记，求解器
  // 才能把 manifest 的每个视图与件号锚点落到对应 PDIR 视图；载荷仍保留原始
  // `views` 缺省，投影回旧输入时不擅自改写输入。
  for (const [index, name] of effectiveViews.entries()) {
    const id = brandString<ViewId>(`view:${request.figureId}:${name}`)
    viewIds.set(name, id)
    views.push({
      id,
      kind: index === 0 ? 'primary' : 'auxiliary',
      name,
      evidence: [],
      projection: 'first-angle',
    })
  }
  for (const detail of structure.details) {
    if (!effectiveViews.includes(detail.base)) {
      throw new PdirCompileError(
        'invalid-input',
        `${typeId} 的放大视图 base=${detail.base} 不在本次渲染的视图里（${effectiveViews.join('、')}）`,
      )
    }
  }
  for (const line of structure.centerlines) {
    if (!effectiveViews.includes(line.view)) {
      throw new PdirCompileError(
        'invalid-input',
        `${typeId} 的中心线 view=${line.view} 不在本次渲染的视图里（${effectiveViews.join('、')}）`,
      )
    }
  }
  structure.details.forEach((detail, index) => {
    const id = brandString<ViewId>(`view:${request.figureId}:detail:${String(index)}`)
    const baseView = viewIds.get(detail.base)
    views.push({
      id,
      kind: 'detail',
      name: detail.reference ?? `detail-${String(index + 1)}`,
      evidence: [],
      projection: 'first-angle',
      baseView: baseView as ViewId,
      ...(detail.scale === undefined ? {} : { scale: detail.scale }),
    })
  })
  const semantics: ProjectionPayloadSemantics = {
    modelPaths: structure.modelPaths,
    ...(structure.views === undefined ? {} : { views: structure.views }),
    ...(structure.scale === undefined ? {} : { scale: structure.scale }),
    ...(structure.showHidden === undefined ? {} : { showHidden: structure.showHidden }),
    ...(structure.lineWidthMm === undefined ? {} : { lineWidthMm: structure.lineWidthMm }),
    ...(structure.hiddenLineStyle === undefined ? {} : { hiddenLineStyle: structure.hiddenLineStyle }),
    ...(structure.exploded === undefined ? {} : { exploded: structure.exploded }),
    ...(structure.autoCenterlines === undefined ? {} : { autoCenterlines: structure.autoCenterlines }),
    callouts: structure.callouts.map((callout, index): StructureCalloutPayload => ({
      componentId: ids[index] as ComponentId,
      ...(callout.point3d === undefined ? {} : { point3d: callout.point3d }),
      ...(callout.model === undefined ? {} : { model: callout.model }),
    })),
    details: structure.details.map(detail => ({
      base: detail.base,
      center: detail.center,
      radiusMm: detail.radiusMm,
      ...(detail.scale === undefined ? {} : { scale: detail.scale }),
      ...(detail.reference === undefined ? {} : { reference: detail.reference }),
    })),
    centerlines: structure.centerlines,
  }
  const payload: StructurePayload | AssemblyPayload = assembly
    ? { version: 1, assembly: semantics }
    : { version: 1, structure: semantics }
  const issues = [evidenceIssue(request.figureId)]
  return {
    figure: buildFigure({
      figureId: request.figureId,
      figureNumber: request.figureNumber,
      typeId,
      view: views[0] as DrawingView,
      views,
      componentIds: ids,
      relationIds: [],
      payload,
      issues,
    }),
    components,
    relations: [],
    issues,
  }
}

/**
 * 把 PDIR-S 结构线稿或装配图节点投影回旧工具输入。
 * @param figure - PDIR-S 图节点。
 * @param document - 案件级文档。
 * @param typeId - 规范图型 id。
 * @param assembly - 是否读取装配图载荷。
 * @returns 旧工具输入。
 * @throws PdirCompileError 载荷或组件引用不一致时。
 */
function projectProjection(
  figure: PdirFigure,
  document: PdirDocument,
  typeId: ProjectionTypeId,
  assembly: boolean,
): JsonValue {
  assertPayloadMatchesSchema(assembly ? ASSEMBLY_PAYLOAD_SCHEMA : STRUCTURE_PAYLOAD_SCHEMA, figure.payload, typeId)
  const projection = assembly
    ? (figure.payload as AssemblyPayload).assembly
    : (figure.payload as StructurePayload).structure
  if (projection.callouts.length !== figure.components.length) {
    throw new PdirCompileError('invalid-pdir', `${typeId} 的 payload 件号数与图组件数不符`)
  }
  const components = componentIndex(document)
  const callouts = projection.callouts.map((callout) => {
    const component = requireComponent(components, callout.componentId, typeId)
    if (component.numeral === undefined) {
      throw new PdirCompileError('invalid-pdir', `${typeId} 的件号缺少组件标号：${component.id}`)
    }
    return {
      numeral: component.numeral,
      ...(component.name === '' ? {} : { label: component.name }),
      ...(callout.point3d === undefined ? {} : { point3d: [...callout.point3d] }),
      ...(callout.model === undefined ? {} : { model: callout.model }),
    }
  })
  const onlyModel = projection.modelPaths[0]
  /* v8 ignore next 3 -- schema 要求 modelPaths 至少一项；保留防御分支防止 schema 漂移。 */
  if (onlyModel === undefined) {
    throw new PdirCompileError('invalid-pdir', `${typeId} 的 payload 没有模型路径`)
  }
  return {
    ...(projection.modelPaths.length === 1
      ? { model_path: onlyModel }
      : { model_paths: [...projection.modelPaths] }),
    ...(projection.views === undefined ? {} : { views: [...projection.views] }),
    ...(projection.scale === undefined ? {} : { scale: projection.scale }),
    ...(projection.showHidden === undefined ? {} : { show_hidden: projection.showHidden }),
    ...(projection.lineWidthMm === undefined ? {} : { line_width_mm: projection.lineWidthMm }),
    ...(projection.hiddenLineStyle === undefined ? {} : { hidden_line_style: projection.hiddenLineStyle }),
    ...(projection.exploded === undefined ? {} : { exploded: projection.exploded }),
    ...(projection.autoCenterlines === undefined ? {} : { auto_centerlines: projection.autoCenterlines }),
    callouts,
    details: projection.details.map(detail => ({
      base: detail.base,
      center: [...detail.center],
      radius_mm: detail.radiusMm,
      ...(detail.scale === undefined ? {} : { scale: detail.scale }),
      ...(detail.reference === undefined ? {} : { reference: detail.reference }),
    })),
    centerlines: projection.centerlines.map(line => ({
      view: line.view,
      from: pointJson(line.from),
      to: pointJson(line.to),
    })),
  }
}

/**
 * 创建结构/装配共用的图型插件。
 * @param typeId - 规范图型 id。
 * @param assembly - 是否按装配图规则编译与承载载荷。
 * @param payloadSchema - 该图型的版本化 payload schema。
 * @returns 图型插件。
 */
function createProjectionPlugin<T extends ProjectionTypeId>(
  typeId: T,
  assembly: boolean,
  payloadSchema: FigureTypePlugin<T>['payloadSchema'],
): FigureTypePlugin<T> {
  return {
    typeId,
    version: 1,
    payloadSchema,
    compile: request => compileProjection(request, typeId, assembly),
    projectLegacy: (figure, document) => projectProjection(figure, document, typeId, assembly),
  }
}

/** 电路图插件。 */
export const ELECTRICAL_CIRCUIT_PLUGIN: FigureTypePlugin<typeof CIRCUIT_TYPE> = {
  typeId: CIRCUIT_TYPE,
  version: 1,
  payloadSchema: CIRCUIT_PAYLOAD_SCHEMA,
  compile: compileCircuit,
  projectLegacy: projectCircuit,
}

/** 曲线图插件。 */
export const MECHANICAL_PLOT_PLUGIN: FigureTypePlugin<typeof PLOT_TYPE> = {
  typeId: PLOT_TYPE,
  version: 1,
  payloadSchema: PLOT_PAYLOAD_SCHEMA,
  compile: compilePlot,
  projectLegacy: projectPlot,
}

/** 剖视图插件。 */
export const MECHANICAL_SECTION_PLUGIN: FigureTypePlugin<typeof SECTION_TYPE> = {
  typeId: SECTION_TYPE,
  version: 2,
  payloadSchema: SECTION_PAYLOAD_SCHEMA,
  compile: compileSection,
  projectLegacy: projectSection,
}

/** 结构线稿插件。 */
export const MECHANICAL_STRUCTURE_PLUGIN: FigureTypePlugin<typeof STRUCTURE_TYPE> = createProjectionPlugin(
  STRUCTURE_TYPE,
  false,
  STRUCTURE_PAYLOAD_SCHEMA,
)

/** 装配图插件。 */
export const MECHANICAL_ASSEMBLY_PLUGIN: FigureTypePlugin<typeof ASSEMBLY_TYPE> = createProjectionPlugin(
  ASSEMBLY_TYPE,
  true,
  ASSEMBLY_PAYLOAD_SCHEMA,
)

/** M1-2 登记的全部图型插件。 */
export const ELECTRICAL_MECHANICAL_PLUGINS = [
  ELECTRICAL_CIRCUIT_PLUGIN,
  MECHANICAL_PLOT_PLUGIN,
  MECHANICAL_SECTION_PLUGIN,
  MECHANICAL_ASSEMBLY_PLUGIN,
  MECHANICAL_STRUCTURE_PLUGIN,
] as const
