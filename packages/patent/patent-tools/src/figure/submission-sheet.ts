/**
 * 附图集拼版：把 1–2 幅图形纵向排到同一张目标法域的附图页上，每幅的图号落在
 * 对应图形正下方；摘要附图按 40×60 毫米版心等比缩略。
 *
 * 页码不入图：分页与连续页码由成文文档的文书页脚或提交系统承载（2026-11-30
 * 裁决）。本模块只负责把图形排到纸上，不写 `data-dsh-role="sheet-number"`，
 * 也不调用任何页码函数——独立附图附件同样零页码。
 *
 * 拼版沿用单幅落版的换算口径：根元素视口、`viewBox` 与 `preserveAspectRatio`
 * 先解析成用户单位 → 毫米的映射（`parseDrawingSvg`），图形按可绘图区等比缩放后
 * 居中，字高按「声明字号与图内最小实测字号的较小值」核算（`measureCharHeightMm`）。
 * @module @deepseek-ai/dsh-patent-tools/figure/submission-sheet
 */

import { formatMm as fmtMm } from './mm-primitives.ts'
import type { OfficeProfile } from './office-profile.ts'
import {
  captionTextElement,
  DEFAULT_CAPTION_FONT_MM,
  DEFAULT_CAPTION_GAP_MM,
  drawingAreaMm,
  indentSvgFragment,
  MAX_PAGE_SCALE,
  measureCharHeightMm,
  parseDrawingSvg,
} from './submission-page.ts'
import type { SubmissionRotation } from './submission-page.ts'
import { captionMetadataElement, stripCaptionMetadata } from './svg-caption-metadata.ts'

/** 一页最多拼两幅：真实附图页的纵向空间只容得下两幅可辨的图形。 */
export const MAX_FIGURES_PER_SHEET = 2

/** 单幅缩小到该比例以下时提示图面细节多半不可辨（放大不受此限）。 */
const MIN_SHEET_SCALE = 0.25

/** 摘要附图版心宽（毫米）：《专利审查指南》第二部分第二章 2.4 的 40×60 毫米。 */
export const ABSTRACT_FIGURE_WIDTH_MM = 40

/** 摘要附图版心高（毫米）。 */
export const ABSTRACT_FIGURE_HEIGHT_MM = 60

/** 拼版页上的一幅图形。 */
export type SheetFigureInput = {
  /** 图形 SVG 文本（未落版的图形；已落版的 A4 页会作为整页缩略图拼入）。 */
  drawingSvg: string
  /** 图号文字（如「图1」）；undefined 表示本幅不标图号。 */
  caption?: string | undefined
  /** 图形正文的数字与字母字号（用户单位），只用于核算落版字高。 */
  bodyFontSize?: number | undefined
  /** 图形绕自身拼版格中心顺时针旋转的角度，默认 0。 */
  rotateDeg?: SubmissionRotation
}

/** 拼版页输入。 */
export type FigureSheetInput = {
  /** 目标法域规格。 */
  profile: OfficeProfile
  /** 按图号顺序排列的 1–2 幅图形。 */
  figures: readonly SheetFigureInput[]
  /** 图号字高（毫米），默认 {@link DEFAULT_CAPTION_FONT_MM}。 */
  captionFontMm?: number | undefined
  /** 图号与图形之间的间距（毫米），默认 {@link DEFAULT_CAPTION_GAP_MM}。 */
  captionGapMm?: number | undefined
}

/** 一幅图形在拼版页上的落版尺寸。 */
export type SheetFigureMetrics = {
  /** 本幅的落版缩放比（1 表示原尺寸）。 */
  pageScale: number
  /** 缩放后本幅占用的宽（毫米，已计旋转）。 */
  placedWidthMm: number
  /** 缩放后本幅占用的高（毫米，已计旋转）。 */
  placedHeightMm: number
  /** 本幅的图号；未标注时缺省。 */
  caption?: string
  /** 落版后本幅正文数字/字母的字高（毫米）；未提供 bodyFontSize 时缺省。 */
  charHeightMm?: number
}

/** 拼版页结果。 */
export type FigureSheetResult = {
  /** 拼版后的附图页 SVG。 */
  svg: string
  /** 每幅图形的落版尺寸，顺序与输入一致。 */
  metrics: SheetFigureMetrics[]
  /** 拼版提示（放大截断、缩得过小等）。 */
  warnings: string[]
}

