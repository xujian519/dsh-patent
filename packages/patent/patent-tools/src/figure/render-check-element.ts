/**
 * SVG 元素解释：属性与样式取值、变换与帧、单个元素的几何提取。
 *
 * 这是 `render-check-scan` 的纯函数层；文档序遍历、文字收集与未量测记账留在
 * `render-check-scan.ts`。
 * @module @deepseek-ai/dsh-patent-tools/figure/render-check-element
 */

import type { GlyphTextAnchor } from './glyph-box.ts'
import { MM_PER_USER_UNIT, parseLengthMm, parseLengthUser, svgAttribute } from './svg-viewport.ts'

/**
 * 圆与椭圆的折线近似边数：内接多边形的最大径向误差约 0.9%，足以量测描边与包围盒。
 * DXF 导出用同一边数识别圆，改这里时两边一起改。
 */
export const CIRCLE_GON_SEGMENTS = 24
/** 曲线折线化的递归上限。再分下去弦高仍超差时停在这一层。 */
const CURVE_FLATTEN_DEPTH = 16
/** 定义容器：其子元素只被引用而不直接渲染，整段跳过（`<use>` 引用单独报未量测）。 */
const DEFINITION_CONTAINERS = new Set([
  'defs', 'clippath', 'mask', 'marker', 'pattern', 'symbol', 'filter', 'lineargradient', 'radialgradient',
])

/** 二维点（用户单位）。 */
export type Point = readonly [number, number]
/** 线段（用户单位）。 */
export type Segment = { readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number }
/** 顶点表（用户单位）。 */
export type Poly = readonly Point[]
/** 子路径：顶点序列与是否闭合（闭合子路径隐含最后一点回到首点）。 */
export type SubPath = { readonly points: Poly; readonly closed: boolean }
/** 仿射矩阵 `[a b c d e f]`：`x' = a·x + c·y + e`、`y' = b·x + d·y + f`（SVG `matrix()` 同序）。 */
export type Matrix = readonly [number, number, number, number, number, number]

/**
 * 语义分组：Graphviz 把节点与边各自包在 `<g class="node|edge">` 内，节点标签与
 * 节点轮廓、边标签与边路径因此同组。复核据此区分「同一语义元素内部的排版贴靠」
 * 与「跨元素的真实压线」。
 */
export type ScanGroup = { readonly id: number; readonly kind: 'node' | 'edge' }

/** 元素按文档序应用后的帧：变换与继承来的样式取值。 */
export type Frame = {
  readonly matrix: Matrix
  readonly strokeWidthMm: number
  readonly stroked: boolean
  /** 该元素的不透明填充被视为遮挡面（白填充）；自祖先继承，`fill: none` 起算为假。 */
  readonly occludes: boolean
  /** 继承来的区域填充（非 none、非白）。根元素未声明填充时为 false。 */
  readonly regionFill: boolean
  /** 继承来的填充规则；仅识别 `evenodd`，其余按 SVG 默认 nonzero。 */
  readonly fillRule?: 'evenodd'
  /** 继承来的黑色实心填充（涂黑剖视）；用于文字压盖判定。 */
  readonly solidInk: boolean
  /** 字号（用户单位；绘制时按帧矩阵换算到毫米）。 */
  readonly fontSizeUser: number
  /** `text-anchor`（自祖先继承，取值经白名单校验）。 */
  readonly textAnchor: GlyphTextAnchor
  /** 位于不直接渲染的定义容器内、或 `display: none`：子树整体跳过。 */
  readonly skip: boolean
  /** 所属语义分组：`<g class="node|edge">` 建立，后代继承；无分组时为 undefined。 */
  readonly group?: ScanGroup
  /** 绘图侧线段角色（`data-dsh-role`）：元素自身声明，后代 `<g>` 继承；无标记时为 undefined。 */
  readonly role?: string
}

/** 图元的几何：认识的图形给出子路径，其余元素无几何。 */
export type ElementGeometry =
  | { readonly kind: 'paths'; readonly subpaths: readonly SubPath[] }
  | { readonly kind: 'none' }

/** 无几何的图元（自闭合标记与解析失败共用）。 */
const NO_GEOMETRY: ElementGeometry = { kind: 'none' }
/** 单位矩阵。 */
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0]

/**
 * 读取元素的表现属性原文（与根视口共用单/双引号、大小写与名称边界规则）。
 * @param tag - 标签原文。
 * @param name - 属性名。
 * @returns 属性值；未声明时 undefined。
 */
export function attr(tag: string, name: string): string | undefined {
  return svgAttribute(tag, name)
}

/** 归一 CSS 关键字：去注释、去 `!important`、去首尾空白并 ASCII 小写；不用于颜色、URL 或字体名取值。 */
function cssKeyword(raw: string): string {
  return raw.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/!\s*important\s*$/i, '').trim().toLowerCase()
}

/**
 * 读取行内 `style` 里的声明值（`style="fill:none;stroke-width:0.5"`）。
 * 行内样式优先于表现属性（CSS 层叠），同一属性的重复声明以后写者为准，`!important` 优先；
 * 取值一律经本函数再回落属性。
 * @param tag - 标签原文。
 * @param property - CSS 属性名（不区分大小写）。
 * @returns 声明值；未声明时 undefined。
 */
