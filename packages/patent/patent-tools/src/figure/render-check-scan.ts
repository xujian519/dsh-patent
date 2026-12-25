/**
 * SVG 图面扫描：把矢量源按文档序遍历成根坐标系下的描边图形与文字。
 *
 * 这是 `render-check` 的量测前端；复核判据在 `render-check.ts`。单个元素的属性继承
 * 与几何解析在 `render-check-element.ts`。输入安全检查仍由调用方在扫描前执行
 * （{@link scanSvg} 本身只读文本）。
 * @module @deepseek-ai/dsh-patent-tools/figure/render-check-scan
 */

import { glyphBox } from './glyph-box.ts'
import type { GlyphBox, GlyphQuad, GlyphTextAnchor } from './glyph-box.ts'
import { resolveSvgViewport } from './svg-viewport.ts'
import {
  attr,
  childFrame,
  dashPatternUser,
  geometryOf,
  mapPoint,
  num,
  scaleOf,
  styled,
} from './render-check-element.ts'
import type { Frame, Matrix, Point, Poly, ScanGroup, Segment, SubPath } from './render-check-element.ts'
export type { Point, Poly, Segment, SubPath } from './render-check-element.ts'
export { CIRCLE_GON_SEGMENTS } from './render-check-element.ts'

/**
 * 绘图侧标注同一零件轮廓分组的属性名（见 `primitives/section-layout.ts` 的 `polygonElement`）。
 * 同一零件的轮廓、孔环与显式 `part_group` 多段轮廓共用此值；没有这个标注时复核把每个
 * 闭合轮廓各自当成一件。
 */
const HATCH_GROUP_ATTRIBUTE = 'data-dsh-hatch-group'
/**
 * 绘图侧标注线段角色的属性名（见 `section-diagram.ts` 的 `segmentElement`）：值为
 * {@link LEADER_ROLE} 的线段是引线，值为 {@link CENTERLINE_ROLE} 的线段是中心线。
 * 引线止于文字占位框外框，参与「贯穿」判定才有可读性，「净距」判据必须排除它；
 * 中心线不是剖面线，剖面线识别与相邻零件判据必须排除它。
 */
const ROLE_ATTRIBUTE = 'data-dsh-role'
/** 标号与引线共享的标注组属性名（见 `leader-line.ts` 的 `leaderLineFragment`）。 */
const ANNOTATION_ID_ATTRIBUTE = 'data-annotation-id'
/** 折线引线的段角色属性名：`point` 是指向段，`run` 是收尾段（`bend` 为水平尾段，`baseline` 沿基准线）。 */
const LEADER_PART_ATTRIBUTE = 'data-dsh-leader-part'
/** 共享基准线引线的标记属性：指向段垂直于离开的轮廓边，轴线角度判据不适用。 */
const LEADER_BASELINE_ATTRIBUTE = 'data-dsh-leader-baseline'
/** 引线的角色取值。 */
export const LEADER_ROLE = 'leader'
/** 中心线（细点划线）的角色取值；剖面线识别必须排除它。 */
export const CENTERLINE_ROLE = 'centerline'

/** 折线引线的段角色；`run` 是收尾段（水平尾段或沿基准线的运行段）。直线引线没有该属性。 */
export type LeaderPart = 'point' | 'run'

/** 端子（圆点或箭头）的角色取值；端子不是图线，不参与引线角度与文字贯穿判定。 */
export const TERMINAL_ROLE = 'terminal'
const DEFAULT_STROKE_WIDTH = 1
/**
 * SVG 未声明 `font-size` 时的初值（用户单位，即 CSS 的 `medium` = 16 px）。
 * 本机 Inkscape 1.4.4 对缺省字号实测约 12 用户单位，取 16（规范初值）偏保守：
 * 估出的占位框更大，漏报少、误报多，而漏报的代价是交付了读不出的图。
 */
const DEFAULT_FONT_SIZE_USER = 16

/** 文字占位框经变换后的像：`O`、`O+e1`、`O+e1+e2`、`O+e2`。 */
type Quad = readonly [Point, Point, Point, Point]

