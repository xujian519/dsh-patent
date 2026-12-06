/**
 * 标号与引线的唯一放置几何。
 *
 * 候选方向、逐级外推、碰撞判定与放置顺序只在本模块实现；`leader-line.ts`
 * 只解析 SVG、调用求解并序列化结果。长度单位由调用方决定：PDIR-G 通路用毫米，
 * SVG 适配器用根坐标系的用户单位，比较与偏移保持同一单位即可。
 *
 * 每个目标以调用方给出的 `groupId` 关联它的标号与引线。求解器要求组 id 非空且
 * 图内唯一；重复组会让两条引线争用同一标号身份，直接 fail loud。
 * @module @deepseek-ai/dsh-patent-tools/figure/solver/leader
 */

import { raySegmentIntersection, segmentsIntersect } from '../geometry.ts'
import { GLYPH_ASCENT_RATIO, GLYPH_DESCENT_RATIO } from '../glyph-box.ts'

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

/** 一个需要放置标号与引线的目标。 */
export type LeaderTarget = {
  /** 标号与引线共享的组 id；同一批目标内必须唯一。 */
  readonly groupId: string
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
  /** 引线线段。 */
  readonly line: LeaderSegment
  /** 标号基线与对齐方式。 */
  readonly text: { readonly x: number; readonly y: number; readonly anchor: LeaderTextAnchor }
  /** 引线走廊与标号文本框，已放元素之间按它避让。 */
  readonly occupied: readonly [LeaderRect, LeaderRect]
}

/** 放置阶段；正交优先策略的第二阶段是对首轮失败目标的斜向扫描。 */
export type LeaderSolvePhase = 1 | 2

/** 一个目标的求解结果。 */
export type LeaderSolveResult =
  | { readonly status: 'placed'; readonly phase: LeaderSolvePhase; readonly placement: LeaderPlacement }
  | { readonly status: 'no-space'; readonly phase: LeaderSolvePhase; readonly groupId: string }
  | { readonly status: 'anchor-unavailable'; readonly phase: LeaderSolvePhase; readonly groupId: string }

/** 放置求解失败类别。 */
export type LeaderSolveErrorCode = 'empty-group' | 'duplicate-group'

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

/** 标号文本行高相对 font-size 的比例（占位与碰撞判定用）。 */
const NUMERAL_TEXT_HEIGHT_RATIO = 1.2

/** 标号文本框在估算字宽之外的额外留白相对 font-size 的比例。 */
const NUMERAL_PAD_RATIO = 0.2

/** 标号基线相对锚点的微调（font-size 的分数）：左右向垂直居中、上下向让位引线端。 */
const TEXT_BASELINE_MID_RATIO = 0.35
const TEXT_GAP_RATIO = 0.3
const TEXT_BOTTOM_DROP_RATIO = 0.9

/** 文本框估算：字宽相对 font-size 的比例（ASCII 与 CJK 分别取窄/满宽）。 */
const ASCII_WIDTH_RATIO = 0.55
const CJK_WIDTH_RATIO = 1

/** 文本框估算：基线到框顶/框底相对 font-size 的比例。 */
const TEXT_ASCENT_RATIO = 0.8
const TEXT_DESCENT_RATIO = 0.25

/** CJK 字符（含全角标点）判定，用于文本框估算。 */
const CJK_CHAR_PATTERN = /[\u3000-\u9fff\uff00-\uffef]/

/**
 * 估算文本宽度（CJK 按满宽、其余按窄宽）。
 * @param text - 文本内容。
 * @param fontSize - 字号（与调用方坐标同单位）。
 * @returns 估算宽度。
 */
export function leaderTextWidth(text: string, fontSize: number): number {
  let width = 0
  for (const char of text) width += fontSize * (CJK_CHAR_PATTERN.test(char) ? CJK_WIDTH_RATIO : ASCII_WIDTH_RATIO)
  return width
}

