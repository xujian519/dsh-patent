import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {
  AnchorId,
  Annotation,
  AnnotationGroupId,
  AnnotationId,
  AnnotationPatch,
  CaseId,
  ComponentId,
  FigureId,
  PdirFigure,
  PdirGeometry,
  PdirSemantic,
  RelationId,
  Shape,
  ViewId,
} from '@deepseek-ai/dsh-patent-core'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { SemanticApprovalError } from '../src/figure/semantics/approval.ts'
import { caseSemanticDigest } from '../src/figure/pdir/expectation.ts'
import { compilePdir } from '../src/figure/pdir/compile.ts'
import { applyAnnotationPatch } from '../src/figure/annotation/bridge.ts'
import { solveAnnotationPatch } from '../src/figure/solver/annotation.ts'
import type { SectionPayload } from '../src/figure/pdir/payload-electrical-mechanical.ts'
import { FigureSolverError } from '../src/figure/solver/contracts.ts'
import { primaryViewId, toFigureLayout } from '../src/figure/solver/providers/common.ts'
import type { LayoutRefs } from '../src/figure/solver/providers/common.ts'
import { renderVectorLayout } from '../src/figure/vector-layout.ts'
import type { VectorLayout, VectorPrimitive } from '../src/figure/vector-layout.ts'
import { viewNameHeader } from '../src/figure/vector-view-name.ts'
import { fmt } from '../src/figure/vector-figure.ts'
import { buildCircuitDiagram } from '../src/figure/circuit-diagram.ts'
import type { CircuitDiagramInput } from '../src/figure/circuit-diagram.ts'
import { buildPlotDiagram } from '../src/figure/plot-diagram.ts'
import type { PlotDiagramInput } from '../src/figure/plot-diagram.ts'
import { buildSectionDiagram } from '../src/figure/section-diagram.ts'
import type { SectionDiagramInput } from '../src/figure/section-diagram.ts'
import { buildSequenceDiagram } from '../src/figure/sequence-diagram.ts'
import type { SequenceDiagramInput } from '../src/figure/sequence-diagram.ts'
import { buildAppearanceViewSheet } from '../src/figure/appearance-view-sheet.ts'
import type { AppearanceSheetInput } from '../src/figure/appearance-view-sheet.ts'
import { solveFigure } from '../src/figure/solver/solve.ts'
import { anchorId } from '../src/figure/solver/anchors.ts'
import { renderPdirGeometry } from '../src/figure/annotation/render.ts'
import { resolveDrawingStyle } from '../src/figure/style.ts'
import { loadManifest } from './figure-baseline-harness.ts'

/** P0-6 登记的直绘图型等价容差（毫米）。 */
const VECTOR_TOLERANCE_MM = loadManifest().tolerances.equivalent.vectorMm
import {
  APPEARANCE_LAYOUT_PROVIDER,
  CIRCUIT_LAYOUT_PROVIDER,
  layoutProviderFor,
  PLOT_LAYOUT_PROVIDER,
  SECTION_LAYOUT_PROVIDER,
  SEQUENCE_LAYOUT_PROVIDER,
  VECTOR_LAYOUT_PROVIDERS,
} from '../src/figure/solver/providers/index.ts'

/** M3-2：五类直绘图型由 Solver 产出 PDIR-G，与旧 SVG 通路的图元一一对应。 */

const CASE_ID = brandString<CaseId>('case-solver-providers')
const FIGURE_ID = brandString<FigureId>('figure:1')
const PRIMARY_VIEW = brandString<ViewId>('view:figure:1')

/** 电路图旧输入：两端口元件跨两行与灯泡相连，含纵向符号。 */
function circuitDiagram(): CircuitDiagramInput {
  return {
    components: [
      { id: 'r1', kind: 'resistor', label: 'R1', col: 0, row: 0 },
      { id: 'b1', kind: 'battery', label: 'B1', col: 0, row: 2 },
      { id: 'l1', kind: 'lamp', label: 'L1', col: 2, row: 1 },
    ],
    connections: [
      { from: 'r1', to: 'b1' },
      { from: 'r1', to: 'l1', label: 'I1' },
    ],
  }
}

/** 电路图工具 JSON。 */
function circuitJson(): JsonValue {
  const diagram = circuitDiagram()
  return {
    figure_type: 'circuit',
    circuit: {
      components: diagram.components.map(component => ({
        id: component.id,
        kind: component.kind,
        col: component.col,
        row: component.row,
        ...(component.label === undefined ? {} : { label: component.label }),
      })),
      connections: diagram.connections.map(connection => ({
        from: connection.from,
        to: connection.to,
        ...(connection.label === undefined ? {} : { label: connection.label }),
      })),
    },
  }
}

/** 纵向电感旧输入：三行单列，电感符号必须旋转。 */
function inductorDiagram(): CircuitDiagramInput {
  return {
    components: [
      { id: 'r1', kind: 'resistor', col: 0, row: 0 },
      { id: 'l1', kind: 'inductor', col: 0, row: 1 },
      { id: 'r2', kind: 'resistor', col: 0, row: 2 },
    ],
    connections: [
      { from: 'r1', to: 'l1' },
      { from: 'l1', to: 'r2' },
    ],
  }
}

/** 纵向电感工具 JSON。 */
function inductorJson(): JsonValue {
  const diagram = inductorDiagram()
  return {
    figure_type: 'circuit',
    circuit: {
      components: diagram.components.map(component => ({
        id: component.id,
        kind: component.kind,
        col: component.col,
        row: component.row,
      })),
      connections: diagram.connections.map(connection => ({ from: connection.from, to: connection.to })),
    },
  }
}

/** 曲线图旧输入。 */
function plotDiagram(): PlotDiagramInput {
  return {
    series: [
      { name: '升温', points: [[0, 20], [10, 40], [20, 60]] },
      { points: [[0, 10], [20, 30]] },
    ],
    xLabel: '时间',
    yLabel: '温度',
    xUnit: 'min',
    yUnit: '℃',
    showGrid: true,
  }
}

/** 曲线图工具 JSON。 */
function plotJson(): JsonValue {
  const diagram = plotDiagram()
  return {
    figure_type: 'plot',
    plot: {
      series: diagram.series.map(series => ({
        ...(series.name === undefined ? {} : { name: series.name }),
        points: series.points.map(point => [point[0], point[1]]),
        marker: series.marker ?? 'circle',
      })),
      x_label: diagram.xLabel,
      y_label: diagram.yLabel,
      ...(diagram.xUnit === undefined ? {} : { x_unit: diagram.xUnit }),
      ...(diagram.yUnit === undefined ? {} : { y_unit: diagram.yUnit }),
      show_grid: true,
    },
  }
}

/** 剖视图旧输入：两块材料、一个图级标号、中心线与剖切符号。 */
function sectionDiagram(): SectionDiagramInput {
  const outline = (left: number, right: number): readonly (readonly [number, number])[] => [
    [left, 0],
    [right, 0],
    [right, 10],
    [left, 10],
  ]
  return {
    parts: [
      { label: '1', outline: outline(0, 20), hatch: { angleDeg: 45, spacingMm: 3, direction: 'forward' } },
      { label: '2', outline: outline(20, 30), hatch: { angleDeg: 30, spacingMm: 3, direction: 'backward' } },
    ],
    labels: [{ text: '3', at: [5, -6], from: [5, 0] }],
    centerlines: [{ from: [-2, 5], to: [32, 5] }],
    cuttingMarks: [{ id: 'A', from: [0, -12], to: [0, -8], arrow: 'right' }],
  }
}

/** 剖视图工具 JSON。 */
function sectionJson(
  diagram: SectionDiagramInput = sectionDiagram(),
  numerals?: Readonly<Record<string, string>>,
): JsonValue {
  return {
    figure_type: 'cross_section',
    ...(numerals === undefined ? {} : { numerals }),
    sections: {
      parts: diagram.parts.map((part) => {
        let hatch: JsonValue
        if (part.hatch === undefined || part.hatch === 'none') {
          hatch = 'none'
        } else if (part.hatch === 'solid') {
          hatch = 'solid'
        } else {
          hatch = {
            angle_deg: part.hatch.angleDeg ?? 45,
            spacing_mm: part.hatch.spacingMm ?? 3,
            direction: part.hatch.direction ?? 'forward',
          }
        }
        return {
          ...(part.label === undefined ? {} : { label: part.label }),
          outline: part.outline.map(point => [point[0], point[1]]),
          hatch,
        }
      }),
      labels: (diagram.labels ?? []).map(label => ({
        text: label.text,
        at: [label.at[0], label.at[1]],
        ...(label.from === undefined ? {} : { from: [label.from[0], label.from[1]] }),
      })),
      centerlines: (diagram.centerlines ?? []).map(line => ({
        from: [line.from[0], line.from[1]],
        to: [line.to[0], line.to[1]],
      })),
      cutting_marks: (diagram.cuttingMarks ?? []).map(mark => ({
        id: mark.id,
        from: [mark.from[0], mark.from[1]],
        to: [mark.to[0], mark.to[1]],
        arrow: mark.arrow,
      })),
    },
  }
}

/** 时序图旧输入。 */
function sequenceDiagram(): SequenceDiagramInput {
  return {
    participants: [
      { id: 'a', label: '模块A' },
      { id: 'b', label: '模块B' },
    ],
    messages: [
      { from: 'a', to: 'b', label: '请求', kind: 'sync' },
      { from: 'b', to: 'a', label: '返回', kind: 'return' },
    ],
  }
}

/** 时序图工具 JSON。 */
function sequenceJson(): JsonValue {
  const diagram = sequenceDiagram()
  return {
    figure_type: 'sequence_diagram',
    sequence: {
      participants: diagram.participants.map(participant => ({ ...participant })),
      messages: diagram.messages.map(message => ({
        from: message.from,
        to: message.to,
        label: message.label,
        kind: message.kind ?? 'sync',
        activate: message.activate ?? false,
      })),
    },
  }
}

