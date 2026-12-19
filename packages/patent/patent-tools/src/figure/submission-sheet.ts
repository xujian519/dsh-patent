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
 * 调用方给出源图标号净距量测时，结果按每幅或缩略图的 `pageScale` 报告纸面净距；
 * 所级设置 `paperGapMinMm` 后，主附图纸面值低于下限记 `blocking`，摘要附图记
 * `advisory`。每个版式同时返回落版 SVG 的完整哈希，同一图用于多个版式时各自
 * 持有独立产物身份。
 * @module @deepseek-ai/dsh-patent-tools/figure/submission-sheet
 */

import { sha256Hex } from '@deepseek-ai/dsh-patent-core'
import { formatMm as fmtMm } from './mm-primitives.ts'
import type { OfficeProfile } from './office-profile.ts'
import { checkFigureRendering } from './render-check-findings.ts'
import type { LabelGapMeasurement } from './render-check.ts'
import {
  captionFigureNumber,
  captionTextElement,
  drawingAreaMm,
  indentSvgFragment,
  MAX_PAGE_SCALE,
  measureCharHeightMm,
  MIN_SHEET_SCALE,
  parseDrawingSvg,
  resolveCaptionSizes,
  submissionRotationWarnings,
  visibleCaptionRange,
  visibleCaptionTexts,
} from './submission-page.ts'
import type { SubmissionRotation } from './submission-page.ts'
import { fitFigureInArea, summarizeFigureLayout } from './figure-layout.ts'
import type { FigureFit, FigureLayoutSummary } from './figure-layout.ts'
import {
  captionMetadataElement,
  captionMetadataValues,
  stripCaptionEvidence,
  stripCaptionMetadata,
} from './svg-caption-metadata.ts'

/** 一页最多拼两幅：真实附图页的纵向空间只容得下两幅可辨的图形。 */
export const MAX_FIGURES_PER_SHEET = 2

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
  /**
   * 源图口径的标号净距量测（`checkFigureRendering` 的 `labelGaps`，毫米）。
   * 给出后按本幅 `pageScale` 换算纸面值并写进结果的 `paperLabelGaps`；缺省不报告。
   */
  labelGaps?: readonly LabelGapMeasurement[] | undefined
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
  /**
   * 主附图纸面净距下限（毫米，`DrawingStyle.leader.paperGapMinMm`）。
   * 缺省只报告 `paperLabelGaps`，不判定。
   */
  paperGapMinMm?: number | undefined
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
  /** 本幅实际可见的图号整数（含源图自带与本次写入）。 */
  visibleFigureNumbers: readonly number[]
  /** 本幅与主图/摘要可逐项对照的落版记录。 */
  layout: FigureLayoutSummary
  /** 落版后本幅正文数字/字母的字高（毫米）；未提供 bodyFontSize 时缺省。 */
  charHeightMm?: number
}

/** 一条标号净距的纸面值；`paperMm = sourceMm × pageScale`。 */
export type PaperLabelGap = {
  /** 标号文字（与源图量测配对）。 */
  readonly text: string
  /** 源图口径的引线端净距（毫米）。 */
  readonly sourceMm: number
  /** 源图到纸面的落版缩放比。 */
  readonly pageScale: number
  /** 纸面净距（毫米）。 */
  readonly paperMm: number
}

/**
 * 把源图净距量测按落版比例换算成纸面值。
 * @param labelGaps - 源图口径的净距量测（`checkFigureRendering` 的 `labelGaps`）。
 * @param pageScale - 源图到纸面的缩放比。
 * @returns 逐条换算后的纸面值，顺序与输入一致。
 */
export function paperLabelGapMeasurements(
  labelGaps: readonly LabelGapMeasurement[],
  pageScale: number,
): PaperLabelGap[] {
  return labelGaps.map(gap => ({
    text: gap.text,
    sourceMm: gap.gapMm,
    pageScale,
    paperMm: gap.gapMm * pageScale,
  }))
}

/** 拼版页上一条标号净距的纸面值。 */
export type SheetPaperLabelGap = PaperLabelGap & {
  /** 本幅在拼版页上的序号（1 起）。 */
  readonly figure: number
}

/** 纸面净距判定使用的版式；主附图与摘要附图的下限档位不同。 */
export type FigureLayoutKind = 'main-sheet' | 'abstract-figure'

/** 一个版式落版产物的内容身份；同一源图用于两个版式时哈希不同。 */
export type LayoutArtifact = {
  readonly layout: FigureLayoutKind
  /** 落版 SVG（含图号、页边距与缩放后的坐标）的完整 SHA-256。 */
  readonly sha256: string
}

