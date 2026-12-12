/**
 * 标号与引线的唯一放置几何。
 *
 * 候选方向、逐级外推、碰撞判定与放置顺序只在本模块实现；`leader-line.ts`
 * 只解析 SVG、调用求解并序列化结果。单次曲折（`bend: 'single'`）与共享基准线
 * （`baseline: 'column'`）也在这里生成候选并复用同一套碰撞与净距判定。长度单位
 * 由调用方决定：PDIR-G 通路用毫米，SVG 适配器用根坐标系的用户单位，比较与偏移
 * 保持同一单位即可。
 *
 * 每个目标以调用方给出的 `groupId` 关联它的标号与引线。求解器要求组 id 非空且
 * 图内唯一；重复组会让两条引线争用同一标号身份，直接 fail loud。
 * @module @deepseek-ai/dsh-patent-tools/figure/solver/leader
 */

import { raySegmentIntersection, segmentsCrossProperly, segmentsIntersect } from '../primitives/geometry.ts'
import { GLYPH_ASCENT_RATIO, GLYPH_DESCENT_RATIO, glyphBox, textWidthMm } from '../primitives/glyph-box.ts'
import type { LeaderBaselineStrategy, LeaderBendStrategy } from '../primitives/drawing-style.ts'

/**
 * 引线候选的尝试顺序。
 *
 * `diagonal-first`（缺省）按外推步长先试四个 45° 斜向，再试正交四向；斜向是实务
 * 指向段的常态，正交只在斜向全被占用时兜底。`orthogonal-first` 保留历史顺序：
 * 正交四向全部失败后才扫斜向，供部署回退与既有快照。
 */
export type LeaderGeometry = 'diagonal-first' | 'orthogonal-first'

/** 放置几何中的点。 */
export type LeaderPoint = { readonly x: number; readonly y: number }

/** 放置几何中的轴对齐矩形（min < max）。 */
export type LeaderRect = {
  readonly minX: number
  readonly minY: number
  readonly maxX: number
  readonly maxY: number
}

/** 放置几何中的线段。 */
export type LeaderSegment = {
  readonly x1: number
  readonly y1: number
  readonly x2: number
  readonly y2: number
}

/** 标号文字的水平对齐方式（与 SVG `text-anchor` 同义）。 */
export type LeaderTextAnchor = 'start' | 'middle' | 'end'

/**
 * 目标轮廓：多边形保留真实顶点（斜边形状按射线与边求交取锚点），椭圆按解析式求交。
 * `rect` 是轮廓的包围盒，用于标号排布与画布核算。
 */
export type LeaderOutline =
  | { readonly kind: 'polygon'; readonly rect: LeaderRect; readonly points: readonly LeaderPoint[] }
  | {
    readonly kind: 'ellipse'
    readonly rect: LeaderRect
    readonly cx: number
    readonly cy: number
    readonly rx: number
    readonly ry: number
  }

export type { LeaderBaselineStrategy, LeaderBendStrategy }

/** 一个需要放置标号与引线的目标。 */
export type LeaderTarget = {
  /** 标号与引线共享的组 id；同一批目标内必须唯一，且不是基准线分组键。 */
  readonly groupId: string
  /** 基准线分组键；空串非法。整批都没有时求解器按投影邻近度聚类，个别给出时缺省者各自成组。 */
  readonly clusterId?: string
  /** 参考标号文本。 */
  readonly numeral: string
  /** 目标字号；标号文本框与偏移按它推导。 */
  readonly fontSize: number
  /** 目标轮廓；坐标已换算到调用方坐标系。 */
  readonly outline: LeaderOutline
  /** 同图其他目标的轮廓包围盒（不含自身），用于避让。 */
  readonly blockers: readonly LeaderRect[]
}

/** 图内已绘线条的占用：边路径、箭头与边标签。 */
export type LeaderObstacles = {
  readonly rects: readonly LeaderRect[]
  readonly segments: readonly LeaderSegment[]
}

/** 求解一批目标的放置选项。 */
export type LeaderSolveOptions = {
  /** 轮廓边到标号文本框的基准间距。 */
  readonly gap: number
  /** 引线端到文字框边的源图净距；缺省按字号比例。 */
  readonly labelGap?: number
  /** 放置冲突时每次向外推的步长与上限。 */
  readonly push: { readonly step: number; readonly limit: number }
  /** 标号文本框与其他元素的净距；0 时退化为零重叠判定。 */
  readonly clearance: number
  /** 图内已绘线条。 */
  readonly obstacles: LeaderObstacles
  /** 候选尝试顺序。 */
  readonly geometry: LeaderGeometry
  /** 折线策略；`single` 为每个斜向候选追加水平尾段。 */
  readonly bend: LeaderBendStrategy
  /** 基准线策略；`column` 自带沿基准线的收尾段，与 `bend` 的取值独立。 */
  readonly baseline: LeaderBaselineStrategy
}

/** 引线路径：单段直线，或指向段加收尾段的一次折线。 */
export type LeaderPath =
  | { readonly kind: 'straight'; readonly segment: LeaderSegment }
  | {
    readonly kind: 'elbow'
    /** 指向段：目标轮廓到折点。 */
    readonly point: LeaderSegment
    /** 收尾段：折点到标号端；与指向段共用折点。 */
    readonly run: LeaderSegment
    /** 折点坐标。 */
    readonly bend: LeaderPoint
  }

/** 一个可用放置；标号与引线共用 `groupId`。 */
export type LeaderPlacement = {
  /** 标号与引线共享的组 id。 */
  readonly groupId: string
  /** 参考标号文本。 */
  readonly numeral: string
  /** 标号字号。 */
  readonly fontSize: number
  /** 引线方向类别；用于汇总斜向被占用后回退正交的提示。 */
  readonly direction: 'orthogonal' | 'diagonal'
  /** 引线路径。 */
  readonly path: LeaderPath
  /** 标号基线与对齐方式。 */
  readonly text: { readonly x: number; readonly y: number; readonly anchor: LeaderTextAnchor }
  /** 引线各段走廊，已放元素之间按它避让。 */
  readonly corridors: readonly LeaderRect[]
  /** 标号文本框。 */
  readonly textBox: LeaderRect
  /** 该放置来自共享基准线组；缺省表示单目标候选。 */
  readonly baseline?: boolean
}