/** 外观视图旧输入。 */
function appearanceSheet(): AppearanceSheetInput {
  return {
    views: [
      { name: '主视图', body: '<rect x="0" y="0" width="10" height="10"/>', widthMm: 10, heightMm: 10 },
      { name: '后视图', body: '<rect x="0" y="0" width="8" height="6"/>', widthMm: 8, heightMm: 6 },
    ],
  }
}

/** 外观视图工具 JSON。 */
function appearanceJson(): JsonValue {
  const sheet = appearanceSheet()
  return {
    figure_type: 'appearance_view',
    appearance_views: {
      views: sheet.views.map(view => ({
        name: view.name,
        body: view.body,
        width_mm: view.widthMm,
        height_mm: view.heightMm,
      })),
    },
  }
}

/** 编译单图，不写语义确认。 */
function compiledFigure(typeId: string, input: JsonValue): PdirSemantic {
  return compilePdir({
    caseId: CASE_ID,
    applicationType: 'invention',
    figures: [{ figureId: FIGURE_ID, figureNumber: 1, typeId, input }],
  })
}

/** 写入与当前 PDIR 绑定的语义确认。 */
function approve(pdir: PdirSemantic): PdirSemantic {
  return {
    ...pdir,
    document: {
      ...pdir.document,
      semanticConfirmation: {
        status: 'approved',
        semanticDigest: caseSemanticDigest(pdir),
        approvalReceiptRef: `figure_review@${'a'.repeat(64)}`,
      },
    },
  }
}

/** 把单图输入编译为已审批的 PDIR-S。 */
function approvedPdir(typeId: string, input: JsonValue): PdirSemantic {
  return approve(compiledFigure(typeId, input))
}

/** 旧 SVG 片段中各标签的数量。 */
function tagCounts(body: string): Record<'line' | 'rect' | 'circle' | 'polygon' | 'polyline' | 'path' | 'text', number> {
  const count = (name: string): number => (body.match(new RegExp(`<${name}\\b`, 'g')) ?? []).length
  return {
    line: count('line'),
    rect: count('rect'),
    circle: count('circle'),
    polygon: count('polygon'),
    polyline: count('polyline'),
    path: count('path'),
    text: count('text'),
  }
}

/**
 * 旧 SVG 与 Solver 图元逐一对应：线段、圆、路径与文字计数相同，矩形/多边形/
 * 折线统一落为折线。渲染组内的子图元仍计入标签数。
 */
function expectSamePrimitives(label: string, legazyBody: string, elements: readonly { shape: Shape }[]): void {
  const tags = tagCounts(legazyBody)
  const shapes = elements.map(element => element.shape.kind)
  const count = (kind: Shape['kind']): number => shapes.filter(shape => shape === kind).length
  expect(tags.line, `${label} 线段`).toBe(count('line'))
  expect(tags.circle, `${label} 圆`).toBe(count('circle'))
  expect(tags.path, `${label} 路径`).toBe(count('path'))
  expect(tags.text, `${label} 文字`).toBe(count('text'))
  expect(tags.rect + tags.polygon + tags.polyline, `${label} 折线`).toBe(count('polyline'))
}

