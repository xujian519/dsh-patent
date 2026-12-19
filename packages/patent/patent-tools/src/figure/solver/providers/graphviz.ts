/**
 * Graphviz 图型的布局来源：把 Graphviz 的绘制结果回写为 PDIR-G 候选布局。
 *
 * 坐标只来自渲染器的 `json` 输出：节点中心、轮廓、文字基线与边路径按点换算
 * 为毫米，节点归部件、边归关系，中心点登记为逐视图锚点。这里不重新计算
 * 任何坐标，也不读旧工具输入；DOT 文本由 `graphviz-dot.ts` 从 PDIR-S 重建。
 * @module @deepseek-ai/dsh-patent-tools/figure/solver/providers/graphviz
 */

import type { DrawingTypeId, Geometry, GeometryTextAnchor, RelationId } from '@deepseek-ai/dsh-patent-core'
import type { GraphvizEdge, GraphvizLayout, GraphvizOutline, GraphvizText } from '../../primitives/graphviz-layout.ts'
import { relationIndex } from '../../pdir/shared.ts'
import { fmt } from '../../primitives/vector-figure.ts'
import type { LayoutAnchor, LayoutOwnerKey, LayoutPoint, VectorPrimitive } from '../../primitives/vector-layout.ts'
import { FigureSolverError } from '../contracts.ts'
import type { FigureLayout, FigureLayoutRequest } from '../contracts.ts'
import { primaryViewId, toFigureLayout } from './common.ts'
import type { LayoutRefs } from './common.ts'
import { blockDot, flowchartDot, hierarchyDot, stateDot } from './graphviz-dot.ts'
import type { GraphvizFigureOptions } from './graphviz-dot.ts'

/** 一毫米对应的 Graphviz 点单位（1 in = 72 pt = 25.4 mm）。 */
const MM_PER_PT = 25.4 / 72

/** 流程图规范图型 id。 */
export const FLOWCHART_TYPE_ID = 'software.flow'

/** 状态图规范图型 id。 */
export const STATE_TYPE_ID = 'software.state'

/** 框图规范图型 id。 */
export const BLOCK_TYPE_ID = 'system.block'

/** 组件层级图规范图型 id。 */
export const HIERARCHY_TYPE_ID = 'system.hierarchy'

/**
 * 一种 Graphviz 图型的布局来源：DOT 重建与布局回写。
 *
 * 渲染是部署能力（WASM 或 dot 子进程），因此本类型不持有渲染器；
 * `solveGraphvizFigure()` 负责调用渲染器并把结果交给 `capture`。
 */
export type GraphvizLayoutSource = {
  readonly typeId: DrawingTypeId
  /**
   * 从 PDIR-S 重建 DOT。
   * @param request - 图与案件级文档。
   * @param options - 字体族与字号。
   * @returns 可直接交给 Graphviz 的 DOT 文本。
   */
  readonly dot: (request: Omit<FigureLayoutRequest, 'style'>, options: GraphvizFigureOptions) => string
  /**
   * 把 Graphviz 的布局结果回写为毫米布局。
   * @param request - 图与案件级文档。
   * @param layout - 渲染器输出的点单位快照。
   * @returns 画布、图元与逐视图锚点。
   */
  readonly capture: (request: FigureLayoutRequest, layout: GraphvizLayout) => FigureLayout
}

/** 把点坐标换算为毫米 x（相对画布左边界）。 */
function xMm(layout: GraphvizLayout, xPt: number): number {
  return (xPt - layout.bounds.x0Pt) * MM_PER_PT
}

/** 把点坐标换算为毫米 y（Graphviz 的 y 轴向上，PDIR-G 的 y 轴向下）。 */
function yMm(layout: GraphvizLayout, yPt: number): number {
  return (layout.bounds.y1Pt - yPt) * MM_PER_PT
}

/** 换算一个点。 */
function pointOf(layout: GraphvizLayout, xPt: number, yPt: number): LayoutPoint {
  return { x: xMm(layout, xPt), y: yMm(layout, yPt) }
}

