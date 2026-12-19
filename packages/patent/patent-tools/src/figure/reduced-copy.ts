/**
 * 真实缩印样张与人工复核：由 B2 的最终嵌入布局生成原尺寸、线性 2/3 与
 * 40×60 毫米摘要样张，在样张坐标系（毫米）里读取实际字形、线条与间距，
 * 并把每项结论绑定到样张摘要、量测参数与版本。
 *
 * 部署阈值只以 `basis: "deployment"` 的内控口径出现，不标为法定值；无法
 * 量测（位图、已转轮廓的文字、未量测结构）保持 `not_assessed`，无文字线稿
 * 的字形量测为 `not_applicable`，两者不得混淆。人工确认逐样张绑定摘要；
 * 换图、布局变化或量测参数变化后旧确认判为过期。
 * @module @deepseek-ai/dsh-patent-tools/figure/reduced-copy
 */

import {
  aggregateFigureStatus,
  canonicalJson,
  sha256Hex,
} from '@deepseek-ai/dsh-patent-core'
import type {
  FigureCheckOutcome,
  FigureCheckStatus,
} from '@deepseek-ai/dsh-patent-core'
import { measureMinStrokeWidthMm } from './compliance.ts'
import { fitFigureInArea } from './figure-layout.ts'
import type { FigureLayoutSummary, SubmissionRotation } from './figure-layout.ts'
import { formatMm as fmtMm } from './mm-primitives.ts'
import type { TargetOffice } from './office-profile.ts'
import { checkFigureRendering, RENDER_CURVE_TOLERANCE_MM } from './render-check-findings.ts'
import type { LabelGapMeasurement, RenderCheckFinding } from './render-check-findings.ts'
import { quadCorners, scanSvg, TERMINAL_ROLE, textQuad } from './render-check-scan.ts'
import { indentSvgFragment, parseDrawingSvg } from './submission-page.ts'
import {
  collectRenderFindings,
  figureNumberChecks,
  glyphOverlapFindings,
  missingGlyphFinding,
  strokeFinding,
  terminalFindings,
} from './reduced-copy-findings.ts'
import type { MeasureContext } from './reduced-copy-findings.ts'
import { stripCaptionEvidence } from './svg-caption-metadata.ts'
import { SvgAnnotateError } from './svg-annotate.ts'

/** 缩印样张量测版本；写入每个样张、发现与人工确认。 */
export const REDUCED_COPY_SAMPLE_VERSION = 1

/** 线性缩印比例（缩小到三分之二）。 */
export const REDUCED_COPY_LINEAR_SCALE = 2 / 3

/** 样张未指定时的栅格化分辨率（DPI）。 */
export const REDUCED_COPY_DEFAULT_DPI = 300

/** 摘要样张版心宽（毫米）。 */
export const REDUCED_COPY_ABSTRACT_WIDTH_MM = 40

/** 摘要样张版心高（毫米）。 */
export const REDUCED_COPY_ABSTRACT_HEIGHT_MM = 60

/** 三个样张的顺序：原尺寸、线性 2/3、40×60 毫米摘要。 */
export const REDUCED_COPY_SAMPLE_KINDS = ['original-size', 'linear-two-thirds', 'abstract-40x60'] as const

/** 样张类别。 */
export type ReducedCopySampleKind = (typeof REDUCED_COPY_SAMPLE_KINDS)[number]

/** 阈值依据：只接受部署内控口径，法定要求由法域档案单列。 */
export type ReducedCopyThresholdBasis = 'deployment'

/**
 * 缩印样张的部署阈值。字段缺省时只做结构性复核，不判该数值下限；
 * 给出时一律按部署内控口径报告，不标为法定值。
 */