describe('M3-2 直绘图型 Solver 提供方', () => {
  it('电路图：PDIR-G 与旧 SVG 图元一一对应，符号归部件、走线归关系', () => {
    const pdir = approvedPdir('electrical.circuit', circuitJson())
    const legacy = buildCircuitDiagram(circuitDiagram())
    const { geometry } = solveFigure(pdir, FIGURE_ID, CIRCUIT_LAYOUT_PROVIDER)
    expect(Math.abs(geometry.widthMm - legacy.widthMm)).toBeLessThanOrEqual(VECTOR_TOLERANCE_MM)
    expect(Math.abs(geometry.heightMm - legacy.heightMm)).toBeLessThanOrEqual(VECTOR_TOLERANCE_MM)
    expectSamePrimitives('circuit', legacy.body, geometry.elements)
    const figure = pdir.figures[0]
    expect(figure).toBeDefined()
    const componentElements = geometry.elements.filter(element => element.owner.kind === 'component')
    expect(componentElements.length).toBeGreaterThan(0)
    for (const element of componentElements) {
      expect(element.viewId).toBe(PRIMARY_VIEW)
      expect(figure?.components).toContain(element.owner.kind === 'component' ? element.owner.id : undefined)
    }
    const relationElements = geometry.elements.filter(element => element.owner.kind === 'relation')
    expect(relationElements.length).toBeGreaterThan(0)
    for (const element of relationElements) expect(element.viewId).toBe(PRIMARY_VIEW)
    expect(geometry.anchors).toHaveLength(circuitDiagram().components.length)
    expect(geometry.anchors.every(anchor => anchor.visibility === 'visible' && anchor.source === 'auto')).toBe(true)
    expect(geometry.anchors.map(anchor => [String(anchor.componentId), anchor.point])).toEqual([
      ['r1', { xMm: 15, yMm: 13 }],
      ['b1', { xMm: 15, yMm: 41 }],
      ['l1', { xMm: 51, yMm: 27 }],
    ])
  })

  it('电路图：纵向电感把旋转组路径展开为旋转后的绝对圆弧', () => {
    const pdir = approvedPdir('electrical.circuit', inductorJson())
    const { geometry } = solveFigure(pdir, FIGURE_ID, CIRCUIT_LAYOUT_PROVIDER)
    const paths = geometry.elements.flatMap(element => (element.shape.kind === 'path' ? [element.shape.d] : []))
    expect(paths).toHaveLength(1)
    expect(paths[0]).toMatch(/^M -?[\d.]+ -?[\d.]+ a /)
    expect(paths[0]).toContain(' 0 2.25')
    expect(paths[0]).not.toContain('2.25 0 a')
  })

  it('曲线图：轴线、刻度、数据与图例登记为图级图元', () => {
    const pdir = approvedPdir('mechanical.plot', plotJson())
    const legacy = buildPlotDiagram(plotDiagram())
    const { geometry } = solveFigure(pdir, FIGURE_ID, PLOT_LAYOUT_PROVIDER)
    expect(Math.abs(geometry.widthMm - legacy.widthMm)).toBeLessThanOrEqual(VECTOR_TOLERANCE_MM)
    expect(Math.abs(geometry.heightMm - legacy.heightMm)).toBeLessThanOrEqual(VECTOR_TOLERANCE_MM)
    expectSamePrimitives('plot', legacy.body, geometry.elements)
    expect(geometry.elements.every(element => element.owner.kind === 'figure')).toBe(true)
    expect(geometry.elements.every(element => element.viewId === undefined)).toBe(true)
    expect(geometry.elements.some(element => element.role === 'axis')).toBe(true)
    expect(geometry.elements.some(element => element.role === 'data')).toBe(true)
    expect(geometry.anchors).toHaveLength(0)
  })

  it('剖视图：轮廓与剖面线归零件，图级标号归标注且不带视图', () => {
    const pdir = approvedPdir('mechanical.section', sectionJson())
    const legacy = buildSectionDiagram(sectionDiagram())
    const { geometry } = solveFigure(pdir, FIGURE_ID, SECTION_LAYOUT_PROVIDER)
    expect(Math.abs(geometry.widthMm - legacy.widthMm)).toBeLessThanOrEqual(VECTOR_TOLERANCE_MM)
    expect(Math.abs(geometry.heightMm - legacy.heightMm)).toBeLessThanOrEqual(VECTOR_TOLERANCE_MM)
    expectSamePrimitives('section', legacy.body, geometry.elements)
    const componentElements = geometry.elements.filter(element => element.owner.kind === 'component')
    expect(componentElements.some(element => element.role === 'outline')).toBe(true)
    expect(componentElements.some(element => element.role === 'hatch')).toBe(true)
    const annotationElements = geometry.elements.filter(element => element.owner.kind === 'annotation')
    expect(annotationElements.some(element => element.role === 'numeral')).toBe(true)
    expect(annotationElements.every(element => element.viewId === undefined)).toBe(true)
    expect(geometry.anchors).toHaveLength(sectionDiagram().parts.length)
    expect(geometry.anchors.map(anchor => String(anchor.componentId))).toEqual([
      'section_part_figure_1_0',
      'section_part_figure_1_1',
    ])
    const anchorPoints = geometry.anchors.map(anchor => anchor.point)
    expect(anchorPoints[0]?.xMm).toBeCloseTo(16, 6)
    expect(anchorPoints[0]?.yMm).toBeCloseTo(25.425, 6)
    expect(anchorPoints[1]?.xMm).toBeCloseTo(31, 6)
    expect(anchorPoints[1]?.yMm).toBeCloseTo(25.425, 6)
  })

  it('剖视标注重解按画布文字原点保持落点', () => {
    const compiled = compiledFigure('mechanical.section', sectionJson())
    const figure = compiled.figures[0]
    if (figure === undefined) throw new Error('缺少剖视图')
    const numeral = figure.annotations.find(annotation => annotation.kind === 'numeral')
    if (numeral === undefined) throw new Error('缺少标号标注')
    // 基准：标号直接画在视觉中心 [20, -6] 的图。
    const moved = { ...sectionDiagram(), labels: [{ text: '3', at: [20, -6] as const, from: [5, 0] as const }] }
    const reference = solveFigure(approvedPdir('mechanical.section', sectionJson(moved)), FIGURE_ID, SECTION_LAYOUT_PROVIDER).geometry
    const referenceText = reference.elements.find(element =>
      element.owner.kind === 'annotation' && element.shape.kind === 'text' && element.shape.text === '3')
    if (referenceText === undefined || referenceText.shape.kind !== 'text') throw new Error('缺少基准标号文字')
    const referenceOrigin = referenceText.shape.origin
    const hinted = approve({
      ...compiled,
      figures: [{
        ...figure,
        annotations: figure.annotations.map(annotation => annotation.id === numeral.id
          // 落点使用画布毫米坐标，与 PDIR-G 的文字图元原点同义。
          ? { ...annotation, anchorHintMm: referenceOrigin }
          : annotation),
      }],
    })
    const { geometry } = solveFigure(hinted, FIGURE_ID, SECTION_LAYOUT_PROVIDER)
    const text = geometry.elements.find(element =>
      element.owner.kind === 'annotation' && element.shape.kind === 'text' && element.shape.text === '3')
    if (text?.shape.kind !== 'text') throw new Error('缺少标号文字')
    expect(text.shape.origin.xMm).toBeCloseTo(referenceText.shape.origin.xMm, 6)
    expect(text.shape.origin.yMm).toBeCloseTo(referenceText.shape.origin.yMm, 6)
  })

  it('numeral 标注重排后，标号仍按文本匹配落点并保留标注归属', () => {
    const labels = [
      { text: '3', at: [5, -6] as const, from: [5, 0] as const },
      { text: '4', at: [25, -6] as const, from: [25, 0] as const },
    ]
    const compiled = compiledFigure('mechanical.section', sectionJson({ ...sectionDiagram(), labels }))
    const figure = compiled.figures[0]
    if (figure === undefined) throw new Error('缺少剖视图')
    const reference = solveFigure(
      approvedPdir('mechanical.section', sectionJson({ ...sectionDiagram(), labels })),
      FIGURE_ID,
      SECTION_LAYOUT_PROVIDER,
    ).geometry
    const textOf = (target: PdirGeometry, value: string) => target.elements.find(element =>
      element.owner.kind === 'annotation' && element.shape.kind === 'text' && element.shape.text === value)
    const referenceMoved = textOf(reference, '4')
    if (referenceMoved === undefined || referenceMoved.shape.kind !== 'text') throw new Error('缺少基准标号文字')
    const referenceMovedOrigin = referenceMoved.shape.origin
    const reordered = figure.annotations.filter(annotation => annotation.kind !== 'numeral')
    const numerals = figure.annotations.filter(annotation => annotation.kind === 'numeral')
    const hinted = approve({
      ...compiled,
      figures: [{
        ...figure,
        // 倒序排列 numeral 标注：按下标或 kind 配对会把标号与标注对错。
        annotations: [
          ...reordered,
          ...[...numerals].reverse().map(annotation => annotation.text === '4'
            ? { ...annotation, anchorHintMm: referenceMovedOrigin }
            : annotation),
        ],
      }],
    })
    const { geometry } = solveFigure(hinted, FIGURE_ID, SECTION_LAYOUT_PROVIDER)
    const moved = textOf(geometry, '4')
    const kept = textOf(geometry, '3')
    const referenceKept = textOf(reference, '3')
    if (moved?.shape.kind !== 'text' || kept?.shape.kind !== 'text'
      || referenceKept?.shape.kind !== 'text') {
      throw new Error('缺少标号文字')
    }
    expect(moved.shape.origin).toEqual(referenceMoved.shape.origin)
    expect(kept.shape.origin).toEqual(referenceKept.shape.origin)
    const annotationIdOf = (predicate: (annotation: Annotation) => boolean): AnnotationId | undefined =>
      figure.annotations.find(predicate)?.id
    expect(moved.owner).toEqual({
      kind: 'annotation',
      id: annotationIdOf(annotation => annotation.kind === 'numeral' && annotation.text === '4'),
    })
    expect(kept.owner).toEqual({
      kind: 'annotation',
      id: annotationIdOf(annotation => annotation.kind === 'numeral' && annotation.text === '3'),
    })
    const markAnnotationId = annotationIdOf(annotation => annotation.kind === 'text' && annotation.text === 'A')
    expect(geometry.elements.find(element => element.owner.kind === 'annotation' && element.shape.kind === 'text'
      && element.shape.text === 'A')?.owner).toEqual({ kind: 'annotation', id: markAnnotationId })
  })

  it('已删除的标号和剖切符号标注重解时不再出图', () => {
    const compiled = compiledFigure('mechanical.section', sectionJson())
    const figure = compiled.figures[0]
    if (figure === undefined) throw new Error('缺少剖视图')
    const removable = new Set(figure.annotations
      .filter(annotation => annotation.kind === 'numeral' || annotation.kind === 'text')
      .map(annotation => annotation.id))
    expect(removable.size).toBeGreaterThan(0)
    const patched = approve({
      ...compiled,
      figures: [{
        ...figure,
        annotations: figure.annotations.filter(annotation => !removable.has(annotation.id)),
      }],
    })
    const { geometry } = solveFigure(patched, FIGURE_ID, SECTION_LAYOUT_PROVIDER)
    expect(geometry.elements.some(element => element.owner.kind === 'annotation')).toBe(false)
  })

  it('位置提示在剖视重解与标注补丁求解中落到同一位置', () => {
    const numerals = { 'section_part_figure_1_0': '1', 'section_part_figure_1_1': '2' }
    const diagram: SectionDiagramInput = {
      ...sectionDiagram(),
      labels: [{ text: '1', at: [5, -6], from: [5, 0] }],
    }
    const pdir = approvedPdir('mechanical.section', sectionJson(diagram, numerals))
    const base = solveFigure(pdir, FIGURE_ID, SECTION_LAYOUT_PROVIDER).geometry
    const figure = pdir.figures[0]
    if (figure === undefined) throw new Error('缺少剖视图')
    const annotation = figure.annotations.find(candidate => candidate.kind === 'numeral' && candidate.text === '1')
    if (annotation === undefined || annotation.target.kind !== 'component') {
      throw new Error('缺少指向部件的标号标注')
    }
    const hint = { xMm: 20, yMm: 20 }
    const patch: AnnotationPatch = {
      version: 1,
      artifactRef: 'unused',
      artifactDigest: 'unused',
      ops: [{
        op: 'move-annotation',
        annotationId: annotation.id,
        to: { viewId: annotation.target.viewId, positionHintMm: hint },
      }],
      unresolved: [],
    }
    const patched = applyAnnotationPatch(pdir, FIGURE_ID, patch)
    const reSolved = solveFigure(approve(patched), FIGURE_ID, SECTION_LAYOUT_PROVIDER).geometry
    const direct = solveAnnotationPatch({
      sourcePdir: pdir,
      pdir: patched,
      figureId: FIGURE_ID,
      base,
      patch,
    })
    const textOf = (target: PdirGeometry) => target.elements.find(element =>
      element.owner.kind === 'annotation' && element.shape.kind === 'text' && element.shape.text === '1')
    const leaderOf = (target: PdirGeometry) => target.elements.find(element =>
      element.owner.kind === 'annotation' && element.role === 'leader')
    expect(textOf(reSolved)?.shape).toMatchObject({ kind: 'text', origin: hint })
    expect(textOf(direct)?.shape).toMatchObject({ kind: 'text', origin: hint })
    expect(leaderOf(reSolved)?.shape).toEqual(leaderOf(direct)?.shape)

    const anchor = base.anchors[0]
    if (anchor === undefined) throw new Error('缺少部件锚点')
    const anchorPatch: AnnotationPatch = {
      ...patch,
      ops: [{
        op: 'move-annotation',
        annotationId: annotation.id,
        to: { viewId: annotation.target.viewId, anchorId: anchor.id },
      }],
    }
    const anchorPdir = applyAnnotationPatch(pdir, FIGURE_ID, anchorPatch)
    const reSolvedAnchor = solveFigure(approve(anchorPdir), FIGURE_ID, SECTION_LAYOUT_PROVIDER).geometry
    const directAnchor = solveAnnotationPatch({
      sourcePdir: pdir,
      pdir: anchorPdir,
      figureId: FIGURE_ID,
      base,
      patch: anchorPatch,
    })
    expect(textOf(reSolvedAnchor)?.shape).toEqual(textOf(directAnchor)?.shape)
    expect(leaderOf(reSolvedAnchor)?.shape).toEqual(leaderOf(directAnchor)?.shape)
  })

  it('标注目标锚点缺失或不可见时重解失败', () => {
    const numerals = { 'section_part_figure_1_0': '1', 'section_part_figure_1_1': '2' }
    const diagram: SectionDiagramInput = {
      ...sectionDiagram(),
      labels: [{ text: '1', at: [5, -6], from: [5, 0] }],
    }
    const pdir = approvedPdir('mechanical.section', sectionJson(diagram, numerals))
    const figure = pdir.figures[0]
    if (figure === undefined) throw new Error('缺少剖视图')
    const annotation = figure.annotations.find(candidate => candidate.kind === 'numeral' && candidate.text === '1')
    if (annotation === undefined || annotation.target.kind !== 'component') {
      throw new Error('缺少指向部件的标号标注')
    }
    const targetViewId = annotation.target.viewId
    const targetComponentId = annotation.target.componentId
    const withAnchor = (anchorId: string): PdirSemantic => approve({
      ...pdir,
      figures: [{
        ...figure,
        annotations: figure.annotations.map(candidate => candidate.id === annotation.id
          ? {
            ...candidate,
            target: {
              kind: 'component',
              viewId: targetViewId,
              componentId: targetComponentId,
              anchorId: anchorId as AnchorId,
            },
          }
          : candidate),
      }],
    })
    expect(() => solveFigure(withAnchor('anchor:missing'), FIGURE_ID, SECTION_LAYOUT_PROVIDER))
      .toThrow(/目标锚点 anchor:missing 不可用/)

    const overlapping: SectionDiagramInput = {
      parts: [
        { label: '1', outline: [[0, 0], [10, 0], [10, 10], [0, 10]], hatch: 'none' },
        { label: '2', outline: [[-5, -5], [15, -5], [15, 15], [-5, 15]], hatch: 'none' },
      ],
      labels: [{ text: '1', at: [5, -6] }],
    }
    const occludedPdir = approvedPdir('mechanical.section', sectionJson(overlapping, numerals))
    const occludedFigure = occludedPdir.figures[0]
    if (occludedFigure === undefined) throw new Error('缺少剖视图')
    const occludedAnnotation = occludedFigure.annotations.find(candidate =>
      candidate.kind === 'numeral' && candidate.text === '1')
    if (occludedAnnotation === undefined || occludedAnnotation.target.kind !== 'component') {
      throw new Error('缺少指向部件的标号标注')
    }
    const occludedComponentId = occludedAnnotation.target.componentId
    const solved = solveFigure(occludedPdir, FIGURE_ID, SECTION_LAYOUT_PROVIDER).geometry
    const occludedAnchor = solved.anchors.find(candidate =>
      candidate.componentId === occludedComponentId)
    if (occludedAnchor === undefined) throw new Error('缺少部件锚点')
    // 两份零件轮廓同重心、各带一个实心端子：后绘制的实心端子盖住先前的锚点。
    expect(occludedAnchor.visibility).toBe('occluded')
    const occludedPatched: PdirSemantic = {
      ...occludedPdir,
      figures: [{
        ...occludedFigure,
        annotations: occludedFigure.annotations.map(candidate => candidate.id === occludedAnnotation.id
          ? {
            ...candidate,
            target: {
              kind: 'component',
              viewId: occludedAnchor.viewId,
              componentId: occludedComponentId,
              anchorId: occludedAnchor.id,
            },
          }
          : candidate),
      }],
    }
    expect(() => solveFigure(approve(occludedPatched), FIGURE_ID, SECTION_LAYOUT_PROVIDER))
      .toThrow(/目标锚点 .* 不可用/)
  })

  it('实心闭合图元遮挡，空心、开放与隐藏图元不遮挡', () => {
    const componentB = brandString<ComponentId>('component:b')
    const refs: LayoutRefs = {
      figure: mapFigure(),
      viewId: PRIMARY_VIEW,
      componentIds: [COMPONENT_A, componentB],
      relationIds: [],
      annotationIds: [],
    }
    const anchor = { owner: { kind: 'component' as const, index: 0 }, x: 5, y: 5 }
    const ownPrimitive: VectorPrimitive = {
      kind: 'line', x1: 0, y1: 0, x2: 1, y2: 0, owner: { kind: 'component', index: 0 }, role: 'outline',
    }
    const visibility = (primitive: VectorPrimitive): string | undefined =>
      toFigureLayout(layoutOf([ownPrimitive, primitive], [anchor]), refs).anchors[0]?.visibility
    const ownedByB = { kind: 'component' as const, index: 1 }
    const solid = 'fill="#000000" stroke="none"'
    expect(visibility({ kind: 'circle', cx: 5, cy: 5, r: 2, extra: solid, owner: ownedByB, role: 'outline' })).toBe('occluded')
    expect(visibility({ kind: 'rect', x: 2, y: 2, width: 6, height: 6, extra: 'fill="black"', owner: ownedByB, role: 'outline' })).toBe('occluded')
    expect(visibility({
      kind: 'polygon',
      points: [{ x: 2, y: 2 }, { x: 8, y: 2 }, { x: 8, y: 8 }, { x: 2, y: 8 }],
      extra: solid,
      owner: ownedByB,
      role: 'outline',
    })).toBe('occluded')
    expect(visibility({
      kind: 'group',
      rotateDeg: 0,
      cx: 0,
      cy: 0,
      children: [{ kind: 'circle', cx: 5, cy: 5, r: 2, extra: solid }],
      owner: ownedByB,
      role: 'outline',
    })).toBe('occluded')
    expect(visibility({
      kind: 'inline',
      children: [{ kind: 'rect', x: 2, y: 2, width: 6, height: 6, extra: solid }],
      owner: ownedByB,
      role: 'outline',
    })).toBe('occluded')
    // 空心轮廓、组内空心子图元与隐藏图元使用与渲染相同的填充依据。
    expect(visibility({ kind: 'circle', cx: 5, cy: 5, r: 2, owner: ownedByB, role: 'outline' })).toBe('visible')
    expect(visibility({ kind: 'polygon', points: [{ x: 2, y: 2 }, { x: 8, y: 2 }, { x: 8, y: 8 }], extra: 'fill="none"', owner: ownedByB, role: 'outline' })).toBe('visible')
    expect(visibility({
      kind: 'group',
      rotateDeg: 0,
      cx: 0,
      cy: 0,
      children: [{ kind: 'circle', cx: 0, cy: 0, r: 1, extra: solid }],
      owner: ownedByB,
      role: 'outline',
    })).toBe('visible')
    expect(visibility({ kind: 'circle', cx: 5, cy: 5, r: 2, extra: solid, visibility: 'hidden', owner: ownedByB, role: 'outline' })).toBe('visible')
    expect(visibility({ kind: 'circle', cx: 5, cy: 5, r: 2, extra: `${solid} visibility="hidden"`, owner: ownedByB, role: 'outline' })).toBe('visible')
    expect(visibility({
      kind: 'group',
      rotateDeg: 0,
      cx: 0,
      cy: 0,
      children: [{ kind: 'circle', cx: 5, cy: 5, r: 2, extra: `${solid} visibility="collapse"` }],
      owner: ownedByB,
      role: 'outline',
    })).toBe('visible')
    expect(visibility({ kind: 'line', x1: 2, y1: 5, x2: 8, y2: 5, owner: ownedByB, role: 'edge' })).toBe('visible')
    expect(visibility({ kind: 'path', d: 'M 2 2 L 8 8', owner: ownedByB, role: 'edge' })).toBe('visible')
    expect(visibility({ kind: 'polyline', points: [{ x: 2, y: 5 }, { x: 8, y: 5 }], owner: ownedByB, role: 'edge' })).toBe('visible')
    expect(visibility({ kind: 'text', x: 5, y: 5, text: 'x', extra: '', owner: ownedByB, role: 'numeral' })).toBe('visible')
    expect(visibility({ kind: 'raw', svg: '<g/>', owner: ownedByB, role: 'outline' })).toBe('visible')
    // 部件自己没有图元时无法被遮挡。
    expect(toFigureLayout(layoutOf([
      { kind: 'circle', cx: 5, cy: 5, r: 2, owner: ownedByB, role: 'outline' },
    ], [anchor]), refs).anchors[0]?.visibility).toBe('visible')
  })

  it('锚点被后绘制的实心部件盖住时记 occluded', () => {
    const compiled = compiledFigure('mechanical.section', sectionJson())
    const figure = compiled.figures[0]
    if (figure === undefined) throw new Error('缺少剖视图')
    const layout: VectorLayout = {
      widthMm: 100,
      heightMm: 100,
      strokeWidthMm: 0.35,
      labels: [],
      primitives: [
        {
          kind: 'polygon',
          points: [{ x: 10, y: 10 }, { x: 90, y: 10 }, { x: 90, y: 90 }, { x: 10, y: 90 }],
          owner: { kind: 'component', index: 0 },
          role: 'outline',
        },
        {
          kind: 'polygon',
          points: [{ x: 20, y: 20 }, { x: 80, y: 20 }, { x: 80, y: 80 }, { x: 20, y: 80 }],
          owner: { kind: 'component', index: 1 },
          role: 'outline',
          extra: 'fill="black"',
        },
      ],
      anchors: [
        { owner: { kind: 'component', index: 0 }, x: 50, y: 50 },
        { owner: { kind: 'component', index: 1 }, x: 30, y: 30 },
      ],
    }
    const out = toFigureLayout(layout, {
      figure,
      viewId: primaryViewId(figure),
      componentIds: figure.components,
      relationIds: [],
      annotationIds: [],
    })
    expect(out.anchors.map(anchor => anchor.visibility)).toEqual(['occluded', 'visible'])
  })

  it('标注落位在无文字或无引线时按另一图元定位', () => {
    const annotationId = brandString<AnnotationId>('annotation:component')
    const componentAnnotation: Annotation = {
      id: annotationId,
      groupId: ANNOTATION_GROUP,
      kind: 'numeral',
      target: { kind: 'component', viewId: PRIMARY_VIEW, componentId: COMPONENT_A },
      text: '3',
      evidence: [],
    }
    const hintedFigure = mapFigure([{ ...componentAnnotation, anchorHintMm: { xMm: 3, yMm: 4 } }])
    const hintedRefs: LayoutRefs = {
      figure: hintedFigure,
      viewId: PRIMARY_VIEW,
      componentIds: [COMPONENT_A],
      relationIds: [],
      annotationIds: [annotationId],
    }
    const leaderOnly: VectorLayout = layoutOf([{
      kind: 'line',
      x1: 1,
      y1: 1,
      x2: 4,
      y2: 2,
      owner: { kind: 'annotation', index: 0 },
      role: 'leader',
    }])
    const movedLeader = toFigureLayout(leaderOnly, hintedRefs).elements[0]
    expect(movedLeader?.shape).toEqual({
      kind: 'line',
      from: { xMm: 3, yMm: 4 },
      to: { xMm: 6, yMm: 5 },
    })

    const anchoredAnnotation: Annotation = {
      ...componentAnnotation,
      target: {
        kind: 'component',
        viewId: PRIMARY_VIEW,
        componentId: COMPONENT_A,
        anchorId: anchorId(PRIMARY_VIEW, COMPONENT_A, 0),
      },
    }
    const anchoredFigure = mapFigure([anchoredAnnotation])
    const anchoredRefs: LayoutRefs = {
      figure: anchoredFigure,
      viewId: PRIMARY_VIEW,
      componentIds: [COMPONENT_A],
      relationIds: [],
      annotationIds: [annotationId],
    }
    const textOnly = layoutOf([
      {
        kind: 'text',
        x: 1,
        y: 1,
        text: '3',
        extra: '',
        owner: { kind: 'annotation', index: 0 },
        role: 'numeral',
      },
    ], [{ owner: { kind: 'component', index: 0 }, x: 5, y: 5 }])
    const movedText = toFigureLayout(textOnly, anchoredRefs).elements[0]
    expect(movedText?.shape).toEqual({
      kind: 'text',
      origin: { xMm: 5, yMm: 5 },
      text: '3',
    })
  })

  it('剖视端子失败项随求解结果返回，而不是被丢弃', () => {
    const pdir = approvedPdir('mechanical.section', sectionJson({
      parts: [
        { outline: [[0, 0], [40, 0], [40, 10], [0, 10]], hatch: 'none' },
        { outline: [[20.3, 0], [30, 0], [30, 10], [20.3, 10]], hatch: 'none' },
      ],
      labels: [{ text: '4', at: [35, 5], from: [19.9, 5] }],
    }))
    const solved = solveFigure(pdir, FIGURE_ID, SECTION_LAYOUT_PROVIDER)
    expect(solved.terminalFindings.map(finding => finding.code)).toEqual(['terminal-over-outline'])
  })

  it('时序图：参与者归部件、消息归关系，锚点在参与者盒中心', () => {
    const pdir = approvedPdir('software.sequence', sequenceJson())
    const legacy = buildSequenceDiagram(sequenceDiagram())
    const { geometry } = solveFigure(pdir, FIGURE_ID, SEQUENCE_LAYOUT_PROVIDER)
    expect(Math.abs(geometry.widthMm - legacy.widthMm)).toBeLessThanOrEqual(VECTOR_TOLERANCE_MM)
    expect(Math.abs(geometry.heightMm - legacy.heightMm)).toBeLessThanOrEqual(VECTOR_TOLERANCE_MM)
    expectSamePrimitives('sequence', legacy.body, geometry.elements)
    expect(geometry.elements.some(element => element.owner.kind === 'component' && element.role === 'symbol')).toBe(true)
    expect(geometry.elements.some(element => element.owner.kind === 'relation' && element.role === 'edge')).toBe(true)
    expect(geometry.anchors).toHaveLength(2)
    expect(geometry.anchors.map(anchor => [String(anchor.componentId), anchor.point])).toEqual([
      ['a', { xMm: 20, yMm: 9 }],
      ['b', { xMm: 62, yMm: 9 }],
    ])
  })

  it('外观视图：每个视图登记落版外框与视图名，归属到该视图', () => {
    const pdir = approvedPdir('appearance.view', appearanceJson())
    const legacy = buildAppearanceViewSheet(appearanceSheet())
    const { geometry } = solveFigure(pdir, FIGURE_ID, APPEARANCE_LAYOUT_PROVIDER)
    expect(Math.abs(geometry.widthMm - legacy.spec.widthMm)).toBeLessThanOrEqual(VECTOR_TOLERANCE_MM)
    expect(Math.abs(geometry.heightMm - legacy.spec.heightMm)).toBeLessThanOrEqual(VECTOR_TOLERANCE_MM)
    const frames = geometry.elements.filter(element => element.role === 'decoration')
    const captions = geometry.elements.filter(element => element.role === 'view-name')
    expect(frames).toHaveLength(2)
    expect(captions).toHaveLength(2)
    expect(geometry.elements).toHaveLength(4)
    for (const element of [...frames, ...captions]) {
      expect(element.owner.kind).toBe('view')
      if (element.owner.kind === 'view') expect(element.viewId).toBe(element.owner.id)
    }
    const firstFrame = frames[0]
    expect(firstFrame?.shape.kind).toBe('raw')
    if (firstFrame?.shape.kind === 'raw') {
      expect(firstFrame.shape.svg).toContain('<rect x="0" y="0" width="10" height="10"/>')
    }
    expect(geometry.anchors).toHaveLength(0)
  })

  it('未审批 PDIR 不产出任何直绘图型几何', () => {
    const compiled = compilePdir({
      caseId: CASE_ID,
      applicationType: 'invention',
      figures: [{ figureId: FIGURE_ID, figureNumber: 1, typeId: 'mechanical.plot', input: plotJson() }],
    })
    expect(() => solveFigure(compiled, FIGURE_ID, PLOT_LAYOUT_PROVIDER)).toThrow(SemanticApprovalError)
  })

  it('提供方注册表覆盖五类直绘图型并按规范 id 查找', () => {
    expect(VECTOR_LAYOUT_PROVIDERS.map(provider => provider.typeId)).toEqual([
      'electrical.circuit',
      'mechanical.plot',
      'mechanical.section',
      'software.sequence',
      'appearance.view',
    ])
    expect(layoutProviderFor('mechanical.plot')).toBe(PLOT_LAYOUT_PROVIDER)
    expect(layoutProviderFor('process.flowchart')).toBeUndefined()
  })
})

