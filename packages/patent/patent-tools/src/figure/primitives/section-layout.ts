/**
 * 剖视图与剖面线（纯函数，无 IO）：把被剖切零件的闭合轮廓与剖面线参数生成为
 * 毫米画布上的黑色描边片段与图面词语。
 *
 * 依据（现行条文与标准）：
 * - 《专利审查指南》第一部分第一章 4.3：「剖面图中的剖面线不得妨碍附图标记线
 *   和主线条的清楚识别。」——剖面线一律用细实线，轮廓与剖切位置线用粗实线，
 *   线宽相差一倍；文字元素在全部线条之后绘制。
 * - GB/T 4457.5《机械制图 剖面区域的表示法》：剖面线为与水平线成 45° 的细实线，
 *   同一零件间距相等、方向一致；相邻零件的剖面线方向相反或间距不等，以免把
 *   相邻零件读成一个整体。
 * - 引线标号：数字落在零件轮廓之外，引线自零件上的指称点引出并止于数字外框，
 *   故数字不被线条贯穿；一个零件由多个轮廓拼成时也只标一处（见 {@link SectionLabel}）。
 * - 中心线：轴类零件的轴线用细点划线，随图形一起缩放（见 {@link SectionCenterline}）。
 *
 * 剖面线裁剪按 even-odd 求交：取平行线族的法向距离 c，对多边形的每条边按「两端
 * 点是否落在 c 的同一侧」（严格小于判定的异或）判交；交点沿线向排序后两两配对，
 * 只绘制落在多边形内部的线段。恰落在采样线上的顶点按「线上方」计，与相邻边不
 * 重复计数。
 *
 * 这套裁剪对**带孔的零件轮廓不适用**：它把每个多边形当独立闭合区域求交，孔环因此
 * 会被当成又一块材料。带孔的零件要由调用方按区域（材料外环 + 孔环）算好剖面线，
 * 用 {@link SectionPart.hatchSegments} 给出；本模块只画出它们，并把孔环当轮廓一并
 * 落图（见 {@link SectionPart.holes}）。
 * @module @deepseek-ai/dsh-patent-tools/figure/primitives/section-layout
 */

import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { DrawingStyle, ResolvedStyle, TerminalRule, TerminalStyle } from './drawing-style.ts'
import { MECHANICAL_TERMINAL_RULE } from '../drawing-type.ts'
import { resolveDrawingStyle } from '../style.ts'
import { dashDotSegments as dashDotGeometry, ringSegments, segmentDistance } from './geometry.ts'
import { glyphBox, leaderEnd } from './glyph-box.ts'
import { locateMaterialRegion } from './material-region.ts'
import { boundsOfPoints, formatMm as fmt, type MmPoint } from './mm-primitives.ts'
import { solveTerminal } from './terminal.ts'
import type {
  TerminalFinding,
  TerminalGeometry,
  TerminalSegment,
} from './terminal.ts'
import { escapeXmlAttribute, VectorFigureError } from './vector-figure.ts'
import type { LayoutAnchor, LayoutOwnerKey, VectorLayout, VectorPrimitive } from './vector-layout.ts'
import { DEFAULT_HATCH, DEFAULT_LEADER, DEFAULT_TYPE_FONTS } from '../style-defaults.ts'
import type { AnnotationId, ComponentId, FigureId, ViewId } from '@deepseek-ai/dsh-patent-core'

/** 剖面线参数：45° 细实线；相邻零件方向相反或间距不等以区分（GB/T 4457.5 实践）。 */
type HatchSpec = {
  /** 与水平线夹角（度），默认 45。 */
  angleDeg?: number
  /** 剖面线间距（毫米），默认 3。 */
  spacingMm?: number
  /** 方向：'forward'（左上→右下）或 'backward'（左下→右上），默认 forward。 */
  direction?: 'forward' | 'backward'
}

/** 线段（毫米，视图帧坐标：x 向右、y 向下）。 */
type SectionSegment = {
  /** 起点。 */
  readonly from: readonly [number, number]
  /** 终点。 */
  readonly to: readonly [number, number]
  /** 图元归属；旧 SVG 通路不填。 */
  readonly owner?: LayoutOwnerKey
}

/** 被剖切的零件：闭合轮廓 + 剖面线；`hatch: 'none'` 表示该轮廓不打剖面线。 */
type SectionPart = {
  /**
   * 同一零件的多个轮廓共用的分组标识：同组轮廓与孔环共用同一个 `data-dsh-hatch-group`，
   * 渲染复核不比较组内剖面线取向、不判组内叠压。省略时本 `parts` 项与其孔环自成一件。
   */
  partGroup?: string
  /**
   * 图面标号（阿拉伯数字）：数字落在该轮廓包围盒右上角之外，自轮廓重心引一条细实线
   * 到数字外框 —— 剖面线与沿中线的中心线因此都不穿过数字（《专利审查指南》第一部分
   * 第一章 4.3）。本字段是图面槽位，不是零件名槽位：非标号文本由工具输入边界剔除，
   * 多轮廓零件用 {@link SectionLabel} 指定唯一标号落点。
   */
  label?: string
  /** 闭合多边形顶点（毫米，至少 3 个，自动闭合）。 */
  outline: readonly (readonly [number, number])[]
  /**
   * 该零件轮廓内的孔（毫米，各至少 3 个顶点，隐式闭合）：孔环与 {@link SectionPart.outline}
   * 同属一个零件，用同一线宽画出并落在同一剖面线分组内，但孔里不打剖面线。
   *
   * 给了孔就必须同时用 {@link SectionPart.hatchSegments} 给出剖面线段：本模块的裁剪按单个
   * 多边形求交，对带孔区域会把孔里也打上剖面线，故不带孔区域那条老路会显式报错而非画出错图。
   */
  holes?: readonly (readonly (readonly [number, number])[])[]
  /**
   * 已算好的剖面线段（毫米，视图帧）：给出时直接落图，不再按 {@link SectionPart.outline} 裁剪。
   * 必须与 {@link SectionPart.hatch} 同时给出且不是 `'none'` —— `hatch` 没有值或为 `'none'` 时
   * 无法说明这些线段属于哪种剖面，剖面线分组与渲染复核也无法把它和轮廓/孔环归为一件。
   */
  hatchSegments?: readonly SectionSegment[]
  /**
   * 剖面线参数；`'none'` 表示该轮廓不是被剖切的实体（引线、轴线、非剖切件），只画轮廓。
   * 缺省时按 45°/3 毫米打剖面线 —— 调用方若只想画轮廓必须显式写 `'none'`。
   */
  hatch?: HatchSpec | 'none' | 'solid'
  /**
   * 该零件轮廓的粗实线线宽（毫米）；缺省用 {@link SectionDiagramInput.strokeWidthMm}。
   * 同一张图里薄壁件加粗、或让某一零件轮廓更醒目时用它。
   */
  strokeWidthMm?: number
}

/**
 * 附图标记（引线标号）：数字落在零件轮廓之外，引线自零件上的指称点引出。
 *
 * 引线只画到数字外框边，因此数字不会被线条贯穿；落点由调用方给出，故一个零件由
 * 多个轮廓拼成时也只画一处标号（零件本体轮廓的 `label` 会画在每个轮廓的重心上）。
 */
type SectionLabel = {
  /** 标号文本（写入图面的阿拉伯数字）。 */
  text: string
  /** 数字视觉中心落点（毫米）。 */
  at: readonly [number, number]
  /**
   * 引线起点：零件上的指称点（毫米）；给出时自该点画一条细实线到数字外框边。
   *
   * 起点必须唯一属于一个零件的材料区域：轮廓边与孔边算材料边界，孔内、全部区域之外
   * 或同时落在多个零件内报 `invalid_input`。
   */
  from?: readonly [number, number]
}

/** 中心线（细点划线）：轴类零件的轴线，不是被剖切的实体。 */
type SectionCenterline = {
  /** 中心线起点（毫米）。 */
  from: readonly [number, number]
  /** 中心线终点（毫米）。 */
  to: readonly [number, number]
}

/**
 * 断裂线（折断线）：长零件省略中段时，在被断开的两端各画一条细实线。
 *
 * 本模块只画断口标记，不切断零件轮廓——调用方把零件拆成两段轮廓分别给出，断口之间
 * 留出省略区。
 */