export type ReducedCopyThresholds = {
  /** 依据类别：部署内控口径。 */
  readonly basis: ReducedCopyThresholdBasis
  /** 长度单位。 */
  readonly unit: 'mm'
  /** 字高下限（毫米，按文字占位框高量测）。 */
  readonly minFontMm?: number
  /** 实线内容线宽下限（毫米，排除剖面线与虚线中心线）。 */
  readonly minStrokeWidthMm?: number
  /** 文字与图线净距下限（毫米）。 */
  readonly minTextClearanceMm?: number
  /** 引线端到标号文字框边的净距（毫米）。 */
  readonly minLabelGapMm?: number
  /** 上述净距的容差（毫米）。 */
  readonly labelGapToleranceMm?: number
  /** 端子（圆点或箭头）最小尺寸（毫米）。 */
  readonly minTerminalMm?: number
}

/** 发现或未量测项的定位（样张毫米坐标或文字）。 */
export type ReducedCopyLocator = {
  /** 长度单位。 */
  readonly unit: 'mm'
  /** 样张毫米坐标。 */
  readonly coordinates?: { readonly xMm: number; readonly yMm: number }
  /** 相关文字内容。 */
  readonly text?: string
}

/** 缩印样张的发现类别：复用渲染复核类别，另列缩印专属项。 */
export type ReducedCopyFindingCode =
  | Exclude<RenderCheckFinding['check'], 'not-measured'>
  | 'stroke-below-minimum'
  | 'glyph-overlap'
  | 'glyph-missing'
  | 'terminal-below-minimum'
  | 'figure-number'

/** 缩印样张的一条发现；绑定样张摘要、量测参数与版本。 */
export type ReducedCopyFinding = {
  /** 稳定类别。 */
  readonly check: ReducedCopyFindingCode
  /** 面向调用方的中文说明。 */
  readonly message: string
  /** 阻断级或提示级。 */
  readonly severity: 'blocking' | 'advisory'
  /** 发现所属样张类别。 */
  readonly sample: ReducedCopySampleKind
  /** 发现所属样张的完整摘要。 */
  readonly sampleDigest: string
  /** 量测版本。 */
  readonly measurementVersion: number
  /** 量测参数摘要。 */
  readonly paramsDigest: string
  /** 可定位时的位置。 */
  readonly locator?: ReducedCopyLocator
}

/** 缩印样张的未量测或未评估事项。 */
export type ReducedCopyAssessmentIssue = {
  /** 未评估分类。 */
  readonly code: 'not-measured' | 'not-assessed'
  /** 对应检查标识。 */
  readonly check: string
  /** 说明。 */
  readonly message: string
  /** 所属样张类别。 */
  readonly sample: ReducedCopySampleKind
  /** 所属样张的完整摘要。 */
  readonly sampleDigest: string
  /** 量测版本。 */
  readonly measurementVersion: number
  /** 量测参数摘要。 */
  readonly paramsDigest: string
}

/** 图面事实的量测状态：已量测、不适用或无法量测。 */
export type FigureMeasurementState = 'measured' | 'not_applicable' | 'not_assessed'

/** 样张的渲染分辨率与单位。 */
export type ReducedCopyRenderResolution = {
  /** 物理长度单位。 */
  readonly unit: 'mm'
  /** 栅格化分辨率（DPI）。 */
  readonly dpi: number
  /** 按 DPI 换算的像素宽。 */
  readonly pixelWidth: number
  /** 按 DPI 换算的像素高。 */
  readonly pixelHeight: number
}

/** 一张样张上量测到的字形、线条与间距事实（根坐标系，毫米）。 */
export type ReducedCopyMeasurement = {
  /** 长度单位。 */
  readonly unit: 'mm'
  /** 字形（文字）量测状态。 */
  readonly glyphState: FigureMeasurementState
  /** 文字元素数。 */
  readonly textCount: number
  /** 最小字高（毫米，文字占位框高）；未量测或不适用时缺省。 */
  readonly minGlyphHeightMm?: number
  /** 线条量测状态。 */
  readonly lineState: FigureMeasurementState
  /** 最小内容实线宽（毫米，排除剖面线与虚线中心线）；未量测或不适用时缺省。 */
  readonly minStrokeWidthMm?: number
  /** 全部描边线宽分布（毫米，升序）。 */
  readonly strokeWidthsMm: readonly { readonly widthMm: number; readonly count: number }[]
  /** 间距量测状态。 */
  readonly spacingState: FigureMeasurementState
  /** 每条可关联引线的标号净距（毫米）。 */
  readonly labelGaps: readonly LabelGapMeasurement[]
  /** 最小标号净距（毫米）；无可关联引线时缺省。 */
  readonly minLabelGapMm?: number
  /** 端子元素数。 */
  readonly terminalCount: number
  /** 未量测结构（来自渲染扫描）。 */
  readonly unmeasured: readonly string[]
}