/** 一条纸面净距发现；`severity` 由版式决定。 */
export type PaperGapFinding = {
  readonly check: 'paper-label-gap'
  readonly severity: 'blocking' | 'advisory'
  readonly message: string
  /** 触发该发现的纸面量测。 */
  readonly gap: PaperLabelGap
}

/** 一次纸面净距判定；`paperGapMinMm` 未设置时调用方不产生该对象。 */
export type PaperGapCheck = {
  readonly layout: FigureLayoutKind
  /**
   * 主附图存在阻断发现时为 `failed`；摘要附图的 `advisory` 不改变状态。
   * 没有任何纸面量测时为 `not_assessed`。
   */
  readonly status: 'passed' | 'failed' | 'not_assessed'
  /** 本次判定使用的下限（毫米）。 */
  readonly minMm: number
  readonly findings: readonly PaperGapFinding[]
  /** 本版式的最小纸面净距；没有量测时缺省。 */
  readonly smallestMm?: number
}

/**
 * 判定纸面净距是否达到所级下限。
 *
 * 主附图低于下限记 `blocking` 并返回 `failed`；摘要附图等其它版式记 `advisory`，
 * 状态保持 `passed`。没有任何量测时返回 `not_assessed`。`minMm` 未设置或不为正时
 * 只报告量测，不产生判定。
 * @param gaps - 某版式按 `pageScale` 换算后的纸面净距。
 * @param layout - 版式；决定发现的严重度。
 * @param minMm - 纸面净距下限（毫米）；缺省不判定。
 * @returns 判定结果；未设置下限时 undefined。
 */
/** 源图标号净距：调用方给出时直接用；设置纸面下限且未给出时从 SVG 量测。 */
function sourceLabelGaps(
  input: { readonly drawingSvg: string; readonly labelGaps?: readonly LabelGapMeasurement[] | undefined },
  minMm: number | undefined,
): readonly LabelGapMeasurement[] {
  if (input.labelGaps !== undefined) return input.labelGaps
  if (minMm === undefined) return []
  return checkFigureRendering(input.drawingSvg, {
    maxBytes: Buffer.byteLength(input.drawingSvg, 'utf8'),
    textClearanceMm: 0,
  }).labelGaps
}

/**
 * 判定纸面标号净距是否低于下限。
 * @param gaps - 落版页上实测的标号净距。
 * @param layout - 版式；主图版式产生阻断级发现，其他版式产生提示级发现。
 * @param minMm - 净距下限；未给出或非正数时跳过检查。
 * @returns 检查结果；未配置下限时返回 undefined。
 */
export function judgePaperLabelGaps(
  gaps: readonly PaperLabelGap[],
  layout: FigureLayoutKind,
  minMm?: number,
): PaperGapCheck | undefined {
  if (minMm === undefined || !Number.isFinite(minMm) || minMm <= 0) return undefined
  if (gaps.length === 0) return { layout, status: 'not_assessed', minMm, findings: [] }
  const severity = layout === 'main-sheet' ? 'blocking' as const : 'advisory' as const
  const findings: PaperGapFinding[] = gaps
    .filter(gap => gap.paperMm < minMm)
    .map(gap => ({
      check: 'paper-label-gap',
      severity,
      message: `标号 ${gap.text} 的纸面净距 ${fmtMm(gap.paperMm)} 小于下限 ${fmtMm(minMm)}（源图 ${fmtMm(gap.sourceMm)} × 落版缩放 ${String(gap.pageScale)}）`,
      gap,
    }))
  return {
    layout,
    status: findings.some(finding => finding.severity === 'blocking') ? 'failed' : 'passed',
    minMm,
    findings,
    smallestMm: Math.min(...gaps.map(gap => gap.paperMm)),
  }
}

/**
 * 构造一个版式的落版产物身份。
 * @param layout - 版式。
 * @param svg - 该版式生成的完整 SVG 文本。
 * @returns 版式与 SVG 的完整 SHA-256。
 */
export function layoutArtifact(layout: FigureLayoutKind, svg: string): LayoutArtifact {
  return { layout, sha256: sha256Hex(svg) }
}