/** 一个描边图形（元素可能含多条子路径）。 */
type Shape = {
  readonly subpaths: readonly SubPath[]
  /** 线宽（毫米，已按元素的累计缩放换算）。 */
  readonly strokeWidthMm: number
  /** 是否描边：`stroke: none` 的填充图元不计入线宽分布，但其几何仍参与贯穿与越界判定。 */
  readonly stroked: boolean
  /** `stroke-dasharray` 的虚线段长（毫米，已按累计缩放换算）；实线元素为 undefined。 */
  readonly dashPatternMm?: readonly number[]
  /** `data-dsh-hatch-group`：同一材料的轮廓共用此值（绘图侧标注）；未标注时为 undefined。 */
  readonly hatchGroup?: number
  /** `data-dsh-role`：绘图侧标注的线段角色（自身声明或自祖先 `<g>` 继承）；{@link LEADER_ROLE} 表示引线，{@link CENTERLINE_ROLE} 表示中心线。 */
  readonly role?: string
  /** `data-dsh-leader-part`：折线引线的段角色；直线引线为 undefined。 */
  readonly leaderPart?: LeaderPart
  /** `data-dsh-leader-baseline`：该段来自共享基准线组。 */
  readonly leaderBaseline?: boolean
  /** `data-annotation-id`：标号、引线与辅助文字共享的标注组；未标注时 undefined。 */
  readonly annotationId?: string
  /** 该元素的不透明填充是否遮挡其下已绘制的图元（白填充）。 */
  readonly occludes: boolean
  /** 该元素的填充规则；涂黑路径用 even-odd 排除孔洞。 */
  readonly fillRule?: 'evenodd'
  /** 该元素是否使用黑色实心填充（剖视涂黑）。 */
  readonly solidInk: boolean
  /**
   * 填充既不是 `none`/`transparent`，也不是白。DXF 只写轮廓，并据此警告一次。
   * 文字的黑填充不算：文字不是 shape。
   */
  readonly regionFill: boolean
  /** 元素在文档序中的位置（0 起）：遮挡只作用于序号更小的图元。 */
  readonly order: number
  /** 所属语义分组（最近一层 `<g class="node|edge">`）；无分组时为 undefined。 */
  readonly group?: ScanGroup
}

/** 一个文字元素：内容与经该元素变换后的文字占位框。 */
export type ScannedText = {
  readonly content: string
  /** 占位框（该元素自身坐标系，用户单位）。 */
  readonly box: GlyphBox
  /** 该元素的累计变换（占位框经它映射到根坐标系）。 */
  readonly matrix: Matrix
  /** 基线锚点（根坐标系，毫米）：该标签自身的 `x`/`y` 经累计变换后的点。 */
  readonly baseline: Point
  /**
   * `text-anchor`（自祖先继承，经白名单）。
   * DXF 用它写水平对齐；占位框左缘仍由 {@link glyphBox} 按同一取值计算。
   */
  readonly textAnchor: GlyphTextAnchor
  /**
   * 该 `<text>` 自身的 `data-dsh-role`。不从父元素继承，避免一组角色把图内标号一并豁免。
   * 落版页使用 `caption`；旧 SVG 的 `sheet-number` 仍被识别。
   */
  readonly role?: string
  /** `data-annotation-id`：与引线共享的标注组；未标注时 undefined。 */
  readonly annotationId?: string
  /** 所属语义分组（{@link ScanGroup}）；无分组时为 undefined。 */
  readonly group?: ScanGroup
}

/** 一条落在图面上的线段及其来源。 */
export type DrawnSegment = {
  readonly segment: Segment
  /** 所属图形的文档序（{@link Shape.order}）。 */
  readonly order: number
  /** 所属图形被标注为引线（{@link ROLE_ATTRIBUTE}）。 */
  readonly leader: boolean
  /** 折线引线的段角色；直线引线为 undefined。 */
  readonly leaderPart?: LeaderPart
  /** `data-dsh-leader-baseline`：该段来自共享基准线组。 */
  readonly leaderBaseline?: boolean
  /** 所属图形被标注为端子（{@link TERMINAL_ROLE}）；端子是实心符号，不算图线。 */
  readonly terminal: boolean
  /** `data-annotation-id`：与标号共享的标注组；未标注时 undefined。 */
  readonly annotationId?: string
  /** 所属语义分组（{@link ScanGroup}）；无分组时为 undefined。 */
  readonly group?: ScanGroup
}