/** 一张缩印样张及其结论。 */
export type ReducedCopySample = {
  /** 样张类别。 */
  readonly kind: ReducedCopySampleKind
  /** 长度单位。 */
  readonly unit: 'mm'
  /** 样张画布宽（毫米）。 */
  readonly widthMm: number
  /** 样张画布高（毫米）。 */
  readonly heightMm: number
  /** 图形本体到样张的缩放比。 */
  readonly sourceScale: number
  /** 相对最终嵌入尺寸的缩放比（原尺寸 1，线性缩印 2/3，摘要按 40×60 版心适配）。 */
  readonly relativeScale: number
  /** 旋转角（度）。 */
  readonly rotationDeg: SubmissionRotation
  /** 渲染分辨率与单位。 */
  readonly render: ReducedCopyRenderResolution
  /** 实际样张 SVG 文本。 */
  readonly svg: string
  /** 样张 SVH 字节的 `sha256:<64 hex>`。 */
  readonly sampleDigest: string
  /** 图形本体引用；与 B2 布局记录一致。 */
  readonly sourceRef: string
  /** 布局摘要；与 B2 布局记录一致。 */
  readonly layoutDigest: string
  /** 量测版本。 */
  readonly measurementVersion: number
  /** 本次采用的部署阈值。 */
  readonly thresholds: ReducedCopyThresholds
  /** 量测参数（阈值、DPI 与版本）摘要。 */
  readonly paramsDigest: string
  /** 字形、线条与间距量测。 */
  readonly measurement: ReducedCopyMeasurement
  /** 发现的问题。 */
  readonly findings: readonly ReducedCopyFinding[]
  /** 未量测或未评估事项。 */
  readonly assessmentIssues: readonly ReducedCopyAssessmentIssue[]
  /** 该样张的四态结论。 */
  readonly status: FigureCheckStatus
}

/** 三张样张的集合。 */
export type ReducedCopySampleSet = {
  /** 集合版本。 */
  readonly version: 1
  /** 长度单位。 */
  readonly unit: 'mm'
  /** 图形本体引用。 */
  readonly sourceRef: string
  /** 布局摘要。 */
  readonly layoutDigest: string
  /** 栅格化分辨率（DPI）。 */
  readonly renderDpi: number
  /** 采用的部署阈值。 */
  readonly thresholds: ReducedCopyThresholds
  /** 量测参数摘要。 */
  readonly paramsDigest: string
  /** 原尺寸、线性 2/3、40×60 毫米摘要三张样张。 */
  readonly samples: readonly [ReducedCopySample, ReducedCopySample, ReducedCopySample]
}

/** 生成样张的输入。 */
export type ReducedCopySampleInput = {
  /** 图形本体 SVG（未落版）。 */
  readonly drawingSvg: string
  /** B2 记录的实际嵌入布局。 */
  readonly layout: FigureLayoutSummary
  /** 栅格化分辨率（DPI）；缺省 {@link REDUCED_COPY_DEFAULT_DPI}。 */
  readonly renderDpi?: number
  /** 部署阈值；缺省只做结构性复核。 */
  readonly thresholds?: ReducedCopyThresholds
  /** 期望图号；给出时核对图内或页下图号写法。 */
  readonly expectedFigureNumber?: number
  /** 页下图号文字；`captionRole="page"` 时用于核对图号写法。 */
  readonly caption?: string
  /** 目标法域；决定图号写法，缺省 CNIPA。 */
  readonly office?: TargetOffice
}