/** 放置阶段；正交优先策略的第二阶段是对首轮失败目标的斜向扫描。 */
export type LeaderSolvePhase = 1 | 2

/** 一个目标的求解结果。 */
export type LeaderSolveResult =
  | { readonly status: 'placed'; readonly phase: LeaderSolvePhase; readonly placement: LeaderPlacement }
  | { readonly status: 'no-space'; readonly phase: LeaderSolvePhase; readonly groupId: string }
  | { readonly status: 'anchor-unavailable'; readonly phase: LeaderSolvePhase; readonly groupId: string }

/** 放置求解失败类别。 */
export type LeaderSolveErrorCode = 'empty-group' | 'duplicate-group' | 'empty-cluster'

/** 目标组 id 不满足唯一关联时抛出。 */
export class LeaderSolveError extends Error {
  /** 稳定失败类别。 */
  readonly code: LeaderSolveErrorCode

  /**
   * @param code - 稳定失败类别。
   * @param message - 面向调用方的具体原因。
   */
  constructor(code: LeaderSolveErrorCode, message: string) {
    super(message)
    this.name = 'LeaderSolveError'
    this.code = code
  }
}

/** 标号文本框在估算字宽之外的额外留白相对 font-size 的比例。 */
const NUMERAL_PAD_RATIO = 0.2

/** 标号基线相对锚点的微调（font-size 的分数）：左右向垂直居中、上下向让位引线端。 */
const TEXT_BASELINE_MID_RATIO = 0.35
const TEXT_GAP_RATIO = 0.3
const TEXT_BOTTOM_DROP_RATIO = 0.9

/**
 * 估算文本宽度（CJK 按满宽、其余按窄宽）。
 * @param text - 文本内容。
 * @param fontSize - 字号（与调用方坐标同单位）。
 * @returns 估算宽度。
 */
export function leaderTextWidth(text: string, fontSize: number): number {
  return textWidthMm(text, fontSize)
}

/**
 * 通用文字占位框：基线锚点、字号与对齐方式决定可见范围。
 *
 * 与 `glyph-box` 共用同一组字宽、字高比例，绘图侧的避让与复核侧的判定因此同源。
 * @param text - 文本内容。
 * @param origin - 基线锚点。
 * @param fontSize - 字号。
 * @param anchor - 水平对齐方式。
 * @returns 文字占位框。
 */
export function leaderTextRect(
  text: string,
  origin: LeaderPoint,
  fontSize: number,
  anchor: LeaderTextAnchor,
): LeaderRect {
  return glyphBox(text, [origin.x, origin.y], fontSize, anchor)
}

/** 两矩形是否相交（共享边界不算）。 */
function overlaps(a: LeaderRect, b: LeaderRect): boolean {
  return a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY
}

/** 点是否落在矩形内（含边界）。 */
function pointInRect(x: number, y: number, rect: LeaderRect): boolean {
  return x >= rect.minX && x <= rect.maxX && y >= rect.minY && y <= rect.maxY
}

/** 线段是否穿过矩形（含端点落在矩形内）。 */
function segmentIntersectsRect(segment: LeaderSegment, rect: LeaderRect): boolean {
  if (pointInRect(segment.x1, segment.y1, rect) || pointInRect(segment.x2, segment.y2, rect)) return true
  const { minX, minY, maxX, maxY } = rect
  const edges: LeaderSegment[] = [
    { x1: minX, y1: minY, x2: maxX, y2: minY },
    { x1: maxX, y1: minY, x2: maxX, y2: maxY },
    { x1: maxX, y1: maxY, x2: minX, y2: maxY },
    { x1: minX, y1: maxY, x2: minX, y2: minY },
  ]
  return edges.some(edge => segmentsIntersect(segment, edge))
}

/** 矩形按净距外扩（margin 为 0 时原样返回，保持既有零重叠判定）。 */
function inflateRect(rect: LeaderRect, margin: number): LeaderRect {
  if (margin === 0) return rect
  return { minX: rect.minX - margin, minY: rect.minY - margin, maxX: rect.maxX + margin, maxY: rect.maxY + margin }
}

/**
 * 沿「轮廓中心 → 候选方向」的射线与真实轮廓求交，作为引线起点。
 *
 * 斜边形状（平行四边形、梯形、菱形、六边形）的包围盒角点/边中点并不落在轮廓上，
 * 直接用作起点会让引线悬空；矩形/平行四边形的包围盒角点恰是顶点时保留角点锚点，
 * 以维持正交方向的既有落点。椭圆按解析式求交。
 * @param outline - 目标轮廓。
 * @param dx - 方向 X 分量（-1/0/1）。
 * @param dy - 方向 Y 分量（-1/0/1）。
 * @returns 轮廓上的锚点；没有任何轮廓边与射线相交时为 undefined。
 */
function outlineAnchor(outline: LeaderOutline, dx: number, dy: number): LeaderPoint | undefined {
  const { rect } = outline
  const cx = (rect.minX + rect.maxX) / 2
  const cy = (rect.minY + rect.maxY) / 2
  if (outline.kind === 'ellipse') {
    const t = 1 / Math.hypot(dx / outline.rx, dy / outline.ry)
    return { x: outline.cx + dx * t, y: outline.cy + dy * t }
  }
  if (dx !== 0 && dy !== 0) {
    const corner = { x: dx > 0 ? rect.maxX : rect.minX, y: dy > 0 ? rect.maxY : rect.minY }
    if (outline.points.some(point => point.x === corner.x && point.y === corner.y)) return corner
  }
  let nearest: number | undefined
  for (let index = 0; index < outline.points.length; index += 1) {
    const from = outline.points[index] as LeaderPoint
    const to = outline.points[(index + 1) % outline.points.length] as LeaderPoint
    const t = raySegmentIntersection([cx, cy], [dx, dy], { x1: from.x, y1: from.y, x2: to.x, y2: to.y })
    if (t !== undefined && (nearest === undefined || t < nearest)) nearest = t
  }
  return nearest === undefined ? undefined : { x: cx + dx * nearest, y: cy + dy * nearest }
}