describe('PDIR-G 呈现属性与渲染一致性', () => {
  it('时序图：实心/空心箭头、虚线、居中文字在 PDIR-G 与 SVG 中保持一致', () => {
    const input: JsonValue = {
      figure_type: 'sequence_diagram',
      sequence: {
        participants: [{ id: 'a', label: '模块A' }, { id: 'b', label: '模块B' }],
        messages: [
          { from: 'a', to: 'b', label: '请求', kind: 'sync' },
          { from: 'b', to: 'a', label: '返回', kind: 'return' },
          { from: 'a', to: 'b', label: '异步', kind: 'async' },
        ],
      },
    }
    const pdir = approvedPdir('software.sequence', input)
    const figure = pdir.figures[0]
    if (figure === undefined) throw new Error('缺少时序图')
    const { geometry } = solveFigure(pdir, FIGURE_ID, SEQUENCE_LAYOUT_PROVIDER)
    expect(geometry.version).toBe(2)
    const lines = geometry.elements.filter(element => element.owner.kind === 'relation' && element.shape.kind === 'line')
    expect(lines.map(element => element.lineStyle)).toEqual(['solid', 'dashed', 'solid'])
    const arrows = geometry.elements.filter(element => element.owner.kind === 'relation' && element.shape.kind === 'polyline')
    expect(arrows.map(element => element.fill)).toEqual(['solid', 'solid', 'none'])
    const labels = geometry.elements.filter(element =>
      element.owner.kind === 'relation' && element.shape.kind === 'text')
    expect(labels).toHaveLength(3)
    for (const label of labels) {
      expect(label).toMatchObject({
        fill: 'solid',
        lineStyle: 'none',
        textAnchor: 'middle',
        textDirection: 'horizontal',
        visibility: 'visible',
      })
    }
    const style = resolveDrawingStyle({ office: 'cnipa', typeId: 'software.sequence' })
    const svg = renderPdirGeometry(geometry, figure, style.style)
    expect(svg).toContain('stroke-dasharray="1.5 1"')
    expect(svg).toContain('text-anchor="middle"')
    expect(svg).toContain('fill="#000000" stroke="#000000"')
    expect(svg).toContain('fill="none" stroke="#000000"')
    const legacy = buildSequenceDiagram(sequenceDiagram())
    expect(legacy.body).toContain('stroke-dasharray="1.5 1"')
    expect(legacy.body).toContain('text-anchor="middle"')
  })

  it('剖视图：实心端子与空心轮廓分别记录填充和线型', () => {
    const pdir = approvedPdir('mechanical.section', sectionJson())
    const figure = pdir.figures[0]
    if (figure === undefined) throw new Error('缺少剖视图')
    const { geometry } = solveFigure(pdir, FIGURE_ID, SECTION_LAYOUT_PROVIDER)
    const terminal = geometry.elements.find(element => element.role === 'symbol')
    expect(terminal).toMatchObject({ fill: 'solid', lineStyle: 'none', visibility: 'visible' })
    const outline = geometry.elements.find(element =>
      element.role === 'outline' && element.shape.kind === 'polyline' && element.shape.closed)
    expect(outline).toMatchObject({ fill: 'none', lineStyle: 'solid', visibility: 'visible' })
    const style = resolveDrawingStyle({ office: 'cnipa', typeId: 'mechanical.section' })
    const svg = renderPdirGeometry(geometry, figure, style.style)
    expect(svg).toContain('fill="#000000" stroke="none" data-dsh-role="symbol"')
    expect(svg).toContain('fill="none" stroke="#000000"')
    const legacy = buildSectionDiagram(sectionDiagram())
    expect(legacy.body).toContain('fill="#000000" stroke="none" data-dsh-role="terminal"')
  })

  it('曲线图：轴标目方向、刻度锚点与空心标记随 PDIR-G 序列化', () => {
    const pdir = approvedPdir('mechanical.plot', plotJson())
    const figure = pdir.figures[0]
    if (figure === undefined) throw new Error('缺少曲线图')
    const { geometry } = solveFigure(pdir, FIGURE_ID, PLOT_LAYOUT_PROVIDER)
    const vertical = geometry.elements.find(element =>
      element.shape.kind === 'text' && element.shape.text.startsWith('温度'))
    expect(vertical).toMatchObject({
      textAnchor: 'middle',
      textDirection: 'vertical-up',
      fill: 'solid',
      lineStyle: 'none',
    })
    expect(geometry.elements.some(element =>
      element.shape.kind === 'text' && element.textAnchor === 'end')).toBe(true)
    const marker = geometry.elements.find(element =>
      element.owner.kind === 'figure' && element.shape.kind === 'circle')
    expect(marker).toMatchObject({ fill: 'none', lineStyle: 'solid' })
    const style = resolveDrawingStyle({ office: 'cnipa', typeId: 'mechanical.plot' })
    const svg = renderPdirGeometry(geometry, figure, style.style)
    expect(svg).toContain('text-anchor="middle" transform="rotate(-90 ')
    expect(svg).toContain('fill="none" stroke="#000000"')
    const legacy = buildPlotDiagram(plotDiagram())
    expect(legacy.body).toContain('transform="rotate(-90 ')
  })

  it('外观视图的不透明片段只记录可见性', () => {
    const pdir = approvedPdir('appearance.view', appearanceJson())
    const { geometry } = solveFigure(pdir, FIGURE_ID, APPEARANCE_LAYOUT_PROVIDER)
    for (const element of geometry.elements.filter(candidate => candidate.shape.kind === 'raw')) {
      expect(element.visibility).toBe('visible')
      expect(element.fill).toBeUndefined()
      expect(element.lineStyle).toBeUndefined()
    }
  })

  it('布局呈现属性支持类型化覆盖并拒绝无法映射的样式', () => {
    const refs = refsOf()
    const mapped = toFigureLayout(layoutOf([
      {
        kind: 'text',
        x: 1,
        y: 2,
        text: 'x',
        extra: 'text-anchor="center" fill="red" transform="rotate(45 1 2)" visibility="weird"',
        fill: 'solid',
        lineStyle: 'none',
        textAnchor: 'end',
        textDirection: 'vertical-up',
        visibility: 'visible',
      },
      { kind: 'circle', cx: 5, cy: 5, r: 1, extra: 'fill="transparent" stroke-dasharray="none"' },
      { kind: 'raw', svg: '<g/>' },
    ]), refs)
    expect(mapped.elements[0]).toMatchObject({
      fill: 'solid',
      lineStyle: 'none',
      textAnchor: 'end',
      textDirection: 'vertical-up',
      visibility: 'visible',
    })
    expect(mapped.elements[1]).toMatchObject({ fill: 'none', lineStyle: 'solid', visibility: 'visible' })
    expect(mapped.elements[2]).toMatchObject({ visibility: 'visible' })
    expect(mapped.elements[2]?.fill).toBeUndefined()
    expect(mapped.elements[2]?.lineStyle).toBeUndefined()

    const messageOf = (primitive: VectorPrimitive): string => {
      try {
        toFigureLayout(layoutOf([primitive]), refs)
        return ''
      } catch (error) {
        return error instanceof Error ? error.message : String(error)
      }
    }
    expect(messageOf({ kind: 'circle', cx: 5, cy: 5, r: 1, extra: 'fill="red"' })).toContain('图元填充')
    expect(messageOf({ kind: 'circle', cx: 5, cy: 5, r: 1, extra: 'fill="none" visibility="weird"' }))
      .toContain('图元可见性')
    expect(messageOf({ kind: 'text', x: 1, y: 2, text: 'x', extra: 'text-anchor="center"' }))
      .toContain('文字锚点')
    expect(messageOf({ kind: 'text', x: 1, y: 2, text: 'x', extra: 'transform="rotate(45 1 2)"' }))
      .toContain('文字变换')
    expect(messageOf({ kind: 'text', x: 1, y: 2, text: 'x', extra: 'transform="rotate(-90 0 0)"' }))
      .toContain('旋转中心')
  })
})