export type SectionBreakLine = {
  /** 断口起点（毫米）。 */
  from: readonly [number, number]
  /** 断口终点（毫米）：与起点不同，方向即断口横跨方向。 */
  to: readonly [number, number]
  /** 线型：锯齿（默认）或波浪。 */
  style?: 'zigzag' | 'wavy' | undefined
  /** 齿高/波幅（毫米），默认 {@link DEFAULT_BREAK_AMPLITUDE_MM}；须为正数。 */
  amplitudeMm?: number | undefined
  /** 锯齿数/波数，默认按断口长度每 {@link BREAK_TOOTH_SPACING_MM} 毫米一个（至少 2）。 */
  teeth?: number | undefined
}

/** 断裂线齿高/波幅默认值（毫米）。 */
const DEFAULT_BREAK_AMPLITUDE_MM = 1.5

/** 断裂线默认齿距（毫米）：断口长度除以它取整得到默认齿数。 */
const BREAK_TOOTH_SPACING_MM = 3

/** 剖切位置符号（剖切位置线 + 投射方向箭头 + 字母）。 */
export type CuttingMark = {
  /** 剖切标记字母（如 'A'）。 */
  id: string
  /** 剖切位置线起点/终点（毫米）。 */
  from: readonly [number, number]
  to: readonly [number, number]
  /** 箭头（投射方向）指向：屏幕坐标的绝对方向（x 向右、y 向下，'up' 即 -y）。 */
  arrow: 'left' | 'right' | 'up' | 'down'
}

/** 剖视图输入。 */
export type SectionDiagramInput = {
  /** 外轮廓（毫米，自动闭合）；缺省或空数组表示只画零件。 */
  outline?: readonly (readonly [number, number])[]
  /** 被剖切零件（至少一个）。 */
  parts: readonly SectionPart[]
  /** 引线标号（0 个或多个）：数字在零件轮廓之外，引线自零件引出。 */
  labels?: readonly SectionLabel[]
  /** 中心线（0 条或多条）：细点划线，画在零件之前、不参与剖面线。 */
  centerlines?: readonly SectionCenterline[]
  /** 剖切位置符号（0 个或多个）。 */
  cuttingMarks?: readonly CuttingMark[]
  /** 断裂线（0 条或多条）：细实线，标记长零件省略段的两端。 */
  breakLines?: readonly SectionBreakLine[]
  /** 图面字号（毫米），默认 3.5（附图标记与剖切字母同用）。 */
  labelFontSizeMm?: number
  /** 轮廓与剖切位置线的粗实线线宽（毫米），默认 0.5；零件自己的 `strokeWidthMm` 优先。 */
  strokeWidthMm?: number
  /** 剖面线、中心线与引线的细实线线宽（毫米），默认 0.25。 */
  thinStrokeWidthMm?: number
  /** 画布留白（毫米），默认 4。 */
  paddingMm?: number
  /**
   * 引线走廊净距（毫米），默认 `0.5`（与引线标号放置净距同一部署口径）。
   *
   * 全部引线排布完成后，距任一条引线小于该值的剖面线段被剔除：剖面线不得妨碍
   * 附图标记线的清楚识别（《专利审查指南》第一部分第一章 4.3）。`0` 关闭剔除。
   */
  leaderClearanceMm?: number
  /** 端子规则与尺寸；缺省取 `mechanical.section` 的规则与解析后体例的兜底、尺寸。 */
  terminal?: SectionTerminalOptions
}

/** 剖视图的端子选型输入：图型规则、体例兜底与尺寸（毫米）。 */
export type SectionTerminalOptions = {
  readonly rule: TerminalRule
  readonly fallback: TerminalStyle
  readonly metrics: DrawingStyle['terminal']['metrics']
}

/** 二维点（毫米）。 */
type Point = MmPoint

/** 文本锚点水平对齐方式。 */
type TextAnchor = 'start' | 'middle' | 'end'

/** 已解析的剖面线参数（缺省值已填入）。 */
type ResolvedHatch = {
  readonly angleDeg: number
  readonly spacingMm: number
  readonly direction: 'forward' | 'backward'
}

/** 平行线族的单位法向与单位线向。 */
type HatchAxes = { readonly normal: Point; readonly along: Point }

/** 剖切位置符号的几何（原始坐标）。 */
type CuttingMarkGeometry = {
  /** 剖切位置线（两端各外延 {@link MARK_EXTEND_MM} 后落箭头）。 */
  readonly positionLine: SectionSegment
  /** 两端箭头折线（尖端指向投射方向）。 */
  readonly arrowHeads: readonly (readonly Point[])[]
  /** 两端字母锚点。 */
  readonly labelAnchors: readonly Point[]
  /** 字母水平对齐。 */
  readonly labelAnchor: TextAnchor
}

/** 一个待绘制的轮廓：顶点、线宽与（同一零件轮廓与孔环共用的）分组号。 */
type PolygonDraw = {
  readonly points: readonly Point[]
  /** 该轮廓的线宽（毫米）。 */
  readonly strokeMm: number
  /** 同一零件轮廓与孔环共用的分组号；undefined 时该轮廓自成一组。 */
  readonly hatchGroup: number | undefined
  /** 图元归属；旧 SVG 通路不填。 */
  readonly owner?: LayoutOwnerKey
}

/** 待绘制文字（基线锚点、对齐方式与字号）。 */
type DiagramText = {
  readonly text: string
  readonly at: Point
  readonly anchor: TextAnchor
  readonly fontSizeMm: number
  /** 图元归属；旧 SVG 通路不填。 */
  readonly owner?: LayoutOwnerKey
}

/** 包围盒（原始坐标，毫米）。 */

/**
 * 可指定的线宽下限（毫米）：GB/T 4457.4 要求「应避免采用 0.18 mm 以下的图线宽度」
 * （图样复制后不可辨）。调用方给的线宽低于此值即报错，而不是画出一张印不出来的图。
 */
const MIN_STROKE_MM = 0.18
/** 默认剖面线角度（度）：未给 `hatch` 的轮廓按它打剖面线；与体例基线同源。 */
export const DEFAULT_HATCH_ANGLE_DEG = DEFAULT_HATCH.angleDeg
/** 默认剖面线间距（毫米）：与 {@link DEFAULT_HATCH_ANGLE_DEG} 同源，两处不得各写一份。 */
export const DEFAULT_HATCH_SPACING_MM = DEFAULT_HATCH.spacingMm
/** 剖面线间距下界（毫米）：更密的线在印刷尺寸下不可辨，只会堆出不可渲染的路径。 */
export const MIN_HATCH_SPACING_MM = 0.01
/** 单块轮廓的剖面线上限；超过即按参数错误拒绝，而不是把循环成本交给渲染器。 */
const MAX_HATCH_LINES = 10_000
/** 默认画布留白（毫米）。 */
const DEFAULT_PADDING_MM = 4
/** 剖切位置线两端外延长度（毫米）：箭头落在外延段上，不压零件轮廓。 */
const MARK_EXTEND_MM = 3
/** 箭头长度（毫米）。 */
const ARROW_LENGTH_MM = 2.5
/** 箭头半宽（毫米）。 */
const ARROW_HALF_WIDTH_MM = 1
/** 字母到箭头尖端的间隙（毫米）。 */
const MARK_LABEL_GAP_MM = 1.5
/** 基准图面字号（毫米）：文本基线比例按它归一，体例字号只影响实际绘制。 */
const DEFAULT_LABEL_FONT_SIZE_MM = DEFAULT_TYPE_FONTS.bodyMm
/**
 * 零件名外置时的间隙（字号倍数）：自轮廓包围盒的右上角向上、向右各取两倍字号，
 * 文字占位框（半宽按内容宽度的一半、基线以上 0.75 字号）因此整体落在轮廓之外，剖面线与
 * 沿中线的中心线都不压字。
 */
const LABEL_OUTSIDE_GAP_FACTOR = 2
/**
 * 默认字号下的文本基线相对锚点的下沉量（毫米，约 0.35 字号，使文字视觉垂直居中）；
 * 其他字号按比例缩放，故默认字号下的图面坐标不随本参数引入而变化。
 */