/** 外推距离序列：0、step、2·step……直到 limit（step/limit 非正时只取 0）。 */
function pushOffsets(push: { step: number; limit: number }): number[] {
  const offsets = [0]
  if (!(push.step > 0) || !(push.limit > 0)) return offsets
  for (let distance = push.step; distance <= push.limit; distance += push.step) offsets.push(distance)
  return offsets
}

/** 标号排版度量：文本框宽、基线中点偏移与文本间距（均由目标字号推导）。 */
type LabelMetrics = { width: number; midOffset: number; textGap: number }

/** 正交与斜向候选共用的入参：轮廓、标号文本、字号、归一 gap、净距与外推参数。 */
type PlacementInput = {
  outline: LeaderOutline
  numeral: string
  fontSize: number
  gap: number
  /** 引线端到文字框边的净距（调用方单位）；undefined 时按字号比例。 */
  labelGap: number | undefined
  push: { step: number; limit: number }
}

/** 未附加目标身份的候选放置。 */
type LeaderCandidate = Pick<LeaderPlacement, 'direction' | 'path' | 'text' | 'corridors' | 'textBox'>

/** 线段包围盒；斜向候选的走廊沿用此口径。 */
function segmentBounds(segment: LeaderSegment): LeaderRect {
  return {
    minX: Math.min(segment.x1, segment.x2),
    minY: Math.min(segment.y1, segment.y2),
    maxX: Math.max(segment.x1, segment.x2),
    maxY: Math.max(segment.y1, segment.y2),
  }
}

/** 正交候选的走廊：沿轴线加厚 2 个单位。 */
function orthogonalCorridor(segment: LeaderSegment): LeaderRect {
  const bounds = segmentBounds(segment)
  if (bounds.minY === bounds.maxY) return { ...bounds, minY: bounds.minY - 1, maxY: bounds.maxY + 1 }
  return { ...bounds, minX: bounds.minX - 1, maxX: bounds.maxX + 1 }
}

/**
 * 由标号文本与目标字号推导排版度量；正交与斜向候选共用同一口径。
 *
 * 配置 `labelGap` 时基线偏移改用复核侧的字形比例，使文字框以引线端点为中心，
 * 端点至框边的实测距离等于配置净距；缺省保留历史比例。
 * @param numeral - 标号文本。
 * @param fontSize - 目标字号。
 * @param labelGap - 引线端到文字框边的净距；undefined 时按字号比例。
 * @returns 标号文本框宽、基线中点偏移与文本间距。
 */
function labelMetrics(numeral: string, fontSize: number, labelGap: number | undefined): LabelMetrics {
  return {
    width: leaderTextWidth(numeral, fontSize) + fontSize * NUMERAL_PAD_RATIO,
    midOffset: fontSize * (labelGap === undefined
      ? TEXT_BASELINE_MID_RATIO
      : (GLYPH_ASCENT_RATIO - GLYPH_DESCENT_RATIO) / 2),
    textGap: labelGap ?? fontSize * TEXT_GAP_RATIO,
  }
}

/** 正交候选：引线线段、走廊与标号文本框。 */
function orthogonalCandidate(
  line: LeaderSegment,
  corridor: LeaderRect,
  text: { readonly x: number; readonly y: number; readonly anchor: LeaderTextAnchor },
  textBox: LeaderRect,
): LeaderCandidate {
  return {
    direction: 'orthogonal',
    path: { kind: 'straight', segment: line },
    text,
    corridors: [corridor],
    textBox,
  }
}

/** 水平引线候选：引线沿锚点所在 y，标号在端点外侧。 */
function horizontalCandidate(
  anchor: LeaderPoint,
  endX: number,
  text: { readonly x: number; readonly y: number; readonly anchor: 'start' | 'end' },
  textBox: LeaderRect,
): LeaderCandidate {
  return orthogonalCandidate(
    { x1: anchor.x, y1: anchor.y, x2: endX, y2: anchor.y },
    {
      minX: Math.min(anchor.x, endX),
      minY: anchor.y - 1,
      maxX: Math.max(anchor.x, endX),
      maxY: anchor.y + 1,
    },
    text,
    textBox,
  )
}

/** 垂直引线候选：引线沿锚点所在 x，标号在端点外侧。 */
function verticalCandidate(
  anchor: LeaderPoint,
  endY: number,
  text: { readonly x: number; readonly y: number; readonly anchor: 'middle' },
  textBox: LeaderRect,
): LeaderCandidate {
  return orthogonalCandidate(
    { x1: anchor.x, y1: anchor.y, x2: anchor.x, y2: endY },
    {
      minX: anchor.x - 1,
      minY: Math.min(anchor.y, endY),
      maxX: anchor.x + 1,
      maxY: Math.max(anchor.y, endY),
    },
    text,
    textBox,
  )
}

/**
 * 折线候选：指向段 + 水平/垂直收尾段。
 *
 * 两段共用折点；走廊按段类型取口径（斜向用包围盒、轴向用加厚带），
 * 与直线候选的避让判定保持一致。
 * @param point - 指向段。
 * @param run - 收尾段。
 * @param direction - 指向段类别。
 * @param text - 标号基线与对齐方式。
 * @param textBox - 标号文本框。
 * @returns 折线候选。
 */
