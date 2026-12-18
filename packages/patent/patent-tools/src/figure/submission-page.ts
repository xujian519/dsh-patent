/**
 * 附图落版：把一张图形（Graphviz 输出或矢量图型输出）按目标法域规格放到
 * 固定幅面的附图页上，并给出可核算的物理尺寸（纯函数，无 IO）。
 *
 * 为什么需要单独一步：Graphviz 的 `page`/`size`/`margin` 属性只影响图形自身
 * 的画布（本机实测 Graphviz 15.1.1：`page` 对 svg/png/pdf 不产生幅面，`size`
 * 只在超出时按比例缩小，`margin` 只加空白），因此渲染结果不是 A4 幅面，也
 * 无法据此核算字高与线宽。《专利审查指南》第五部分第一章 4.2/4.3 要求附图
 * 用 A4 并给出四边页边距，PCT Rule 11.6(c) 与 37 CFR 1.84(g) 给出各自的最小
 * 页边距与可用绘图区——这些都要在落版阶段落实。
 *
 * 图号（中国「图1」、PCT「Fig. 1」、USPTO「FIG. 1」）由本模块画在图形正下方，
 * 依据《专利审查指南》第一部分第一章 4.3「该编号应当标注在相应附图的正下方」、
 * PCT 申请人指南 IP 5.141 与 37 CFR 1.84(u)。
 * @module @deepseek-ai/dsh-patent-tools/figure/submission-page
 */

import { formatMm as fmtMm } from './mm-primitives.ts'
import { assertSafeSvg, DEFAULT_SVG_MAX_BYTES, SvgAnnotateError } from './svg-annotate.ts'
import { captionMetadataElement, stripCaptionMetadata, stripCaptionText } from './svg-caption-metadata.ts'
import { parseLengthMm, resolveSvgViewport } from './svg-viewport.ts'
import { escapeXmlAttribute } from './vector-figure.ts'
import type { OfficeProfile, TargetOffice } from './office-profile.ts'

/** 落版放大的上限，避免极小的图形被放大到失真的尺寸。单幅落版与拼版共用。 */
export const MAX_PAGE_SCALE = 4

/** 单幅缩小到该比例以下时提示图面细节多半不可辨（放大不受此限）。单幅落版与拼版共用。 */
export const MIN_SHEET_SCALE = 0.25

/** 图号字高默认值（毫米）。 */
export const DEFAULT_CAPTION_FONT_MM = 4

/** 图号与图形之间的间距默认值（毫米）。 */
export const DEFAULT_CAPTION_GAP_MM = 3

/** 落版支持的旋转角（度）；只取直角，避免斜置后墨迹越出幅面。 */
export const SUBMISSION_ROTATIONS = [0, 90, 180, 270] as const

/** 落版旋转角。 */
export type SubmissionRotation = (typeof SUBMISSION_ROTATIONS)[number]

/**
 * 落版旋转角与中国指南的朝向要求不一致时的提示。
 *
 * 中国指南只允许横放且要求图顶朝左（《专利审查指南》第一部分第一章 4.3）：顺时针
 * 90° 把图顶转到右侧，顺时针 180° 令图形倒置，两者都不符合要求。
 * 提示不改变调用方给的角度：产物仍按请求生成，由调用方决定是否改用 270。
 * @param profile - 目标法域规格。
 * @param rotateDeg - 落版旋转角（顺时针，度）。
 * @returns 一条或两条可操作的提示；法域不约束朝向或角度合规时为空数组。
 */
export function submissionRotationWarnings(profile: OfficeProfile, rotateDeg: SubmissionRotation): string[] {
  if (profile.office !== 'cnipa') return []
  if (rotateDeg === 90) {
    return ['顺时针 90° 使图顶朝右；中国要求横放时图顶朝左（《专利审查指南》第一部分第一章 4.3），请改用 rotate_deg=270（= 逆时针 90°）']
  }
  if (rotateDeg === 180) {
    return ['顺时针 180° 使图形倒置；附图不得倒置，请改为 0、90 或 270']
  }
  return []
}