/** 拼版页结果。 */
export type FigureSheetResult = {
  /** 拼版后的附图页 SVG。 */
  svg: string
  /** 每幅图形的落版尺寸，顺序与输入一致。 */
  metrics: SheetFigureMetrics[]
  /** 按 `pageScale` 换算的标号净距纸面值；输入未给源图量测时为空数组。 */
  paperLabelGaps: SheetPaperLabelGap[]
  /** 主附图纸面净距判定；未设置 `paperGapMinMm` 时缺省。 */
  paperGapCheck?: PaperGapCheck
  /** 本拼版页落版 SVG 的内容身份。 */
  layoutArtifact: LayoutArtifact
  /** 本页各幅的落版记录（顺序与输入一致；策略固定为 `packed-sheet`）。 */
  layouts: readonly FigureLayoutSummary[]
  /** 拼版页实际可见的图号文本。 */
  visibleCaptions: readonly string[]
  /** 拼版页实际可见的图号整数。 */
  visibleFigureNumbers: readonly number[]
  /** 拼版提示（放大截断、缩得过小、纸面净距不足等）。 */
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
  /** 按 `pageScale` 换算的标号净距纸面值；输入未给源图量测时为空数组。 */
  paperLabelGaps: PaperLabelGap[]
  /** 摘要附图纸面净距判定；未设置 `paperGapMinMm` 时缺省。 */
  paperGapCheck?: PaperGapCheck
  /** 本摘要附图落版 SVG 的内容身份。 */
  layoutArtifact: LayoutArtifact
  /** 与主图页可逐项对照的摘要视图落版记录。 */
  layout: FigureLayoutSummary
  /** 摘要附图实际可见的图号文本（版心内不带图号）。 */
  visibleCaptions: readonly string[]
  /** 摘要附图实际可见的图号整数（固定为空）。 */
  visibleFigureNumbers: readonly number[]
  /** 缩略提示（字高低于部署下限、纸面净距不足等）。 */
  warnings: string[]
}

/** 摘要附图输入。 */
export type AbstractFigureInput = {
  /** 图形 SVG 文本（未落版的图形）。 */
  drawingSvg: string
  /** 图形正文的数字与字母字号（用户单位），只用于核算缩略后的字高。 */
  bodyFontSize?: number | undefined
  /** 图形绕 40×60 毫米版心中心顺时针旋转的角度，默认 0（与主图页同一旋转口径）。 */
  rotateDeg?: SubmissionRotation
  /**
   * 源图口径的标号净距量测（`checkFigureRendering` 的 `labelGaps`，毫米）。
   * 给出后按缩略比换算纸面值并写进结果的 `paperLabelGaps`；缺省不报告。
   */
  labelGaps?: readonly LabelGapMeasurement[] | undefined
  /** 部署的图面字高内控下限（毫米，Config.figureMinCharHeightMm）；缺省只量测不判定。 */
  minCharHeightMm?: number | undefined
  /**
   * 摘要附图纸面净距下限（毫米，`DrawingStyle.leader.paperGapMinMm`）。
   * 低于下限只报 `advisory`；缺省只报告量测。
   */
  paperGapMinMm?: number | undefined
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
  ownCaptions: readonly string[]
  /** 转路径图号的追踪 metadata；源图无可见图号文本时保留。 */
  outlinedCaptionMetadata: readonly string[]
  warnings: string[]
}

/**
 * 拼一张附图页。
 *
 * 图形方向不一致时拒绝拼版：一页里同时有竖向与横向图形，缩放后两幅的图面字号
 * 会差出一个档位，读起来像两套图。调用方应按方向分页，或先把图形旋转到同一方向。
 * @param input - 目标法域、1–2 幅图形与图号尺寸。
 * @returns 拼版页 SVG、每幅的落版尺寸、纸面标号净距与提示。
 * @throws RangeError 图形数量不是 1–2、图号尺寸非正、可绘图区容不下、方向不一致，
 *   或图形视口尺寸非正时。
 * @throws SvgAnnotateError 任一图形不是可解析的 SVG 时。
 */