function elbowCandidate(
  point: LeaderSegment,
  run: LeaderSegment,
  direction: 'orthogonal' | 'diagonal',
  text: { readonly x: number; readonly y: number; readonly anchor: LeaderTextAnchor },
  textBox: LeaderRect,
): LeaderCandidate {
  const pointCorridor = direction === 'diagonal' ? segmentBounds(point) : orthogonalCorridor(point)
  return {
    direction,
    path: {
      kind: 'elbow',
      point,
      run,
      bend: { x: point.x2, y: point.y2 },
    },
    text,
    corridors: [pointCorridor, orthogonalCorridor(run)],
    textBox,
  }
}

/**
 * 为轮廓生成右/左/上/下四个正交候选锚点（引线从真实轮廓边缘出发，标号在线端外侧）。
 * 每个方向按 0、step、2·step…逐级外推，先试近处再试远处：外推优先于换方向、
 * 换方向优先于内嵌，避免密集图里把本可外移的标号直接挤成内嵌。
 * @param input - 轮廓、标号文本、目标字号、归一 gap 与外推参数。
 * @returns 按尝试顺序排列的正交候选。
 */
function orthogonalPlacements(input: PlacementInput): LeaderCandidate[] {
  const { outline, numeral, fontSize, gap, labelGap, push } = input
  const { rect } = outline
  const metrics = labelMetrics(numeral, fontSize, labelGap)
  const { width, midOffset, textGap } = metrics
  const cx = (rect.minX + rect.maxX) / 2
  const cy = (rect.minY + rect.maxY) / 2
  const bottomDrop = fontSize * TEXT_BOTTOM_DROP_RATIO
  const configured = labelGap !== undefined
  // 配置净距时文字框以引线端点为中心，框边到端点的最短距离才等于配置值；
  // 历史路径仍按节点中线对齐，既有坐标不变。
  const boxAbove = fontSize * GLYPH_ASCENT_RATIO
  const boxBelow = fontSize * GLYPH_DESCENT_RATIO
  const boxHeight = fontSize * (GLYPH_ASCENT_RATIO + GLYPH_DESCENT_RATIO)
  // 锚点只由轮廓与方向决定，逐级外推复用同一组；求交失败的方向不产生候选。
  const anchors = {
    right: outlineAnchor(outline, 1, 0),
    left: outlineAnchor(outline, -1, 0),
    top: outlineAnchor(outline, 0, -1),
    bottom: outlineAnchor(outline, 0, 1),
  }
  const placements: LeaderCandidate[] = []
  for (const extra of pushOffsets(push)) {
    const distance = gap + extra
    if (anchors.right !== undefined) {
      const anchor = anchors.right
      const end = rect.maxX + distance
      // 历史路径的框按节点中线定位（基线另有微调），配置净距时改按引线端居中。
      const textY = (configured ? anchor.y : cy) + midOffset
      const boxY = configured ? anchor.y : cy
      placements.push(horizontalCandidate(anchor, end, { x: end + textGap, y: textY, anchor: 'start' }, {
        minX: end + textGap,
        minY: boxY - boxAbove,
        maxX: end + textGap + width,
        maxY: boxY + boxBelow,
      }))
    }
    if (anchors.left !== undefined) {
      const anchor = anchors.left
      const end = rect.minX - distance
      const textY = (configured ? anchor.y : cy) + midOffset
      const boxY = configured ? anchor.y : cy
      placements.push(horizontalCandidate(anchor, end, { x: end - textGap, y: textY, anchor: 'end' }, {
        minX: end - textGap - width,
        minY: boxY - boxAbove,
        maxX: end - textGap,
        maxY: boxY + boxBelow,
      }))
    }
    if (anchors.top !== undefined) {
      const anchor = anchors.top
      const end = rect.minY - distance
      const textX = configured ? anchor.x : cx
      const textY = end - textGap - (configured ? fontSize * GLYPH_DESCENT_RATIO : 0)
      placements.push(verticalCandidate(anchor, end, { x: textX, y: textY, anchor: 'middle' }, {
        minX: textX - width / 2,
        minY: end - textGap - boxHeight,
        maxX: textX + width / 2,
        maxY: end - textGap,
      }))
    }
    if (anchors.bottom !== undefined) {
      const anchor = anchors.bottom
      const end = rect.maxY + distance
      const textX = configured ? anchor.x : cx
      // 历史路径的文字框顶就是引线端（净距 0）；配置净距时框顶按净距外移。
      const boxTop = end + (configured ? textGap : 0)
      const textY = boxTop + (configured ? fontSize * GLYPH_ASCENT_RATIO : bottomDrop)
      placements.push(verticalCandidate(anchor, end, { x: textX, y: textY, anchor: 'middle' }, {
        minX: textX - width / 2,
        minY: boxTop,
        maxX: textX + width / 2,
        maxY: boxTop + boxHeight,
      }))
    }
  }
  return placements
}

/**
 * 为轮廓生成四个斜向候选锚点（右上/左上/右下/左下），供正交方向均无空间
 * 时的二次扫描：密集图中先占位者可能把后处理目标挤成正交内嵌，斜向锚点
 * 多一个逃逸方向。引线自真实轮廓边沿 45° 外向，标号在线端外侧；同样按外推步长逐级远离。
 * @param input - 轮廓、标号文本、目标字号、归一 gap（斜向取 45° 分量）与外推参数。
 * @param bend - 折线策略；`single` 时每档先给折线候选再给直线候选。
 * @returns 按尝试顺序排列的斜向候选。
 */