/** common 映射与提供方错误分支的夹具。 */
const COMPONENT_A = brandString<ComponentId>('component:a')
const RELATION_A = brandString<RelationId>('relation:a')
const ANNOTATION_VIEW_ID = brandString<AnnotationId>('annotation:view')
const ANNOTATION_FIGURE_ID = brandString<AnnotationId>('annotation:figure')
const ANNOTATION_GROUP = brandString<AnnotationGroupId>('annotation-group:1')

const ANNOTATION_VIEW: Annotation = {
  id: ANNOTATION_VIEW_ID,
  groupId: ANNOTATION_GROUP,
  kind: 'numeral',
  target: { kind: 'view', viewId: PRIMARY_VIEW },
  text: '1',
  evidence: [],
}

const ANNOTATION_FIGURE: Annotation = {
  id: ANNOTATION_FIGURE_ID,
  groupId: ANNOTATION_GROUP,
  kind: 'numeral',
  target: { kind: 'figure', figureId: FIGURE_ID },
  text: '2',
  evidence: [],
}

function mapFigure(annotations: readonly Annotation[] = [ANNOTATION_VIEW, ANNOTATION_FIGURE]): PdirFigure {
  return {
    id: FIGURE_ID,
    number: 1,
    typeId: 'mechanical.plot',
    views: [{ id: PRIMARY_VIEW, kind: 'primary', projection: 'first-angle', evidence: [] }],
    components: [COMPONENT_A],
    relations: [RELATION_A],
    payload: { version: 1, plot: { series: [], xLabel: 'x', yLabel: 'y' } },
    annotations,
    constraints: [],
    issues: [],
  }
}