/** 数字与字母高度相对字号的折算比（大写字母高度约为字号的 0.7）。 */
const CHAR_HEIGHT_RATIO = 0.7

/**
 * 不属于图面正文的字号角色：落版图号、旧页码与视图名。
 *
 * 图号与页码由落版/文档层按毫米给定，视图名是独立的一行标题；三者都不参与
 * 「图面数字与字母的最小实测字高」。
 */
export const NON_BODY_TEXT_ROLES: ReadonlySet<string> = new Set(['caption', 'sheet-number', 'view-name'])

/**
 * 一个 `<text>` 的字号换算成毫米。
 *
 * 无单位与 `px` 都是用户单位（SVG 1.1 起 1 px = 1 用户单位），乘视口换算比；
 * `mm`/`cm`/`in`/`pt`/`pc` 是绝对长度，由 {@link parseLengthMm} 直接取毫米。
 * `em`/`%` 等相对单位需要父级字号或视口，`parseLengthMm` 返回 undefined，该元素跳过。
 * @param raw - `font-size` 属性原文。
 * @param userUnitToMmY - 用户单位 → 毫米的纵向换算比。
 * @returns 字号（毫米）；无法解析或非正时 undefined。
 */
function fontSizeMm(raw: string, userUnitToMmY: number): number | undefined {
  const match = /^\s*(\d+(?:\.\d+)?)\s*([a-z%]*)\s*$/i.exec(raw)
  if (match === null) return undefined
  const value = Number(match[1])
  /* v8 ignore next -- the pattern admits only decimal digits; a 400-digit value is the sole non-finite case */
  if (!Number.isFinite(value)) return undefined
  if (value <= 0) return undefined
  /* v8 ignore next -- the unit group always participates, matching the scan-side font-size parser */
  const unit = (match[2] ?? '').toLowerCase()
  if (unit === '' || unit === 'px') return value * userUnitToMmY
  return parseLengthMm(raw)
}

/**
 * 量测图形内最小的正文字号（毫米）。
 *
 * 只读 `<text>` 元素自身声明的 `font-size`，不解析 `<g>` 上的继承：本包两条绘图
 * 通路都把字号写在 `<text>` 上。带图号、页码或视图名角色的文字跳过，它们是落版
 * 层按毫米控制的标题，不是「图面数字与字母」。
 * @param inner - `<svg>` 根元素内部的内容。
 * @param userUnitToMmY - 用户单位 → 毫米的纵向换算比。
 * @returns 最小字号（毫米）；没有可解析的正文字号时 undefined。
 */
export function measureMinFontSizeMm(inner: string, userUnitToMmY: number): number | undefined {
  let minimum: number | undefined
  for (const tag of inner.matchAll(/<text\b[^>]*>/gi)) {
    const open = tag[0]
    const role = /\bdata-dsh-role\s*=\s*"([^"]*)"/i.exec(open)?.[1]
    if (role !== undefined && NON_BODY_TEXT_ROLES.has(role)) continue
    const raw = /\bfont-size\s*=\s*"([^"]*)"/i.exec(open)?.[1]
    if (raw === undefined) continue
    const size = fontSizeMm(raw, userUnitToMmY)
    if (size === undefined) continue
    minimum = minimum === undefined ? size : Math.min(minimum, size)
  }
  return minimum
}

/**
 * 可绘图区尺寸（毫米）：幅面减去四边页边距。单幅落版与拼版共用。
 * @param profile - 目标法域规格。
 * @returns 可绘图区的宽与高（毫米）。
 * @throws RangeError 页边距之和超过纸张尺寸时。
 */
