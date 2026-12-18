/**
 * Graphviz `json` 输出的布局快照解析。
 *
 * Graphviz 自己决定节点与边的坐标；`json` 格式把最终绘制指令按点（pt）给出，
 * 包括节点轮廓多边形、圆/椭圆、贝塞尔路径、文字基线与箭头。本模块只把这些
 * 指令读成带类型的快照，不做毫米换算与归属判断：毫米与 PDIR-G 映射在
 * `solver/providers/graphviz.ts`，这样渲染器的输出是坐标的唯一来源。
 *
 * 返回值保持 Graphviz 的点坐标与 y 轴向上；`bounds` 用来做画布换算。未知绘制
 * 指令（颜色、字体声明等）忽略，已知指令缺字段或类型不符时 fail loud；轮廓的
 * 填充由大写/小写指令区分，线型由前导 `S` 指令保留。
 * @module @deepseek-ai/dsh-patent-tools/figure/primitives/graphviz-layout
 */

/** Graphviz 布局解析失败；调用方映射为求解失败。 */
export class GraphvizLayoutError extends Error {
  /**
   * @param message - 面向调用方的具体原因（含指令或字段位置）。
   */
  constructor(message: string) {
    super(message)
    this.name = 'GraphvizLayoutError'
  }
}

/** 点坐标（Graphviz 点单位，y 轴向上）。 */
export type GraphvizPoint = {
  readonly xPt: number
  readonly yPt: number
}

/** 文字对齐基准；对应 Graphviz `T` 指令的 `align`。 */
export type GraphvizTextAlign = 'l' | 'c' | 'r'

/** 一段文字：基线参考点、可见宽度与对齐方式。 */
export type GraphvizText = {
  readonly text: string
  readonly xPt: number
  readonly yPt: number
  readonly widthPt: number
  readonly align: GraphvizTextAlign
}

/** Graphviz 轮廓的填充与线型；由绘制指令大小写和 `S` 指令给出。 */
type GraphvizOutlineStyle = {
  readonly fill: 'solid' | 'none'
  readonly lineStyle: 'solid' | 'dashed' | 'dotted'
}

/** 一个轮廓绘制指令。 */
export type GraphvizOutline =
  | ({ readonly kind: 'polygon'; readonly points: readonly GraphvizPoint[] } & GraphvizOutlineStyle)
  | ({ readonly kind: 'polyline'; readonly points: readonly GraphvizPoint[] } & GraphvizOutlineStyle)
  | ({ readonly kind: 'ellipse'; readonly center: GraphvizPoint; readonly rxPt: number; readonly ryPt: number } & GraphvizOutlineStyle)
  | ({ readonly kind: 'bezier'; readonly points: readonly GraphvizPoint[] } & GraphvizOutlineStyle)

/** 一个 Graphviz 节点：DOT 节点 id、中心点与绘制结果。 */
export type GraphvizNode = {
  readonly id: string
  readonly center: GraphvizPoint
  readonly outlines: readonly GraphvizOutline[]
  readonly texts: readonly GraphvizText[]
}

/** 一条 Graphviz 边：DOT 端点 id 与绘制结果。 */
export type GraphvizEdge = {
  readonly tail: string
  readonly head: string
  readonly outlines: readonly GraphvizOutline[]
  readonly texts: readonly GraphvizText[]
}

/** 画布边界（点单位，y 轴向上）。 */
export type GraphvizBounds = {
  readonly x0Pt: number
  readonly y0Pt: number
  readonly x1Pt: number
  readonly y1Pt: number
}

/** 一张图的 Graphviz 布局快照。 */
export type GraphvizLayout = {
  readonly bounds: GraphvizBounds
  readonly nodes: readonly GraphvizNode[]
  readonly edges: readonly GraphvizEdge[]
}

/** 一个非数组对象。 */
type JsonRecord = Record<string, unknown>

/** 判断值是否为非数组对象。 */
function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 解析失败。 */
function fail(message: string): never {
  throw new GraphvizLayoutError(message)
}

/** 读取对象字段。 */
function requireRecord(value: unknown, what: string): JsonRecord {
  if (!isRecord(value)) fail(`${what}必须是对象`)
  return value
}

/** 读取字符串字段。 */
function requireString(record: JsonRecord, field: string, what: string): string {
  const value = record[field]
  if (typeof value !== 'string') fail(`${what}的 ${field} 必须是字符串`)
  return value
}

/** 读取数字字段。 */
function requireNumber(record: JsonRecord, field: string, what: string): number {
  const value = record[field]
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`${what}的 ${field} 必须是有限数`)
  return value
}