function styleValue(tag: string, property: string): string | undefined {
  const style = attr(tag, 'style')
  if (style === undefined) return undefined
  let winner: { readonly value: string; readonly important: boolean } | undefined
  for (const declaration of style.split(';')) {
    const colon = declaration.indexOf(':')
    if (colon < 0) continue
    if (declaration.slice(0, colon).trim().toLowerCase() !== property) continue
    let value = declaration.slice(colon + 1).trim()
    const importantMatch = /!\s*important\s*$/i.exec(value)
    const important = importantMatch !== null
    if (importantMatch !== null) value = value.slice(0, importantMatch.index).trim()
    if (value === '') continue
    if (winner !== undefined && winner.important && !important) continue
    winner = { value, important }
  }
  return winner?.value
}

/**
 * 读取行内 `style` 或表现属性（样式优先）。
 * @param tag - 标签原文。
 * @param name - 属性名。
 * @returns 取值；均未声明时 undefined。
 */
export function styled(tag: string, name: string): string | undefined {
  return styleValue(tag, name) ?? attr(tag, name)
}

/** 解析长度属性为用户单位：无单位/px 直接取值，物理单位经共享长度解析换算；百分比与非法文本返回 undefined。 */
function numValue(raw: string | undefined): number | undefined {
  return raw === undefined ? undefined : parseLengthUser(raw)
}

/**
 * 读取数值属性（行内 `style` 优先）。
 * @param tag - 标签原文。
 * @param name - 属性名。
 * @returns 数值；缺失、百分比或非法文本时 undefined。
 */
export function num(tag: string, name: string): number | undefined {
  return numValue(styled(tag, name))
}

/**
 * `font-size` 取值 → 用户单位长度。
 *
 * 无单位与 `px` 即用户单位（SVG 1.1 起 1 px = 1 用户单位）；`em` 与 `%` 相对父级字号；
 * `mm`/`cm`/`in`/`pt`/`pc` 按 CSS 的 96 dpi 折算成用户单位（本机 Inkscape 1.4.4 实测：
 * 1:1 毫米文档里 `font-size="3.5mm"` 与 `font-size="13.23px"` 量出同一字高，两者都是
 * 13.23 用户单位）；`ex`/`ch`/`rem` 与视口单位需要字体度量或视口尺寸，无法在矢量源上解析。
 * @param raw - `font-size` 属性原文。
 * @param parentUser - 父级字号（用户单位），供 `em`/`%` 解析。
 * @returns 字号（用户单位）；无法解析时 undefined（调用方按父级字号估算并记未量测）。
 */
function fontSizeUser(raw: string, parentUser: number): number | undefined {
  const match = /^\s*(-?\d+(?:\.\d+)?)\s*([a-z%]*)\s*$/i.exec(raw)
  if (match === null) return undefined
  const value = Number(match[1])
  if (!Number.isFinite(value) || value <= 0) return undefined
  /* v8 ignore next -- the unit group always participates. */
  switch ((match[2] ?? '').toLowerCase()) {
    case '':
    case 'px':
      return value
    case 'em':
      return value * parentUser
    case '%':
      return (value / 100) * parentUser
    default: {
      const mm = parseLengthMm(raw)
      return mm === undefined ? undefined : mm / MM_PER_USER_UNIT
    }
  }
}

/** `text-anchor` 取值 → 对齐方式；白名单之外的取值按未声明处理（沿用父级）。 */
function textAnchorValue(raw: string | undefined): GlyphTextAnchor | undefined {
  if (raw === undefined) return undefined
  switch (cssKeyword(raw)) {
    case 'start':
      return 'start'
    case 'middle':
      return 'middle'
    case 'end':
      return 'end'
    default:
      return undefined
  }
}

/** 显式填充是否要在 DXF 里记成「未写入填充」。none、透明和白不算。 */
function regionPaint(raw: string): boolean {
  const value = cssKeyword(raw).replace(/\s+/g, '')
  if (value === 'none' || value === 'transparent') return false
  if (value === 'white' || value === '#fff' || value === '#ffffff' || value === 'rgb(255,255,255)' || value === 'rgb(100%,100%,100%)') return false
  return true
}

/**
 * `fill` 是否是纯黑实心填充：只用于识别涂黑区域对文字的覆盖。
 * @param raw - `fill` 属性原文（行内 `style` 优先，调用方已取值）。
 * @returns 纯黑填充时 true。
 */
function solidInkFill(raw: string): boolean {
  const value = cssKeyword(raw).replace(/\s+/g, '')
  return value === '#000000' || value === '#000' || value === 'black'
    || value === 'rgb(0,0,0)' || value === 'rgb(0%,0%,0%)'
}

/** 元素声明的填充规则；缺省时继承父帧，只识别 `evenodd`。 */
function inheritedFillRule(
  raw: string | undefined,
  parent: 'evenodd' | undefined,
): 'evenodd' | undefined {
  if (raw === undefined) return parent
  return cssKeyword(raw) === 'evenodd' ? 'evenodd' : undefined
}