/** 把贝塞尔控制点序列转成 SVG 路径；最后一组不足三个控制点时按闭合曲线补回起点。 */
function bezierPath(points: readonly LayoutPoint[]): string {
  const first = points[0] as LayoutPoint
  if (points.length < 4) {
    return [`M ${fmt(first.x)} ${fmt(first.y)}`, ...points.slice(1).map(point => `L ${fmt(point.x)} ${fmt(point.y)}`)].join(' ')
  }
  const commands = [`M ${fmt(first.x)} ${fmt(first.y)}`]
  let index = 1
  while (index + 2 < points.length) {
    // 循环条件保证三个索引都在界内；readonly 数组在循环期间不会缩短。
    const firstControl = points[index] as LayoutPoint
    const secondControl = points[index + 1] as LayoutPoint
    const endControl = points[index + 2] as LayoutPoint
    commands.push(`C ${fmt(firstControl.x)} ${fmt(firstControl.y)} ${fmt(secondControl.x)} ${fmt(secondControl.y)} ${fmt(endControl.x)} ${fmt(endControl.y)}`)
    index += 3
  }
  if (index < points.length) {
    // 剩余 1 个控制点时三次曲线参数不足（C 需要两个控制点 + 终点），改用二次曲线；
    // 4 参数的 C 会被 SVG 解析器丢弃，该边从量测中消失。
    const firstRest = points[index] as LayoutPoint
    const secondRest = points[index + 1]
    if (secondRest === undefined) {
      commands.push(`Q ${fmt(firstRest.x)} ${fmt(firstRest.y)} ${fmt(first.x)} ${fmt(first.y)}`)
    } else {
      commands.push(
        `C ${fmt(firstRest.x)} ${fmt(firstRest.y)} ${fmt(secondRest.x)} ${fmt(secondRest.y)} `
        + `${fmt(first.x)} ${fmt(first.y)}`,
      )
    }
  }
  return commands.join(' ')
}

/** Graphviz 文字对齐到 PDIR-G 文字锚点的映射。 */
const TEXT_ANCHORS: Readonly<Record<GraphvizText['align'], GeometryTextAnchor>> = {
  l: 'start',
  c: 'middle',
  r: 'end',
}

/** 把椭圆轮廓转成圆或两段圆弧路径。 */
function ellipsePrimitive(
  outline: Extract<GraphvizOutline, { kind: 'ellipse' }>,
  owner: LayoutOwnerKey,
  layout: GraphvizLayout,
  role: Geometry['role'],
): VectorPrimitive {
  const center = pointOf(layout, outline.center.xPt, outline.center.yPt)
  const rx = outline.rxPt * MM_PER_PT
  const ry = outline.ryPt * MM_PER_PT
  const style = { fill: outline.fill, lineStyle: outline.lineStyle }
  if (Math.abs(rx - ry) < 1e-9) return { kind: 'circle', cx: center.x, cy: center.y, r: rx, owner, role, ...style }
  const d = [
    `M ${fmt(center.x - rx)} ${fmt(center.y)}`,
    `a ${fmt(rx)} ${fmt(ry)} 0 1 0 ${fmt(rx * 2)} 0`,
    `a ${fmt(rx)} ${fmt(ry)} 0 1 0 ${fmt(-rx * 2)} 0`,
  ].join(' ')
  return { kind: 'path', d, owner, role, ...style }
}

/** 把一个 Graphviz 轮廓转成毫米图元；填充与线型随轮廓一起保留。 */
function outlinePrimitive(
  outline: GraphvizOutline,
  owner: LayoutOwnerKey,
  layout: GraphvizLayout,
  role: Geometry['role'],
): VectorPrimitive {
  const style = { fill: outline.fill, lineStyle: outline.lineStyle }
  switch (outline.kind) {
    case 'polygon':
      return { kind: 'polygon', points: outline.points.map(point => pointOf(layout, point.xPt, point.yPt)), owner, role, ...style }
    case 'polyline':
      return { kind: 'polyline', points: outline.points.map(point => pointOf(layout, point.xPt, point.yPt)), owner, role, ...style }
    case 'ellipse':
      return ellipsePrimitive(outline, owner, layout, role)
    case 'bezier':
      return { kind: 'path', d: bezierPath(outline.points.map(point => pointOf(layout, point.xPt, point.yPt))), owner, role, ...style }
  }
}

