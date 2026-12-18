/**
 * 统一落版模型：区分图形本体、主图页与摘要视图，并给两条生成路径同一份
 * 页面变换、图号角色、旋转、留白与实际嵌入尺寸记录（纯函数，无 IO）。
 *
 * 图形本体是渲染器产出的紧致矢量图；主图页是落版后的固定幅面附图页（单幅页
 * 或拼版页）；摘要视图是 40×60 毫米版心内的缩略图。已落版的主图页/摘要视图
 * 不能再作为图形本体输入，否则会二次缩放并按页中页裁切或出现重复图号。
 * @module @deepseek-ai/dsh-patent-tools/figure/figure-layout
 */

import { canonicalJson, sha256Hex } from '@deepseek-ai/dsh-patent-core'
import { SvgAnnotateError } from './primitives/svg-annotate.ts'

/** 落版放大的上限，避免极小的图形被放大到失真的尺寸。单幅落版、拼版页与摘要视图共用。 */
export const MAX_PAGE_SCALE = 4

/** 单幅缩小到该比例以下时提示图面细节多半不可辨（放大不受此限）。单幅落版与拼版页共用。 */
export const MIN_SHEET_SCALE = 0.25

/** 落版支持的旋转角（度）；只取直角，避免斜置后墨迹越出幅面。 */
export const SUBMISSION_ROTATIONS = [0, 90, 180, 270] as const

/** 落版旋转角。 */
export type SubmissionRotation = (typeof SUBMISSION_ROTATIONS)[number]

/** 落版产物角色：图形本体、主图页、摘要视图。 */
export type FigureLayoutRole = 'figure-body' | 'main-page' | 'abstract-view'

/**
 * 主图与摘要在容器中的页面策略：单幅附图页、拼版页、DOCX 一图一页或摘要版心。
 * 拼版页允许一页 1–2 幅；DOCX 说明书附图节固定一图一页，两者不混用同一策略。
 */
export type FigurePagePolicy = 'single-page' | 'packed-sheet' | 'document-one-per-page' | 'abstract-box'

/** 可见图号由谁承载：落版页画在图形正下方、源图内自带，或没有图号。 */
export type FigureCaptionRole = 'none' | 'page' | 'in-image'

/** 一幅图形落版后的可比对条目：角色、变换、图号、留白、嵌入尺寸与原图/布局摘要。 */
export type FigureLayoutSummary = {
  /** 落版产物角色（主图页或摘要视图）。 */
  readonly role: Exclude<FigureLayoutRole, 'figure-body'>
  /** 页面策略：区分单幅页、拼版页、DOCX 一图一页与摘要版心。 */
  readonly pagePolicy: FigurePagePolicy
  /** 顺时针旋转角（度）。 */
  readonly rotationDeg: SubmissionRotation
  /** 图号角色。 */
  readonly captionRole: FigureCaptionRole
  /** 纸张/版心容器宽（毫米）：主图页为纸张宽，摘要视图为 40 毫米。 */
  readonly pageWidthMm: number
  /** 纸张/版心容器高（毫米）：主图页为纸张高，摘要视图为 60 毫米。 */
  readonly pageHeightMm: number
  /** 可用落版区宽（毫米）：扣除页边距、图号块或拼版格后的宽度。 */
  readonly areaWidthMm: number
  /** 可用落版区高（毫米）：扣除页边距、图号块或拼版格后的高度。 */
  readonly areaHeightMm: number
  /** 图形本体声明宽（毫米）。 */
  readonly sourceWidthMm: number
  /** 图形本体声明高（毫米）。 */
  readonly sourceHeightMm: number
  /** 实际嵌入宽（毫米，已计旋转）。 */
  readonly placedWidthMm: number
  /** 实际嵌入高（毫米，已计旋转）。 */
  readonly placedHeightMm: number
  /** 图形本体到纸面的缩放比。 */
  readonly pageScale: number
  /** 缩放后图形左上角相对可用落版区左上角的横向偏移（毫米）。 */
  readonly offsetXMm: number
  /** 缩放后图形左上角相对可用落版区左上角的纵向偏移（毫米）。 */
  readonly offsetYMm: number
  /** 原图引用：图形本体 SVG 字节的 `sha256:<64 hex>`；主图与摘要指向同一图形本体时相同。 */
  readonly sourceRef: string
  /** 布局摘要：本记录除自身外的 canonical JSON 的 `sha256:<64 hex>`。 */
  readonly layoutDigest: string
}

/** 生成布局摘要所需的输入字段（不含摘要自身）。 */
export type FigureLayoutFields = Omit<FigureLayoutSummary, 'sourceRef' | 'layoutDigest'>

/** 落版尺寸与旋转占位尺寸（毫米）。 */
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

/** 一次适配的输入：图形本体尺寸、可用落版区、旋转角与放大上限。 */
export type FigureFitInput = {
  /** 图形本体宽（毫米）。 */
  readonly sourceWidthMm: number
  /** 图形本体高（毫米）。 */
  readonly sourceHeightMm: number
  /** 可用落版区宽（毫米）。 */
  readonly areaWidthMm: number
  /** 可用落版区高（毫米）。 */
  readonly areaHeightMm: number
  /** 顺时针旋转角（度）。 */
  readonly rotateDeg: SubmissionRotation
  /** 放大上限；缺省 {@link MAX_PAGE_SCALE}。 */
  readonly maxScale?: number | undefined
}