/**
 * 量测参数摘要：版本、单位、DPI 与阈值一并绑定。
 * @param renderDpi - 栅格化分辨率。
 * @param thresholds - 部署阈值。
 * @returns `sha256:<64 hex>`。
 */
function paramsDigest(renderDpi: number, thresholds: ReducedCopyThresholds): string {
  return `sha256:${sha256Hex(canonicalJson({
    version: REDUCED_COPY_SAMPLE_VERSION,
    unit: 'mm',
    renderDpi,
    thresholds,
  }))}`
}

/**
 * 按 DPI 与毫米画布计算像素尺寸。
 * @param widthMm - 画布宽（毫米）。
 * @param heightMm - 画布高（毫米）。
 * @param dpi - 栅格化分辨率。
 * @returns 渲染分辨率与单位。
 */
function resolutionFor(widthMm: number, heightMm: number, dpi: number): ReducedCopyRenderResolution {
  const toPixels = (mm: number): number => Math.max(1, Math.ceil((mm / 25.4) * dpi))
  return { unit: 'mm', dpi, pixelWidth: toPixels(widthMm), pixelHeight: toPixels(heightMm) }
}

/**
 * 构造样张 SVG：按给定缩放、旋转与毫米画布居中放置图形本体。
 * @param args - 图形本体、视口换算、缩放、旋转与画布。
 * @returns 样张 SVG 文本。
 */
function sampleSvg(args: {
  readonly inner: string
  readonly viewBoxX: number
  readonly viewBoxY: number
  readonly userUnitToMmX: number
  readonly userUnitToMmY: number
  readonly sourceWidthMm: number
  readonly sourceHeightMm: number
  readonly scale: number
  readonly rotateDeg: SubmissionRotation
  readonly widthMm: number
  readonly heightMm: number
  readonly kind: ReducedCopySampleKind
}): string {
  const scaledWidthMm = args.sourceWidthMm * args.scale
  const scaledHeightMm = args.sourceHeightMm * args.scale
  const placeX = (args.widthMm - scaledWidthMm) / 2
  const placeY = (args.heightMm - scaledHeightMm) / 2
  const centerX = args.widthMm / 2
  const centerY = args.heightMm / 2
  const depth = args.rotateDeg === 0 ? 0 : 1
  const pad = '  '.repeat(depth + 1)
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="no"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${fmtMm(args.widthMm)}mm" height="${fmtMm(args.heightMm)}mm" viewBox="0 0 ${fmtMm(args.widthMm)} ${fmtMm(args.heightMm)}">`,
    `  <!-- 缩印复核样张：${args.kind}；${fmtMm(args.widthMm)}×${fmtMm(args.heightMm)} 毫米，单位毫米 -->`,
  ]
  if (args.rotateDeg !== 0) {
    lines.push(`  <g transform="translate(${fmtMm(centerX)},${fmtMm(centerY)}) rotate(${String(args.rotateDeg)}) translate(${fmtMm(-centerX)},${fmtMm(-centerY)})">`)
  }
  lines.push(
    `${pad}<g transform="translate(${fmtMm(placeX)},${fmtMm(placeY)}) scale(${fmtMm(args.scale)})">`,
    `${pad}  <g transform="translate(${fmtMm(-args.viewBoxX)},${fmtMm(-args.viewBoxY)}) scale(${fmtMm(args.userUnitToMmX)},${fmtMm(args.userUnitToMmY)})">`,
    indentSvgFragment(args.inner.trim(), `${pad}    `.length),
    `${pad}  </g>`,
    `${pad}</g>`,
  )
  if (args.rotateDeg !== 0) lines.push('  </g>')
  lines.push('</svg>', '')
  return lines.join('\n')
}

/**
 * 源码文字证据判断：存在 `<text>` 或转轮廓文字标记时，缺少字形量测不得判不适用。
 * @param inner - 已剥离图号的图形本体内部。
 * @returns 有文字证据时为 true。
 */
function hasTextEvidence(inner: string): boolean {
  return /<text\b/i.test(inner) || /\baria-label\s*=/i.test(inner) || /\bdata-dsh-caption\s*=/i.test(inner)
}