/**
 * `fill` 取值是否是遮挡面：不透明且为白的填充。
 *
 * 只认白：附图是单色线图，白填充是唯一的「遮住下面已画的东西」用法；彩色填充在
 * 本包的两条绘制通路里都不出现，把它也算作遮挡面会在别的用途上误删真缺陷。
 * @param raw - `fill` 属性原文（行内 `style` 优先，调用方已取值）。
 * @returns 遮挡时 true；`none`/`transparent`、彩色、渐变引用与未声明时为 false。
 */
function occludingFill(raw: string | undefined): boolean {
  /* v8 ignore next -- childFrame calls this only when a fill value is declared. */
  if (raw === undefined) return false
  const value = cssKeyword(raw).replace(/\s+/g, '')
  return value === 'white' || value === '#fff' || value === '#ffffff'
    || value === 'rgb(255,255,255)' || value === 'rgb(100%,100%,100%)'
}

/** SVG 数字字面量（允许符号、小数与指数）。 */
const SVG_NUMBER_SOURCE = '[-+]?(?:\\d*\\.\\d+|\\d+\\.?)(?:[eE][-+]?\\d+)?'
/** `stroke-dasharray` 的逗号-空白列表文法；空项、连续逗号与前后逗号均不合法。 */
const DASH_PATTERN = new RegExp(`^${SVG_NUMBER_SOURCE}(?:(?:\\s*,\\s*|\\s+)${SVG_NUMBER_SOURCE})*$`)

/**
 * 从指定下标读取一个有限 SVG 数值 token。
 * @param source - 原文。
 * @param index - 起始下标。
 * @param pattern - 带 `y` 标志的数值正则。
 * @returns 数值与其后下标；无匹配或非有限数时 undefined。
 */
function readNumberToken(
  source: string,
  index: number,
  pattern: RegExp,
): { readonly value: number; readonly end: number } | undefined {
  pattern.lastIndex = index
  const match = pattern.exec(source)
  if (match === null) return undefined
  const value = Number(match[0])
  if (!Number.isFinite(value)) return undefined
  return { value, end: pattern.lastIndex }
}

/**
 * `stroke-dasharray` 取值 → 虚线段长（用户单位）。
 * @param raw - 属性原文。
 * @returns 段长序列；未声明、`none`、取值非法或全为 0（等于实线）时 undefined。
 */
export function dashPatternUser(raw: string | undefined): readonly number[] | undefined {
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  if (trimmed.toLowerCase() === 'none' || !DASH_PATTERN.test(trimmed)) return undefined
  const parts = trimmed.split(/\s*,\s*|\s+/).map(Number)
  if (parts.some(value => !Number.isFinite(value) || value < 0)) return undefined
  if (parts.every(value => value === 0)) return undefined
  // 奇数个取值按 SVG 规则重复一遍：8 2 0.4 等价于 8 2 0.4 8 2 0.4。
  return parts.length % 2 === 1 ? [...parts, ...parts] : parts
}

/** 矩阵复合：先 `inner` 后 `outer`。 */
function multiply(outer: Matrix, inner: Matrix): Matrix {
  return [
    outer[0] * inner[0] + outer[2] * inner[1],
    outer[1] * inner[0] + outer[3] * inner[1],
    outer[0] * inner[2] + outer[2] * inner[3],
    outer[1] * inner[2] + outer[3] * inner[3],
    outer[0] * inner[4] + outer[2] * inner[5] + outer[4],
    outer[1] * inner[4] + outer[3] * inner[5] + outer[5],
  ]
}

/**
 * 点经矩阵变换到根坐标系。
 * @param matrix - 累计变换。
 * @param point - 原坐标（用户单位）。
 * @returns 根坐标系下的点。
 */
export function mapPoint(matrix: Matrix, point: Point): Point {
  return [
    matrix[0] * point[0] + matrix[2] * point[1] + matrix[4],
    matrix[1] * point[0] + matrix[3] * point[1] + matrix[5],
  ]
}

/**
 * 矩阵的平均缩放 `√|det|`：长度（线宽）按它换算到根坐标系。
 * @param matrix - 累计变换。
 * @returns 平均缩放系数。
 */
export function scaleOf(matrix: Matrix): number {
  return Math.sqrt(Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]))
}

/**
 * 单个变换函数的矩阵；函数名未知或参数个数非法时 undefined。
 * @param name - 函数名（区分大小写，SVG 变换函数恒为大写敏感的字面名）。
 * @param args - 已解析的数值参数。
 * @returns 该函数的矩阵；不可识别时 undefined。
 */
function transformStep(name: string, args: readonly number[]): Matrix | undefined {
  const value = (index: number): number => args[index] as number
  switch (name) {
    case 'translate':
      if (args.length !== 1 && args.length !== 2) return undefined
      return [1, 0, 0, 1, value(0), args[1] ?? 0]
    case 'scale':
      if (args.length !== 1 && args.length !== 2) return undefined
      return [value(0), 0, 0, args[1] ?? value(0), 0, 0]
    case 'rotate': {
      if (args.length !== 1 && args.length !== 3) return undefined
      const radians = (value(0) * Math.PI) / 180
      const rotation: Matrix = [Math.cos(radians), Math.sin(radians), -Math.sin(radians), Math.cos(radians), 0, 0]
      if (args.length === 1) return rotation
      const centre: Matrix = [1, 0, 0, 1, value(1), value(2)]
      const back: Matrix = [1, 0, 0, 1, -value(1), -value(2)]
      return multiply(multiply(centre, rotation), back)
    }
    case 'matrix':
      if (args.length !== 6) return undefined
      return [value(0), value(1), value(2), value(3), value(4), value(5)]
    default:
      return undefined
  }
}