/**
 * 通用文字占位框：基线锚点、字号与对齐方式决定可见范围。
 *
 * 边标签、避让判定与标号文本框共用同一组历史比例；标号自己的框按
 * {@link labelMetrics} 另加留白。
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
  const width = leaderTextWidth(text, fontSize)
  const minX = anchor === 'end' ? origin.x - width : anchor === 'middle' ? origin.x - width / 2 : origin.x
  return {
    minX,
    minY: origin.y - fontSize * TEXT_ASCENT_RATIO,
    maxX: minX + width,
    maxY: origin.y + fontSize * TEXT_DESCENT_RATIO,
  }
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
type LeaderCandidate = Pick<LeaderPlacement, 'direction' | 'line' | 'text' | 'occupied'>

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
  return { direction: 'orthogonal', line, text, occupied: [corridor, textBox] }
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
  const boxAbove = fontSize * (configured ? GLYPH_ASCENT_RATIO : NUMERAL_TEXT_HEIGHT_RATIO / 2)
  const boxBelow = fontSize * (configured ? GLYPH_DESCENT_RATIO : NUMERAL_TEXT_HEIGHT_RATIO / 2)
  const boxHeight = fontSize * (configured ? GLYPH_ASCENT_RATIO + GLYPH_DESCENT_RATIO : NUMERAL_TEXT_HEIGHT_RATIO)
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
 * @returns 按尝试顺序排列的斜向候选。
 */
function diagonalPlacements(input: PlacementInput): LeaderCandidate[] {
  const { outline, numeral, fontSize, gap, labelGap, push } = input
  const { width, midOffset, textGap } = labelMetrics(numeral, fontSize, labelGap)
  const configured = labelGap !== undefined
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
        minY: textY - fontSize * (configured ? GLYPH_ASCENT_RATIO : TEXT_ASCENT_RATIO),
        maxX: boxMinX + width,
        maxY: textY + fontSize * (configured ? GLYPH_DESCENT_RATIO : TEXT_DESCENT_RATIO),
      }
      placements.push({
        direction: 'diagonal',
        line: { x1: anchor.x, y1: anchor.y, x2: endX, y2: endY },
        text: { x: textX, y: textY, anchor: direction.anchor },
        occupied: [corridor, textBox] as const,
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
function diagonalFirstPlacements(input: PlacementInput): LeaderCandidate[] {
  const diagonals = diagonalPlacements(input)
  const orthogonals = orthogonalPlacements(input)
  const placements: LeaderCandidate[] = []
  for (let index = 0; index < Math.max(diagonals.length, orthogonals.length); index += 4) {
    placements.push(...diagonals.slice(index, index + 4), ...orthogonals.slice(index, index + 4))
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
  const corridor = candidate.occupied[0]
  const text = candidate.occupied[1]
  const blockers = [...otherRects, ...placedLabels, ...placedCorridors, ...obstacles.rects]
  if (blockers.some(other => overlaps(corridor, other))) return false
  const clearText = inflateRect(text, clearance)
  if (blockers.some(other => overlaps(clearText, other))) return false
  if (obstacles.segments.some(segment => segmentsIntersect(candidate.line, segment))) return false
  return !obstacles.segments.some(segment => segmentIntersectsRect(segment, clearText))
}

/** 校验组 id 非空且唯一；重复组会使标号与引线的关联不唯一。 */
function assertUniqueGroups(targets: readonly LeaderTarget[]): void {
  const seen = new Set<string>()
  for (const target of targets) {
    if (target.groupId === '') {
      throw new LeaderSolveError('empty-group', '引线目标的 groupId 不能为空')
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
    line: candidate.line,
    text: candidate.text,
    occupied: candidate.occupied,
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
 * @param targets - 需要放置的目标；`groupId` 必须非空且唯一。
 * @param options - 间距、净距、外推、障碍与候选顺序。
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
  const accept = (target: LeaderTarget, candidate: LeaderCandidate, phase: LeaderSolvePhase): void => {
    placedCorridors.push(candidate.occupied[0])
    placedLabels.push(candidate.occupied[1])
    results.set(target.groupId, { status: 'placed', phase, placement: identify(target, candidate) })
  }
  const fail = (target: LeaderTarget, status: 'no-space' | 'anchor-unavailable', phase: LeaderSolvePhase): void => {
    results.set(target.groupId, status === 'no-space'
      ? { status: 'no-space', phase, groupId: target.groupId }
      : { status: 'anchor-unavailable', phase, groupId: target.groupId })
  }
  for (const target of targets) {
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
    const candidates = diagonalFirstPlacements(input)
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
      const candidates = diagonalPlacements(inputOf(target))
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