export function drawingAreaMm(profile: OfficeProfile): { widthMm: number; heightMm: number } {
  const widthMm = profile.paper.widthMm - profile.margins.leftMm - profile.margins.rightMm
  const heightMm = profile.paper.heightMm - profile.margins.topMm - profile.margins.bottomMm
  if (widthMm <= 0 || heightMm <= 0) {
    throw new RangeError('页边距之和超过了纸张尺寸')
  }
  return { widthMm, heightMm }
}

/** 图号字高与图形间距（毫米）。 */
export type CaptionSizes = {
  /** 图号字高（毫米）。 */
  captionFontMm: number
  /** 图号与图形之间的间距（毫米）。 */
  captionGapMm: number
}

/**
 * 解析图号字高与间距，缺省时取本模块的默认值。单幅落版与拼版共用。
 * @param input - 调用方给的可选毫米值。
 * @returns 生效的图号字高与间距（毫米）。
 * @throws RangeError 任一值不是正的有限数时。
 */
export function resolveCaptionSizes(input: { captionFontMm?: number | undefined; captionGapMm?: number | undefined }): CaptionSizes {
  const captionFontMm = input.captionFontMm ?? DEFAULT_CAPTION_FONT_MM
  const captionGapMm = input.captionGapMm ?? DEFAULT_CAPTION_GAP_MM
  for (const value of [captionFontMm, captionGapMm]) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new RangeError(`图号尺寸必须为正：${String(value)}`)
    }
  }
  return { captionFontMm, captionGapMm }
}

/** 图形落版后的缩放尺寸与旋转占位尺寸（毫米）。 */
export type PlacedFigureSize = {
  /** 缩放后的图形宽。 */
  scaledWidthMm: number
  /** 缩放后的图形高。 */
  scaledHeightMm: number
  /** 旋转 90/270 度后占位的宽。 */
  placedWidthMm: number
  /** 旋转 90/270 度后占位的高。 */
  placedHeightMm: number
}

/**
 * 按缩放比与旋转角换算图形的落版尺寸。单幅落版与拼版共用。
 * @param size - 图形原始宽高（毫米）。
 * @param pageScale - 落版缩放比。
 * @param quarterTurn - 是否旋转 90 或 270 度。
 * @returns 缩放后的宽高与旋转后的占位宽高（毫米）。
 */
export function scaleFigureSize(
  size: { widthMm: number; heightMm: number },
  pageScale: number,
  quarterTurn: boolean,
): PlacedFigureSize {
  const scaledWidthMm = size.widthMm * pageScale
  const scaledHeightMm = size.heightMm * pageScale
  return {
    scaledWidthMm,
    scaledHeightMm,
    placedWidthMm: quarterTurn ? scaledHeightMm : scaledWidthMm,
    placedHeightMm: quarterTurn ? scaledWidthMm : scaledHeightMm,
  }
}