/** 读取可选绘制指令数组；字段缺失时为空数组。 */
function optionalArray(record: JsonRecord, field: string, what: string): readonly unknown[] {
  const value = record[field]
  if (value === undefined) return []
  if (!Array.isArray(value)) fail(`${what}的 ${field} 必须是数组`)
  return value
}

/** 读取一个坐标对。 */
function requirePoint(value: unknown, what: string): GraphvizPoint {
  if (!Array.isArray(value) || value.length !== 2) fail(`${what}必须是 [x, y] 两元素数组`)
  const entries = value as readonly unknown[]
  const xPt = entries[0]
  const yPt = entries[1]
  if (typeof xPt !== 'number' || typeof yPt !== 'number' || !Number.isFinite(xPt) || !Number.isFinite(yPt)) {
    fail(`${what}的坐标必须是有限数`)
  }
  return { xPt, yPt }
}

/** 读取点序列（至少两个点）。 */
function requirePoints(value: unknown, what: string): readonly GraphvizPoint[] {
  if (!Array.isArray(value)) fail(`${what}必须是数组`)
  if (value.length < 2) fail(`${what}至少需要两个点`)
  return value.map((point, index) => requirePoint(point, `${what}的第 ${String(index + 1)} 个点`))
}

/** 读取四元数字段（Graphviz 椭圆的 rect 为 `[cx, cy, rx, ry]`）。 */
function requireQuad(value: unknown, what: string): readonly [number, number, number, number] {
  if (!Array.isArray(value) || value.length !== 4) fail(`${what}必须是四元素数组`)
  const numbers = value.map((entry, index) => {
    if (typeof entry !== 'number' || !Number.isFinite(entry)) fail(`${what}的第 ${String(index + 1)} 项必须是有限数`)
    return entry
  })
  return [numbers[0] as number, numbers[1] as number, numbers[2] as number, numbers[3] as number]
}

/** 读取文字指令。 */
function requireText(record: JsonRecord, what: string): GraphvizText {
  const align = requireString(record, 'align', what)
  if (align !== 'l' && align !== 'c' && align !== 'r') fail(`${what}的 align 只能是 l、c 或 r：${align}`)
  const point = requirePoint(record.pt, `${what}的 pt`)
  return {
    text: requireString(record, 'text', what),
    xPt: point.xPt,
    yPt: point.yPt,
    widthPt: requireNumber(record, 'width', what),
    align,
  }
}

/** 解析 `S` 指令的线型名称；`bold` 等不影响线型的修饰按实线处理。 */
function graphvizLineStyle(style: string): GraphvizOutlineStyle['lineStyle'] {
  const tokens = style.toLowerCase().split(',').map(token => token.trim())
  if (tokens.includes('dashed')) return 'dashed'
  if (tokens.includes('dotted')) return 'dotted'
  return 'solid'
}

/** 解析一条绘制指令；未知指令返回空结果。 */
function parseOp(
  record: JsonRecord,
  op: string,
  what: string,
  lineStyle: GraphvizOutlineStyle['lineStyle'],
): { readonly outline?: GraphvizOutline; readonly text?: GraphvizText } {
  switch (op) {
    case 'p':
    case 'P':
      return {
        outline: {
          kind: 'polygon',
          points: requirePoints(record.points, `${what}的 points`),
          fill: op === 'P' ? 'solid' : 'none',
          lineStyle,
        },
      }
    case 'L':
      return {
        outline: {
          kind: 'polyline',
          points: requirePoints(record.points, `${what}的 points`),
          fill: 'none',
          lineStyle,
        },
      }
    case 'b':
    case 'B':
      return {
        outline: {
          kind: 'bezier',
          points: requirePoints(record.points, `${what}的 points`),
          fill: op === 'B' ? 'solid' : 'none',
          lineStyle,
        },
      }
    case 'e':
    case 'E': {
      const [xPt, yPt, rxPt, ryPt] = requireQuad(record.rect, `${what}的 rect`)
      return {
        outline: {
          kind: 'ellipse',
          center: { xPt, yPt },
          rxPt,
          ryPt,
          fill: op === 'E' ? 'solid' : 'none',
          lineStyle,
        },
      }
    }
    case 'T':
      return { text: requireText(record, what) }
    default:
      // 颜色、字体等指令不影响 PDIR-G 的几何与已记录的线型。
      return {}
  }
}

/** 一组绘制指令的几何结果。 */
type ParsedOps = {
  readonly outlines: readonly GraphvizOutline[]
  readonly texts: readonly GraphvizText[]
}