function diagonalPlacements(input: PlacementInput, bend: LeaderBendStrategy): LeaderCandidate[] {
  const { outline, numeral, fontSize, gap, labelGap, push } = input
  const { width, midOffset, textGap } = labelMetrics(numeral, fontSize, labelGap)
  const configured = labelGap !== undefined
  const boxAbove = fontSize * GLYPH_ASCENT_RATIO
  const boxBelow = fontSize * GLYPH_DESCENT_RATIO
  const component = gap * Math.SQRT1_2
  const directions: { dx: number; dy: number; anchor: 'start' | 'end' }[] = [
    { dx: 1, dy: -1, anchor: 'start' },
    { dx: -1, dy: -1, anchor: 'end' },
    { dx: 1, dy: 1, anchor: 'start' },
    { dx: -1, dy: 1, anchor: 'end' },
  ]
  // 锚点只由轮廓与方向决定，逐级外推复用同一组；求交失败的方向不产生候选。
  const anchors = directions.map(direction => outlineAnchor(outline, direction.dx, direction.dy))
  const placements: LeaderCandidate[] = []
  for (const extra of pushOffsets(push)) {
    const offset = component + extra
    directions.forEach((direction, index) => {
      const anchor = anchors[index]
      if (anchor === undefined) return
      const endX = anchor.x + direction.dx * offset
      const endY = anchor.y + direction.dy * offset
      // 配置净距时文字框以引线端为中心横向外移，端点至框边的实测距离才等于配置值；
      // 历史路径沿 45° 同时外移，既有坐标不变。
      const textX = endX + direction.dx * textGap
      const textY = configured ? endY + midOffset : endY + direction.dy * textGap + midOffset
      const boxMinX = direction.anchor === 'end' ? textX - width : textX
      // 走廊取线段包围盒（不加厚）：斜向引线自轮廓边出发，加厚会使走廊回推到轮廓内。
      const corridor: LeaderRect = {
        minX: Math.min(anchor.x, endX),
        minY: Math.min(anchor.y, endY),
        maxX: Math.max(anchor.x, endX),
        maxY: Math.max(anchor.y, endY),
      }
      const textBox: LeaderRect = {
        minX: boxMinX,
        minY: textY - fontSize * GLYPH_ASCENT_RATIO,
        maxX: boxMinX + width,
        maxY: textY + fontSize * GLYPH_DESCENT_RATIO,
      }
      if (bend === 'single') {
        // 折线：指向段止于斜向端点，收尾段水平延伸一个文字净距；文字框再外移一个净距，
        // 使引线非部件端到框边的实测距离等于配置净距（缺省按字号比例）。
        const runEndX = endX + direction.dx * textGap
        const boxEdgeX = runEndX + direction.dx * textGap
        const bentBoxMinX = direction.anchor === 'end' ? boxEdgeX - width : boxEdgeX
        const bentTextY = endY + midOffset
        placements.push(elbowCandidate(
          { x1: anchor.x, y1: anchor.y, x2: endX, y2: endY },
          { x1: endX, y1: endY, x2: runEndX, y2: endY },
          'diagonal',
          { x: boxEdgeX, y: bentTextY, anchor: direction.anchor },
          { minX: bentBoxMinX, minY: bentTextY - boxAbove, maxX: bentBoxMinX + width, maxY: bentTextY + boxBelow },
        ))
      }
      placements.push({
        direction: 'diagonal',
        path: { kind: 'straight', segment: { x1: anchor.x, y1: anchor.y, x2: endX, y2: endY } },
        text: { x: textX, y: textY, anchor: direction.anchor },
        corridors: [corridor],
        textBox,
      })
    })
  }
  return placements
}

/**
 * 按外推步长交错斜向与正交候选：每一步先给四个斜向，再给四个正交。
 *
 * 两个生成函数对同一 `pushOffsets` 各产出四个候选，交替拼接后「近处斜向」
 * 先于「近处正交」，「远处斜向」仍先于「远处正交」，与逐级外推的意图一致。
 * @param input - 轮廓、标号文本、字号、间隙与外推参数。
 * @returns 斜向优先、正交兜底的候选序列。
 */
function diagonalFirstPlacements(input: PlacementInput, bend: LeaderBendStrategy): LeaderCandidate[] {
  const diagonals = diagonalPlacements(input, bend)
  const orthogonals = orthogonalPlacements(input)
  const diagonalPerStep = bend === 'single' ? 8 : 4
  const placements: LeaderCandidate[] = []
  for (let step = 0; step * diagonalPerStep < diagonals.length; step += 1) {
    placements.push(
      ...diagonals.slice(step * diagonalPerStep, (step + 1) * diagonalPerStep),
      ...orthogonals.slice(step * 4, (step + 1) * 4),
    )
  }
  return placements
}

/**
 * 候选是否可用：引线线段不得压盖其他轮廓、已放置标号或图内已绘线条；标号文本框
 * 还要与这些元素保持 `clearance` 净距，避免放置期判「不重叠」、复核期却判「净距不足」。
 * 自身轮廓不计入阻挡：锚点取自自身真实轮廓，引线按构造向外。
 * @param candidate - 候选放置。
 * @param otherRects - 其他目标的轮廓包围盒。
 * @param placedLabels - 已放置标号的文本框。
 * @param placedCorridors - 已放置引线的走廊。
 * @param obstacles - 图内已绘线条的占用。
 * @param clearance - 标号文本框的净距；0 时退化为零重叠判定。
 * @returns 位置可用时 true。
 */
function isFree(
  candidate: LeaderCandidate,
  otherRects: readonly LeaderRect[],
  placedLabels: readonly LeaderRect[],
  placedCorridors: readonly LeaderRect[],
  obstacles: LeaderObstacles,
  clearance: number,
): boolean {
  const blockers = [...otherRects, ...placedLabels, ...placedCorridors, ...obstacles.rects]
  if (candidate.corridors.some(corridor => blockers.some(other => overlaps(corridor, other)))) return false
  const clearText = inflateRect(candidate.textBox, clearance)
  if (blockers.some(other => overlaps(clearText, other))) return false
  const segments = pathSegments(candidate.path)
  if (obstacles.segments.some(segment => segments.some(line => segmentsIntersect(line, segment)))) return false
  return !obstacles.segments.some(segment => segmentIntersectsRect(segment, clearText))
}

/** 引线路径的全部线段；直线一段、折线两段。 */
function pathSegments(path: LeaderPath): readonly LeaderSegment[] {
  return path.kind === 'straight' ? [path.segment] : [path.point, path.run]
}