/** 一次适配的结果：缩放、占位、居中偏移与未截断前的原始缩放比。 */
export type FigureFit = PlacedFigureSize & {
  /** 截断前的理论缩放比；用于提示放大被限制或缩小过度。 */
  readonly rawScale: number
  /** 实际落版缩放比。 */
  readonly pageScale: number
  /** 是否旋转 90/270 度。 */
  readonly quarterTurn: boolean
  /** 缩放后图形在可用落版区内的横向偏移（毫米）。 */
  readonly offsetXMm: number
  /** 缩放后图形在可用落版区内的纵向偏移（毫米）。 */
  readonly offsetYMm: number
}

/** 已落版产物在源图中的标记：用既有页注释识别角色，不改变 SVG 产物字节。 */
const LAID_OUT_PATTERNS: readonly { readonly role: Exclude<FigureLayoutRole, 'figure-body'>; readonly pattern: RegExp }[] = [
  { role: 'main-page', pattern: /<!--\s*附图集拼版页/ },
  { role: 'main-page', pattern: /<!--\s*附图落版页/ },
  { role: 'abstract-view', pattern: /<!--\s*摘要附图：40×60 毫米版心/ },
]

/**
 * 检测 SVG 是否为已落版的主图页或摘要视图。
 * @param svg - SVG 文本。
 * @returns 已落版角色；图形本体或未标记时 undefined。
 */
export function detectLaidOutFigure(svg: string): Exclude<FigureLayoutRole, 'figure-body'> | undefined {
  const attribute = /<svg\b[^>]*\bdata-dsh-figure-role\s*=\s*["'](main-page|abstract-view)["']/i.exec(svg)
  if (attribute !== null) return attribute[1] === 'abstract-view' ? 'abstract-view' : 'main-page'
  return LAID_OUT_PATTERNS.find(entry => entry.pattern.test(svg))?.role
}

/**
 * 校验输入是图形本体：已落版的主图页或摘要视图不得再次落版/拼版/成文嵌入，
 * 避免双重缩放、重复图号与裁边。
 * @param svg - 待落版的 SVG 文本。
 * @param where - 动作名，用于错误定位。
 * @throws SvgAnnotateError 输入是已落版产物时。
 */
export function assertFigureBodyInput(svg: string, where: string): void {
  const role = detectLaidOutFigure(svg)
  if (role === undefined) return
  const label = role === 'main-page' ? '主图页（A4 附图页/拼版页）' : '摘要视图（40×60 毫米版心）'
  throw new SvgAnnotateError(
    'invalid_svg',
    `${where}收到已落版的${label}：此处需要图形本体，二次落版会造成双重缩放、重复图号或裁边；请传入未落版的图形本体（如 generate_patent_figure 传 target_office: "none" 的产物）`,
  )
}

/**
 * 按缩放比与旋转角换算图形的落版尺寸。单幅落版、拼版页与摘要视图共用。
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

/**
 * 把图形本体等比适配到可用落版区并居中；旋转按旋转后占位计算缩放。
 * @param input - 图形本体尺寸、可用落版区、旋转角与放大上限。
 * @returns 缩放比、缩放与占位尺寸、居中偏移。
 */
export function fitFigureInArea(input: FigureFitInput): FigureFit {
  const quarterTurn = input.rotateDeg === 90 || input.rotateDeg === 270
  const boundingWidthMm = quarterTurn ? input.sourceHeightMm : input.sourceWidthMm
  const boundingHeightMm = quarterTurn ? input.sourceWidthMm : input.sourceHeightMm
  const rawScale = Math.min(input.areaWidthMm / boundingWidthMm, input.areaHeightMm / boundingHeightMm)
  const pageScale = Math.min(rawScale, input.maxScale ?? MAX_PAGE_SCALE)
  const { scaledWidthMm, scaledHeightMm, placedWidthMm, placedHeightMm } = scaleFigureSize(
    { widthMm: input.sourceWidthMm, heightMm: input.sourceHeightMm },
    pageScale,
    quarterTurn,
  )
  return {
    rawScale,
    pageScale,
    quarterTurn,
    scaledWidthMm,
    scaledHeightMm,
    placedWidthMm,
    placedHeightMm,
    offsetXMm: (input.areaWidthMm - scaledWidthMm) / 2,
    offsetYMm: (input.areaHeightMm - scaledHeightMm) / 2,
  }
}

/**
 * 生成带原图引用与布局摘要的可比对记录。相同图形本体用于主图与摘要时原图引用相同，
 * 角色/版心/尺寸不同则布局摘要不同。
 * @param fields - 角色、策略、变换、图号与尺寸字段。
 * @param sourceSvg - 图形本体 SVG 文本（原图）。
 * @returns 含 `sourceRef` 与 `layoutDigest` 的完整记录。
 */
export function summarizeFigureLayout(fields: FigureLayoutFields, sourceSvg: string): FigureLayoutSummary {
  const sourceRef = `sha256:${sha256Hex(sourceSvg)}`
  const payload = { ...fields, sourceRef }
  const layoutDigest = `sha256:${sha256Hex(canonicalJson(payload))}`
  return { ...payload, layoutDigest }
}