const TEXT_BASELINE_DROP_MM = 1.2
/** 退化线段阈值（毫米）：两交点距离不超过它时不画。 */
const MIN_SEGMENT_MM = 1e-9

/** 允许的剖面线方向。 */
const HATCH_DIRECTIONS: readonly ('forward' | 'backward')[] = ['forward', 'backward']

/** 投射方向箭头的单位向量（屏幕坐标）。 */
const ARROW_VECTORS: Record<CuttingMark['arrow'], Point> = {
  left: [-1, 0],
  right: [1, 0],
  up: [0, -1],
  down: [0, 1],
}

/** 投射方向对应的字母水平对齐（左右向让位给箭头，上下向居中）。 */
const ARROW_LABEL_ANCHORS: Record<CuttingMark['arrow'], TextAnchor> = {
  left: 'end',
  right: 'start',
  up: 'middle',
  down: 'middle',
}

/**
 * 校验坐标有限。
 * @param point - 待校验点。
 * @param subject - 报错用主体名（如「零件 #1 轮廓」）。
 * @throws VectorFigureError('invalid_input') 任一坐标非有限数时。
 */
function assertFinitePoint(point: Point, subject: string): void {
  if (!Number.isFinite(point[0]) || !Number.isFinite(point[1])) {
    throw new VectorFigureError('invalid_input', `${subject}坐标必须是有限数：(${String(point[0])}, ${String(point[1])})`)
  }
}

/**
 * 校验闭合多边形顶点：不少于 3 个且坐标有限。
 * @param points - 多边形顶点（隐式闭合）。
 * @param subject - 报错用主体名。
 * @throws VectorFigureError('invalid_input') 顶点不足或坐标非有限数时。
 */
function assertPolygon(points: readonly Point[], subject: string): void {
  if (points.length < 3) {
    throw new VectorFigureError('invalid_input', `${subject}至少需要 3 个顶点，实际 ${points.length} 个`)
  }
  for (const point of points) assertFinitePoint(point, subject)
}

/**
 * 校验剖切位置符号：字母非空、两端点坐标有限且不重合。
 * @param mark - 待校验符号。
 * @throws VectorFigureError('invalid_input') 校验不通过时。
 */
function assertCuttingMark(mark: CuttingMark): void {
  if (mark.id.trim() === '') {
    throw new VectorFigureError('invalid_input', '剖切标记字母不能为空')
  }
  assertFinitePoint(mark.from, '剖切位置线起点')
  assertFinitePoint(mark.to, '剖切位置线终点')
  if (mark.from[0] === mark.to[0] && mark.from[1] === mark.to[1]) {
    throw new VectorFigureError('invalid_input', `剖切位置线两端点不能重合：(${String(mark.from[0])}, ${String(mark.from[1])})`)
  }
}

/**
 * 校验中心线：两端点坐标有限且不重合。
 * @param centerline - 待校验中心线。
 * @throws VectorFigureError('invalid_input') 校验不通过时。
 */
function assertCenterline(centerline: SectionCenterline): void {
  assertFinitePoint(centerline.from, '中心线起点')
  assertFinitePoint(centerline.to, '中心线终点')
  if (centerline.from[0] === centerline.to[0] && centerline.from[1] === centerline.to[1]) {
    throw new VectorFigureError('invalid_input', `中心线两端点不能重合：(${String(centerline.from[0])}, ${String(centerline.from[1])})`)
  }
}

/**
 * 生成断裂线的折线顶点：锯齿按齿数交替偏到两侧，波浪按正弦取样。
 *
 * 两端点不做偏移，使断口线起止于零件被断开的位置；幅度与齿数都校验为正，
 * 零长度断口直接报错，避免画出一条不可见的标记。
 * @param line - 断裂线参数。
 * @param index - 在输入数组中的序号（用于错误信息）。
 * @returns 折线顶点（毫米）。
 * @throws VectorFigureError('invalid_input') 端点重合、幅度非正或齿数小于 2 时。
 */
function breakLinePoints(line: SectionBreakLine, index: number): Point[] {
  const subject = `断裂线 #${index + 1} `
  assertFinitePoint(line.from, `${subject}起点`)
  assertFinitePoint(line.to, `${subject}终点`)
  const dx = line.to[0] - line.from[0]
  const dy = line.to[1] - line.from[1]
  const length = Math.hypot(dx, dy)
  if (length === 0) throw new VectorFigureError('invalid_input', `${subject}两端点不能重合`)
  const amplitude = line.amplitudeMm ?? DEFAULT_BREAK_AMPLITUDE_MM
  if (!Number.isFinite(amplitude) || amplitude <= 0) {
    throw new VectorFigureError('invalid_input', `${subject}齿高必须为正数：${String(amplitude)}`)
  }
  const teeth = line.teeth ?? Math.max(2, Math.round(length / BREAK_TOOTH_SPACING_MM))
  if (!Number.isInteger(teeth) || teeth < 2) {
    throw new VectorFigureError('invalid_input', `${subject}齿数必须是不小于 2 的整数：${String(teeth)}`)
  }
  // 单位轴与左法向：偏移沿法向取正负。
  const ux = dx / length
  const uy = dy / length
  const nx = -uy
  const ny = ux
  const zigzag = (line.style ?? 'zigzag') === 'zigzag'
  // 锯齿：每齿两段、交替偏向两侧；波浪：正弦取样，两端点 sin(0)=sin(2π·teeth)=0 自然落在断口线上。
  const steps = zigzag ? teeth * 2 : Math.max(32, teeth * 8)
  const points: Point[] = []
  for (let step = 0; step <= steps; step += 1) {
    const t = step / steps
    const sign = zigzag
      ? (step === 0 || step === steps ? 0 : (step % 2 === 0 ? -1 : 1))
      : Math.sin(2 * Math.PI * teeth * t)
    points.push([line.from[0] + dx * t + nx * amplitude * sign, line.from[1] + dy * t + ny * amplitude * sign])
  }
  return points
}

/**
 * 解析图面字号（毫米）：缺省 3.5，必须为正有限数。
 * @param fontSizeMm - 传入的字号；缺省取默认值。
 * @returns 生效字号（毫米）。
 * @throws VectorFigureError('invalid_input') 字号非正有限数时。
 */
function resolveLabelFontSize(fontSizeMm: number | undefined, fallbackMm: number): number {
  const size = fontSizeMm ?? fallbackMm
  if (!Number.isFinite(size) || size <= 0) {
    throw new VectorFigureError('invalid_input', `图面字号必须是正有限数：${String(size)}`)
  }
  return size
}

/**
 * 解析线宽：缺省取图级默认值，否则校验为有限数且不低于 {@link MIN_STROKE_MM}。
 * @param strokeMm - 传入的线宽（毫米）；undefined 时取 `fallbackMm`。
 * @param fallbackMm - 图级默认线宽（毫米）。
 * @param subject - 报错用主体名前缀。
 * @returns 线宽（毫米）。
 * @throws VectorFigureError('invalid_input') 线宽非正有限数或低于下限时。
 */
function resolveStrokeWidth(strokeMm: number | undefined, fallbackMm: number, subject: string): number {
  if (strokeMm === undefined) return fallbackMm
  if (!Number.isFinite(strokeMm) || strokeMm < MIN_STROKE_MM) {
    throw new VectorFigureError(
      'invalid_input',
      `${subject}必须是不小于 ${String(MIN_STROKE_MM)} 毫米的有限数（GB/T 4457.4 要求避免采用 0.18 毫米以下的图线宽度）：${String(strokeMm)}`,
    )
  }
  return strokeMm
}

/**
 * 解析剖面线参数并校验取值域（缺省 45°、3 毫米、forward）。
 * @param hatch - 传入的剖面线参数；`'none'` 表示该轮廓不打剖面线，`'solid'` 由涂黑路径另行处理。
 * @param subject - 报错用主体名前缀。
 * @returns 缺省值已填入的参数；`'none'` 或 `'solid'` 时为 undefined。
 * @throws VectorFigureError('invalid_input') 角度、间距或方向非法时。
 */