/** 基准线聚类的最远中心距（字号倍数）；几何构造常量，不是体例字段。 */
const CLUSTER_BAND_RATIO = 4

/** 基准线可尝试的侧边，按固定顺序选择第一个可行侧。 */
const BASELINE_SIDES = ['right', 'left', 'top', 'bottom'] as const

/** 基准线侧边。 */
type BaselineSide = (typeof BASELINE_SIDES)[number]

/** 轮廓中心。 */
function outlineCenter(outline: LeaderOutline): LeaderPoint {
  return { x: (outline.rect.minX + outline.rect.maxX) / 2, y: (outline.rect.minY + outline.rect.maxY) / 2 }
}

/**
 * 把目标分成基准线组。
 *
 * 调用方给出 `clusterId` 时按它分组，缺省目标各自成组；否则按轮廓中心在 y 轴上
 * 的邻近度聚类（相邻中心距不超过 {@link CLUSTER_BAND_RATIO} 倍字号）。分组只由
 * 几何决定，不接受模型坐标。
 * @param targets - 待放置目标。
 * @returns 按首成员 y 顺序排列的组。
 */
function clusterTargets(targets: readonly LeaderTarget[]): readonly (readonly LeaderTarget[])[] {
  if (targets.some(target => target.clusterId !== undefined)) {
    const groups = new Map<string, LeaderTarget[]>()
    for (const target of targets) {
      const key = target.clusterId ?? `#${target.groupId}`
      const bucket = groups.get(key)
      if (bucket === undefined) groups.set(key, [target])
      else bucket.push(target)
    }
    return [...groups.values()]
  }
  const sorted = [...targets].sort((a, b) => {
    const delta = outlineCenter(a.outline).y - outlineCenter(b.outline).y
    // 固定 locale：默认 locale 随环境变化会改变槽位顺序与输出字节。
    return delta === 0 ? a.groupId.localeCompare(b.groupId, 'en') : delta
  })
  const clusters: LeaderTarget[][] = []
  for (const target of sorted) {
    const current = clusters[clusters.length - 1]
    if (current === undefined) {
      clusters.push([target])
      continue
    }
    const previous = current[current.length - 1] as LeaderTarget
    const band = Math.max(previous.fontSize, target.fontSize) * CLUSTER_BAND_RATIO
    if (outlineCenter(target.outline).y - outlineCenter(previous.outline).y <= band) current.push(target)
    else clusters.push([target])
  }
  return clusters
}

/** 基准线组内的一条候选；目标与候选一一对应。 */
type BaselineEntry = { readonly target: LeaderTarget; readonly candidate: LeaderCandidate }

/** 侧边对应的轮廓锚点方向。 */
function sideDirection(side: BaselineSide): { dx: number; dy: number } {
  switch (side) {
    case 'right': return { dx: 1, dy: 0 }
    case 'left': return { dx: -1, dy: 0 }
    case 'top': return { dx: 0, dy: -1 }
    case 'bottom': return { dx: 0, dy: 1 }
  }
}

/** 侧边对应的基准线坐标：组轮廓的外缘再外移 distance。 */
function baselineCoordinate(cluster: readonly LeaderTarget[], side: BaselineSide, distance: number): number {
  const rects = cluster.map(target => target.outline.rect)
  switch (side) {
    case 'right': return rects.reduce((max, rect) => Math.max(max, rect.maxX), Number.NEGATIVE_INFINITY) + distance
    case 'left': return rects.reduce((min, rect) => Math.min(min, rect.minX), Number.POSITIVE_INFINITY) - distance
    case 'top': return rects.reduce((min, rect) => Math.min(min, rect.minY), Number.POSITIVE_INFINITY) - distance
    case 'bottom': return rects.reduce((max, rect) => Math.max(max, rect.maxY), Number.NEGATIVE_INFINITY) + distance
  }
}

/**
 * 为一个基准线组生成候选：指向段自轮廓外缘到共享基准线，收尾段沿基准线到标号槽位。
 *
 * 槽位按锚点在该侧轴上的投影排序，并按标号框尺寸与净距依次外推，保证同组标号
 * 不重叠。任一组员在该侧没有轮廓锚点时整侧不可用。
 * @param cluster - 同组目标。
 * @param side - 基准线所在侧。
 * @param distance - 轮廓外缘到基准线的距离。
 * @param clearance - 标号框净距（求解器单位）。
 * @param labelGap - 引线端到文字框边的净距；undefined 时按字号比例。
 * @returns 组内候选；该侧不可用时 undefined。
 */