/** 遮挡面：不透明填充的闭合轮廓及其文档序。 */
export type Occluder = { readonly points: Poly; readonly order: number }

/** 轴对齐包围盒（毫米/用户单位，随调用处的坐标系）。 */
export type BoundsBox = {
  readonly minX: number
  readonly minY: number
  readonly maxX: number
  readonly maxY: number
}

/**
 * 扫描选项。
 */
export type ScanOptions = {
  /**
   * 把 C/S/Q/T/A 折成弦高不超过该毫米数的折线。
   * 缺省时不折线，曲线只取端点并在 `unmeasured` 里声明端点弦近似；需要曲线几何的
   * 调用方（渲染复核、DXF 转换、墨迹范围校验）都应显式传入。
   */
  curveToleranceMm?: number
}

/** 一张 SVG 的图面事实。 */
export type Scan = {
  readonly widthMm: number | undefined
  readonly heightMm: number | undefined
  readonly shapes: readonly Shape[]
  readonly texts: readonly ScannedText[]
  /** 未量测原因（去重，按首次出现顺序）。 */
  readonly unmeasured: readonly string[]
}

/** 匹配任意元素起止标签：组 1 = `/` 关闭标记，组 2 = 元素名，组 3 = 属性原文，组 4 = `/` 自闭合。 */
const TAG_PATTERN = /<(\/?)([A-Za-z][\w:.-]*)((?:"[^"]*"|[^>])*?)(\/?)>/g

/** 端头标记（`marker-start/mid/end`）：端头画出的箭头墨迹不在量测范围。 */
const MARKER_PATTERN = /\bmarker-(?:start|mid|end)\s*=/

/** `<tspan>` 的位置或位移（`x`/`y`/`dx`/`dy`）：逐行偏移不在量测范围。 */
const TSPAN_OFFSET_PATTERN = /\b(?:x|y|dx|dy)\s*=/

/** 文字基线属性：基线位置不在量测范围。 */
const BASELINE_PATTERN = /\b(?:dominant|alignment)-baseline\s*=/

/** 相对视口的百分比长度：矢量源上无法解析成绝对长度。 */
const PERCENT_LENGTH_PATTERN = /\b(?:x|y|x1|y1|x2|y2|cx|cy|r|rx|ry|width|height|stroke-width|stroke-dasharray|font-size)\s*=\s*"[^"]*%/

/**
 * 读取绘图侧标注的轮廓分组号（{@link HATCH_GROUP_ATTRIBUTE}）。
 * @param raw - 属性原文。
 * @returns 非负整数分组号；缺失或非法时 undefined，该轮廓自成一组。
 */
function hatchGroupValue(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined
  const value = Number(raw)
  return Number.isInteger(value) && value >= 0 ? value : undefined
}

/**
 * 读取折线引线的段角色（{@link LEADER_PART_ATTRIBUTE}）。
 * @param raw - 属性原文。
 * @returns `point`、`run`，或缺失/未知时 undefined。
 */
function leaderPartValue(raw: string | undefined): LeaderPart | undefined {
  return raw === 'point' || raw === 'run' ? raw : undefined
}

/**
 * 文字元素记录：内容、占位框与该元素的累计变换。
 * @param content - 文本节点内容（已去标签与首尾空白）。
 * @param tag - `<text>` 标签原文。
 * @param frame - 该元素的帧。
 * @returns 文字记录。
 */
function textEntry(content: string, tag: string, frame: Frame): ScannedText {
  const anchor: Point = [num(tag, 'x') ?? 0, num(tag, 'y') ?? 0]
  const role = attr(tag, ROLE_ATTRIBUTE)
  const annotationId = attr(tag, ANNOTATION_ID_ATTRIBUTE)
  return {
    content,
    box: glyphBox(content, anchor, frame.fontSizeUser, frame.textAnchor),
    matrix: frame.matrix,
    baseline: mapPoint(frame.matrix, anchor),
    textAnchor: frame.textAnchor,
    ...(role === undefined ? {} : { role }),
    ...(annotationId === undefined ? {} : { annotationId }),
    ...(frame.group === undefined ? {} : { group: frame.group }),
  }
}