/** 把一段文字转成毫米文字图元；原点取 Graphviz 给出的基线锚点。 */
function textPrimitive(
  text: GraphvizText,
  owner: LayoutOwnerKey,
  layout: GraphvizLayout,
  role: Geometry['role'],
): VectorPrimitive {
  return {
    kind: 'text',
    x: xMm(layout, text.xPt),
    y: yMm(layout, text.yPt),
    text: text.text,
    extra: '',
    owner,
    role,
    fill: 'solid',
    lineStyle: 'none',
    textAnchor: TEXT_ANCHORS[text.align],
    textDirection: 'horizontal',
  }
}

/** 关系端点键；同一对端点的并行边按声明顺序排队。 */
function relationKey(tail: string, head: string): string {
  return `${tail}\u0000${head}`
}

/** 按端点分组本图关系，保持图内关系顺序。 */
function relationQueues(request: FigureLayoutRequest): Map<string, RelationId[]> {
  const index = relationIndex(request.document)
  const queues = new Map<string, RelationId[]>()
  for (const id of request.figure.relations) {
    const relation = index.get(id)
    if (relation === undefined) throw new FigureSolverError('layout-invalid', `图引用的关系未登记：${id}`)
    const key = relationKey(String(relation.source), String(relation.target))
    const queue = queues.get(key)
    if (queue === undefined) queues.set(key, [id])
    else queue.push(id)
  }
  return queues
}

/** 取一条边对应的关系；端点没有剩余关系即布局与语义不一致。 */
function dequeueRelation(queues: Map<string, RelationId[]>, edge: GraphvizEdge): RelationId {
  const queue = queues.get(relationKey(edge.tail, edge.head))
  const id = queue?.shift()
  if (id === undefined) {
    throw new FigureSolverError('layout-invalid', `Graphviz 边没有对应的关系：${edge.tail} → ${edge.head}`)
  }
  return id
}

/** 断言所有关系都画成了边，避免 Graphviz 丢边后仍返回不完整几何。 */
function assertAllRelationsUsed(queues: Map<string, RelationId[]>): void {
  for (const [key, queue] of queues) {
    if (queue.length === 0) continue
    const endpoints = key.split('\u0000').join(' → ')
    throw new FigureSolverError('layout-invalid', `Graphviz 布局缺少关系的边：${endpoints}`)
  }
}

/**
 * 把 Graphviz 布局回写为 PDIR-G 候选布局。
 * @param request - 图与案件级文档。
 * @param layout - 渲染器输出的点单位快照。
 * @returns 毫米画布、图元与逐视图锚点。
 * @throws FigureSolverError 节点或边不属于本图、画布为空或关系未被画成边时。
 */