function resolveHatch(
  hatch: HatchSpec | 'none' | 'solid' | undefined,
  subject: string,
  defaults: DrawingStyle['hatch'],
): ResolvedHatch | undefined {
  if (hatch === 'none' || hatch === 'solid') return undefined
  const angleDeg = hatch?.angleDeg ?? defaults.angleDeg
  const spacingMm = hatch?.spacingMm ?? defaults.spacingMm
  const direction = hatch?.direction ?? 'forward'
  if (!Number.isFinite(angleDeg) || angleDeg <= 0 || angleDeg > 90) {
    throw new VectorFigureError('invalid_input', `${subject}剖面线角度必须在 (0, 90] 度内：${String(angleDeg)}`)
  }
  if (!Number.isFinite(spacingMm) || spacingMm < MIN_HATCH_SPACING_MM) {
    throw new VectorFigureError(
      'invalid_input',
      `${subject}剖面线间距必须是不小于 ${String(MIN_HATCH_SPACING_MM)} 毫米的正有限数：${String(spacingMm)}`,
    )
  }
  if (!HATCH_DIRECTIONS.includes(direction)) {
    throw new VectorFigureError('invalid_input', `${subject}剖面线方向只能是 forward 或 backward：${direction}`)
  }
  return { angleDeg, spacingMm, direction }
}

/**
 * 点在给定方向向量上的投影（法向投影即平行线族的参数 c）。
 * @param point - 待投影点。
 * @param axis - 方向向量。
 * @returns 投影长度（毫米）。
 */
function project(point: Point, axis: Point): number {
  return point[0] * axis[0] + point[1] * axis[1]
}

/**
 * 平行线族的单位法向与单位线向。
 * @param hatch - 已解析的剖面线参数。
 * @returns forward 为左上→右下、backward 为左下→右上的一组正交单位向量。
 */
function hatchAxes(hatch: ResolvedHatch): HatchAxes {
  const radians = (hatch.angleDeg * Math.PI) / 180
  const sign = hatch.direction === 'forward' ? 1 : -1
  const along: Point = [Math.cos(radians), sign * Math.sin(radians)]
  const normal: Point = [-sign * Math.sin(radians), Math.cos(radians)]
  return { normal, along }
}

/**
 * 由族参数 c 与线向投影 u 还原线上的点。
 * @param c - 法向距离。
 * @param u - 线向投影。
 * @param axes - 平行线族的两组单位向量。
 * @returns 线段端点坐标。
 */
function linePoint(c: number, u: number, axes: HatchAxes): Point {
  return [c * axes.normal[0] + u * axes.along[0], c * axes.normal[1] + u * axes.along[1]]
}

/**
 * 计算多边形的剖面线线段（even-odd 求交后配对，只保留多边形内部的线段）。
 * @param points - 闭合多边形顶点（隐式闭合）。
 * @param hatch - 已解析的剖面线参数。
 * @returns 剖面线线段，按族参数 c 递增排列。
 */
function clipHatchSegments(points: readonly Point[], hatch: ResolvedHatch): SectionSegment[] {
  const axes = hatchAxes(hatch)
  let cMin = Infinity
  let cMax = -Infinity
  for (const point of points) {
    const c = project(point, axes.normal)
    if (c < cMin) cMin = c
    if (c > cMax) cMax = c
  }

  // 行数上限先于循环判断：极小间距配大轮廓会在这里退化成上亿次迭代。
  const lineCount = Math.floor((cMax - cMin) / hatch.spacingMm) + 1
  if (lineCount > MAX_HATCH_LINES) {
    throw new VectorFigureError(
      'invalid_input',
      `剖面线过密：间距 ${String(hatch.spacingMm)} 毫米在 ${String(cMax - cMin)} 毫米范围内需要 `
      + `${String(lineCount)} 条线（上限 ${String(MAX_HATCH_LINES)}），请加大间距`,
    )
  }
  const segments: SectionSegment[] = []
  for (let index = Math.ceil(cMin / hatch.spacingMm); index * hatch.spacingMm <= cMax; index += 1) {
    const c = index * hatch.spacingMm
    const crossings: number[] = []
    for (let i = 0; i < points.length; i += 1) {
      const from = points[i] as Point
      const to = points[(i + 1) % points.length] as Point
      const cFrom = project(from, axes.normal)
      const cTo = project(to, axes.normal)
      // 半开区间判交：恰落在线上的顶点记作「线上方」，与相邻边不重复计数。
      if ((cFrom < c) === (cTo < c)) continue
      const t = (c - cFrom) / (cTo - cFrom)
      const hit: Point = [from[0] + t * (to[0] - from[0]), from[1] + t * (to[1] - from[1])]
      crossings.push(project(hit, axes.along))
    }
    crossings.sort((a, b) => a - b)
    for (let i = 0; i + 1 < crossings.length; i += 2) {
      const uFrom = crossings[i] as number
      const uTo = crossings[i + 1] as number
      // 线与多边形相切于顶点时两端点重合：零长线段不属于多边形内部。
      if (uTo - uFrom <= MIN_SEGMENT_MM) continue
      segments.push({ from: linePoint(c, uFrom, axes), to: linePoint(c, uTo, axes) })
    }
  }
  return segments
}

/**
 * 读取零件给的预生成剖面线段：必须与 `hatch` 同时给出，且 `hatch` 不是 `'none'`。
 *
 * 这里看的是**原始字段**而不是解析后的参数：缺省 `hatch` 会被解析成 45°/3 毫米，与显式给出
 * 同值无法区分 —— 而线段是按某组参数裁出来的，参数不同却并进一个分组会让渲染复核的
 * 「相邻零件剖面线是否可区分」判据把真缺陷当成同件。
 * @param part - 被剖切零件。
 * @param subject - 报错用主体名前缀。
 * @returns 已校验端点有限性的线段；未给出时为 undefined。
 * @throws VectorFigureError('invalid_input') 只给线段没给 `hatch`、`hatch` 为 `'none'`、
 * 或端点坐标非有限数时。
 */
function readProvidedHatchSegments(part: SectionPart, subject: string): SectionSegment[] | undefined {
  const provided = part.hatchSegments
  if (provided === undefined) return undefined
  if (part.hatch === undefined || part.hatch === 'none') {
    throw new VectorFigureError(
      'invalid_input',
      `${subject}给了 hatchSegments 就必须同时给出 hatch（说明这些线段属于哪种剖面线；不能是 "none"）：`
      + '不给 hatch 时本零件不能进入剖面线分组，相邻零件判据也无法把它与孔环归为一件',
    )
  }
  provided.forEach((segment, index) => {
    assertFinitePoint(segment.from, `${subject}剖面线段 #${index + 1} 起点`)
    assertFinitePoint(segment.to, `${subject}剖面线段 #${index + 1} 终点`)
  })
  return [...provided]
}

/**
 * 多边形面积重心（零件名的落点）。
 * @param points - 闭合多边形顶点。
 * @returns 重心；顶点共线（零面积）时退化为顶点平均位置。
 */
function polygonCentroid(points: readonly Point[]): Point {
  let twiceArea = 0
  let xSum = 0
  let ySum = 0
  for (let i = 0; i < points.length; i += 1) {
    const from = points[i] as Point
    const to = points[(i + 1) % points.length] as Point
    const cross = from[0] * to[1] - to[0] * from[1]
    twiceArea += cross
    xSum += (from[0] + to[0]) * cross
    ySum += (from[1] + to[1]) * cross
  }
  if (twiceArea === 0) return averagePoint(points)
  return [xSum / (3 * twiceArea), ySum / (3 * twiceArea)]
}

/**
 * 顶点平均位置（零面积多边形的重心退化值）。
 * @param points - 多边形顶点。
 * @returns 顶点坐标的平均值。
 */
function averagePoint(points: readonly Point[]): Point {
  let xSum = 0
  let ySum = 0
  for (const point of points) {
    xSum += point[0]
    ySum += point[1]
  }
  return [xSum / points.length, ySum / points.length]
}

/** 文本基线相对数字视觉中心的距离（毫米）：默认字号下 {@link TEXT_BASELINE_DROP_MM}，按字号比例缩放。 */
function baselineDrop(fontSizeMm: number): number {
  return TEXT_BASELINE_DROP_MM * (fontSizeMm / DEFAULT_LABEL_FONT_SIZE_MM)
}