/** 落版页内可见图号文本的轻量扫描：注释与不参与渲染的定义块先剥离。 */
const CAPTION_COMMENT = /<!--[\s\S]*?-->/g
const CAPTION_NON_VISIBLE = /<(defs|symbol|clipPath|mask)\b[^>]*>[\s\S]*?<\/\1\s*>/gi
const CAPTION_TEXT_ELEMENT = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi
const CAPTION_ROLE_ATTRIBUTE = /\bdata-dsh-role\s*=\s*(["'])([^"']*)\1/i
const CAPTION_HIDDEN_ATTRIBUTE = new RegExp(
  '(?:\\bdisplay\\s*=\\s*["\']none["\']'
  + '|\\bvisibility\\s*=\\s*["\'](?:hidden|collapse)["\']'
  + '|\\bopacity\\s*=\\s*["\']0(?:\\.0+)?["\']'
  + '|\\bfill-opacity\\s*=\\s*["\']0(?:\\.0+)?["\'])',
  'i',
)
const CAPTION_HIDDEN_STYLE = new RegExp(
  '(?:display\\s*:\\s*none'
  + '|visibility\\s*:\\s*(?:hidden|collapse)'
  + '|(?:fill-)?opacity\\s*:\\s*0(?:\\.0+)?)'
  + '(?:\\s*!important)?\\s*(?:;|["\']|$)',
  'i',
)

/** 一个法域的图号写法解析式。 */
const CAPTION_FORMAT_PATTERNS: Readonly<Record<TargetOffice, RegExp>> = {
  cnipa: /^图([1-9]\d*)$/,
  pct: /^Fig\.\s*([1-9]\d*)$/,
  uspto: /^FIG\.\s*([1-9]\d*)$/,
}

/** 落版 SVG 中实际可见的图号范围。 */
export type VisibleCaptionRange = {
  /** 可见图号文本，按文档顺序。 */
  readonly captions: readonly string[]
  /** 可严格解析为整数图号的图号列表。 */
  readonly figureNumbers: readonly number[]
}

/**
 * 取正则捕获组文本；分组由调用方正则的必选分组保证存在。
 * @param match - 正则匹配结果或数组。
 * @param index - 捕获组序号。
 * @returns 捕获组文本。
 */
function group(match: ArrayLike<string | undefined>, index: number): string {
  /* v8 ignore next -- 捕获组由调用方正则的必选分组保证存在。 */
  return match[index] ?? ''
}

/**
 * 扫描 SVG 中带 caption 角色且未被隐藏的图号文本。
 * @param svg - SVG 或落版页文本。
 * @returns 可见图号文本列表。
 */
export function visibleCaptionTexts(svg: string): string[] {
  const source = svg.replace(CAPTION_COMMENT, '').replace(CAPTION_NON_VISIBLE, '')
  const captions: string[] = []
  CAPTION_TEXT_ELEMENT.lastIndex = 0
  for (const match of source.matchAll(CAPTION_TEXT_ELEMENT)) {
    const attributes = group(match, 1)
    const role = CAPTION_ROLE_ATTRIBUTE.exec(attributes)
    if (role === null || !group(role, 2).split(/\s+/).includes('caption')) continue
    if (CAPTION_HIDDEN_ATTRIBUTE.test(attributes) || CAPTION_HIDDEN_STYLE.test(attributes)) continue
    const text = group(match, 2).replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').trim()
    if (text !== '') captions.push(text)
  }
  return captions
}

/**
 * 按目标法域写法把图号文本解析为整数图号；带后缀或多余文字不解析。
 * @param text - 图号文本。
 * @param profile - 目标法域规格；缺省只接受中文「图N」。
 * @returns 图号整数；无法识别时 undefined。
 */
export function captionFigureNumber(profile: OfficeProfile | undefined, text: string): number | undefined {
  const trimmed = text.trim()
  if (profile === undefined) {
    const match = CAPTION_FORMAT_PATTERNS.cnipa.exec(trimmed)
    return match === null ? undefined : Number(match[1])
  }
  const match = CAPTION_FORMAT_PATTERNS[profile.office].exec(trimmed)
  return match === null ? undefined : Number(match[1])
}

/**
 * 从 SVG 中提取可见图号范围，供落版与成文核对可见图号、文档图号和期望绑定。
 * @param svg - SVG 或落版页文本。
 * @param profile - 目标法域规格；缺省只接受中文「图N」。
 * @returns 可见图号文本与可解析的图号列表。
 */
export function visibleCaptionRange(svg: string, profile?: OfficeProfile): VisibleCaptionRange {
  const captions = visibleCaptionTexts(svg)
  const figureNumbers = captions
    .map(text => captionFigureNumber(profile, text))
    .filter((value): value is number => value !== undefined)
  return { captions, figureNumbers }
}

/** 落版页输入的图形尺寸（毫米）与用户单位映射（按 svg-viewport 解析的视口）。 */
type SvgGeometry = {
  /** 图形所占视口宽（毫米）：根元素未声明时按 viewBox 的 96 dpi 用户单位换算。 */
  widthMm: number
  /** 图形所占视口高（毫米）：根元素未声明时按 viewBox 的 96 dpi 用户单位换算。 */
  heightMm: number
  /** 视口左上角对应的用户单位 X（viewBox 原点减对齐偏移）。 */
  viewBoxX: number
  /** 视口左上角对应的用户单位 Y（viewBox 原点减对齐偏移）。 */
  viewBoxY: number
  /** 用户单位 → 毫米的换算比（纵向；等比映射时与横向同一值）。 */
  userUnitToMmY: number
  /** 用户单位 → 毫米的换算比（横向）。 */
  userUnitToMmX: number
  /** 根元素内部内容（不含 `<svg>` 根与文档声明）。 */
  inner: string
}

/** 落版页输入。 */
type SubmissionPageInput = {
  /** 图形 SVG 文本（Graphviz 输出或 vectorFigureSvg 输出）。 */
  drawingSvg: string
  /** 目标法域规格。 */
  profile: OfficeProfile
  /** 图号文字（如「图1」）；undefined 表示本幅不标图号（单幅图）。 */
  caption?: string | undefined
  /** 图形正文的数字与字母字号（用户单位，如 DOT 的 fontsize=10），用于核算字高。 */
  bodyFontSize?: number | undefined
  /** 图号与图形之间的间距（毫米），默认 {@link DEFAULT_CAPTION_GAP_MM}。 */
  captionGapMm?: number
  /** 图号字高（毫米），默认 {@link DEFAULT_CAPTION_FONT_MM}。 */
  captionFontMm?: number
  /**
   * 图形绕绘图区中心顺时针旋转的角度，默认 0（不旋转）。
   *
   * 90/270 会交换落版后的宽高——横向图形可借它落进竖向版心，图号与页码的落点规则不变。
   */
  rotateDeg?: SubmissionRotation
}

/** 落版后的物理尺寸（可依此核算法域的最小字高等要求）。 */
export type SubmissionPageMetrics = {
  /** 图形落版缩放比（1 表示原尺寸）。 */
  pageScale: number
  /** 图形落版前的声明尺寸（毫米）；未计旋转，与 {@link SubmissionPageInput.rotateDeg} 无关。 */
  drawingWidthMm: number
  /** 图形落版前的声明尺寸（毫米）；未计旋转，与 {@link SubmissionPageInput.rotateDeg} 无关。 */
  drawingHeightMm: number
  /** 旋转并缩放后图形占用的宽（毫米）。 */
  placedWidthMm: number
  /** 旋转并缩放后图形占用的高（毫米）。 */
  placedHeightMm: number
  /** 落版后正文数字/字母的字高（毫米）；未提供 bodyFontSize 时缺省。 */
  charHeightMm?: number
  /** 图形再缩小到法域规定比例时的字高（毫米）；未提供 bodyFontSize 时缺省。 */
  reducedCharHeightMm?: number
}

/**
 * 落版摘要：工具输出 `layout` 字段的形状（各附图生成工具共用）。
 */
export type SubmissionLayout = {
  /** 目标法域。 */
  office: TargetOffice
  /** 图形落版缩放比。 */
  pageScale: number
  /** 落版后图形占用的宽（毫米）。 */
  placedWidthMm: number
  /** 落版后图形占用的高（毫米）。 */
  placedHeightMm: number
  /** 落版后图中数字与字母的字高（毫米）；未提供源字号时缺省。 */
  charHeightMm?: number
  /** 再缩小到法域规定比例（三分之二）后的字高（毫米）；未提供源字号时缺省。 */
  reducedCharHeightMm?: number
  /** 落版页上的图号；未标注时缺省。 */
  caption?: string
  /** 落版页实际可见的图号整数；未标注时缺省。 */
  visibleFigureNumbers?: number[]
  /**
   * 落版页上的页码。页码已移到文档层，本字段固定为空字符串。
   */
  sheetNumber: string
}

/** 落版结果。 */
export type SubmissionPageResult = {
  /** 落版后的附图页 SVG。 */
  svg: string
  /** 落版尺寸。 */
  metrics: SubmissionPageMetrics
  /** 落版提示（尺寸声明缺失、放大被截断等）。 */
  warnings: string[]
  /** 落版页实际可见的图号文本。 */
  visibleCaptions: readonly string[]
  /** 落版页实际可见的图号整数。 */
  visibleFigureNumbers: readonly number[]
}

/**
 * 解析图形 SVG 的物理尺寸、viewBox 与内部内容。
 * @param svgText - 图形 SVG 文本。
 * @returns 尺寸与内部内容。
 * @throws SvgAnnotateError 非 SVG、含不安全结构或尺寸不可解析时。
 */
export function parseDrawingSvg(svgText: string): { geometry: SvgGeometry; warnings: string[] } {
  assertSafeSvg(svgText, DEFAULT_SVG_MAX_BYTES)
  const openTag = /<svg\b[^>]*>/i.exec(svgText)?.[0]
  const closeIndex = svgText.toLowerCase().lastIndexOf('</svg>')
  /* v8 ignore next 2 -- assertSafeSvg already requires both the <svg…> open tag and </svg>. */
  if (openTag === undefined || closeIndex < 0) {
    throw new SvgAnnotateError('invalid_svg', '非 SVG 文档：缺少 <svg> 根元素')
  }
  const viewport = resolveSvgViewport(openTag)
  const { widthMm, heightMm, viewportWidthMm, viewportHeightMm } = viewport
  if (viewportWidthMm === undefined || viewportHeightMm === undefined) {
    throw new SvgAnnotateError('invalid_svg', 'SVG 缺少可解析的 width/height 或 viewBox')
  }
  const warnings = widthMm === undefined || heightMm === undefined
    ? ['图形未同时声明 width/height，缺失的一边按 viewBox 的 96 dpi 用户单位换算']
    : []
  if (viewport.note !== undefined) warnings.push(viewport.note)
  return {
    geometry: {
      widthMm: viewportWidthMm,
      heightMm: viewportHeightMm,
      viewBoxX: viewport.originX,
      viewBoxY: viewport.originY,
      userUnitToMmX: viewport.scaleX,
      userUnitToMmY: viewport.scaleY,
      inner: svgText.slice(svgText.indexOf(openTag) + openTag.length, closeIndex),
    },
    warnings,
  }
}

/**
 * 把图形落版到目标法域的固定幅面附图页。
 *
 * 旋转绕可绘图区中心：图形无论转多少度都居中，图号仍落在旋转后图形的正下方。
 * @param input - 图形、法域规格、图号与图号尺寸。
 * @returns 落版页 SVG、物理尺寸与提示。
 * @throws SvgAnnotateError 图形不是可解析的 SVG 时；RangeError 尺寸/字号参数非正时。
 */
export function buildSubmissionPage(input: SubmissionPageInput): SubmissionPageResult {
  const { profile, caption, bodyFontSize } = input
  const rotateDeg = input.rotateDeg ?? 0
  const { captionFontMm, captionGapMm } = resolveCaptionSizes(input)
  const { geometry, warnings } = parseDrawingSvg(input.drawingSvg)
  // 落版可能被重复调用（先落版再复核）：旧的图号证据与可见图号都剥离，只保留本次写入的一枚。
  const inner = stripCaptionText(stripCaptionMetadata(geometry.inner))
  if (bodyFontSize !== undefined && (!Number.isFinite(bodyFontSize) || bodyFontSize <= 0)) {
    throw new RangeError(`正文字号必须为正：${String(bodyFontSize)}`)
  }

  const { widthMm: areaWidthMm, heightMm: areaHeightMm } = drawingAreaMm(profile)
  const captionBlockMm = caption === undefined ? 0 : captionGapMm + captionFontMm
  const figureAreaHeightMm = areaHeightMm - captionBlockMm

  // 90/270 交换图形的占位宽高：缩放比必须按旋转**后**的占位算，否则转过来的图形
  // 会越出可绘图区。旋转绕绘图区中心（该中心与旋转角无关），故未旋转的摆放框
  // 仍以同一中心定位，旋转后自然落成居中的旋转框。
  const quarterTurn = rotateDeg === 90 || rotateDeg === 270
  const boundingWidthMm = quarterTurn ? geometry.heightMm : geometry.widthMm
  const boundingHeightMm = quarterTurn ? geometry.widthMm : geometry.heightMm

  const rawScale = Math.min(areaWidthMm / boundingWidthMm, figureAreaHeightMm / boundingHeightMm)
  const pageScale = Math.min(rawScale, MAX_PAGE_SCALE)
  if (rawScale > MAX_PAGE_SCALE) {
    warnings.push(`图形相对幅面过小，落版放大被限制在 ${MAX_PAGE_SCALE} 倍；请核对图面细节是否仍可辨`)
  }
  if (pageScale < MIN_SHEET_SCALE) {
    warnings.push(`图面缩小到原尺寸的 ${(pageScale * 100).toFixed(0)}%：图面字高与线宽多半已不可辨，请分页或精简图面`)
  }
  const { scaledWidthMm, scaledHeightMm, placedWidthMm, placedHeightMm } = scaleFigureSize(geometry, pageScale, quarterTurn)
  const placeX = profile.margins.leftMm + (areaWidthMm - scaledWidthMm) / 2
  const placeY = profile.margins.topMm + (figureAreaHeightMm - scaledHeightMm) / 2
  const centerX = profile.margins.leftMm + areaWidthMm / 2
  const centerY = profile.margins.topMm + figureAreaHeightMm / 2
  const scaleX = geometry.userUnitToMmX
  const scaleY = geometry.userUnitToMmY

  // 旋转组比不旋转多一层，内层缩进随之加一档；不旋转时不产生任何多余节点。
  const depth = rotateDeg === 0 ? 0 : 1
  const pad = '  '.repeat(depth + 1)
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="no"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${fmtMm(profile.paper.widthMm)}mm" height="${fmtMm(profile.paper.heightMm)}mm" viewBox="0 0 ${fmtMm(profile.paper.widthMm)} ${fmtMm(profile.paper.heightMm)}">`,
    '  <!-- 附图落版页：幅面与页边距按目标法域规格 -->',
  ]
  if (caption !== undefined) lines.push(`  ${captionMetadataElement(caption)}`)
  if (rotateDeg !== 0) {
    lines.push(`  <g transform="translate(${fmtMm(centerX)},${fmtMm(centerY)}) rotate(${String(rotateDeg)}) translate(${fmtMm(-centerX)},${fmtMm(-centerY)})">`)
  }
  lines.push(
    `${pad}<g transform="translate(${fmtMm(placeX)},${fmtMm(placeY)}) scale(${fmtMm(pageScale)})">`,
    `${pad}  <g transform="translate(${fmtMm(-geometry.viewBoxX)},${fmtMm(-geometry.viewBoxY)}) scale(${fmtMm(scaleX)},${fmtMm(scaleY)})">`,
    indentSvgFragment(inner.trim(), `${pad}    `.length),
    `${pad}  </g>`,
    `${pad}</g>`,
  )
  if (rotateDeg !== 0) lines.push('  </g>')
  if (caption !== undefined) {
    const captionY = profile.margins.topMm + (figureAreaHeightMm - placedHeightMm) / 2 + placedHeightMm + captionGapMm + captionFontMm * 0.8
    lines.push(captionTextElement(centerX, captionY, captionFontMm, caption))
  }
  lines.push('</svg>', '')

  const metrics: SubmissionPageMetrics = {
    pageScale,
    drawingWidthMm: geometry.widthMm,
    drawingHeightMm: geometry.heightMm,
    placedWidthMm,
    placedHeightMm,
    ...(bodyFontSize === undefined
      ? {}
      : measureCharHeightMm({
        bodyFontSize,
        userUnitToMmY: geometry.userUnitToMmY,
        inner,
        pageScale,
        reductionRatio: profile.reductionRatio,
      })),
  }
  const svg = lines.join('\n')
  const visible = visibleCaptionRange(svg, profile)
  return {
    svg,
    metrics,
    warnings,
    visibleCaptions: visible.captions,
    visibleFigureNumbers: visible.figureNumbers,
  }
}

/** 字高核算的输入。 */
export type CharHeightInput = {
  /** 调用方声明的正文字号（用户单位）。 */
  bodyFontSize: number
  /** 用户单位 → 毫米的纵向换算比。 */
  userUnitToMmY: number
  /** `<svg>` 根元素内部的内容（已去掉重复落版的图号）。 */
  inner: string
  /** 落版缩放比。 */
  pageScale: number
  /** 法域规定的缩小复制比例。 */
  reductionRatio: number
}

/**
 * 字号（毫米）折成数字与字母字高（毫米）：按 0.7 的大写字母高度比。
 * @param fontSizeMm - 字号（毫米）。
 * @returns 字高（毫米）。
 */
export function charHeightFromFontSizeMm(fontSizeMm: number): number {
  return fontSizeMm * CHAR_HEIGHT_RATIO
}

/**
 * 字高指标：取「声明正文字号」与「图内最小实测字号」的较小值。
 *
 * 声明字号是调用方的口径（DOT 图的 fontsize、直绘图型的默认毫米），实测字号反映
 * 边标签、局部标注等更小的文字；按较小的那个核算，避免把 9pt 的边标签按 10pt 报成达标。
 * 单幅落版与拼版页共用这一折算，落版页与摘要附图的字高因此同一口径。
 * @param input - 声明字号、换算比、图内内容与缩放比。
 * @returns 落版字高与缩印字高（毫米）。
 */
export function measureCharHeightMm(input: CharHeightInput): { charHeightMm: number; reducedCharHeightMm: number } {
  const declaredMm = input.bodyFontSize * input.userUnitToMmY
  const measuredMm = measureMinFontSizeMm(input.inner, input.userUnitToMmY)
  const fontMm = measuredMm === undefined ? declaredMm : Math.min(measuredMm, declaredMm)
  const charHeightMm = charHeightFromFontSizeMm(fontMm) * input.pageScale
  return { charHeightMm, reducedCharHeightMm: charHeightMm * input.reductionRatio }
}

/**
 * 片段缩进（每行前加固定个空格；空行保持空）。单幅落版页与拼版页共用。
 * @param body - 待缩进的片段。
 * @param spaces - 缩进空格数。
 * @returns 逐行缩进后的片段。
 */
export function indentSvgFragment(body: string, spaces: number): string {
  const prefix = ' '.repeat(spaces)
  return body
    .split('\n')
    .map(line => (line.trim() === '' ? '' : `${prefix}${line.trim()}`))
    .join('\n')
}

/**
 * 落版页上的一行居中图号文本。
 *
 * 角色只写在该 `<text>` 上，不从父元素继承；单幅落版页与拼版页共用这一写法。
 * @param centerX - 水平中心（毫米）。
 * @param baselineY - 基线 y（毫米）。
 * @param fontMm - 字号（毫米）。
 * @param text - 图号文字。
 * @returns 一行 `<text>`。
 */
export function captionTextElement(
  centerX: number,
  baselineY: number,
  fontMm: number,
  text: string,
): string {
  return `  <text x="${fmtMm(centerX)}" y="${fmtMm(baselineY)}" text-anchor="middle" font-family="sans-serif" font-size="${fmtMm(fontMm)}" data-dsh-role="caption" fill="#000000" stroke="none">${escapeXmlAttribute(text)}</text>`
}