function baselineEntries(
  cluster: readonly LeaderTarget[],
  side: BaselineSide,
  distance: number,
  clearance: number,
  labelGap: number | undefined,
): BaselineEntry[] | undefined {
  const direction = sideDirection(side)
  const anchors = cluster.map(target => outlineAnchor(target.outline, direction.dx, direction.dy))
  if (anchors.some(anchor => anchor === undefined)) return undefined
  const baseline = baselineCoordinate(cluster, side, distance)
  const verticalSide = side === 'left' || side === 'right'
  const entries = cluster.map((target, index) => {
    const anchor = anchors[index] as LeaderPoint
    const metrics = labelMetrics(target.numeral, target.fontSize, labelGap)
    const boxAbove = target.fontSize * GLYPH_ASCENT_RATIO
    const boxBelow = target.fontSize * GLYPH_DESCENT_RATIO
    const boxHeight = boxAbove + boxBelow
    return {
      target,
      anchor,
      metrics,
      boxAbove,
      boxBelow,
      boxHeight,
      projection: verticalSide ? anchor.y : anchor.x,
    }
  })
  entries.sort((a, b) => {
    const delta = a.projection - b.projection
    return delta === 0 ? a.target.groupId.localeCompare(b.target.groupId, 'en') : delta
  })
  const slots: number[] = []
  for (const [index, entry] of entries.entries()) {
    if (index === 0) {
      slots.push(entry.projection)
      continue
    }
    const previous = entries[index - 1] as (typeof entries)[number]
    const previousExtent = verticalSide ? previous.boxHeight : previous.metrics.width
    const extent = verticalSide ? entry.boxHeight : entry.metrics.width
    const minimum = (slots[index - 1] as number) + previousExtent / 2 + extent / 2 + clearance
    slots.push(Math.max(entry.projection, minimum))
  }
  return entries.map((entry, index) => {
    const slot = slots[index] as number
    const { width, midOffset, textGap } = entry.metrics
    if (verticalSide) {
      const bend = { x: baseline, y: entry.anchor.y }
      const runEnd = { x: baseline, y: slot }
      const point = { x1: entry.anchor.x, y1: entry.anchor.y, x2: bend.x, y2: bend.y }
      const boxMinX = side === 'right' ? baseline + textGap : baseline - textGap - width
      const textY = slot + midOffset
      const textBox = {
        minX: boxMinX,
        minY: textY - entry.boxAbove,
        maxX: boxMinX + width,
        maxY: textY + entry.boxBelow,
      }
      const text = {
        x: side === 'right' ? boxMinX : boxMinX + width,
        y: textY,
        anchor: side === 'right' ? 'start' as const : 'end' as const,
      }
      return {
        target: entry.target,
        candidate: baselineCandidate(point, { x1: bend.x, y1: bend.y, x2: runEnd.x, y2: runEnd.y }, text, textBox),
      }
    }
    const bend = { x: entry.anchor.x, y: baseline }
    const runEnd = { x: slot, y: baseline }
    const point = { x1: entry.anchor.x, y1: entry.anchor.y, x2: bend.x, y2: bend.y }
    const boxMinY = side === 'top' ? baseline - textGap - entry.boxHeight : baseline + textGap
    const textY = boxMinY + entry.boxHeight / 2 + midOffset
    const textBox = {
      minX: slot - width / 2,
      minY: textY - entry.boxAbove,
      maxX: slot + width / 2,
      maxY: textY + entry.boxBelow,
    }
    const text = { x: slot, y: textY, anchor: 'middle' as const }
    return {
      target: entry.target,
      candidate: baselineCandidate(point, { x1: bend.x, y1: bend.y, x2: runEnd.x, y2: runEnd.y }, text, textBox),
    }
  })
}

/** 基准线候选：运行段为零长时退化为直线，否则走一次折线。 */
function baselineCandidate(
  point: LeaderSegment,
  run: LeaderSegment,
  text: { readonly x: number; readonly y: number; readonly anchor: LeaderTextAnchor },
  textBox: LeaderRect,
): LeaderCandidate {
  if (Math.abs(run.x2 - run.x1) < 1e-9 && Math.abs(run.y2 - run.y1) < 1e-9) {
    return {
      direction: 'orthogonal',
      path: { kind: 'straight', segment: point },
      text,
      corridors: [orthogonalCorridor(point)],
      textBox,
    }
  }
  return elbowCandidate(point, run, 'orthogonal', text, textBox)
}

/** 两条候选是否互相冲突：走廊重叠或引线路径相交；同基准线的运行段共线不算。 */
function candidatesConflict(a: LeaderCandidate, b: LeaderCandidate): boolean {
  const blockers = [b.textBox]
  if (a.corridors.some(corridor => blockers.some(other => overlaps(corridor, other)))) return true
  for (const first of pathSegments(a.path)) {
    for (const second of pathSegments(b.path)) {
      if (sharedRun(a.path, first, b.path, second)) continue
      // 端点落在另一条引线上是 T 形相接，与复核的交叉判据一致，不算冲突。
      if (segmentsCrossProperly(first, second)) return true
    }
  }
  return false
}

/** 两段是否为同一基准线上的运行段：共线重叠属于共用基准线，不是引线交叉。 */
function sharedRun(
  a: LeaderPath,
  first: LeaderSegment,
  b: LeaderPath,
  second: LeaderSegment,
): boolean {
  if (a.kind !== 'elbow' || b.kind !== 'elbow') return false
  if (first !== a.run || second !== b.run) return false
  const vertical = first.x1 === first.x2 && second.x1 === second.x2 && first.x1 === second.x1
  const horizontal = first.y1 === first.y2 && second.y1 === second.y2 && first.y1 === second.y1
  return vertical || horizontal
}

/** 一个基准线组的全部候选是否可用；同组候选之间也按净距与路径判定。 */
function baselineEntriesFree(
  entries: readonly BaselineEntry[],
  options: LeaderSolveOptions,
  placedLabels: readonly LeaderRect[],
  placedCorridors: readonly LeaderRect[],
): boolean {
  for (const entry of entries) {
    if (!isFree(entry.candidate, entry.target.blockers, placedLabels, placedCorridors, options.obstacles, options.clearance)) {
      return false
    }
    for (const other of entries) {
      if (other === entry) continue
      if (candidatesConflict(entry.candidate, other.candidate)) return false
    }
  }
  return true
}

/**
 * 尝试把一个组排到基准线上：依次试四个侧边，每侧再按外推步长外移基准线。
 * @param cluster - 同组目标。
 * @param options - 求解选项。
 * @param placedLabels - 已放标号框。
 * @param placedCorridors - 已放引线走廊。
 * @returns 组内候选；所有侧边与外推档都不可用时 undefined。
 */
function tryBaselineCluster(
  cluster: readonly LeaderTarget[],
  options: LeaderSolveOptions,
  placedLabels: readonly LeaderRect[],
  placedCorridors: readonly LeaderRect[],
): BaselineEntry[] | undefined {
  for (const side of BASELINE_SIDES) {
    for (const extra of pushOffsets(options.push)) {
      const entries = baselineEntries(cluster, side, options.gap + extra, options.clearance, options.labelGap)
      if (entries === undefined) continue
      if (!baselineEntriesFree(entries, options, placedLabels, placedCorridors)) continue
      return entries
    }
  }
  return undefined
}