export function buildFigureSheet(input: FigureSheetInput): FigureSheetResult {
  const { profile, figures } = input
  if (figures.length < 1 || figures.length > MAX_FIGURES_PER_SHEET) {
    throw new RangeError(`一页可拼 1–${MAX_FIGURES_PER_SHEET} 幅图形：收到 ${figures.length} 幅`)
  }
  const { captionFontMm, captionGapMm } = resolveCaptionSizes(input)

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
  const layouts: FigureLayoutSummary[] = []
  const paperLabelGaps: SheetPaperLabelGap[] = []
  const centerX = profile.margins.leftMm + areaWidthMm / 2
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="no"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${fmtMm(profile.paper.widthMm)}mm" height="${fmtMm(profile.paper.heightMm)}mm" viewBox="0 0 ${fmtMm(profile.paper.widthMm)} ${fmtMm(profile.paper.heightMm)}">`,
    '  <!-- 附图集拼版页：页码由成文文档页脚或提交系统承载，图内不画页码 -->',
  ]
  for (const figure of resolved) {
    if (figure.input.caption !== undefined) {
      lines.push(`  ${captionMetadataElement(figure.input.caption)}`)
      continue
    }
    for (const caption of figure.outlinedCaptionMetadata) {
      lines.push(`  ${captionMetadataElement(caption)}`)
    }
  }

  let cursorY = profile.margins.topMm
  resolved.forEach((figure, index) => {
    const label = `第${String(index + 1)}幅`
    const caption = figure.input.caption
    if (caption !== undefined && figure.ownCaptions.length > 0) {
      throw /* plain-error: 源图已带可见图号时按拼版契约拒绝，抛 RangeError 报告原因 */ new RangeError(
        `${label}源图已带可见图号（${figure.ownCaptions.join('、')}）：不得重复标注；请移除源图图号或不再传入本幅图号`,
      )
    }
    const rotateDeg = figure.input.rotateDeg ?? 0
    warnings.push(...submissionRotationWarnings(profile, rotateDeg).map(warning => `${label}${warning}`))
    const fit = fitFigureInArea({
      sourceWidthMm: figure.widthMm,
      sourceHeightMm: figure.heightMm,
      areaWidthMm,
      areaHeightMm: slotHeightMm,
      rotateDeg,
    })
    const { rawScale, pageScale } = fit
    if (!Number.isFinite(rawScale) || rawScale <= 0) {
      throw new RangeError(`${label}图形的视口尺寸不可用：请检查 width/height 与 viewBox`)
    }
    if (rawScale > MAX_PAGE_SCALE) {
      warnings.push(`${label}相对幅面过小，落版放大被限制在 ${MAX_PAGE_SCALE} 倍；请核对图面细节是否仍可辨`)
    }
    if (pageScale < MIN_SHEET_SCALE) {
      warnings.push(`${label}缩小到原尺寸的 ${(pageScale * 100).toFixed(0)}%：图面字高与线宽多半已不可辨，请分页或精简图面`)
    }

    const placeX = profile.margins.leftMm + fit.offsetXMm
    const placeY = cursorY + fit.offsetYMm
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

    if (caption !== undefined) {
      const captionY = cursorY + slotHeightMm + captionGapMm + captionFontMm * 0.8
      lines.push(captionTextElement(centerX, captionY, captionFontMm, caption))
    }
    cursorY += slotHeightMm + (caption === undefined ? 0 : captionGapMm + captionFontMm)

    const record = sheetFigureRecord({
      profile,
      figure,
      index,
      caption,
      areaWidthMm,
      slotHeightMm,
      fit,
      paperGapMinMm: input.paperGapMinMm,
    })
    layouts.push(record.layout)
    metrics.push(record.metrics)
    paperLabelGaps.push(...record.gaps)
  })
  lines.push('</svg>', '')
  const svg = lines.join('\n')
  const paperGapCheck = judgePaperLabelGaps(paperLabelGaps, 'main-sheet', input.paperGapMinMm)
  if (paperGapCheck !== undefined) {
    warnings.push(...paperGapCheck.findings.map(finding => finding.message))
  }
  const visibleCaptions = resolved.flatMap((figure) => {
    if (figure.input.caption !== undefined) return [figure.input.caption]
    if (figure.outlinedCaptionMetadata.length > 0) return figure.outlinedCaptionMetadata
    return visibleCaptionRange(figure.inner, profile).captions
  })
  const visibleFigureNumbers = visibleCaptions
    .map(text => captionFigureNumber(profile, text))
    .filter((value): value is number => value !== undefined)
  return {
    svg,
    metrics,
    paperLabelGaps,
    ...(paperGapCheck === undefined ? {} : { paperGapCheck }),
    layoutArtifact: layoutArtifact('main-sheet', svg),
    layouts,
    visibleCaptions,
    visibleFigureNumbers,
    warnings,
  }
}

/**
 * 生成拼版页上单幅图形的落版记录、度量与纸面净距。
 * @param args - 法域、解析后的图形、序号、图号、版心、适配结果与净距下限。
 * @returns 本幅的落版记录、度量与纸面净距。
 */