export function captureGraphvizLayout(request: FigureLayoutRequest, layout: GraphvizLayout): FigureLayout {
  const { figure } = request
  const refs: LayoutRefs = {
    figure,
    viewId: primaryViewId(figure),
    componentIds: figure.components,
    relationIds: figure.relations,
    annotationIds: [],
  }
  const componentSlots = new Map(figure.components.map((id, index) => [String(id), index]))
  const relationSlots = new Map(figure.relations.map((id, index) => [String(id), index]))
  const queues = relationQueues(request)
  const primitives: VectorPrimitive[] = []
  const anchors: LayoutAnchor[] = []
  const labels: string[] = []
  for (const node of layout.nodes) {
    const index = componentSlots.get(node.id)
    if (index === undefined) {
      throw new FigureSolverError('layout-invalid', `Graphviz 节点不属于本图：${node.id}`)
    }
    const owner: LayoutOwnerKey = { kind: 'component', index }
    for (const outline of node.outlines) primitives.push(outlinePrimitive(outline, owner, layout, 'outline'))
    for (const text of node.texts) {
      primitives.push(textPrimitive(text, owner, layout, 'numeral'))
      labels.push(text.text)
    }
    anchors.push({ owner, x: xMm(layout, node.center.xPt), y: yMm(layout, node.center.yPt) })
  }
  for (const edge of layout.edges) {
    const relationId = dequeueRelation(queues, edge)
    const index = relationSlots.get(String(relationId))
    // relationSlots 覆盖 figure.relations，dequeueRelation 只返回其中的 id。
    /* v8 ignore next -- relationSlots 覆盖 figure.relations 的全部 id */
    if (index === undefined) throw new FigureSolverError('layout-invalid', `关系未登记在本图：${relationId}`)
    const owner: LayoutOwnerKey = { kind: 'relation', index }
    for (const outline of edge.outlines) primitives.push(outlinePrimitive(outline, owner, layout, 'edge'))
    for (const text of edge.texts) {
      primitives.push(textPrimitive(text, owner, layout, 'numeral'))
      labels.push(text.text)
    }
  }
  assertAllRelationsUsed(queues)
  const widthMm = (layout.bounds.x1Pt - layout.bounds.x0Pt) * MM_PER_PT
  const heightMm = (layout.bounds.y1Pt - layout.bounds.y0Pt) * MM_PER_PT
  if (!(widthMm > 0) || !(heightMm > 0)) {
    throw new FigureSolverError('layout-invalid', `Graphviz 布局的画布为空：${String(widthMm)}×${String(heightMm)} 毫米`)
  }
  return toFigureLayout({ widthMm, heightMm, strokeWidthMm: request.style.style.lineWidthsMm.outline, primitives, labels, anchors }, refs)
}

/** 一个 Graphviz 图型的布局来源登记项。 */
function source(
  typeId: DrawingTypeId,
  dot: GraphvizLayoutSource['dot'],
): GraphvizLayoutSource {
  return { typeId, dot, capture: captureGraphvizLayout }
}

/** 流程图布局来源。 */
export const FLOWCHART_LAYOUT_SOURCE: GraphvizLayoutSource = source(FLOWCHART_TYPE_ID, flowchartDot)

/** 状态图布局来源。 */
export const STATE_LAYOUT_SOURCE: GraphvizLayoutSource = source(STATE_TYPE_ID, stateDot)

/** 框图布局来源。 */
export const BLOCK_LAYOUT_SOURCE: GraphvizLayoutSource = source(BLOCK_TYPE_ID, blockDot)

/** 组件层级图布局来源。 */
export const HIERARCHY_LAYOUT_SOURCE: GraphvizLayoutSource = source(HIERARCHY_TYPE_ID, hierarchyDot)

/** 已登记的 Graphviz 图型布局来源；模板与原始 DOT 保持不透明通路。 */
export const GRAPHVIZ_LAYOUT_SOURCES: readonly GraphvizLayoutSource[] = [
  FLOWCHART_LAYOUT_SOURCE,
  STATE_LAYOUT_SOURCE,
  BLOCK_LAYOUT_SOURCE,
  HIERARCHY_LAYOUT_SOURCE,
]

/** 按图型 id 查找布局来源。 */
const SOURCES: ReadonlyMap<DrawingTypeId, GraphvizLayoutSource> = new Map(
  GRAPHVIZ_LAYOUT_SOURCES.map(entry => [entry.typeId, entry]),
)

/**
 * 取 Graphviz 图型的布局来源。
 * @param typeId - 注册表规范图型 id。
 * @returns 已登记的来源；模板、原始 DOT 与直绘图型返回 undefined。
 */
export function graphvizLayoutSourceFor(typeId: DrawingTypeId): GraphvizLayoutSource | undefined {
  return SOURCES.get(typeId)
}