/** 校验组 id 非空且唯一；重复组会使标号与引线的关联不唯一。 */
function assertUniqueGroups(targets: readonly LeaderTarget[]): void {
  const seen = new Set<string>()
  for (const target of targets) {
    if (target.groupId === '') {
      throw new LeaderSolveError('empty-group', '引线目标的 groupId 不能为空')
    }
    if (target.clusterId === '') {
      throw new LeaderSolveError('empty-cluster', '引线目标的 clusterId 不能为空')
    }
    if (seen.has(target.groupId)) {
      throw new LeaderSolveError('duplicate-group', `引线目标的 groupId 重复：${target.groupId}`)
    }
    seen.add(target.groupId)
  }
}

/** 把候选放置附加目标身份；标号与引线共用同一组 id。 */
function identify(target: LeaderTarget, candidate: LeaderCandidate): LeaderPlacement {
  return {
    groupId: target.groupId,
    numeral: target.numeral,
    fontSize: target.fontSize,
    direction: candidate.direction,
    path: candidate.path,
    text: candidate.text,
    corridors: candidate.corridors,
    textBox: candidate.textBox,
  }
}

/**
 * 求解一批目标的标号落点与引线。
 *
 * 目标按数组顺序处理；每个目标先按 `geometry` 生成候选，取第一个不与已放置元素、
 * 其他轮廓或图内线条冲突的位置。斜向优先时全部候选失败返回 `no-space`；
 * 候选方向与真实轮廓没有交点时返回 `anchor-unavailable`。正交优先时首轮只试
 * 正交方向，失败的目标在第二阶段改用斜向候选，与旧 SVG 后处理的顺序一致。
 *
 * `baseline: 'column'` 时先按组尝试共享基准线，成功的目标不再走单目标候选；
 * 组排布失败的目标回退到同一条单目标候选链。`bend: 'single'` 只影响单目标链：
 * 每档先试折线候选，再试同档直线候选。
 *
 * @param targets - 需要放置的目标；`groupId` 必须非空且唯一。
 * @param options - 间距、净距、外推、障碍、候选顺序、折线与基准线策略。
 * @returns 与 `targets` 同序的结果；`phase` 标记该结果属于首轮还是第二阶段。
 * @throws LeaderSolveError `groupId` 为空或重复时。
 */
export function solveLeaderPlacements(
  targets: readonly LeaderTarget[],
  options: LeaderSolveOptions,
): readonly LeaderSolveResult[] {
  assertUniqueGroups(targets)
  const results = new Map<string, LeaderSolveResult>()
  const placedLabels: LeaderRect[] = []
  const placedCorridors: LeaderRect[] = []
  const pending: LeaderTarget[] = []
  const inputOf = (target: LeaderTarget): PlacementInput => ({
    outline: target.outline,
    numeral: target.numeral,
    fontSize: target.fontSize,
    gap: options.gap,
    labelGap: options.labelGap,
    push: options.push,
  })
  const findFree = (candidates: readonly LeaderCandidate[], target: LeaderTarget): LeaderCandidate | undefined =>
    candidates.find(candidate =>
      isFree(candidate, target.blockers, placedLabels, placedCorridors, options.obstacles, options.clearance))
  const accept = (
    target: LeaderTarget,
    candidate: LeaderCandidate,
    phase: LeaderSolvePhase,
    viaBaseline = false,
  ): void => {
    placedCorridors.push(...candidate.corridors)
    placedLabels.push(candidate.textBox)
    const placement = identify(target, candidate)
    results.set(target.groupId, {
      status: 'placed',
      phase,
      placement: viaBaseline ? { ...placement, baseline: true } : placement,
    })
  }
  const fail = (target: LeaderTarget, status: 'no-space' | 'anchor-unavailable', phase: LeaderSolvePhase): void => {
    results.set(target.groupId, status === 'no-space'
      ? { status: 'no-space', phase, groupId: target.groupId }
      : { status: 'anchor-unavailable', phase, groupId: target.groupId })
  }
  const remaining: LeaderTarget[] = []
  if (options.baseline === 'column') {
    for (const cluster of clusterTargets(targets)) {
      const entries = tryBaselineCluster(cluster, options, placedLabels, placedCorridors)
      if (entries === undefined) continue
      for (const entry of entries) accept(entry.target, entry.candidate, 1, true)
    }
  }
  for (const target of targets) {
    if (results.has(target.groupId)) continue
    remaining.push(target)
  }
  for (const target of remaining) {
    const input = inputOf(target)
    if (options.geometry === 'orthogonal-first') {
      const chosen = findFree(orthogonalPlacements(input), target)
      if (chosen === undefined) {
        pending.push(target)
        continue
      }
      accept(target, chosen, 1)
      continue
    }
    const candidates = diagonalFirstPlacements(input, options.bend)
    if (candidates.length === 0) {
      fail(target, 'anchor-unavailable', 1)
      continue
    }
    const chosen = findFree(candidates, target)
    if (chosen === undefined) {
      fail(target, 'no-space', 1)
      continue
    }
    accept(target, chosen, 1)
  }
  if (options.geometry === 'orthogonal-first') {
    // 二次扫描：正交方向失败的目标改试斜向锚点，仍无空间才退化为内嵌标号。
    for (const target of pending) {
      const candidates = diagonalPlacements(inputOf(target), options.bend)
      if (candidates.length === 0) {
        fail(target, 'anchor-unavailable', 2)
        continue
      }
      const chosen = findFree(candidates, target)
      if (chosen === undefined) {
        fail(target, 'no-space', 2)
        continue
      }
      accept(target, chosen, 2)
    }
  }
  return targets.map((target) => {
    const result = results.get(target.groupId)
    /* v8 ignore next -- every validated target receives a result in one of the passes above. */
    if (result === undefined) throw new LeaderSolveError('duplicate-group', `目标 ${target.groupId} 没有求解结果`)
    return result
  })
}