function refsOf(figure: PdirFigure = mapFigure()): LayoutRefs {
  return {
    figure,
    viewId: PRIMARY_VIEW,
    componentIds: [COMPONENT_A],
    relationIds: [RELATION_A],
    annotationIds: [ANNOTATION_VIEW_ID, ANNOTATION_FIGURE_ID],
  }
}

function layoutOf(primitives: readonly VectorPrimitive[], anchors?: VectorLayout['anchors']): VectorLayout {
  return { widthMm: 10, heightMm: 10, strokeWidthMm: 0.35, primitives, labels: [], ...(anchors === undefined ? {} : { anchors }) }
}

const VIEW_NAME_ANNOTATION: Annotation = {
  id: brandString<AnnotationId>('annotation:view-name'),
  groupId: ANNOTATION_GROUP,
  kind: 'view-name',
  target: { kind: 'view', viewId: PRIMARY_VIEW },
  text: 'A-A',
  evidence: [],
}

describe('端子失败项映射', () => {
  it('passes registered findings through and rejects an unknown code', () => {
    const refs = refsOf()
    const layout = toFigureLayout({
      ...layoutOf([]),
      terminalFindings: [{ code: 'terminal-over-outline', message: '压到轮廓' }],
    }, refs)
    expect(layout.terminalFindings).toEqual([{ code: 'terminal-over-outline', message: '压到轮廓' }])
    expect(() => toFigureLayout({
      ...layoutOf([]),
      terminalFindings: [{ code: 'bogus', message: 'x' }],
    }, refs)).toThrow(/未登记的端子检查分类/)
  })
})

describe('视图名标注的图元', () => {
  it('在绘图区上方补一行视图名并把图面整体下移', () => {
    const refs: LayoutRefs = {
      figure: mapFigure([VIEW_NAME_ANNOTATION]),
      viewId: PRIMARY_VIEW,
      componentIds: [COMPONENT_A],
      relationIds: [RELATION_A],
      annotationIds: [],
    }
    const layout = toFigureLayout(layoutOf([
      { kind: 'line', x1: 1, y1: 2, x2: 3, y2: 4 },
      { kind: 'rect', x: 1, y: 2, width: 3, height: 4 },
      { kind: 'circle', cx: 2, cy: 3, r: 1 },
      { kind: 'path', d: 'M 1 2 C 3 4 5 6 7 8' },
      { kind: 'path', d: 'M 1 2 a 1 1 0 0 1 2 0' },
      { kind: 'path', d: '  ' },
      { kind: 'polygon', points: [{ x: 1, y: 2 }, { x: 3, y: 2 }, { x: 3, y: 4 }] },
      { kind: 'polyline', points: [{ x: 1, y: 2 }, { x: 3, y: 4 }] },
      { kind: 'inline', children: [{ kind: 'line', x1: 1, y1: 1, x2: 2, y2: 2 }] },
      { kind: 'group', rotateDeg: 0, cx: 1, cy: 1, children: [{ kind: 'line', x1: 1, y1: 1, x2: 2, y2: 2 }] },
      { kind: 'text', x: 4, y: 5, text: 'N', extra: '' },
    ], [{ owner: { kind: 'component', index: 0 }, x: 1, y: 2 }]), refs)
    const header = viewNameHeader('A-A', 10)
    expect(layout.widthMm).toBeCloseTo(header.widthMm)
    expect(layout.heightMm).toBeCloseTo(10 + header.heightMm)
    const dx = header.shiftXMm
    const dy = header.heightMm
    const name = layout.elements.find(element => element.owner.kind === 'annotation'
      && element.owner.id === VIEW_NAME_ANNOTATION.id)
    expect(name?.role).toBe('view-name')
    expect(name?.shape).toMatchObject({
      kind: 'text',
      text: 'A-A',
      origin: { xMm: header.textXMm, yMm: header.textYMm },
    })
    const line = layout.elements.find(element => element.shape.kind === 'line')
    expect(line?.shape).toMatchObject({ kind: 'line', from: { xMm: 1 + dx, yMm: 2 + dy } })
    const paths = layout.elements.filter(element => element.shape.kind === 'path')
    expect(paths.map(element => element.shape.kind === 'path' ? element.shape.d : '')).toEqual([
      `M ${fmt(1 + dx)} ${fmt(2 + dy)} C ${fmt(3 + dx)} ${fmt(4 + dy)} ${fmt(5 + dx)} ${fmt(6 + dy)} ${fmt(7 + dx)} ${fmt(8 + dy)}`,
      // 相对圆弧只随起点平移，参数原样保留。
      `M ${fmt(1 + dx)} ${fmt(2 + dy)} a 1 1 0 0 1 2 0`,
      '',
    ])
    // 其余图元类型同样整体平移。
    const rect = layout.elements.find(element => element.shape.kind === 'polyline' && element.shape.closed)
    expect(rect?.shape.kind).toBe('polyline')
    if (rect?.shape.kind === 'polyline') {
      expect(rect.shape.points[0]).toEqual({ xMm: 1 + dx, yMm: 2 + dy })
    }
    const circle = layout.elements.find(element => element.shape.kind === 'circle')
    expect(circle?.shape).toMatchObject({ kind: 'circle', center: { xMm: 2 + dx, yMm: 3 + dy } })
    expect(layout.anchors[0]?.point).toEqual({ xMm: 1 + dx, yMm: 2 + dy })
  })

  it('布局已有同视图的视图名文字时改挂到标注，不再加页眉', () => {
    const refs: LayoutRefs = {
      figure: mapFigure([VIEW_NAME_ANNOTATION]),
      viewId: PRIMARY_VIEW,
      componentIds: [COMPONENT_A],
      relationIds: [RELATION_A],
      annotationIds: [],
    }
    const layout = toFigureLayout(layoutOf([
      { kind: 'text', x: 5, y: 3, text: 'A-A', extra: '', role: 'view-name', owner: { kind: 'view', index: 0 } },
      { kind: 'line', x1: 0, y1: 0, x2: 1, y2: 1 },
    ]), refs)
    expect(layout.heightMm).toBe(10)
    const name = layout.elements.find(element => element.owner.kind === 'annotation'
      && element.owner.id === VIEW_NAME_ANNOTATION.id)
    expect(name?.shape).toMatchObject({ kind: 'text', text: 'A-A', origin: { xMm: 5, yMm: 3 } })
    expect(layout.elements).toHaveLength(2)
  })

  it('视图名标注没有文字时 fail loud', () => {
    const blankRefs: LayoutRefs = {
      figure: mapFigure([{ ...VIEW_NAME_ANNOTATION, text: '  ' }]),
      viewId: PRIMARY_VIEW,
      componentIds: [COMPONENT_A],
      relationIds: [RELATION_A],
      annotationIds: [],
    }
    expect(() => toFigureLayout(layoutOf([]), blankRefs)).toThrow(/没有文字/)
    const { text: _text, ...withoutText } = VIEW_NAME_ANNOTATION
    const missingRefs: LayoutRefs = {
      ...blankRefs,
      figure: mapFigure([withoutText]),
    }
    expect(() => toFigureLayout(layoutOf([]), missingRefs)).toThrow(/没有文字/)
  })

  it('未登记的路径命令不能随页眉整体平移', () => {
    const refs: LayoutRefs = {
      figure: mapFigure([VIEW_NAME_ANNOTATION]),
      viewId: PRIMARY_VIEW,
      componentIds: [COMPONENT_A],
      relationIds: [RELATION_A],
      annotationIds: [],
    }
    expect(() => toFigureLayout(layoutOf([
      { kind: 'path', d: 'M 0 0 Z' },
    ]), refs)).toThrow(/不支持随视图名页眉整体平移/)
    expect(() => toFigureLayout(layoutOf([
      { kind: 'path', d: 'M 0' },
    ]), refs)).toThrow(/参数不完整/)
    expect(() => toFigureLayout(layoutOf([
      { kind: 'raw', svg: '<g/>' },
    ]), refs)).toThrow(/不透明 SVG 片段不能随视图名页眉整体平移/)
  })
})