/** 摘要附图结果。 */
export type AbstractFigureResult = {
  /** 40×60 毫米版心内的缩略图 SVG。 */
  svg: string
  /** 缩略后的缩放比。 */
  pageScale: number
  /** 缩略后图形占用的宽（毫米）。 */
  placedWidthMm: number
  /** 缩略后图形占用的高（毫米）。 */
  placedHeightMm: number
  /** 缩略后正文数字/字母的字高（毫米）；未提供 bodyFontSize 时缺省。 */
  charHeightMm?: number
  /** 缩略提示（字高低于部署下限等）。 */
  warnings: string[]
}

/** 摘要附图输入。 */
export type AbstractFigureInput = {
  /** 图形 SVG 文本（未落版的图形）。 */
  drawingSvg: string
  /** 图形正文的数字与字母字号（用户单位），只用于核算缩略后的字高。 */
  bodyFontSize?: number | undefined
  /** 部署的图面字高内控下限（毫米，Config.figureMinCharHeightMm）；缺省只量测不判定。 */
  minCharHeightMm?: number | undefined
}

/** 一幅图形解析后的落版信息。 */
type ResolvedSheetFigure = {
  input: SheetFigureInput
  inner: string
  widthMm: number
  heightMm: number
  userUnitToMmX: number
  userUnitToMmY: number
  viewBoxX: number
  viewBoxY: number
  boundingWidthMm: number
  boundingHeightMm: number
  warnings: string[]
}

/**
 * 拼一张附图页。
 *
 * 图形方向不一致时拒绝拼版：一页里同时有竖向与横向图形，缩放后两幅的图面字号
 * 会差出一个档位，读起来像两套图。调用方应按方向分页，或先把图形旋转到同一方向。
 * @param input - 目标法域、1–2 幅图形与图号尺寸。
 * @returns 拼版页 SVG、每幅的落版尺寸与提示。
 * @throws RangeError 图形数量不是 1–2、图号尺寸非正、可绘图区容不下、方向不一致，
 *   或图形视口尺寸非正时。
 * @throws SvgAnnotateError 任一图形不是可解析的 SVG 时。
 */