/**
 * 文字的占位框（画布包围盒用）：与引线止点、渲染复核共用 {@link glyphBox} 的同一
 * 模型——按内容宽度与基线定位。按字号正方形估算会把多字标号算窄，标号右半落在画布
 * 之外、被裁掉。
 * @param text - 文字内容。
 * @param at - 文字视觉中心落点。
 * @param anchor - 水平对齐方式。
 * @param fontSizeMm - 字号（毫米）。
 * @returns 占位框的两个对角顶点。
 */
function textExtent(text: string, at: Point, anchor: TextAnchor, fontSizeMm: number): Point[] {
  const baseline: Point = [at[0], at[1] + baselineDrop(fontSizeMm)]
  const box = glyphBox(text, baseline, fontSizeMm, anchor)
  return [[box.minX, box.minY], [box.maxX, box.maxY]]
}

/**
 * 零件名在轮廓之外的落点：包围盒右上角外侧，向右向上各 {@link LABEL_OUTSIDE_GAP_FACTOR}
 * 倍字号。取斜上方位而非正右方，是为了让数字避开沿零件中线的中心线——轴线图的中心线
 * 正从轮廓中高向两侧外延，数字落在同一高度就会被它贯穿。
 * @param points - 零件轮廓顶点。
 * @param fontSizeMm - 字号（毫米）。
 * @returns 数字视觉中心落点。
 */
function outsideLabelAt(points: readonly Point[], fontSizeMm: number): Point {
  const bounds = boundsOfPoints(points)
  const gap = LABEL_OUTSIDE_GAP_FACTOR * fontSizeMm
  return [bounds.maxX + gap, bounds.minY - gap]
}

/**
 * 引线线段：自零件上的指称点画到文字占位框边，线段不进入占位框 —— 文字因此
 * 不会被引线贯穿。占位框模型与复核侧共用（{@link glyphBox}）。
 * @param content - 文字内容（决定占位框宽度）。
 * @param from - 引线起点（零件上的指称点）。
 * @param at - 文字视觉中心落点。
 * @param fontSizeMm - 字号（毫米）。
 * @returns 引线线段；起点与落点重合、或落点在起点之内（后退量不小于全长）时为 undefined。
 */
function labelLeader(content: string, from: Point, at: Point, fontSizeMm: number): SectionSegment | undefined {
  const baseline: Point = [at[0], at[1] + baselineDrop(fontSizeMm)]
  const end = leaderEnd(content, baseline, fontSizeMm, 'middle', from)
  return end === undefined ? undefined : { from, to: end }
}

/**
 * 解析显式引线起点唯一属于的零件。
 *
 * 引线起点常落在轮廓边上（零件表面），故轮廓边与孔边算材料；孔内、全部区域之外或
 * 同时落在多个零件内都无法确定标号指向哪个零件。
 * @param from - 引线起点（图面毫米坐标）。
 * @param parts - 被剖切零件（与输入同序）。
 * @param subject - 报错用主体名。
 * @returns 该起点所属零件在 `parts` 中的下标。
 * @throws VectorFigureError('invalid_input') 起点不在材料上或归属不唯一时。
 */
function leaderOriginPart(from: Point, parts: readonly SectionPart[], subject: string): number {
  const location = locateMaterialRegion(from, parts.map(part => ({ outline: part.outline, holes: part.holes ?? [] })))
  const point = `(${fmt(from[0])}, ${fmt(from[1])})`
  const partNumbers = (indexes: readonly number[]): string => indexes.map(index => `#${String(index + 1)}`).join('、')
  switch (location.kind) {
    case 'material':
      return location.index
    case 'ambiguous':
      throw new VectorFigureError(
        'invalid_input',
        `${subject}${point}同时落在零件 ${partNumbers(location.indexes)} 的材料区域内：`
        + '引线要起自唯一一个零件的材料上；相邻零件共边或轮廓重叠时请换一个点',
      )
    case 'hole':
      throw new VectorFigureError(
        'invalid_input',
        `${subject}${point}落在零件 ${partNumbers(location.indexes)} 的孔内：`
        + '引线要起自材料上，孔里没有材料；请把起点移到孔环之外',
      )
    case 'outside':
      throw new VectorFigureError(
        'invalid_input',
        `${subject}${point}不在任何零件材料区域内：引线要起自该零件被剖切到的材料上（图面毫米坐标）`,
      )
    /* v8 ignore next -- closed-union backstop; the compiler rejects a new location kind. */
    default:
      return assertNever(location, 'material region location')
  }
}

/** 已求解的端子几何（圆点或箭头）；`none` 不进入绘制队列。 */
type DrawnTerminal = Exclude<TerminalGeometry, { readonly kind: 'none' }>

/** 待写入布局的端子几何与其归属。 */
type TerminalDraw = {
  readonly geometry: DrawnTerminal
  readonly owner: LayoutOwnerKey | undefined
}

/** 一条端子求解结果：可绘制几何与失败项。 */
type TerminalSolve = {
  readonly draw: TerminalDraw | undefined
  readonly findings: readonly TerminalFinding[]
}

/**
 * 取一个零件外轮廓与孔环的边界线段。
 * @param part - 被剖切零件。
 * @returns 边界线段（图面毫米）。
 */
function partBoundarySegments(part: SectionPart): TerminalSegment[] {
  return [
    ...ringSegments(part.outline),
    ...(part.holes ?? []).flatMap(ringSegments),
  ]
}

/**
 * 取除指定零件外的全部边界线段。
 * @param parts - 全部被剖切零件。
 * @param index - 端子所属零件的下标。
 * @returns 其它零件的轮廓与孔边。
 */
function otherPartSegments(parts: readonly SectionPart[], index: number): TerminalSegment[] {
  return parts.flatMap((part, position) => position === index ? [] : partBoundarySegments(part))
}

/**
 * 求解一条标号引线的端子。
 *
 * 材料区域取标号所属零件的外轮廓与孔环；涂黑状态由剖面填充输入给出，当前剖视
 * 输入没有涂黑字段，故恒为 false。方向取引线起点指向标号中心；起点与标号中心
 * 重合时没有可用的端子方向，返回 undefined。
 * @param args - 标号、所属零件、其它零件边界、字号与端子选项。
 * @returns 端子几何与失败项；无方向时没有可绘制几何。
 */
function sectionTerminal(args: {
  readonly text: string
  readonly from: Point
  readonly at: Point
  readonly part: SectionPart
  readonly obstacles: readonly TerminalSegment[]
  readonly fontSizeMm: number
  readonly options: SectionTerminalOptions
  readonly owner: LayoutOwnerKey | undefined
}): TerminalSolve {
  const dx = args.at[0] - args.from[0]
  const dy = args.at[1] - args.from[1]
  const length = Math.hypot(dx, dy)
  /* v8 ignore next -- labelLeader returns undefined when the start and the text box coincide. */
  if (length === 0) return { draw: undefined, findings: [] }
  const baseline: Point = [args.at[0], args.at[1] + baselineDrop(args.fontSizeMm)]
  const box = glyphBox(args.text, baseline, args.fontSizeMm, 'middle')
  const result = solveTerminal({
    rule: args.options.rule,
    fallback: args.options.fallback,
    metrics: args.options.metrics,
    anchor: { xMm: args.from[0], yMm: args.from[1] },
    material: { outline: args.part.outline, holes: args.part.holes ?? [], blackened: false },
    direction: { x: dx / length, y: dy / length },
    labelRects: [{ minX: box.minX, minY: box.minY, maxX: box.maxX, maxY: box.maxY }],
    obstacles: args.obstacles,
  })
  const findings = result.findings.map(finding => ({
    ...finding,
    message: `标号 ${args.text}：${finding.message}`,
  }))
  if (result.geometry.kind === 'none') return { draw: undefined, findings }
  return { draw: { geometry: result.geometry, owner: args.owner }, findings }
}

/**
 * 端子几何的包围盒角点。
 * @param geometry - 圆点或箭头。
 * @returns 用于画布扩张的角点。
 */
function terminalExtent(geometry: DrawnTerminal): Point[] {
  if (geometry.kind === 'dot') {
    const { xMm, yMm } = geometry.center
    const radius = geometry.radiusMm
    return [[xMm - radius, yMm - radius], [xMm + radius, yMm + radius]]
  }
  return [
    [geometry.tip.xMm, geometry.tip.yMm],
    [geometry.baseLeft.xMm, geometry.baseLeft.yMm],
    [geometry.baseRight.xMm, geometry.baseRight.yMm],
  ]
}