/** 变换函数名与数值的粘性词法器。 */
const TRANSFORM_NAME = /[a-zA-Z]+/y
const TRANSFORM_NUMBER = new RegExp(SVG_NUMBER_SOURCE, 'y')

/**
 * 解析 `transform` 属性：完整消费 `translate`/`scale`/`rotate`/`matrix` 的函数序列复合。
 * @param text - 属性原文；未声明时为 undefined。
 * @returns 矩阵；含未知函数、参数个数或数值非法、未闭合括号或尾随垃圾时为 undefined（该元素未量测）。
 */
function parseTransform(text: string | undefined): Matrix | undefined {
  if (text === undefined) return IDENTITY
  if (text.trim() === '') return IDENTITY
  let index = 0
  const skipWhitespace = (): void => {
    while (index < text.length && /\s/.test(text.charAt(index))) index += 1
  }
  const parseArguments = (): number[] | undefined => {
    const args: number[] = []
    skipWhitespace()
    if (text.charAt(index) === ')') {
      index += 1
      return args
    }
    for (;;) {
      const token = readNumberToken(text, index, TRANSFORM_NUMBER)
      if (token === undefined) return undefined
      args.push(token.value)
      index = token.end
      const beforeSpace = index
      skipWhitespace()
      const spaced = index > beforeSpace
      if (index >= text.length) return undefined
      const next = text.charAt(index)
      if (next === ')') {
        index += 1
        return args
      }
      if (next === ',') {
        index += 1
        skipWhitespace()
        if (index >= text.length || text.charAt(index) === ')' || text.charAt(index) === ',') return undefined
        continue
      }
      if (!spaced) return undefined
    }
  }
  let matrix = IDENTITY
  let first = true
  for (;;) {
    skipWhitespace()
    if (!first) {
      if (index >= text.length) return matrix
      if (text.charAt(index) === ',') {
        index += 1
        skipWhitespace()
        if (index >= text.length || text.charAt(index) === ',') return undefined
      }
    } else if (text.charAt(index) === ',') {
      return undefined
    }
    first = false
    TRANSFORM_NAME.lastIndex = index
    const name = TRANSFORM_NAME.exec(text)
    if (name === null) return undefined
    index = TRANSFORM_NAME.lastIndex
    skipWhitespace()
    if (text.charAt(index) !== '(') return undefined
    index += 1
    const args = parseArguments()
    if (args === undefined) return undefined
    const step = transformStep(name[0], args)
    if (step === undefined) return undefined
    matrix = multiply(matrix, step)
  }
}

/** 路径命令与其参数（`d` 中显式写出的命令各成一组）。 */
type PathGroup = { readonly name: string; readonly args: readonly number[] }

/** 各路径命令的参数个数（小写名）。 */
const PATH_ARITY: Record<string, number> = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 }

/** 路径解析结果：子路径与是否按端点弦近似（只有未给折线公差时为 true）。 */
type PathData = { readonly subpaths: readonly SubPath[]; readonly approximate: boolean }