export function buildFigureSheet(input: FigureSheetInput): FigureSheetResult {
  const { profile, figures } = input
  if (figures.length < 1 || figures.length > MAX_FIGURES_PER_SHEET) {
    throw new RangeError(`一页可拼 1–${MAX_FIGURES_PER_SHEET} 幅图形：收到 ${figures.length} 幅`)
  }
  const captionFontMm = input.captionFontMm ?? DEFAULT_CAPTION_FONT_MM
  const captionGapMm = input.captionGapMm ?? DEFAULT_CAPTION_GAP_MM
  for (const value of [captionFontMm, captionGapMm]) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new RangeError(`图号尺寸必须为正：${String(value)}`)
    }
  }

  const { widthMm: areaWidthMm, heightMm: areaHeightMm } = drawingAreaMm(profile)

  const resolved = figures.map(figure => resolveSheetFigure(figure))
  const allLandscape = resolved.every(isLandscape)
  resolved.forEach((figure, index) => {
    if (isLandscape(figure) !== allLandscape) {
      throw new RangeError(
        `同一页拼版的图形方向不一致：第 ${String(index + 1)} 幅的方向与同页其他图形不同；请按方向分页或统一旋转角`,
      )
    }
  })

  const warnings = resolved.flatMap((figure, index) => figure.warnings.map(w => `第${String(index + 1)}幅：${w}`))
  const totalCaptionMm = figures.reduce(
    (sum, figure) => sum + (figure.caption === undefined ? 0 : captionGapMm + captionFontMm),
    0,
  )
  const slotHeightMm = (areaHeightMm - totalCaptionMm) / figures.length
  if (slotHeightMm <= 0) {
    throw new RangeError('可绘图区容不下图号与图形：请减少图号字高/间距，或分页拼版')
  }

  const metrics: SheetFigureMetrics[] = []
  const centerX = profile.margins.leftMm + areaWidthMm / 2
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="no"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${fmtMm(profile.paper.widthMm)}mm" height="${fmtMm(profile.paper.heightMm)}mm" viewBox="0 0 ${fmtMm(profile.paper.widthMm)} ${fmtMm(profile.paper.heightMm)}">`,
    '  <!-- 附图集拼版页：页码由成文文档页脚或提交系统承载，图内不画页码 -->',
  ]
  for (const figure of figures) {
    if (figure.caption !== undefined) lines.push(`  ${captionMetadataElement(figure.caption)}`)
  }

  let cursorY = profile.margins.topMm
  resolved.forEach((figure, index) => {
    const label = `第${String(index + 1)}幅`
    const rawScale = Math.min(areaWidthMm / figure.boundingWidthMm, slotHeightMm / figure.boundingHeightMm)
    if (!Number.isFinite(rawScale) || rawScale <= 0) {
      throw new RangeError(`${label}图形的视口尺寸不可用：请检查 width/height 与 viewBox`)
    }
    const pageScale = Math.min(rawScale, MAX_PAGE_SCALE)
    if (rawScale > MAX_PAGE_SCALE) {
      warnings.push(`${label}相对幅面过小，落版放大被限制在 ${MAX_PAGE_SCALE} 倍；请核对图面细节是否仍可辨`)
    }
    if (pageScale < MIN_SHEET_SCALE) {
      warnings.push(`${label}缩小到原尺寸的 ${(pageScale * 100).toFixed(0)}%：图面字高与线宽多半已不可辨，请分页或精简图面`)
    }

    const rotateDeg = figure.input.rotateDeg ?? 0
    const quarterTurn = rotateDeg === 90 || rotateDeg === 270
    const scaledWidthMm = figure.widthMm * pageScale
    const scaledHeightMm = figure.heightMm * pageScale
    const placedWidthMm = quarterTurn ? scaledHeightMm : scaledWidthMm
    const placedHeightMm = quarterTurn ? scaledWidthMm : scaledHeightMm
    const placeX = profile.margins.leftMm + (areaWidthMm - scaledWidthMm) / 2
    const placeY = cursorY + (slotHeightMm - scaledHeightMm) / 2
    const centerY = cursorY + slotHeightMm / 2
    const pad = rotateDeg === 0 ? '    ' : '      '

    if (rotateDeg !== 0) {
      lines.push(`    <g transform="translate(${fmtMm(centerX)},${fmtMm(centerY)}) rotate(${String(rotateDeg)}) translate(${fmtMm(-centerX)},${fmtMm(-centerY)})">`)
    }
    lines.push(
      `${pad}<g transform="translate(${fmtMm(placeX)},${fmtMm(placeY)}) scale(${fmtMm(pageScale)})">`,
      `${pad}  <g transform="translate(${fmtMm(-figure.viewBoxX)},${fmtMm(-figure.viewBoxY)}) scale(${fmtMm(figure.userUnitToMmX)},${fmtMm(figure.userUnitToMmY)})">`,
      indentSvgFragment(figure.inner.trim(), `${pad}    `.length),
      `${pad}  </g>`,
      `${pad}</g>`,
    )
    if (rotateDeg !== 0) lines.push('    </g>')

    const caption = figure.input.caption
    if (caption !== undefined) {
      const captionY = cursorY + slotHeightMm + captionGapMm + captionFontMm * 0.8
      lines.push(captionTextElement(centerX, captionY, captionFontMm, caption))
    }
    cursorY += slotHeightMm + (caption === undefined ? 0 : captionGapMm + captionFontMm)

    metrics.push({
      pageScale,
      placedWidthMm,
      placedHeightMm,
      ...(caption === undefined ? {} : { caption }),
      ...(figure.input.bodyFontSize === undefined
        ? {}
        : {
          charHeightMm: measureCharHeightMm({
            bodyFontSize: figure.input.bodyFontSize,
            userUnitToMmY: figure.userUnitToMmY,
            inner: figure.inner,
            pageScale,
            reductionRatio: profile.reductionRatio,
          }).charHeightMm,
        }),
    })
  })
  lines.push('</svg>', '')
  return { svg: lines.join('\n'), metrics, warnings }
}

/**
 * 把一幅图形等比缩进 40×60 毫米的摘要附图版心。
 *
 * 摘要附图不带图号，也不画页码；版心就是请求书上的那一格，调用方原样嵌入即可。
 * @param input - 图形与用于核算字高的字号。
 * @returns 缩略图 SVG、缩放比、占位尺寸、字高与提示。
 * @throws SvgAnnotateError 图形不是可解析的 SVG 时。
 */