/**
 * 把端子求解结果并入绘制队列与失败项。
 * @param solve - 端子求解结果。
 * @param draws - 已收集的端子几何。
 * @param findings - 已收集的失败项。
 * @param extents - 画布包围盒点集。
 */
function addTerminalSolve(
  solve: TerminalSolve,
  draws: TerminalDraw[],
  findings: TerminalFinding[],
  extents: Point[],
): void {
  if (solve.draw !== undefined) {
    draws.push(solve.draw)
    extents.push(...terminalExtent(solve.draw.geometry))
  }
  findings.push(...solve.findings)
}

/**
 * 端子图元：实心圆点或实心三角形，带 `data-dsh-role="terminal"`。
 * @param draw - 端子几何与归属。
 * @param offset - 画布平移量。
 * @returns 毫米圆或毫米多边形图元。
 */
function terminalElement(draw: TerminalDraw, offset: Point): VectorPrimitive {
  const extra = 'fill="#000000" stroke="none" data-dsh-role="terminal"'
  const meta = {
    ...(draw.owner === undefined ? {} : { owner: draw.owner }),
    role: 'symbol' as const,
  }
  const geometry = draw.geometry
  if (geometry.kind === 'dot') {
    return {
      kind: 'circle',
      cx: geometry.center.xMm + offset[0],
      cy: geometry.center.yMm + offset[1],
      r: geometry.radiusMm,
      extra,
      ...meta,
    }
  }
  return {
    kind: 'polygon',
    points: [geometry.tip, geometry.baseLeft, geometry.baseRight].map(point => ({
      x: point.xMm + offset[0],
      y: point.yMm + offset[1],
    })),
    extra,
    ...meta,
  }
}

/**
 * 细点划线分段：复用几何原语的同一条长划—间隔—点规则。
 * @param from - 中心线起点。
 * @param to - 中心线终点。
 * @returns 沿线的线段序列（不含间隙）。
 */
function dashDotSegments(from: Point, to: Point): SectionSegment[] {
  return dashDotGeometry(from, to).map(segment => ({
    from: [segment.x1, segment.y1],
    to: [segment.x2, segment.y2],
  }))
}

/**
 * 剖切位置符号的几何：位置线两端外延后落箭头，字母写在箭头尖端外侧。
 * @param mark - 已校验的剖切位置符号。
 * @returns 位置线、两支箭头折线、两端字母锚点与字母对齐方式。
 */
function cuttingMarkGeometry(mark: CuttingMark): CuttingMarkGeometry {
  const dx = mark.to[0] - mark.from[0]
  const dy = mark.to[1] - mark.from[1]
  const length = Math.hypot(dx, dy)
  const axis: Point = [dx / length, dy / length]
  const ends: Point[] = [
    [mark.from[0] - axis[0] * MARK_EXTEND_MM, mark.from[1] - axis[1] * MARK_EXTEND_MM],
    [mark.to[0] + axis[0] * MARK_EXTEND_MM, mark.to[1] + axis[1] * MARK_EXTEND_MM],
  ]
  const arrow = ARROW_VECTORS[mark.arrow]
  const side: Point = [-arrow[1], arrow[0]]
  const arrowHeads: Point[][] = []
  const labelAnchors: Point[] = []
  for (const end of ends) {
    const tip: Point = [end[0] + arrow[0] * ARROW_LENGTH_MM, end[1] + arrow[1] * ARROW_LENGTH_MM]
    arrowHeads.push([
      [end[0] + side[0] * ARROW_HALF_WIDTH_MM, end[1] + side[1] * ARROW_HALF_WIDTH_MM],
      tip,
      [end[0] - side[0] * ARROW_HALF_WIDTH_MM, end[1] - side[1] * ARROW_HALF_WIDTH_MM],
    ])
    labelAnchors.push([tip[0] + arrow[0] * MARK_LABEL_GAP_MM, tip[1] + arrow[1] * MARK_LABEL_GAP_MM])
  }
  return {
    positionLine: { from: ends[0] as Point, to: ends[1] as Point },
    arrowHeads,
    labelAnchors,
    labelAnchor: ARROW_LABEL_ANCHORS[mark.arrow],
  }
}

/**
 * 多边形图元（粗实线）。
 * @param draw - 多边形顶点、线宽、剖面线分组与归属。
 * @param offset - 画布平移量。
 * @returns 毫米多边形图元。
 */
function polygonElement(draw: PolygonDraw, offset: Point): VectorPrimitive {
  const group = draw.hatchGroup === undefined ? '' : ` data-dsh-hatch-group="${String(draw.hatchGroup)}"`
  return {
    kind: 'polygon',
    points: draw.points.map(point => ({ x: point[0] + offset[0], y: point[1] + offset[1] })),
    extra: `stroke-width="${fmt(draw.strokeMm)}"${group}`,
    ...(draw.owner === undefined ? {} : { owner: draw.owner }),
    ...(draw.hatchGroup === undefined ? {} : { hatchGroup: draw.hatchGroup }),
    role: 'outline',
  }
}

/**
 * 折线图元（粗实线，箭头用）。
 * @param points - 折线顶点。
 * @param offset - 画布平移量。
 * @param strokeMm - 线宽（毫米）。
 * @param owner - 图元归属。
 * @returns 毫米折线图元。
 */
function polylineElement(
  points: readonly Point[],
  offset: Point,
  strokeMm: number,
  owner?: LayoutOwnerKey,
): VectorPrimitive {
  return {
    kind: 'polyline',
    points: points.map(point => ({ x: point[0] + offset[0], y: point[1] + offset[1] })),
    extra: `stroke-width="${fmt(strokeMm)}"`,
    ...(owner === undefined ? {} : { owner }),
    role: 'decoration',
  }
}

/**
 * 线段图元。
 * @param segment - 线段（含可选归属）。
 * @param offset - 画布平移量。
 * @param strokeMm - 线宽（毫米）。
 * @param role - 图形角色；缺省 `decoration`。
 * @returns 毫米线段图元。
 */
function segmentElement(
  segment: SectionSegment,
  offset: Point,
  strokeMm: number,
  role: NonNullable<VectorPrimitive['role']> = 'decoration',
): VectorPrimitive {
  let mark = ''
  if (role === 'leader') mark = ' data-dsh-role="leader"'
  else if (role === 'centerline') mark = ' data-dsh-role="centerline"'
  return {
    kind: 'line',
    x1: segment.from[0] + offset[0],
    y1: segment.from[1] + offset[1],
    x2: segment.to[0] + offset[0],
    y2: segment.to[1] + offset[1],
    extra: `stroke-width="${fmt(strokeMm)}"${mark}`,
    ...(segment.owner === undefined ? {} : { owner: segment.owner }),
    role,
  }
}

/**
 * 文本图元（自带 fill/stroke，避免继承外壳的 `fill="none"`）。
 * @param item - 文字、锚点、对齐方式、字号与归属。
 * @param offset - 画布平移量。
 * @returns 毫米文本图元。
 */
function textElement(item: DiagramText, offset: Point): VectorPrimitive {
  const drop = baselineDrop(item.fontSizeMm)
  return {
    kind: 'text',
    x: item.at[0] + offset[0],
    y: item.at[1] + offset[1] + drop,
    text: item.text,
    markup: escapeXmlAttribute(item.text),
    extra: `font-size="${fmt(item.fontSizeMm)}" text-anchor="${item.anchor}" fill="#000000" stroke="none"`,
    ...(item.owner === undefined ? {} : { owner: item.owner }),
    role: 'numeral',
  }
}

/**
 * 剔除落在引线走廊内的剖面线段。
 *
 * 逐段判定距离：引线与剖面线相交时距离为 0；不相交时取两端点到另一线段的最短距离。
 * 被剔除的是整条剖面线段，缺口由相邻剖面线承担——按走廊裁剪线段端点会在引线两侧
 * 留下长度不等的残段，读图时反而更像画错的剖面线。
 * @param hatches - 全部剖面线段。
 * @param leaders - 全部引线线段。
 * @param clearanceMm - 引线走廊半径（毫米）；不大于 0 时原样返回。
 * @returns 与全部引线距离不小于 `clearanceMm` 的剖面线段。
 */