/**
 * 文字占位框在图面上的像：原点取框左上角的像，两条边向量取框的两条边经同一变换后的像。
 * @param text - 文字记录。
 * @returns 仿射矩形（根坐标系，毫米）。
 */
export function textQuad(text: ScannedText): GlyphQuad {
  const origin = mapPoint(text.matrix, [text.box.minX, text.box.minY])
  const across = mapPoint(text.matrix, [text.box.maxX, text.box.minY])
  const down = mapPoint(text.matrix, [text.box.minX, text.box.maxY])
  return {
    origin,
    edgeWidth: [across[0] - origin[0], across[1] - origin[1]],
    edgeHeight: [down[0] - origin[0], down[1] - origin[1]],
  }
}

/**
 * 仿射矩形的四角（左上、右上、右下、左下）。
 * @param quad - 仿射矩形。
 * @returns 四角坐标。
 */
export function quadCorners(quad: GlyphQuad): Quad {
  const [originX, originY] = quad.origin
  const [widthX, widthY] = quad.edgeWidth
  const [heightX, heightY] = quad.edgeHeight
  return [
    [originX, originY],
    [originX + widthX, originY + widthY],
    [originX + widthX + heightX, originY + widthY + heightY],
    [originX + heightX, originY + heightY],
  ]
}

/**
 * 遍历 SVG：按文档序把每个元素变换到根坐标系，收集描边图形与文字，并记录未量测的原因。
 *
 * 根元素的视口（画布尺寸、viewBox、preserveAspectRatio）由 svg-viewport 解析后作为根帧
 * 的矩阵，故此后所有坐标与长度都是毫米：落版页、拼版页、px 级用户单位的导出文件都换算
 * 到同一口径。
 * @param svg - 完整 SVG 文本。
 * @param options - 曲线折线化公差；缺省时曲线只取端点并按端点弦近似。
 * @returns 画布尺寸、图形、文字与未量测原因。
 */