describe('矢量布局映射与提供方错误分支', () => {
  it('文本图元缺省转义且按形状映射到 PDIR-G', () => {
    const spec = renderVectorLayout({
      widthMm: 10,
      heightMm: 10,
      strokeWidthMm: 0.35,
      labels: ['a&b'],
      primitives: [{ kind: 'text', x: 1, y: 2, text: 'a&b', extra: '' }],
    })
    expect(spec.body).toBe('<text x="1" y="2">a&amp;b</text>')
  })

  it('五类 owner、旋转组与不透明外框都转换为 PDIR-G', () => {
    const primitives: VectorPrimitive[] = [
      { kind: 'line', x1: 0, y1: 0, x2: 1, y2: 1 },
      { kind: 'rect', x: 0, y: 0, width: 2, height: 1, owner: { kind: 'component', index: 0 }, role: 'symbol' },
      {
        kind: 'group',
        rotateDeg: 90,
        cx: 1,
        cy: 1,
        children: [
          { kind: 'line', x1: 0, y1: 0, x2: 1, y2: 0 },
          { kind: 'rect', x: 0, y: 0, width: 1, height: 1 },
          { kind: 'polygon', points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }] },
          { kind: 'polyline', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
          { kind: 'circle', cx: 0, cy: 0, r: 1 },
          { kind: 'text', x: 0, y: 0, text: 'x', extra: '' },
          { kind: 'path', d: 'M 0 0 a 1 1 0 0 1 2 0' },
        ],
      },
      { kind: 'raw', svg: '<g/>' },
      { kind: 'raw', svg: '<g/>', frame: { x: 0, y: 0, widthMm: 1, heightMm: 1 }, owner: { kind: 'view', index: 0 }, role: 'decoration' },
      { kind: 'text', x: 0, y: 0, text: 'v', extra: '', owner: { kind: 'annotation', index: 0 } },
      { kind: 'text', x: 0, y: 0, text: 'f', extra: '', owner: { kind: 'annotation', index: 1 } },
      { kind: 'text', x: 0, y: 0, text: 'c', extra: '', stylePointer: '/custom' },
      { kind: 'path', d: 'M 0 0 a 1 1 0 0 1 2 0' },
    ]
    const refs = refsOf()
    expect(refs.figure.annotations.map(annotation => annotation.id)).toContain(ANNOTATION_VIEW_ID)
    const layout = toFigureLayout(layoutOf(primitives, [{ owner: { kind: 'component', index: 0 }, x: 3, y: 4 }]), refs)
    expect(layout.elements).toHaveLength(15)
    const byId = new Map(layout.elements.map(element => [element.id, element]))
    expect(byId.get('figure:decoration:1')?.appearance.stylePointer).toBe('/lineWidthsMm/thin')
    const viewText = layout.elements.find(element => element.owner.kind === 'annotation' && element.shape.kind === 'text' && element.shape.text === 'v')
    expect(viewText?.viewId).toBe(PRIMARY_VIEW)
    const figureText = layout.elements.find(element => element.owner.kind === 'annotation' && element.shape.kind === 'text' && element.shape.text === 'f')
    expect(figureText?.viewId).toBeUndefined()
    expect(layout.elements.find(element => element.shape.kind === 'text' && element.appearance.stylePointer === '/custom')).toBeDefined()
    expect(layout.elements.some(element => element.owner.kind === 'view' && element.shape.kind === 'raw')).toBe(true)
    expect(layout.anchors).toHaveLength(1)
    expect(layout.anchors[0]?.point).toEqual({ xMm: 3, yMm: 4 })
  })

  it('布局引用的 owner 或锚点索引越界时 fail loud', () => {
    const cases: readonly VectorPrimitive[] = [
      { kind: 'line', x1: 0, y1: 0, x2: 1, y2: 1, owner: { kind: 'view', index: 9 } },
      { kind: 'line', x1: 0, y1: 0, x2: 1, y2: 1, owner: { kind: 'component', index: 9 } },
      { kind: 'line', x1: 0, y1: 0, x2: 1, y2: 1, owner: { kind: 'relation', index: 9 } },
      { kind: 'line', x1: 0, y1: 0, x2: 1, y2: 1, owner: { kind: 'annotation', index: 9 } },
    ]
    for (const primitive of cases) {
      expect(() => toFigureLayout(layoutOf([primitive]), refsOf())).toThrow(FigureSolverError)
    }
    expect(() => toFigureLayout(
      layoutOf([{ kind: 'line', x1: 0, y1: 0, x2: 1, y2: 1, owner: { kind: 'annotation', index: 0 } }]),
      refsOf(mapFigure([])),
    )).toThrow(FigureSolverError)
    expect(() => toFigureLayout(
      layoutOf([{ kind: 'line', x1: 0, y1: 0, x2: 1, y2: 1 }], [{ owner: { kind: 'relation', index: 0 }, x: 0, y: 0 }]),
      refsOf(),
    )).toThrow(FigureSolverError)
    expect(() => toFigureLayout(
      layoutOf([{ kind: 'line', x1: 0, y1: 0, x2: 1, y2: 1 }], [{ owner: { kind: 'component', index: 9 }, x: 0, y: 0 }]),
      refsOf(),
    )).toThrow(FigureSolverError)
  })

  it('旋转组里的非圆弧路径、没有视图的图都 fail loud', () => {
    expect(() => toFigureLayout(
      layoutOf([{ kind: 'group', rotateDeg: 90, cx: 0, cy: 0, children: [{ kind: 'path', d: 'M 0 0 L 1 1' }] }]),
      refsOf(),
    )).toThrow(FigureSolverError)
    expect(() => primaryViewId({ ...mapFigure(), views: [] })).toThrow(FigureSolverError)
  })

  it('电路图缺少案件关系时 fail loud；可选单元格尺寸与空名称可省略', () => {
    const broken = compiledFigure('electrical.circuit', circuitJson())
    expect(() => solveFigure(
      approve({ ...broken, document: { ...broken.document, relations: [] } }),
      FIGURE_ID,
      CIRCUIT_LAYOUT_PROVIDER,
    )).toThrow(FigureSolverError)
    const minimal = approvedPdir('electrical.circuit', {
      figure_type: 'circuit',
      circuit: {
        components: [{ id: 'r', kind: 'resistor', col: 0, row: 0 }],
        connections: [],
        cell_width_mm: 20,
        cell_height_mm: 10,
      },
    })
    const { geometry } = solveFigure(minimal, FIGURE_ID, CIRCUIT_LAYOUT_PROVIDER)
    expect(geometry.widthMm).toBe(32)
    expect(geometry.heightMm).toBe(22)
  })

  it('曲线图省略单位、范围、刻度与网格时仍可求解，marker=none 不画标记', () => {
    const pdir = approvedPdir('mechanical.plot', {
      figure_type: 'plot',
      plot: {
        series: [{ points: [[0, 1], [1, 2]], marker: 'none' }],
        x_label: 'x',
        y_label: 'y',
        x_range: [0, 2],
        y_range: [0, 3],
        tick_count: 3,
      },
    })
    const { geometry } = solveFigure(pdir, FIGURE_ID, PLOT_LAYOUT_PROVIDER)
    expect(geometry.elements.length).toBeGreaterThan(0)
    expect(geometry.elements.every(element => element.shape.kind !== 'circle')).toBe(true)
  })

  it('剖视图覆盖孔、剖面线段、非剖切轮廓、断裂线与无引线标号', () => {
    const input: JsonValue = {
      figure_type: 'cross_section',
      sections: {
        outline: [[-1, -1], [31, -1], [31, 11], [-1, 11]],
        parts: [
          {
            label: '',
            part_group: 'shell',
            outline: [[0, 0], [20, 0], [20, 10], [0, 10]],
            holes: [[[2, 2], [4, 2], [4, 4], [2, 4]]],
            hatch: { angle_deg: 45, spacing_mm: 3, direction: 'forward' },
            hatch_segments: [{ from: [0, 0], to: [1, 1] }],
            stroke_width_mm: 0.6,
          },
          { label: '2', outline: [[20, 0], [30, 0], [30, 10], [20, 10]], hatch: 'none' },
        ],
        labels: [{ text: '3', at: [5, -6] }],
        break_lines: [
          { from: [0, 0], to: [0, 10], style: 'zigzag', amplitude_mm: 1, teeth: 3 },
          { from: [1, 0], to: [1, 10] },
        ],
        label_font_size_mm: 4,
      },
    }
    const pdir = approvedPdir('mechanical.section', input)
    const { geometry } = solveFigure(pdir, FIGURE_ID, SECTION_LAYOUT_PROVIDER)
    expect(geometry.elements.some(element => element.role === 'hatch')).toBe(true)
    expect(geometry.elements.some(element => element.role === 'outline')).toBe(true)
    expect(geometry.elements.some(element => element.role === 'leader')).toBe(true)
    const outlineGroups = geometry.elements.filter(element => element.role === 'outline').map(element => element.hatchGroup)
    expect(outlineGroups.filter(group => group === 0)).toHaveLength(2)
    expect(outlineGroups).toContain(undefined)
  })

  it('剖视零件缺轮廓时 fail loud', () => {
    const compiled = compiledFigure('mechanical.section', sectionJson())
    const figure = compiled.figures[0]
    if (figure === undefined) throw new Error('缺少剖视图')
    const payload = figure.payload as SectionPayload
    const first = payload.cross_section.parts[0]
    if (first === undefined) throw new Error('缺少零件')
    const { outline: _outline, ...withoutOutline } = first
    const broken: PdirSemantic = {
      ...compiled,
      figures: [{
        ...figure,
        payload: {
          version: 1,
          cross_section: { ...payload.cross_section, parts: [withoutOutline, ...payload.cross_section.parts.slice(1)] },
        },
      }],
    }
    expect(() => solveFigure(approve(broken), FIGURE_ID, SECTION_LAYOUT_PROVIDER)).toThrow(FigureSolverError)
  })

  it('时序图覆盖可选尺寸，缺参与者、缺消息载荷或缺消息文字时 fail loud', () => {
    const sized = approvedPdir('software.sequence', {
      figure_type: 'sequence_diagram',
      sequence: {
        participants: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
        messages: [{ from: 'a', to: 'b', label: '请求' }],
        box_width_mm: 20,
        message_spacing_mm: 8,
      },
    })
    expect(solveFigure(sized, FIGURE_ID, SEQUENCE_LAYOUT_PROVIDER).geometry.elements.length).toBeGreaterThan(0)

    const base = compiledFigure('software.sequence', sequenceJson())
    const withoutComponents: PdirSemantic = { ...base, document: { ...base.document, components: [] } }
    expect(() => solveFigure(approve(withoutComponents), FIGURE_ID, SEQUENCE_LAYOUT_PROVIDER)).toThrow(FigureSolverError)

    const figure = base.figures[0]
    if (figure === undefined) throw new Error('缺少时序图')
    const missingMessage: PdirSemantic = {
      ...base,
      figures: [{ ...figure, relations: [...figure.relations, brandString<RelationId>('relation:missing')] }],
    }
    expect(() => solveFigure(approve(missingMessage), FIGURE_ID, SEQUENCE_LAYOUT_PROVIDER)).toThrow(FigureSolverError)

    const withoutLabel: PdirSemantic = {
      ...base,
      document: {
        ...base.document,
        relations: base.document.relations.map((relation) => {
          const { label: _label, ...withoutLabel } = relation
          return withoutLabel
        }),
      },
    }
    expect(() => solveFigure(approve(withoutLabel), FIGURE_ID, SEQUENCE_LAYOUT_PROVIDER)).toThrow(FigureSolverError)
  })

  it('外观设计覆盖附加视图与视图名字号', () => {
    const pdir = approvedPdir('appearance.view', {
      figure_type: 'appearance_view',
      appearance_views: {
        views: [
          { name: '主视图', body: '<rect x="0" y="0" width="10" height="10"/>', width_mm: 10, height_mm: 10 },
          { name: '后视图', body: '<rect x="0" y="0" width="8" height="6"/>', width_mm: 8, height_mm: 6 },
        ],
        extras: [{ name: '立体图', body: '<circle cx="1" cy="1" r="1"/>', width_mm: 5, height_mm: 5 }],
        caption_font_mm: 4,
      },
    })
    const { geometry } = solveFigure(pdir, FIGURE_ID, APPEARANCE_LAYOUT_PROVIDER)
    expect(geometry.elements).toHaveLength(6)
    expect(geometry.elements.every(element => element.owner.kind === 'view')).toBe(true)
    // 视图片段原样进入 PDIR-G，不再退化成只记录外框的空图元。
    const fragments = geometry.elements.filter(element => element.shape.kind === 'raw')
    expect(fragments).toHaveLength(3)
    expect(fragments.map(element => element.shape.kind === 'raw' ? element.shape.svg : ''))
      .toEqual(expect.arrayContaining([expect.stringContaining('<rect x="0" y="0" width="10" height="10"/>')]))
  })

  it('外观设计视图数、来源、名称或摘要不符时 fail loud', () => {
    const base = compiledFigure('appearance.view', appearanceJson())
    const figure = base.figures[0]
    if (figure === undefined) throw new Error('缺少外观视图')
    const mismatch: PdirSemantic = { ...base, figures: [{ ...figure, views: figure.views.slice(0, 1) }] }
    expect(() => solveFigure(approve(mismatch), FIGURE_ID, APPEARANCE_LAYOUT_PROVIDER)).toThrow(FigureSolverError)

    const first = figure.views[0]
    if (first === undefined) throw new Error('缺少视图')
    const { sourceContent: _sourceContent, ...withoutSource } = first
    const noSource: PdirSemantic = { ...base, figures: [{ ...figure, views: [withoutSource, ...figure.views.slice(1)] }] }
    expect(() => solveFigure(approve(noSource), FIGURE_ID, APPEARANCE_LAYOUT_PROVIDER)).toThrow(FigureSolverError)

    const badName: PdirSemantic = {
      ...base,
      figures: [{ ...figure, views: [{ ...first, name: '侧视图' }, ...figure.views.slice(1)] }],
    }
    expect(() => solveFigure(approve(badName), FIGURE_ID, APPEARANCE_LAYOUT_PROVIDER)).toThrow(FigureSolverError)

    const { name: _name, ...unnamedView } = first
    const unnamed: PdirSemantic = {
      ...base,
      figures: [{ ...figure, views: [unnamedView, ...figure.views.slice(1)] }],
    }
    expect(() => solveFigure(approve(unnamed), FIGURE_ID, APPEARANCE_LAYOUT_PROVIDER)).toThrow(FigureSolverError)

    const badDigest: PdirSemantic = {
      ...base,
      figures: [{
        ...figure,
        views: [{
          ...first,
          ...(first.sourceContent === undefined
            ? {}
            : { sourceContent: { ...first.sourceContent, sha256: '0'.repeat(64) } }),
        }, ...figure.views.slice(1)],
      }],
    }
    expect(() => solveFigure(approve(badDigest), FIGURE_ID, APPEARANCE_LAYOUT_PROVIDER)).toThrow()

    const withExtras = compiledFigure('appearance.view', {
      figure_type: 'appearance_view',
      appearance_views: {
        views: [
          { name: '主视图', body: '<rect x="0" y="0" width="10" height="10"/>', width_mm: 10, height_mm: 10 },
          { name: '后视图', body: '<rect x="0" y="0" width="8" height="6"/>', width_mm: 8, height_mm: 6 },
        ],
        extras: [{ name: '立体图', body: '<circle cx="1" cy="1" r="1"/>', width_mm: 5, height_mm: 5 }],
        caption_font_mm: 4,
      },
    })
    const extrasFigure = withExtras.figures[0]
    const extraView = extrasFigure?.views[2]
    if (extrasFigure === undefined || extraView === undefined) throw new Error('缺少附加视图')
    const { name: _extraName, ...unnamedExtra } = extraView
    const unnamedExtraPdir: PdirSemantic = {
      ...withExtras,
      figures: [{ ...extrasFigure, views: [...extrasFigure.views.slice(0, 2), unnamedExtra] }],
    }
    expect(() => solveFigure(approve(unnamedExtraPdir), FIGURE_ID, APPEARANCE_LAYOUT_PROVIDER)).toThrow(FigureSolverError)
  })
})