function clearHatchCorridor(
  hatches: readonly SectionSegment[],
  leaders: readonly SectionSegment[],
  clearanceMm: number,
): SectionSegment[] {
  if (!(clearanceMm > 0) || leaders.length === 0) return [...hatches]
  return hatches.filter(hatch => leaders.every(leader => segmentDistance(
    { x1: hatch.from[0], y1: hatch.from[1], x2: hatch.to[0], y2: hatch.to[1] },
    { x1: leader.from[0], y1: leader.from[1], x2: leader.to[0], y2: leader.to[1] },
  ) >= clearanceMm))
}

/**
 * 构建剖面图：外轮廓与零件轮廓用粗实线、剖面线用细实线裁剪到零件内部、中心线与
 * 引线用细实线、剖切位置符号用粗实线箭头加字母。
 *
 * 图面元素各有一等表达，调用方不必用几何伪造：引线标号用 `labels`（数字落点 +
 * 引线起点）、轴线用 `centerlines`（细点划线）、非剖切轮廓用 `hatch: 'none'`
 * （只画轮廓）、字面大小用 `labelFontSizeMm`。
 *
 * 带孔零件（例如从 CAD 模型切出的剖面）用 `part.holes` 给孔环、`part.hatchSegments`
 * 给按区域裁好的剖面线段：孔环当轮廓画出，剖面线直接落图。
 *
 * 引线排布完成后剔除引线走廊内的剖面线段（{@link SectionDiagramInput.leaderClearanceMm}），
 * 图面上引线与之字形剖面线不会叠在一起。
 *
 * 画布为轮廓、零件、中心线、引线、标号、剖切符号与留白的包围盒；输出坐标已整体
 * 平移，恒为非负。
 * @param input - 剖视图输入（外轮廓、被剖切零件、引线标号、中心线、剖切位置符号、字号、粗/细线宽、画布留白）。
 * @param associations - 可选的 PDIR 关联表（视图、零件与标注 id）。
 * @param style - 已解析的体例；缺省按内置 cnipa 基线解析，仅用于直接库调用。
 * @returns 毫米画布、图元、图面词语与（给出关联表时的）零件锚点。
 * @throws VectorFigureError('empty_input') `parts` 为空时。
 * @throws VectorFigureError('invalid_input') 顶点不足、坐标非有限数、剖面线参数、
 * 标号文本为空、显式引线起点不在材料上或归属不唯一、中心线两端点重合、字号非正、
 * 线宽低于 {@link MIN_STROKE_MM}、画布留白非法、带孔零件未给 `hatchSegments`、
 * 或给了 `hatchSegments` 却没给 `hatch` 时。
 */