export function scanSvg(svg: string, options?: ScanOptions): Scan {
  // 注释里的 `<line …>` 不是图元：先整段去掉，避免把注释当成元素量测。
  const source = svg.replace(/<!--[\s\S]*?-->/g, '')
  const viewport = resolveSvgViewport(/<svg\b[^>]*>/i.exec(source)?.[0] ?? '')
  const root: Frame = {
    matrix: [
      viewport.scaleX,
      0,
      0,
      viewport.scaleY,
      -viewport.originX * viewport.scaleX,
      -viewport.originY * viewport.scaleY,
    ],
    strokeWidthMm: DEFAULT_STROKE_WIDTH,
    stroked: false,
    occludes: false,
    fontSizeUser: DEFAULT_FONT_SIZE_USER,
    textAnchor: 'start',
    skip: false,
    regionFill: false,
    solidInk: false,
  }
  const minScale = Math.min(Math.abs(viewport.scaleX), Math.abs(viewport.scaleY))
  const toleranceUser = options?.curveToleranceMm === undefined ? undefined : options.curveToleranceMm / minScale
  const stack: Frame[] = [root]
  const shapes: Shape[] = []
  const texts: ScannedText[] = []
  const unmeasured: string[] = []
  const note = (reason: string): void => {
    if (!unmeasured.includes(reason)) unmeasured.push(reason)
  }
  if (viewport.note !== undefined) note(viewport.note)
  let rootSvgSeen = false
  let orderCount = 0
  let groupCount = 0
  const nextGroupId = (): number => {
    groupCount += 1
    return groupCount
  }
  let pending: { readonly contentStart: number; readonly tag: string; readonly frame: Frame } | undefined

  for (const match of source.matchAll(TAG_PATTERN)) {
    /* v8 ignore next -- the tag pattern always captures the element name. */
    const name = (match[2] ?? '').toLowerCase()
    const tag = match[0]
    /* v8 ignore next -- the tag pattern always captures the optional closing slash. */
    if ((match[1] ?? '') === '/') {
      if (name === 'text' && pending !== undefined) {
        const content = source.slice(pending.contentStart, match.index).replace(/<[^>]*>/g, '').trim()
        if (content !== '') texts.push(textEntry(content, pending.tag, pending.frame))
        pending = undefined
      }
      if (stack.length > 1) stack.pop()
      continue
    }
    const parent = stack[stack.length - 1] as Frame
    /* v8 ignore next -- the tag pattern always captures the optional self-closing slash. */
    const selfClosing = (match[4] ?? '') === '/'
    const own = childFrame(parent, name, tag, note, nextGroupId)
    if (own === undefined) {
      note('含 `translate`/`scale`/`rotate`/`matrix` 之外的变换（或参数非法），相关图元的几何未量测')
      if (!selfClosing) stack.push({ ...parent, skip: true })
      continue
    }
    // 嵌套 `<svg>` 另有内层视口、viewBox 与裁剪，本模块按未量测处理并跳过其子树：
    // 把内层元素按外层画布量测会得出错的越界结论。
    const nestedViewport = name === 'svg' && rootSvgSeen
    if (nestedViewport) note('文档含嵌套 `<svg>`（内层视口与裁剪），其子元素未量测')
    const frame = nestedViewport ? { ...own, skip: true } : own
    if (!selfClosing) stack.push(frame)
    if (name === 'style') {
      note('文档含 `<style>` 样式表，CSS 类规则决定的外观（线宽、描边、字号）未量测')
      continue
    }
    if (frame.skip) continue
    if (name === 'svg') {
      rootSvgSeen = true
      continue
    }
    // 不在量测范围的结构逐类记账：报告里没有 not-measured 才等于逐类量测过。
    if (MARKER_PATTERN.test(tag)) note('`marker-start/mid/end` 端头（箭头）的墨迹未量测')
    if (name === 'tspan' && TSPAN_OFFSET_PATTERN.test(tag)) note('`<tspan>` 的 x/y/dx/dy 偏移未量测，多行文字的实际位置可能与占位框不同')
    if (BASELINE_PATTERN.test(tag)) note('`dominant-baseline`/`alignment-baseline` 未量测，文字基线可能与占位框不同')
    if (PERCENT_LENGTH_PATTERN.test(tag)) note('长度属性用了相对视口的百分比（如 width="50%"），未量测')
    if (name === 'text') {
      if (!selfClosing) pending = { contentStart: match.index + tag.length, tag, frame }
      continue
    }
    if (name === 'g') continue
    if (name === 'use' || name === 'image') {
      note(`\`<${name}>\` 引用的内容未展开，其几何未量测`)
      continue
    }
    const geometry = geometryOf(name, tag, note, toleranceUser)
    if (geometry.kind === 'none') continue
    const scale = scaleOf(frame.matrix)
    const dashPattern = dashPatternUser(styled(tag, 'stroke-dasharray'))
    const hatchGroup = hatchGroupValue(attr(tag, HATCH_GROUP_ATTRIBUTE))
    const role = frame.role
    const leaderPart = leaderPartValue(attr(tag, LEADER_PART_ATTRIBUTE))
    const leaderBaseline = attr(tag, LEADER_BASELINE_ATTRIBUTE) === 'true'
    const annotationId = attr(tag, ANNOTATION_ID_ATTRIBUTE)
    shapes.push({
      subpaths: geometry.subpaths.map(subpath => ({
        points: subpath.points.map(point => mapPoint(frame.matrix, point)),
        closed: subpath.closed,
      })),
      strokeWidthMm: frame.strokeWidthMm * scale,
      stroked: frame.stroked,
      regionFill: frame.regionFill,
      ...(frame.fillRule === undefined ? {} : { fillRule: frame.fillRule }),
      solidInk: frame.solidInk,
      ...(dashPattern === undefined ? {} : { dashPatternMm: dashPattern.map(value => value * scale) }),
      ...(hatchGroup === undefined ? {} : { hatchGroup }),
      ...(role === undefined ? {} : { role }),
      ...(leaderPart === undefined ? {} : { leaderPart }),
      ...(leaderBaseline ? { leaderBaseline: true } : {}),
      ...(annotationId === undefined ? {} : { annotationId }),
      occludes: frame.occludes,
      order: orderCount,
      ...(frame.group === undefined ? {} : { group: frame.group }),
    })
    orderCount += 1
  }
  return {
    widthMm: viewport.widthMm,
    heightMm: viewport.heightMm,
    shapes,
    texts,
    unmeasured,
  }
}