function sheetFigureRecord(args: {
  profile: OfficeProfile
  figure: ResolvedSheetFigure
  index: number
  caption: string | undefined
  areaWidthMm: number
  slotHeightMm: number
  fit: FigureFit
  paperGapMinMm: number | undefined
}): { layout: FigureLayoutSummary; metrics: SheetFigureMetrics; gaps: SheetPaperLabelGap[] } {
  const { profile, figure, index, caption, areaWidthMm, slotHeightMm, fit } = args
  const rotateDeg = figure.input.rotateDeg ?? 0
  const { pageScale, placedWidthMm, placedHeightMm } = fit
  const gaps = paperLabelGapMeasurements(sourceLabelGaps(figure.input, args.paperGapMinMm), pageScale)
    .map(gap => ({ figure: index + 1, ...gap }))
  const innerCaptions = visibleCaptionRange(figure.inner, profile).captions
  const visibleCaptions = [
    ...(innerCaptions.length > 0 ? innerCaptions : figure.ownCaptions),
    ...(caption === undefined ? [] : [caption]),
  ]
  let captionRole: FigureLayoutSummary['captionRole']
  if (caption !== undefined) captionRole = 'page'
  else if (figure.ownCaptions.length > 0) captionRole = 'in-image'
  else captionRole = 'none'
  const layout = summarizeFigureLayout({
    role: 'main-page',
    pagePolicy: 'packed-sheet',
    rotationDeg: rotateDeg,
    captionRole,
    pageWidthMm: profile.paper.widthMm,
    pageHeightMm: profile.paper.heightMm,
    areaWidthMm,
    areaHeightMm: slotHeightMm,
    sourceWidthMm: figure.widthMm,
    sourceHeightMm: figure.heightMm,
    placedWidthMm,
    placedHeightMm,
    pageScale,
    offsetXMm: fit.offsetXMm,
    offsetYMm: fit.offsetYMm,
  }, figure.input.drawingSvg)
  const metrics: SheetFigureMetrics = {
    pageScale,
    placedWidthMm,
    placedHeightMm,
    ...(caption === undefined ? {} : { caption }),
    visibleFigureNumbers: visibleCaptions
      .map(text => captionFigureNumber(profile, text))
      .filter((value): value is number => value !== undefined),
    layout,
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
  }
  return { layout, metrics, gaps }
}

/**
 * 把一幅图形等比缩进 40×60 毫米的摘要附图版心。
 *
 * 摘要附图不带图号，也不画页码；版心就是请求书上的那一格，调用方原样嵌入即可。
 * @param input - 图形与用于核算字高的字号。
 * @returns 缩略图 SVG、缩放比、占位尺寸、纸面标号净距、字高与提示。
 * @throws SvgAnnotateError 图形不是可解析的 SVG 时。
 */