export function layoutSectionDiagram(
  input: SectionDiagramInput,
  associations?: SectionLayoutAssociations,
  style?: ResolvedStyle,
): VectorLayout {
  const resolved = style ?? resolveDrawingStyle({ office: 'cnipa', typeId: 'mechanical.section' })
  const defaultHatch = resolved.style.hatch
  const defaultFontMm = resolved.style.fonts.bodyMm
  const paddingMm = input.paddingMm ?? DEFAULT_PADDING_MM
  if (!Number.isFinite(paddingMm) || paddingMm < 0) {
    throw new VectorFigureError('invalid_input', `画布留白必须是非负有限数：${String(paddingMm)}`)
  }
  if (input.parts.length === 0) {
    throw new VectorFigureError('empty_input', '剖视图至少需要一个被剖切零件')
  }

  const polygons: PolygonDraw[] = []
  const solidFills: {
    readonly outline: readonly (readonly [number, number])[]
    readonly holes: readonly (readonly (readonly [number, number])[])[]
    readonly hatchGroup: number
    readonly owner?: LayoutOwnerKey
  }[] = []
  const hatches: SectionSegment[] = []
  const centerlines: SectionSegment[] = []
  const breakLines: (readonly Point[])[] = []
  const leaders: SectionSegment[] = []
  const positionLines: SectionSegment[] = []
  const arrowHeads: (readonly Point[])[] = []
  const texts: DiagramText[] = []
  const labels: string[] = []
  const extents: Point[] = []
  const anchors: LayoutAnchor[] = []
  const terminalDraws: TerminalDraw[] = []
  const terminalFindings: TerminalFinding[] = []
  // 图型规则来自 mechanical.section 的默认层；兜底样式与端子尺寸来自解析后的体例，
  // 使所级 terminal 覆盖真正改变图面，而不是只改变体例摘要。
  const terminalOptions = input.terminal ?? {
    rule: MECHANICAL_TERMINAL_RULE,
    fallback: resolved.style.terminal.fallback,
    metrics: resolved.style.terminal.metrics,
  }
  const figureOwner = associations === undefined ? {} : { owner: { kind: 'figure' as const } }
  const componentOwner = (index: number): { readonly owner?: LayoutOwnerKey } =>
    associations === undefined ? {} : { owner: { kind: 'component', index } }
  const annotationOwner = (index: number): { readonly owner?: LayoutOwnerKey } =>
    associations === undefined ? {} : { owner: { kind: 'annotation', index } }
  const fontSizeMm = resolveLabelFontSize(input.labelFontSizeMm, defaultFontMm)
  const thickMm = resolveStrokeWidth(input.strokeWidthMm, resolved.style.lineWidthsMm.outline, '轮廓线宽')
  const thinMm = resolveStrokeWidth(input.thinStrokeWidthMm, resolved.style.lineWidthsMm.thin, '细实线线宽')
  // 分组号只按显式 partGroup 归并同一零件的多段轮廓；没有 partGroup 时每个带 hatch 的
  // parts 项自成一组（不能按 hatch 参数分组，否则相邻独立零件同参数会被当成同一零件）。
  // 未给 hatch 的空组保持不标记，避免漏写 hatch 时掩盖相邻零件的剖面线缺陷。
  const namedGroups = new Map<string, number>()
  let nextGroupId = 0
  const hatchGroupOf = (partGroup: string | undefined, hatch: HatchSpec | 'none' | 'solid' | undefined): number | undefined => {
    if (partGroup !== undefined) {
      const known = namedGroups.get(partGroup)
      if (known !== undefined) return known
      const assigned = nextGroupId
      nextGroupId += 1
      namedGroups.set(partGroup, assigned)
      return assigned
    }
    if (hatch === undefined || hatch === 'none') return undefined
    const assigned = nextGroupId
    nextGroupId += 1
    return assigned
  }

  const outline = input.outline !== undefined && input.outline.length > 0 ? input.outline : undefined
  if (outline !== undefined) {
    assertPolygon(outline, '外轮廓')
    polygons.push({ points: outline, strokeMm: thickMm, hatchGroup: undefined, ...figureOwner })
    extents.push(...outline)
  }

  input.parts.forEach((part, index) => {
    const subject = `零件 #${index + 1} `
    assertPolygon(part.outline, `${subject}轮廓`)
    if (part.partGroup !== undefined && part.partGroup.trim() === '') {
      throw new VectorFigureError('invalid_input', `${subject}part_group 不能为空字符串`)
    }
    const hatch = resolveHatch(part.hatch, subject, defaultHatch)
    const holes = part.holes ?? []
    holes.forEach((hole, holeIndex) => { assertPolygon(hole, `${subject}孔 #${holeIndex + 1} `) })
    const provided = readProvidedHatchSegments(part, subject)
    const strokeMm = resolveStrokeWidth(part.strokeWidthMm, thickMm, `${subject}线宽`)
    const hatchGroup = hatchGroupOf(part.partGroup, part.hatch)
    const owner = componentOwner(index)
    polygons.push({ points: part.outline, strokeMm, hatchGroup, ...owner })
    // 孔环与轮廓同一线宽、同一剖面线分组：它们是同一个零件的边界，不是另一个件。
    for (const hole of holes) polygons.push({ points: hole, strokeMm, hatchGroup, ...owner })
    extents.push(...part.outline, ...holes.flat())
    if (part.hatch === 'solid') {
      if (part.hatchSegments !== undefined) {
        throw new VectorFigureError('invalid_input', `${subject}涂黑 hatch 不能再给 hatchSegments`)
      }
      solidFills.push({
        outline: part.outline,
        holes,
        hatchGroup: hatchGroup as number,
        ...(owner.owner === undefined ? {} : { owner: owner.owner }),
      })
    } else if (provided !== undefined) hatches.push(...provided.map(segment => ({ ...segment, ...owner })))
    else if (hatch !== undefined) {
      if (holes.length > 0) {
        throw new VectorFigureError(
          'invalid_input',
          `${subject}给了孔就必须给出 hatchSegments：本模块的剖面线裁剪按单个多边形求交，会把孔里也打上剖面线`,
        )
      }
      hatches.push(...clipHatchSegments(part.outline, hatch).map(segment => ({ ...segment, ...owner })))
    }
    if (associations !== undefined) {
      const center = polygonCentroid(part.outline)
      anchors.push({ owner: { kind: 'component', index }, x: center[0], y: center[1] })
    }
    const labelText = part.label === undefined ? '' : part.label.trim()
    if (labelText !== '') {
      // 标号落在轮廓之外、自重心引出：落在轮廓内会被剖面线或轮廓边贯穿。
      const at = outsideLabelAt(part.outline, fontSizeMm)
      const from = polygonCentroid(part.outline)
      const leader = labelLeader(labelText, from, at, fontSizeMm)
      /* v8 ignore next -- outsideLabelAt places the label above the outline, so the centroid is never inside its box. */
      if (leader !== undefined) {
        leaders.push({ ...leader, ...owner })
        addTerminalSolve(
          sectionTerminal({
            text: labelText,
            from,
            at,
            part,
            obstacles: otherPartSegments(input.parts, index),
            fontSizeMm,
            options: terminalOptions,
            owner: owner.owner,
          }),
          terminalDraws,
          terminalFindings,
          extents,
        )
      }
      texts.push({ text: labelText, at, anchor: 'middle', fontSizeMm, ...owner })
      extents.push(...textExtent(labelText, at, 'middle', fontSizeMm))
      labels.push(labelText)
    }
  })

  for (const centerline of input.centerlines ?? []) {
    assertCenterline(centerline)
    const segments = dashDotSegments(centerline.from, centerline.to)
    centerlines.push(...segments.map(segment => ({ ...segment, ...figureOwner })))
    extents.push(centerline.from, centerline.to)
  }

  for (const [index, line] of (input.breakLines ?? []).entries()) {
    const points = breakLinePoints(line, index)
    breakLines.push(points)
    extents.push(...points)
  }

  for (const [index, label] of (input.labels ?? []).entries()) {
    const subject = `标号 #${index + 1} `
    const text = label.text.trim()
    if (text === '') throw new VectorFigureError('invalid_input', `${subject}文本不能为空`)
    const at = label.at
    assertFinitePoint(at, `${subject}落点`)
    const owner = annotationOwner(index)
    if (label.from !== undefined) {
      assertFinitePoint(label.from, `${subject}引线起点`)
      const partIndex = leaderOriginPart(label.from, input.parts, subject)
      const leader = labelLeader(text, label.from, at, fontSizeMm)
      if (leader !== undefined) {
        leaders.push({ ...leader, ...owner })
        extents.push(label.from, leader.to)
        const part = input.parts[partIndex]
        /* v8 ignore next -- leaderOriginPart returns an index of the same input array */
        if (part !== undefined) {
          addTerminalSolve(
            sectionTerminal({
              text,
              from: label.from,
              at,
              part,
              obstacles: otherPartSegments(input.parts, partIndex),
              fontSizeMm,
              options: terminalOptions,
              owner: owner.owner,
            }),
            terminalDraws,
            terminalFindings,
            extents,
          )
        }
      }
    }
    texts.push({ text, at, anchor: 'middle', fontSizeMm, ...owner })
    extents.push(...textExtent(text, at, 'middle', fontSizeMm))
    labels.push(text)
  }

  for (const [index, mark] of (input.cuttingMarks ?? []).entries()) {
    assertCuttingMark(mark)
    const geometry = cuttingMarkGeometry(mark)
    positionLines.push({ ...geometry.positionLine, ...figureOwner })
    arrowHeads.push(...geometry.arrowHeads)
    extents.push(geometry.positionLine.from, geometry.positionLine.to, ...geometry.arrowHeads.flat())
    const owner = annotationOwner((input.labels ?? []).length + index)
    for (const at of geometry.labelAnchors) {
      texts.push({ text: mark.id.trim(), at, anchor: geometry.labelAnchor, fontSizeMm, ...owner })
      extents.push(...textExtent(mark.id.trim(), at, geometry.labelAnchor, fontSizeMm))
    }
    labels.push(mark.id.trim())
  }

  const bounds = boundsOfPoints(extents)
  const offset: Point = [paddingMm - bounds.minX, paddingMm - bounds.minY]
  const drawnAnchors = anchors.map(anchor => ({ ...anchor, x: anchor.x + offset[0], y: anchor.y + offset[1] }))
  // 引线排布完成后才剔除走廊内的剖面线：引线落点依赖标号位置，剖面线必须在它们
  // 之间留出空白，否则缩印后引线与剖面线混成一片。
  const drawnHatches = clearHatchCorridor(hatches, leaders, input.leaderClearanceMm ?? DEFAULT_LEADER.clearanceMm)
  // 文字在全部线条之后绘制：剖面线不得妨碍附图标记线和主线条的识别。
  // 引线带 `data-dsh-role="leader"`：复核的「标号净距」判据只针对非引线图元，
  // 引线自己止于文字外框（见 glyph-box 的 leaderEnd），不该被判成贴线。
  const solidFillPath = (
    outline: readonly (readonly [number, number])[],
    holes: readonly (readonly (readonly [number, number])[])[],
  ): string => [outline, ...holes].map((points) => {
    const commands = points.map((point, index) =>
      `${index === 0 ? 'M' : 'L'} ${fmt(point[0] + offset[0])} ${fmt(point[1] + offset[1])}`)
    return `${commands.join(' ')} Z`
  }).join(' ')
  const solidFillPrimitives: VectorPrimitive[] = solidFills.map(draw => ({
    kind: 'path',
    d: solidFillPath(draw.outline, draw.holes),
    extra: 'fill="#000000" stroke="none" fill-rule="evenodd"',
    fill: 'solid',
    fillRule: 'evenodd',
    lineStyle: 'none',
    role: 'hatch',
    hatchGroup: draw.hatchGroup,
    ...(draw.owner === undefined ? {} : { owner: draw.owner }),
  }))
  const primitives: VectorPrimitive[] = [
    ...solidFillPrimitives,
    ...polygons.map(draw => polygonElement(draw, offset)),
    ...drawnHatches.map(segment => segmentElement(segment, offset, thinMm, 'hatch')),
    ...centerlines.map(segment => segmentElement(segment, offset, thinMm, 'centerline')),
    ...breakLines.map(points => polylineElement(points, offset, thinMm, figureOwner.owner)),
    ...leaders.map(segment => segmentElement(segment, offset, thinMm, 'leader')),
    ...terminalDraws.map(draw => terminalElement(draw, offset)),
    ...positionLines.map(segment => segmentElement(segment, offset, thickMm)),
    ...arrowHeads.map(points => polylineElement(points, offset, thickMm, figureOwner.owner)),
    ...texts.map(item => textElement(item, offset)),
  ]

  return {
    widthMm: bounds.maxX - bounds.minX + paddingMm * 2,
    heightMm: bounds.maxY - bounds.minY + paddingMm * 2,
    // 根组描边只服务未自带宽度的图元；剖视的实际轮廓用 outline（0.5），
    // 历史根值 0.35 对应中线档，保持默认图面字节不变。
    strokeWidthMm: resolved.style.lineWidthsMm.medium,
    primitives,
    labels,
    ...(associations === undefined ? {} : { anchors: drawnAnchors }),
    ...(terminalFindings.length === 0 ? {} : { terminalFindings }),
  }
}

/** Solver 提供方需要的 PDIR 关联表；`annotationIds` 依次为 labels、cuttingMarks。 */
export type SectionLayoutAssociations = {
  readonly viewId: ViewId
  readonly figureId: FigureId
  readonly componentIds: readonly ComponentId[]
  readonly annotationIds: readonly AnnotationId[]
}