/**
 * 量测一张样张：字形、线条、间距与全部发现。
 * @param svg - 样张 SVG 文本。
 * @param context - 样张身份、阈值与预处理后的图形本体。
 * @param layout - B2 布局记录。
 * @param expectedFigureNumber - 期望图号。
 * @param caption - 页下图号文字。
 * @param office - 目标法域，决定图号写法。
 * @returns 量测结果与结论。
 */
function measureSample(
  svg: string,
  context: MeasureContext,
  layout: FigureLayoutSummary,
  expectedFigureNumber: number | undefined,
  caption: string | undefined,
  office: TargetOffice | undefined,
): {
  measurement: ReducedCopyMeasurement
  findings: ReducedCopyFinding[]
  assessmentIssues: ReducedCopyAssessmentIssue[]
  status: FigureCheckStatus
} {
  const scan = scanSvg(svg, { curveToleranceMm: RENDER_CURVE_TOLERANCE_MM })
  const renderReport = checkFigureRendering(svg, {
    ...(context.thresholds.minFontMm === undefined ? {} : { minFontMm: context.thresholds.minFontMm }),
    textClearanceMm: context.thresholds.minTextClearanceMm ?? 0,
    ...(context.thresholds.minLabelGapMm === undefined ? {} : { labelGapMm: context.thresholds.minLabelGapMm }),
    ...(context.thresholds.labelGapToleranceMm === undefined ? {} : { labelGapToleranceMm: context.thresholds.labelGapToleranceMm }),
  })
  const heights = scan.texts.map((text) => {
    const [origin, , , up] = quadCorners(textQuad(text))
    return Math.hypot(up[0] - origin[0], up[1] - origin[1])
  })
  const minGlyphHeightMm = heights.length === 0 ? undefined : Math.min(...heights)
  const sourceHasText = hasTextEvidence(context.preparedInner)
  let glyphState: FigureMeasurementState
  if (scan.texts.length > 0) glyphState = 'measured'
  else if (scan.unmeasured.length > 0 || sourceHasText) glyphState = 'not_assessed'
  else glyphState = 'not_applicable'
  const solidMinStrokeMm = measureMinStrokeWidthMm(svg)
  let lineState: FigureMeasurementState
  if (solidMinStrokeMm !== undefined) lineState = 'measured'
  else if (scan.unmeasured.length > 0 && !scan.shapes.some(shape => shape.stroked)) lineState = 'not_assessed'
  else lineState = 'not_applicable'
  let spacingState: FigureMeasurementState
  if (scan.texts.length > 0) spacingState = 'measured'
  else if (scan.unmeasured.length > 0 || sourceHasText) spacingState = 'not_assessed'
  else spacingState = 'not_applicable'
  const terminalCount = scan.shapes.filter(shape => shape.role === TERMINAL_ROLE).length
  const minLabelGapMm = renderReport.labelGaps.length === 0
    ? undefined
    : Math.min(...renderReport.labelGaps.map(gap => gap.gapMm))
  const findings: ReducedCopyFinding[] = []
  const assessmentIssues: ReducedCopyAssessmentIssue[] = []
  collectRenderFindings(renderReport.findings, findings, assessmentIssues, context)
  const stroke = strokeFinding(scan, context)
  if (stroke !== undefined) findings.push(stroke)
  findings.push(...glyphOverlapFindings(scan.texts, context))
  findings.push(...terminalFindings(scan, context))
  const missingGlyph = missingGlyphFinding(scan, context)
  if (missingGlyph !== undefined) findings.push(missingGlyph)
  const figureNumber = figureNumberChecks(context, svg, layout, expectedFigureNumber, caption, office)
  findings.push(...figureNumber.findings)
  assessmentIssues.push(...figureNumber.issues)
  if (glyphState === 'not_assessed') {
    assessmentIssues.push({
      code: 'not-assessed',
      check: 'glyph-measurement',
      message: '字形无法量测（文字已转轮廓、位图引用或未量测结构），不能冒充已量测',
      sample: context.kind,
      sampleDigest: context.sampleDigest,
      measurementVersion: REDUCED_COPY_SAMPLE_VERSION,
      paramsDigest: context.paramsDigest,
    })
  }
  if (lineState === 'not_assessed') {
    assessmentIssues.push({
      code: 'not-assessed',
      check: 'line-measurement',
      message: '线条无法量测（存在未量测结构），不能冒充已量测',
      sample: context.kind,
      sampleDigest: context.sampleDigest,
      measurementVersion: REDUCED_COPY_SAMPLE_VERSION,
      paramsDigest: context.paramsDigest,
    })
  }
  const measurement: ReducedCopyMeasurement = {
    unit: 'mm',
    glyphState,
    textCount: scan.texts.length,
    ...(minGlyphHeightMm === undefined ? {} : { minGlyphHeightMm }),
    lineState,
    ...(solidMinStrokeMm === undefined ? {} : { minStrokeWidthMm: solidMinStrokeMm }),
    strokeWidthsMm: renderReport.strokeWidthMm,
    spacingState,
    labelGaps: renderReport.labelGaps,
    ...(minLabelGapMm === undefined ? {} : { minLabelGapMm }),
    terminalCount,
    unmeasured: scan.unmeasured,
  }
  const outcomeStatus = (state: FigureMeasurementState): FigureCheckOutcome['status'] => {
    if (state === 'measured') return 'passed'
    if (state === 'not_applicable') return 'not_applicable'
    return 'not_assessed'
  }
  const outcomes: FigureCheckOutcome[] = [
    { check: 'reduced-copy-glyph', status: outcomeStatus(glyphState) },
    { check: 'reduced-copy-line', status: outcomeStatus(lineState) },
    { check: 'reduced-copy-spacing', status: outcomeStatus(spacingState) },
  ]
  if (assessmentIssues.length > 0) outcomes.push({ check: 'reduced-copy-issues', status: 'not_assessed' })
  const status = aggregateFigureStatus(outcomes, findings.map(finding => ({
    check: finding.check,
    severity: finding.severity,
    message: finding.message,
  })))
  return { measurement, findings, assessmentIssues, status }
}