/** 依次解析多个绘制指令数组；每个数组的 `S` 指令只影响其后的轮廓。 */
function parseOps(record: JsonRecord, fields: readonly string[], what: string): ParsedOps {
  const outlines: GraphvizOutline[] = []
  const texts: GraphvizText[] = []
  for (const field of fields) {
    const ops = optionalArray(record, field, what)
    let lineStyle: GraphvizOutlineStyle['lineStyle'] = 'solid'
    ops.forEach((op, index) => {
      const opWhat = `${what}的 ${field} 第 ${String(index + 1)} 条指令`
      const opRecord = requireRecord(op, opWhat)
      const opName = requireString(opRecord, 'op', opWhat)
      if (opName === 'S') {
        lineStyle = graphvizLineStyle(requireString(opRecord, 'style', `${opWhat}的 S`))
        return
      }
      const parsed = parseOp(opRecord, opName, opWhat, lineStyle)
      if (parsed.outline !== undefined) outlines.push(parsed.outline)
      if (parsed.text !== undefined) texts.push(parsed.text)
    })
  }
  return { outlines, texts }
}

/** 解析节点中心点（`pos` 为 `x,y` 字符串）。 */
function parseCenter(record: JsonRecord, what: string): GraphvizPoint {
  const pos = requireString(record, 'pos', what)
  const match = /^\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*$/.exec(pos)
  if (match === null) fail(`${what}的 pos 不是 x,y 坐标：${pos}`)
  return { xPt: Number(match[1]), yPt: Number(match[2]) }
}

/** 解析画布边界。 */
function parseBounds(value: unknown): GraphvizBounds {
  if (typeof value !== 'string') fail('Graphviz 布局缺少 bb 字符串')
  const parts = value.split(',')
  if (parts.length !== 4) fail(`Graphviz 布局的 bb 不是四元组：${value}`)
  const numbers = parts.map((part, index) => {
    const parsed = Number(part)
    if (!Number.isFinite(parsed)) fail(`Graphviz 布局的 bb 第 ${String(index + 1)} 项不是有限数：${part}`)
    return parsed
  })
  const [x0Pt, y0Pt, x1Pt, y1Pt] = numbers
  return { x0Pt: x0Pt as number, y0Pt: y0Pt as number, x1Pt: x1Pt as number, y1Pt: y1Pt as number }
}

/** 解析节点数组并记住端点索引到 id 的映射。 */
function parseNodes(value: unknown): { readonly nodes: readonly GraphvizNode[]; readonly ids: readonly string[] } {
  if (!Array.isArray(value)) fail('Graphviz 布局的 objects 必须是数组')
  const ids: string[] = []
  const nodes = value.map((entry, index) => {
    const what = `Graphviz 节点 #${String(index + 1)}`
    const record = requireRecord(entry, what)
    const id = requireString(record, 'name', what)
    ids.push(id)
    const parsed = parseOps(record, ['_draw_', '_ldraw_'], what)
    return { id, center: parseCenter(record, what), outlines: parsed.outlines, texts: parsed.texts }
  })
  return { nodes, ids }
}

/** 解析边数组并把端点索引换回节点 id。 */
function parseEdges(value: unknown, ids: readonly string[]): readonly GraphvizEdge[] {
  if (!Array.isArray(value)) fail('Graphviz 布局的 edges 必须是数组')
  return value.map((entry, index) => {
    const what = `Graphviz 边 #${String(index + 1)}`
    const record = requireRecord(entry, what)
    const endpoint = (field: 'tail' | 'head'): string => {
      const endpointIndex = requireNumber(record, field, what)
      if (!Number.isInteger(endpointIndex) || endpointIndex < 0 || endpointIndex >= ids.length) {
        fail(`${what}的 ${field} 索引越界：${String(endpointIndex)}`)
      }
      return ids[endpointIndex] as string
    }
    const parsed = parseOps(record, ['_draw_', '_hdraw_', '_ldraw_'], what)
    return { tail: endpoint('tail'), head: endpoint('head'), outlines: parsed.outlines, texts: parsed.texts }
  })
}

/**
 * 解析 Graphviz `json` 输出。
 * @param text - 渲染器写出的 `json` 文本。
 * @returns 点单位、y 轴向上的节点、边与画布边界。
 * @throws GraphvizLayoutError 文本不是 JSON 对象、缺少 `bb`，或节点/边/绘制指令字段类型不符时。
 */
export function parseGraphvizLayout(text: string): GraphvizLayout {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    /* v8 ignore next -- JSON.parse 只抛 SyntaxError */
    fail(`Graphviz 布局不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
  }
  const record = requireRecord(parsed, 'Graphviz 布局')
  const bounds = parseBounds(record.bb)
  if (!(bounds.x1Pt > bounds.x0Pt) || !(bounds.y1Pt > bounds.y0Pt)) fail('Graphviz 布局的 bb 必须是非空矩形')
  const { nodes, ids } = parseNodes(record.objects)
  const edges = parseEdges(record.edges, ids)
  return { bounds, nodes, edges }
}