export function buildAbstractFigure(input: AbstractFigureInput): AbstractFigureResult {
  const parsed = parseDrawingSvg(input.drawingSvg, '摘要视图：')
  const geometry = parsed.geometry
  const inner = stripCaptionEvidence(geometry.inner)
  const rotateDeg = input.rotateDeg ?? 0
  const fit = fitFigureInArea({
    sourceWidthMm: geometry.widthMm,
    sourceHeightMm: geometry.heightMm,
    areaWidthMm: ABSTRACT_FIGURE_WIDTH_MM,
    areaHeightMm: ABSTRACT_FIGURE_HEIGHT_MM,
    rotateDeg,
    maxScale: Number.POSITIVE_INFINITY,
  })
  if (!Number.isFinite(fit.rawScale) || fit.rawScale <= 0) {
    throw new RangeError('摘要附图源图形的视口尺寸不可用：请检查 width/height 与 viewBox')
  }
  const pageScale = fit.pageScale
  const { placedWidthMm, placedHeightMm } = fit
  const placeX = fit.offsetXMm
  const placeY = fit.offsetYMm
  const centerX = ABSTRACT_FIGURE_WIDTH_MM / 2
  const centerY = ABSTRACT_FIGURE_HEIGHT_MM / 2
  const depth = rotateDeg === 0 ? 0 : 1
  const pad = '  '.repeat(depth + 2)
  const lines = [
    '<?xml version="1.0" encoding="UTF-8" standalone="no"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${fmtMm(ABSTRACT_FIGURE_WIDTH_MM)}mm" height="${fmtMm(ABSTRACT_FIGURE_HEIGHT_MM)}mm" viewBox="0 0 ${fmtMm(ABSTRACT_FIGURE_WIDTH_MM)} ${fmtMm(ABSTRACT_FIGURE_HEIGHT_MM)}">`,
    '  <!-- 摘要附图：40×60 毫米版心，不画图号与页码 -->',
  ]
  if (rotateDeg !== 0) {
    lines.push(`  <g transform="translate(${fmtMm(centerX)},${fmtMm(centerY)}) rotate(${String(rotateDeg)}) translate(${fmtMm(-centerX)},${fmtMm(-centerY)})">`)
  }
  lines.push(
    `${pad}<g transform="translate(${fmtMm(placeX)},${fmtMm(placeY)}) scale(${fmtMm(pageScale)})">`,
    `${pad}  <g transform="translate(${fmtMm(-geometry.viewBoxX)},${fmtMm(-geometry.viewBoxY)}) scale(${fmtMm(geometry.userUnitToMmX)},${fmtMm(geometry.userUnitToMmY)})">`,
    indentSvgFragment(inner.trim(), `${pad}    `.length),
    `${pad}  </g>`,
    `${pad}</g>`,
  )
  if (rotateDeg !== 0) lines.push('  </g>')
  lines.push('</svg>', '')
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
  const svg = lines.join('\n')
  const paperLabelGaps = paperLabelGapMeasurements(sourceLabelGaps(input, input.paperGapMinMm), pageScale)
  const paperGapCheck = judgePaperLabelGaps(paperLabelGaps, 'abstract-figure', input.paperGapMinMm)
  if (paperGapCheck !== undefined) {
    warnings.push(...paperGapCheck.findings.map(finding => finding.message))
  }
  const layout = summarizeFigureLayout({
    role: 'abstract-view',
    pagePolicy: 'abstract-box',
    rotationDeg: rotateDeg,
    captionRole: 'none',
    pageWidthMm: ABSTRACT_FIGURE_WIDTH_MM,
    pageHeightMm: ABSTRACT_FIGURE_HEIGHT_MM,
    areaWidthMm: ABSTRACT_FIGURE_WIDTH_MM,
    areaHeightMm: ABSTRACT_FIGURE_HEIGHT_MM,
    sourceWidthMm: geometry.widthMm,
    sourceHeightMm: geometry.heightMm,
    placedWidthMm,
    placedHeightMm,
    pageScale,
    offsetXMm: fit.offsetXMm,
    offsetYMm: fit.offsetYMm,
  }, input.drawingSvg)
  return {
    svg,
    pageScale,
    placedWidthMm,
    placedHeightMm,
    paperLabelGaps,
    ...(paperGapCheck === undefined ? {} : { paperGapCheck }),
    layoutArtifact: layoutArtifact('abstract-figure', svg),
    layout,
    visibleCaptions: [],
    visibleFigureNumbers: [],
    ...(charHeightMm === undefined ? {} : { charHeightMm }),
    warnings,
  }
}

/** 解析一幅图形：视口尺寸、内部内容与旋转后的占位宽高。 */
function resolveSheetFigure(figure: SheetFigureInput): ResolvedSheetFigure {
  const parsed = parseDrawingSvg(figure.drawingSvg, '拼版：')
  const geometry = parsed.geometry
  const metadataCaptions = captionMetadataValues(geometry.inner)
  const inner = stripCaptionMetadata(geometry.inner)
  const visibleCaptions = visibleCaptionTexts(inner)
  const outlinedCaptionMetadata = visibleCaptions.length === 0 ? metadataCaptions : []
  const quarterTurn = figure.rotateDeg === 90 || figure.rotateDeg === 270
  return {
    input: figure,
    inner,
    widthMm: geometry.widthMm,
    heightMm: geometry.heightMm,
    userUnitToMmX: geometry.userUnitToMmX,
    userUnitToMmY: geometry.userUnitToMmY,
    viewBoxX: geometry.viewBoxX,
    viewBoxY: geometry.viewBoxY,
    boundingWidthMm: quarterTurn ? geometry.heightMm : geometry.widthMm,
    boundingHeightMm: quarterTurn ? geometry.widthMm : geometry.heightMm,
    ownCaptions: visibleCaptions.length > 0 ? visibleCaptions : metadataCaptions,
    outlinedCaptionMetadata,
    warnings: parsed.warnings,
  }
}

/** 图形旋转后的占位是否横向（宽大于高）。 */
function isLandscape(figure: ResolvedSheetFigure): boolean {
  return figure.boundingWidthMm > figure.boundingHeightMm
}