/**
 * 由 B2 最终嵌入布局生成三张真实缩印样张并逐项量测。
 * @param input - 图形本体、布局、分辨率、阈值与期望图号。
 * @returns 样张集合；每张样张绑定摘要、量测参数与版本。
 * @throws SvgAnnotateError 图形本体非法或布局 `sourceRef` 与本体不一致时。
 * @throws RangeError 分辨率或布局尺寸不可用时。
 */
export function buildReducedCopySamples(input: ReducedCopySampleInput): ReducedCopySampleSet {
  const renderDpi = input.renderDpi ?? REDUCED_COPY_DEFAULT_DPI
  if (!Number.isFinite(renderDpi) || renderDpi <= 0) {
    throw /* plain-error: 渲染分辨率必须为正有限数，纯样张构建函数按文档契约抛 RangeError */ new RangeError(`renderDpi 必须为正的有限数：${String(renderDpi)}`)
  }
  const thresholds: ReducedCopyThresholds = input.thresholds ?? { basis: 'deployment', unit: 'mm' }
  const { geometry } = parseDrawingSvg(input.drawingSvg, '缩印样张：')
  const sourceRef = `sha256:${sha256Hex(input.drawingSvg)}`
  if (sourceRef !== input.layout.sourceRef) {
    throw new SvgAnnotateError(
      'invalid_svg',
      `落版记录的 sourceRef ${input.layout.sourceRef} 与图形本体 ${sourceRef} 不一致：换图后必须重新生成样张，旧确认不得沿用`,
    )
  }
  const { layout } = input
  for (const value of [layout.sourceWidthMm, layout.sourceHeightMm, layout.placedWidthMm, layout.placedHeightMm, layout.pageScale]) {
    if (!Number.isFinite(value) || value <= 0) {
      throw /* plain-error: 落版尺寸必须为正有限数，纯样张构建函数按文档契约抛 RangeError */ new RangeError(`落版尺寸不可用：${String(value)}`)
    }
  }
  const params = paramsDigest(renderDpi, thresholds)
  const preparedInner = layout.captionRole === 'in-image'
    ? geometry.inner
    : stripCaptionEvidence(geometry.inner)
  const abstractFit = fitFigureInArea({
    sourceWidthMm: layout.sourceWidthMm,
    sourceHeightMm: layout.sourceHeightMm,
    areaWidthMm: REDUCED_COPY_ABSTRACT_WIDTH_MM,
    areaHeightMm: REDUCED_COPY_ABSTRACT_HEIGHT_MM,
    rotateDeg: layout.rotationDeg,
    maxScale: Number.POSITIVE_INFINITY,
  })
  const plates: readonly {
    readonly kind: ReducedCopySampleKind
    readonly widthMm: number
    readonly heightMm: number
    readonly sourceScale: number
    readonly relativeScale: number
  }[] = [
    {
      kind: 'original-size',
      widthMm: layout.placedWidthMm,
      heightMm: layout.placedHeightMm,
      sourceScale: layout.pageScale,
      relativeScale: 1,
    },
    {
      kind: 'linear-two-thirds',
      widthMm: layout.placedWidthMm * REDUCED_COPY_LINEAR_SCALE,
      heightMm: layout.placedHeightMm * REDUCED_COPY_LINEAR_SCALE,
      sourceScale: layout.pageScale * REDUCED_COPY_LINEAR_SCALE,
      relativeScale: REDUCED_COPY_LINEAR_SCALE,
    },
    {
      kind: 'abstract-40x60',
      widthMm: REDUCED_COPY_ABSTRACT_WIDTH_MM,
      heightMm: REDUCED_COPY_ABSTRACT_HEIGHT_MM,
      sourceScale: abstractFit.pageScale,
      relativeScale: abstractFit.pageScale / layout.pageScale,
    },
  ]
  const samples = plates.map((plate): ReducedCopySample => {
    const svg = sampleSvg({
      inner: preparedInner,
      viewBoxX: geometry.viewBoxX,
      viewBoxY: geometry.viewBoxY,
      userUnitToMmX: geometry.userUnitToMmX,
      userUnitToMmY: geometry.userUnitToMmY,
      sourceWidthMm: geometry.widthMm,
      sourceHeightMm: geometry.heightMm,
      scale: plate.sourceScale,
      rotateDeg: layout.rotationDeg,
      widthMm: plate.widthMm,
      heightMm: plate.heightMm,
      kind: plate.kind,
    })
    const sampleDigest = `sha256:${sha256Hex(svg)}`
    const context: MeasureContext = {
      kind: plate.kind,
      sampleDigest,
      paramsDigest: params,
      measurementVersion: REDUCED_COPY_SAMPLE_VERSION,
      thresholds,
      svg,
      preparedInner,
    }
    const measured = measureSample(svg, context, layout, input.expectedFigureNumber, input.caption, input.office)
    return {
      kind: plate.kind,
      unit: 'mm',
      widthMm: plate.widthMm,
      heightMm: plate.heightMm,
      sourceScale: plate.sourceScale,
      relativeScale: plate.relativeScale,
      rotationDeg: layout.rotationDeg,
      render: resolutionFor(plate.widthMm, plate.heightMm, renderDpi),
      svg,
      sampleDigest,
      sourceRef,
      layoutDigest: layout.layoutDigest,
      measurementVersion: REDUCED_COPY_SAMPLE_VERSION,
      thresholds,
      paramsDigest: params,
      measurement: measured.measurement,
      findings: measured.findings,
      assessmentIssues: measured.assessmentIssues,
      status: measured.status,
    }
  })
  const [original, reduced, abstract] = samples as [ReducedCopySample, ReducedCopySample, ReducedCopySample]
  return {
    version: 1,
    unit: 'mm',
    sourceRef,
    layoutDigest: layout.layoutDigest,
    renderDpi,
    thresholds,
    paramsDigest: params,
    samples: [original, reduced, abstract],
  }
}