/** SVG 路径命令字母。`e`/`E` 只作十进制指数，不能切成命令。 */
const PATH_COMMAND = /[a-df-zA-DF-Z]/
/** 路径数值（粘性）：整数/小数加可选十进制指数，与 SVG 数字文法一致。 */
const PATH_NUMBER = /[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/y
/** 路径数值之间的分隔符。 */
const PATH_SEPARATOR = /[\s,]/

/**
 * 把 `d` 切成命令组：每个命令字母带其后的数值，命令前出现裸数值或参数非数值时 undefined。
 *
 * 不用「字母 + 非字母」的正则切分：TechDraw 会写出 `1.5e-05` 这类指数记法，把 `e`
 * 当成命令会让整条路径不可量测。
 * @param source - 已去首尾空白的 `d` 原文。
 * @returns 命令组；无法切分时 undefined。
 */
function pathGroups(source: string): PathGroup[] | undefined {
  const groups: PathGroup[] = []
  let index = 0
  /** 跳过数值/命令之间的空白与逗号。 */
  const skipSeparators = (): void => {
    while (index < source.length && PATH_SEPARATOR.test(source.charAt(index))) index += 1
  }
  while (index < source.length) {
    const name = source.charAt(index)
    if (!PATH_COMMAND.test(name)) return undefined
    index += 1
    const args: number[] = []
    for (;;) {
      skipSeparators()
      if (index >= source.length) break
      if (PATH_COMMAND.test(source.charAt(index))) break
      const token = readNumberToken(source, index, PATH_NUMBER)
      if (token === undefined) return undefined
      args.push(token.value)
      index = token.end
    }
    groups.push({ name, args })
  }
  return groups
}

/** 点到弦的距离。弦退化为点时改为到该点的距离。 */
function distanceToChord(point: Point, start: Point, end: Point): number {
  const dx = end[0] - start[0]
  const dy = end[1] - start[1]
  const length = Math.hypot(dx, dy)
  if (length === 0) return Math.hypot(point[0] - start[0], point[1] - start[1])
  return Math.abs(dx * (start[1] - point[1]) - dy * (start[0] - point[0])) / length
}

function midpoint(a: Point, b: Point): Point {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
}

/** 关于 `about` 的反射点。平滑曲线的第一控制点用它。 */
function reflectPoint(point: Point, about: Point): Point {
  return [2 * about[0] - point[0], 2 * about[1] - point[1]]
}

/**
 * 三次贝塞尔折线化：控制点到弦的距离超过 `tolerance` 时用 de Casteljau 对分。
 * 结果不含起点，含终点。
 */
function flattenCubic(p0: Point, p1: Point, p2: Point, p3: Point, tolerance: number, depth: number, out: Point[]): void {
  const flat = distanceToChord(p1, p0, p3) <= tolerance && distanceToChord(p2, p0, p3) <= tolerance
  if (depth >= CURVE_FLATTEN_DEPTH || flat) {
    out.push(p3)
    return
  }
  const p01 = midpoint(p0, p1)
  const p12 = midpoint(p1, p2)
  const p23 = midpoint(p2, p3)
  const p012 = midpoint(p01, p12)
  const p123 = midpoint(p12, p23)
  const mid = midpoint(p012, p123)
  flattenCubic(p0, p01, p012, mid, tolerance, depth + 1, out)
  flattenCubic(mid, p123, p23, p3, tolerance, depth + 1, out)
}

/** 二次贝塞尔折线化。结果不含起点，含终点。 */
function flattenQuadratic(p0: Point, p1: Point, p2: Point, tolerance: number, depth: number, out: Point[]): void {
  if (depth >= CURVE_FLATTEN_DEPTH || distanceToChord(p1, p0, p2) <= tolerance) {
    out.push(p2)
    return
  }
  const p01 = midpoint(p0, p1)
  const p12 = midpoint(p1, p2)
  const mid = midpoint(p01, p12)
  flattenQuadratic(p0, p01, mid, tolerance, depth + 1, out)
  flattenQuadratic(mid, p12, p2, tolerance, depth + 1, out)
}

function vectorAngle(ux: number, uy: number, vx: number, vy: number): number {
  const dot = ux * vx + uy * vy
  const length = Math.hypot(ux, uy) * Math.hypot(vx, vy)
  /* v8 ignore next -- 半径为正且两端点不同时，两条弧向量都不是零 */
  if (length === 0) return 0
  const raw = dot / length
  /* v8 ignore next -- 端点参数换算不会得到大于 1 的余弦 */
  const cosine = raw > 1 ? 1 : Math.max(-1, raw)
  const angle = Math.acos(cosine)
  return ux * vy - uy * vx < 0 ? -angle : angle
}

/**
 * SVG 弧（端点参数）折线化。半径为 0 或端点重合时按规范退化为到终点的直线。
 * 结果不含起点，含终点，写入 `out`。段数不超过 `2 ** CURVE_FLATTEN_DEPTH`，
 * 极小公差不会拆出无界点列。
 */
function flattenArc(
  start: Point,
  end: Point,
  rx: number,
  ry: number,
  phiDeg: number,
  large: boolean,
  sweep: boolean,
  tolerance: number,
  out: Point[],
): void {
  if (!(rx > 0) || !(ry > 0) || (start[0] === end[0] && start[1] === end[1])) {
    out.push(end)
    return
  }
  const phi = (phiDeg * Math.PI) / 180
  const cosPhi = Math.cos(phi)
  const sinPhi = Math.sin(phi)
  const dx = (start[0] - end[0]) / 2
  const dy = (start[1] - end[1]) / 2
  const x1p = cosPhi * dx + sinPhi * dy
  const y1p = -sinPhi * dx + cosPhi * dy
  const radii = Math.hypot(x1p / rx, y1p / ry)
  const radiusScale = radii > 1 ? radii : 1
  const scaledRx = rx * radiusScale
  const scaledRy = ry * radiusScale
  const rxSq = scaledRx * scaledRx
  const rySq = scaledRy * scaledRy
  const x1pSq = x1p * x1p
  const y1pSq = y1p * y1p
  const numer = rxSq * rySq - rxSq * y1pSq - rySq * x1pSq
  const denom = rxSq * y1pSq + rySq * x1pSq
  /* v8 ignore next -- 两端点相同已在上面退化为直线，分母不会是 0 */
  const safe = denom === 0 ? 0 : Math.max(0, numer / denom)
  const coef = (large === sweep ? -1 : 1) * Math.sqrt(safe)
  const cxp = coef * (scaledRx * y1p) / scaledRy
  const cyp = coef * (-scaledRy * x1p) / scaledRx
  const cx = cosPhi * cxp - sinPhi * cyp + (start[0] + end[0]) / 2
  const cy = sinPhi * cxp + cosPhi * cyp + (start[1] + end[1]) / 2
  const theta1 = vectorAngle(1, 0, (x1p - cxp) / scaledRx, (y1p - cyp) / scaledRy)
  let delta = vectorAngle((x1p - cxp) / scaledRx, (y1p - cyp) / scaledRy, (-x1p - cxp) / scaledRx, (-y1p - cyp) / scaledRy)
  if (!sweep && delta > 0) delta -= 2 * Math.PI
  else if (sweep && delta < 0) delta += 2 * Math.PI
  const radius = Math.min(scaledRx, scaledRy)
  const chord = 1 - tolerance / radius
  /* v8 ignore next -- 走到这里时半径大于公差，弦高余弦落在 (-1, 1] */
  const clamped = chord > 1 || chord < -1 ? Math.max(-1, Math.min(1, chord)) : chord
  const maxStep = radius <= tolerance ? Math.PI / 8 : 2 * Math.acos(clamped)
  const steps = Math.min(
    1 << CURVE_FLATTEN_DEPTH,
    Math.max(1, Math.ceil(Math.abs(delta) / Math.max(maxStep, 1e-6))),
  )
  for (let index = 1; index <= steps; index += 1) {
    const theta = theta1 + (delta * index) / steps
    const cosTheta = Math.cos(theta)
    const sinTheta = Math.sin(theta)
    out.push([
      cx + scaledRx * cosTheta * cosPhi - scaledRy * sinTheta * sinPhi,
      cy + scaledRx * cosTheta * sinPhi + scaledRy * sinTheta * cosPhi,
    ])
  }
}

/**
 * 解析 `<path>` 的 `d`：支持 M/L/H/V/Z（含相对形式与隐式重复）。
 * 未给 `toleranceUser` 时，曲线命令 C/S/Q/T/A 只取末点连弦并置 `approximate`。
 * 给了公差时折成弦高不超过该用户单位的折线，且不再标记近似。
 * @param d - `d` 属性原文。
 * @param toleranceUser - 曲线弦高上限（用户单位）；缺省则只取端点并按端点弦近似。
 * @returns 子路径与近似标记；无法解析时 undefined。
 */
function parsePathData(d: string, toleranceUser?: number): PathData | undefined {
  const groups = pathGroups(d.trim())
  if (groups === undefined) return undefined
  const subpaths: SubPath[] = []
  let points: Point[] = []
  let start: Point = [0, 0]
  let current: Point = [0, 0]
  let lastCubic: Point = [0, 0]
  let lastQuad: Point = [0, 0]
  let approximate = false

  /** 收束当前子路径（顶点不足两个时丢弃）。 */
  const flush = (closed: boolean): void => {
    if (points.length >= 2) subpaths.push({ points, closed })
    points = []
  }
  /** 数值参数取绝对或相对坐标下的目标点（`x`/`y` 为该命令的坐标分量）。 */
  const target = (relative: boolean, x: number, y: number): Point =>
    relative ? [current[0] + x, current[1] + y] : [x, y]
  const value = (group: PathGroup, index: number): number => group.args[index] as number
  const remember = (point: Point): void => {
    lastCubic = point
    lastQuad = point
  }

  for (const group of groups) {
    const lower = group.name.toLowerCase()
    const arity = PATH_ARITY[lower]
    if (arity === undefined) return undefined
    // 命令字母小写 = 相对坐标；同时也决定 M 的后续坐标对按 L 处理。
    const relative = group.name === lower
    if (arity === 0) {
      if (group.args.length !== 0) return undefined
      flush(true)
      current = start
      remember(current)
      continue
    }
    if (group.args.length === 0 || group.args.length % arity !== 0) return undefined
    for (let offset = 0; offset < group.args.length; offset += arity) {
      // M 的后续坐标对按 L 处理（SVG 的隐式重复规则）。
      const command = lower === 'm' && offset > 0 ? 'l' : lower
      const chunk = { name: group.name, args: group.args.slice(offset, offset + arity) }
      if (command === 'm') {
        flush(false)
        start = target(relative, value(chunk, 0), value(chunk, 1))
        current = start
        points = [start]
        remember(current)
        continue
      }
      if (points.length === 0) points = [current]
      if (command === 'l') current = target(relative, value(chunk, 0), value(chunk, 1))
      // H/V 只给一个坐标，另一个分量必须保持不动——走 target 会在绝对形式下把
      // 另一个分量当成 0，之后的相对命令全部从错误的位置累加（Inkscape 的文字
      // 轮廓路径里就混着单个绝对 H/V，量出来的墨迹框会跑到画布外）。
      else if (command === 'h') current = [relative ? current[0] + value(chunk, 0) : value(chunk, 0), current[1]]
      else if (command === 'v') current = [current[0], relative ? current[1] + value(chunk, 0) : value(chunk, 0)]
      else {
        const origin = current
        const endIndex = arity - 2
        const end = target(relative, value(chunk, endIndex), value(chunk, endIndex + 1))
        if (toleranceUser === undefined) {
          // 曲线命令：只取末点（最后两个参数），曲率本身不量测。
          approximate = true
          current = end
          points.push(current)
        } else {
          const samples: Point[] = []
          if (command === 'c') {
            const c1 = target(relative, value(chunk, 0), value(chunk, 1))
            const c2 = target(relative, value(chunk, 2), value(chunk, 3))
            flattenCubic(origin, c1, c2, end, toleranceUser, 0, samples)
            lastCubic = c2
            lastQuad = end
          } else if (command === 's') {
            const c1 = reflectPoint(lastCubic, origin)
            const c2 = target(relative, value(chunk, 0), value(chunk, 1))
            flattenCubic(origin, c1, c2, end, toleranceUser, 0, samples)
            lastCubic = c2
            lastQuad = end
          } else if (command === 'q') {
            const c1 = target(relative, value(chunk, 0), value(chunk, 1))
            flattenQuadratic(origin, c1, end, toleranceUser, 0, samples)
            lastQuad = c1
            lastCubic = end
          } else if (command === 't') {
            const c1 = reflectPoint(lastQuad, origin)
            flattenQuadratic(origin, c1, end, toleranceUser, 0, samples)
            lastQuad = c1
            lastCubic = end
          } else {
            const large = value(chunk, 3)
            const sweep = value(chunk, 4)
            flattenArc(
              origin,
              end,
              Math.abs(value(chunk, 0)),
              Math.abs(value(chunk, 1)),
              value(chunk, 2),
              large === 1,
              sweep === 1,
              toleranceUser,
              samples,
            )
            lastCubic = end
            lastQuad = end
          }
          for (const sample of samples) points.push(sample)
          current = end
        }
        if (toleranceUser === undefined) remember(current)
        continue
      }
      points.push(current)
      remember(current)
    }
  }
  flush(false)
  return { subpaths, approximate }
}

/** 解析 `points` 属性：坐标为成对数值且不少于 `minimum` 个顶点。 */
function parsePoints(raw: string | undefined, minimum: number): Poly | undefined {
  if (raw === undefined) return undefined
  const numbers = raw.trim().split(/[\s,]+/).filter(part => part !== '').map(Number)
  if (numbers.length % 2 !== 0) return undefined
  const points: Point[] = []
  for (let index = 0; index < numbers.length; index += 2) {
    points.push([numbers[index] as number, numbers[index + 1] as number])
  }
  if (points.length < minimum) return undefined
  return points.every(point => Number.isFinite(point[0]) && Number.isFinite(point[1])) ? points : undefined
}

/**
 * 圆/椭圆的折线近似（{@link CIRCLE_GON_SEGMENTS} 个顶点，首顶点在 +x 轴上）。
 * @param cx - 圆心 x。
 * @param cy - 圆心 y。
 * @param rx - 横向半径。
 * @param ry - 纵向半径。
 * @returns 顶点表。
 */
function ellipsePoints(cx: number, cy: number, rx: number, ry: number): Point[] {
  const points: Point[] = []
  for (let index = 0; index < CIRCLE_GON_SEGMENTS; index += 1) {
    const radians = (index * 2 * Math.PI) / CIRCLE_GON_SEGMENTS
    points.push([cx + rx * Math.cos(radians), cy + ry * Math.sin(radians)])
  }
  return points
}

/** 读取可缺省坐标：缺省按 0，声明了非法长度时记录未量测原因并返回 undefined。 */
function optionalNum(
  tag: string,
  name: string,
  note: (reason: string) => void,
  element: string,
): number | undefined {
  const raw = styled(tag, name)
  if (raw === undefined) return 0
  const value = numValue(raw)
  if (value === undefined) note(`\`<${element}>\` 的 ${name} 不是合法长度，该图元的几何未量测`)
  return value
}

/**
 * 元素的几何：认识的图形元素给出子路径（坐标原始，未变换）。
 * @param name - 元素名（小写）。
 * @param tag - 标签原文。
 * @param note - 记录未量测原因的收集器。
 * @param toleranceUser - 曲线弦高上限（用户单位）；缺省时曲线只取端点。
 * @returns 子路径或「无几何」。
 */
export function geometryOf(
  name: string,
  tag: string,
  note: (reason: string) => void,
  toleranceUser?: number,
): ElementGeometry {
  switch (name) {
    case 'line': {
      const x1 = num(tag, 'x1')
      const y1 = num(tag, 'y1')
      const x2 = num(tag, 'x2')
      const y2 = num(tag, 'y2')
      if (x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined) {
        note('`<line>` 缺少端点坐标，该图元的几何未量测')
        return NO_GEOMETRY
      }
      return { kind: 'paths', subpaths: [{ points: [[x1, y1], [x2, y2]], closed: false }] }
    }
    case 'polyline':
    case 'polygon': {
      const points = parsePoints(attr(tag, 'points'), name === 'polygon' ? 3 : 2)
      if (points === undefined) {
        note(`\`<${name}>\` 的 points 顶点不足或含非数值，该图元的几何未量测`)
        return NO_GEOMETRY
      }
      return { kind: 'paths', subpaths: [{ points, closed: name === 'polygon' }] }
    }
    case 'rect': {
      const width = num(tag, 'width')
      const height = num(tag, 'height')
      if (width === undefined || height === undefined || width <= 0 || height <= 0) {
        note('`<rect>` 缺少正的 width/height，该图元的几何未量测')
        return NO_GEOMETRY
      }
      const x = optionalNum(tag, 'x', note, 'rect')
      if (x === undefined) return NO_GEOMETRY
      const y = optionalNum(tag, 'y', note, 'rect')
      if (y === undefined) return NO_GEOMETRY
      return { kind: 'paths', subpaths: [{ points: [[x, y], [x + width, y], [x + width, y + height], [x, y + height]], closed: true }] }
    }
    case 'circle': {
      const radius = num(tag, 'r')
      if (radius === undefined || radius <= 0) {
        note('`<circle>` 缺少正的 r，该图元的几何未量测')
        return NO_GEOMETRY
      }
      const cx = optionalNum(tag, 'cx', note, 'circle')
      if (cx === undefined) return NO_GEOMETRY
      const cy = optionalNum(tag, 'cy', note, 'circle')
      if (cy === undefined) return NO_GEOMETRY
      const points = ellipsePoints(cx, cy, radius, radius)
      return { kind: 'paths', subpaths: [{ points, closed: true }] }
    }
    case 'ellipse': {
      const rx = num(tag, 'rx')
      const ry = num(tag, 'ry')
      if (rx === undefined || ry === undefined || rx <= 0 || ry <= 0) {
        note('`<ellipse>` 缺少正的 rx/ry，该图元的几何未量测')
        return NO_GEOMETRY
      }
      const cx = optionalNum(tag, 'cx', note, 'ellipse')
      if (cx === undefined) return NO_GEOMETRY
      const cy = optionalNum(tag, 'cy', note, 'ellipse')
      if (cy === undefined) return NO_GEOMETRY
      const points = ellipsePoints(cx, cy, rx, ry)
      return { kind: 'paths', subpaths: [{ points, closed: true }] }
    }
    case 'path': {
      const d = attr(tag, 'd')
      if (d === undefined) {
        note('`<path>` 缺少 d，该路径的几何未量测')
        return NO_GEOMETRY
      }
      const parsed = parsePathData(d, toleranceUser)
      if (parsed === undefined) {
        note('路径 `d` 含无法解析的命令，该路径的几何未量测')
        return NO_GEOMETRY
      }
      if (parsed.approximate) note('路径含曲线命令（C/S/Q/T/A），曲线段按端点弦近似量测')
      return parsed.subpaths.length === 0 ? NO_GEOMETRY : { kind: 'paths', subpaths: parsed.subpaths }
    }
    default:
      return NO_GEOMETRY
  }
}

/** 从 `class` 属性识别 Graphviz 的语义分组；其他 `<g>` 不建立分组。 */
function groupKindOf(className: string | undefined): 'node' | 'edge' | undefined {
  if (className === undefined) return undefined
  const tokens = className.trim().split(/\s+/)
  if (tokens.includes('node')) return 'node'
  if (tokens.includes('edge')) return 'edge'
  return undefined
}

/**
 * 子元素的帧：变换与继承来的样式属性覆盖父帧（行内 `style` 优先于表现属性）；
 * 不可识别的 `transform` 返回 undefined（该子树整体未量测）。
 * @param parent - 父元素的帧。
 * @param name - 元素名（小写）。
 * @param tag - 标签原文。
 * @param note - 记录未量测原因的收集器。
 * @param nextGroupId - 分配语义分组号的计数器。
 * @returns 该元素的帧；变换不可识别时 undefined。
 */
export function childFrame(
  parent: Frame,
  name: string,
  tag: string,
  note: (reason: string) => void,
  nextGroupId: () => number,
): Frame | undefined {
  const transform = parseTransform(styled(tag, 'transform'))
  if (transform === undefined) return undefined
  const groupKind = name === 'g' ? groupKindOf(attr(tag, 'class')) : undefined
  const group = groupKind === undefined ? parent.group : { id: nextGroupId(), kind: groupKind }
  const role = attr(tag, 'data-dsh-role') ?? parent.role
  const stroke = styled(tag, 'stroke')
  const fill = styled(tag, 'fill')
  const regionFill = fill === undefined ? parent.regionFill : regionPaint(fill)
  const fillRuleRaw = styled(tag, 'fill-rule')
  const fillRule = inheritedFillRule(fillRuleRaw, parent.fillRule)
  const solidInk = fill === undefined ? parent.solidInk : solidInkFill(fill)
  const rawFontSize = styled(tag, 'font-size')
  const rawStrokeWidth = styled(tag, 'stroke-width')
  const strokeWidth = numValue(rawStrokeWidth)
  if (rawStrokeWidth !== undefined && strokeWidth === undefined) {
    note('`stroke-width` 不是合法长度，按父级线宽估算')
  }
  let fontSize = parent.fontSizeUser
  if (rawFontSize !== undefined) {
    const resolved = fontSizeUser(rawFontSize, parent.fontSizeUser)
    if (resolved === undefined) {
      note('`font-size` 用了需要字体度量或视口的单位（ex/ch/rem/视口单位等），该文字按父级字号估算')
    } else {
      fontSize = resolved
    }
  }
  return {
    matrix: multiply(parent.matrix, transform),
    strokeWidthMm: strokeWidth ?? parent.strokeWidthMm,
    stroked: stroke === undefined ? parent.stroked : cssKeyword(stroke) !== 'none',
    occludes: fill === undefined ? parent.occludes : occludingFill(fill),
    regionFill,
    ...(fillRule === undefined ? {} : { fillRule }),
    solidInk,
    fontSizeUser: fontSize,
    textAnchor: textAnchorValue(styled(tag, 'text-anchor')) ?? parent.textAnchor,
    // `display: none` 的子树不渲染：既不算墨迹，也不再逐元素记为未量测。
    skip: parent.skip || cssKeyword(styled(tag, 'display') ?? '') === 'none' || DEFINITION_CONTAINERS.has(name),
    ...(group === undefined ? {} : { group }),
    ...(role === undefined ? {} : { role }),
  }
}