export function buildAbstractFigure(input: AbstractFigureInput): AbstractFigureResult {
  const parsed = parseDrawingSvg(input.drawingSvg)
  const geometry = parsed.geometry
  const inner = stripCaptionMetadata(geometry.inner)
  const rawScale = Math.min(ABSTRACT_FIGURE_WIDTH_MM / geometry.widthMm, ABSTRACT_FIGURE_HEIGHT_MM / geometry.heightMm)
  if (!Number.isFinite(rawScale) || rawScale <= 0) {
    throw new RangeError('摘要附图源图形的视口尺寸不可用：请检查 width/height 与 viewBox')
  }
  const pageScale = rawScale
  const scaledWidthMm = geometry.widthMm * pageScale
  const scaledHeightMm = geometry.heightMm * pageScale
  const placeX = (ABSTRACT_FIGURE_WIDTH_MM - scaledWidthMm) / 2
  const placeY = (ABSTRACT_FIGURE_HEIGHT_MM - scaledHeightMm) / 2
  const pad = '    '
  const lines = [
    '<?xml version="1.0" encoding="UTF-8" standalone="no"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${fmtMm(ABSTRACT_FIGURE_WIDTH_MM)}mm" height="${fmtMm(ABSTRACT_FIGURE_HEIGHT_MM)}mm" viewBox="0 0 ${fmtMm(ABSTRACT_FIGURE_WIDTH_MM)} ${fmtMm(ABSTRACT_FIGURE_HEIGHT_MM)}">`,
    '  <!-- 摘要附图：40×60 毫米版心，不画图号与页码 -->',
    `${pad}<g transform="translate(${fmtMm(placeX)},${fmtMm(placeY)}) scale(${fmtMm(pageScale)})">`,
    `${pad}  <g transform="translate(${fmtMm(-geometry.viewBoxX)},${fmtMm(-geometry.viewBoxY)}) scale(${fmtMm(geometry.userUnitToMmX)},${fmtMm(geometry.userUnitToMmY)})">`,
    indentSvgFragment(inner.trim(), `${pad}    `.length),
    `${pad}  </g>`,
    `${pad}</g>`,
    '</svg>',
    '',
  ]
  const charHeightMm = input.bodyFontSize === undefined
    ? undefined
    : measureCharHeightMm({
      bodyFontSize: input.bodyFontSize,
      userUnitToMmY: geometry.userUnitToMmY,
      inner,
      pageScale,
      reductionRatio: 1,
    }).charHeightMm
  const warnings = [...parsed.warnings]
  if (input.minCharHeightMm !== undefined && charHeightMm !== undefined
    && charHeightMm < input.minCharHeightMm) {
    warnings.push(
      `摘要附图缩小到 40×60 毫米后图中数字与字母字高约 ${fmtMm(charHeightMm)}，低于部署设定的 ${fmtMm(input.minCharHeightMm)} 毫米：请改用更简明的附图（《专利审查指南》第二部分第二章 2.4）`,
    )
  }
  return {
    svg: lines.join('\n'),
    pageScale,
    placedWidthMm: scaledWidthMm,
    placedHeightMm: scaledHeightMm,
    ...(charHeightMm === undefined ? {} : { charHeightMm }),
    warnings,
  }
}

/** 解析一幅图形：视口尺寸、内部内容与旋转后的占位宽高。 */
function resolveSheetFigure(figure: SheetFigureInput): ResolvedSheetFigure {
  const parsed = parseDrawingSvg(figure.drawingSvg)
  const geometry = parsed.geometry
  const quarterTurn = figure.rotateDeg === 90 || figure.rotateDeg === 270
  return {
    input: figure,
    inner: stripCaptionMetadata(geometry.inner),
    widthMm: geometry.widthMm,
    heightMm: geometry.heightMm,
    userUnitToMmX: geometry.userUnitToMmX,
    userUnitToMmY: geometry.userUnitToMmY,
    viewBoxX: geometry.viewBoxX,
    viewBoxY: geometry.viewBoxY,
    boundingWidthMm: quarterTurn ? geometry.heightMm : geometry.widthMm,
    boundingHeightMm: quarterTurn ? geometry.widthMm : geometry.heightMm,
    warnings: parsed.warnings,
  }
}

/** 图形旋转后的占位是否横向（宽大于高）。 */
function isLandscape(figure: ResolvedSheetFigure): boolean {
  return figure.boundingWidthMm > figure.boundingHeightMm
}
