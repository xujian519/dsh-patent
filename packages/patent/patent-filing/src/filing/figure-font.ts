/**
 * 附图字号评估：摘要附图纸面字号门禁与三张缩印样张的字号投影。
 *
 * 阈值一律属于部署内控口径（`thresholdBasis: "deployment"`），不是法定值；
 * 无文字线稿没有可检的字形，量测状态为 `not-applicable`，转轮廓文字、位图与
 * 缺失度量保持 `not-measured`，两者不混用。
 * @module @deepseek-ai/dsh-patent-filing/filing/figure-font
 */

import type { FigurePlacementMetric } from '../types.ts'

/** 阈值依据：部署内控口径，不是标准或法定值。 */
export type FigureFontThresholdBasis = 'deployment'

/** 缩印样张的字号投影类别：原尺寸、线性 2/3 与 40×60 毫米摘要。 */
export const FIGURE_FONT_SAMPLE_KINDS = ['original-size', 'linear-two-thirds', 'abstract-40x60'] as const

/** 缩印样张字号投影类别。 */
export type FigureFontSampleKind = (typeof FIGURE_FONT_SAMPLE_KINDS)[number]

/** 摘要附图字号评估结果；只有不通过的状态携带可读原因。 */
export type AbstractFigureFontEvaluation =
  | {
    /** 无附图、无文字线稿不适用，或摘要附图纸面字号达到下限。 */
    readonly status: 'not-applicable' | 'ok'
    /** 本次成文采用的部署阈值（毫米）。 */
    readonly thresholdMm: number
    /** 阈值依据：部署内控口径。 */
    readonly thresholdBasis: FigureFontThresholdBasis
  }
  | {
    /** 摘要附图纸面字号低于下限或无法量测。 */
    readonly status: 'below-minimum' | 'not-measured'
    /** 本次成文采用的部署阈值（毫米）。 */
    readonly thresholdMm: number
    /** 阈值依据：部署内控口径。 */
    readonly thresholdBasis: FigureFontThresholdBasis
    /** 面向调用方的原因，含实际值、阈值与度量来源。 */
    readonly message: string
  }

/** 一张缩印样张的字号投影结果：绑定来源、布局与阈值口径。 */
export type FigureFontSampleEvaluation = {
  /** 样张类别。 */
  readonly kind: FigureFontSampleKind
  /** 长度单位。 */
  readonly unit: 'mm'
  /** 字号投影版本。 */
  readonly sampleVersion: 1
  /** 相对最终嵌入尺寸的缩放比。 */
  readonly scale: number
  /** 相对阈值的状态。 */
  readonly status: 'ok' | 'below-minimum' | 'not-measured' | 'not-applicable'
  /** 该样张上的纸面字号（毫米）；未量测或不适用时缺省。 */
  readonly fontSizeMm?: number
  /** 本次采用的部署阈值（毫米）。 */
  readonly thresholdMm: number
  /** 阈值依据：部署内控口径。 */
  readonly thresholdBasis: FigureFontThresholdBasis
  /** 布局记录的原图引用；布局缺省时省略。 */
  readonly sourceRef?: string
  /** 布局摘要；布局缺省时省略。 */
  readonly layoutDigest?: string
}

/** 毫米数值的稳定文本。 */
function formatMm(value: number): string {
  return String(value)
}

/** 描述摘要附图源件类别与可量测线索。 */
function describeFigureSource(metric: FigurePlacementMetric): string {
  const kind = metric.source.kind === 'svg' ? 'SVG' : '位图'
  const details: string[] = []
  if (metric.source.kind === 'svg') {
    if (metric.source.textCount !== undefined) details.push(`textCount=${String(metric.source.textCount)}`)
    details.push(`hasGenerationMetadata=${String(metric.source.hasGenerationMetadata)}`)
  }
  const suffix = details.length === 0 ? '' : `（${details.join('，')}）`
  return `${kind} ${metric.source.path}${suffix}`
}

/** 组装未量测原因，写明来源、当前阈值与可执行修改建议。 */
function unmeasuredFontMessage(metric: FigurePlacementMetric | undefined, thresholdMm: number): string {
  if (metric === undefined) {
    return `成文报告缺少摘要附图落版度量（figure_metrics.abstract_figure），无法确认纸面字号达到下限 ${formatMm(thresholdMm)} mm（度量来源 not-measured）；请确认成文引擎输出 figure_metrics 后重试`
  }
  const font = metric.paperFontSizeMm === undefined
    ? `fontSizeSource=${metric.fontSizeSource}`
    : `paperFontSizeMm=${formatMm(metric.paperFontSizeMm)}，fontSizeSource=${metric.fontSizeSource}`
  return `摘要附图纸面字号未量测（图${String(metric.figureNumber)}，${font}，源 ${describeFigureSource(metric)}），下限 ${formatMm(thresholdMm)} mm；请改用带可量测 <text> 字号的 SVG 或补充生成侧 figure-input.json 元数据，或经复核调整 figureAbstractMinFontSizeMm`
}

/**
 * 判断是否为无文字线稿：SVG 中确无 `<text>`、未检出转轮廓文字线索、无生成侧元数据
 * 且没有纸面字号。旧引擎报告缺 `outlinedText` 时保持未知，不判不适用。
 * @param metric - 摘要附图落版度量。
 * @returns 无文字线稿时为 true。
 */
function isTextlessLineArt(metric: FigurePlacementMetric): boolean {
  return metric.source.kind === 'svg'
    && metric.source.textCount === 0
    && metric.source.outlinedText === false
    && !metric.source.hasGenerationMetadata
    && metric.fontSizeSource === 'not-measured'
    && metric.paperFontSizeMm === undefined
}

/**
 * 按部署阈值评估摘要附图纸面字号。
 *
 * 只对 `section=abstract_figure` 的度量取实际字号，不信任 `shadow.status`：有附图
 * 但缺少度量、来源为 `not-measured` 或字号低于阈值都返回未通过；等于阈值视为达标；
 * 无文字线稿没有可检字形，返回 `not-applicable`。阈值是部署内控口径，不是法定值。
 * @param metrics - 已解析的逐图落版度量；旧引擎报告未提供时为 undefined。
 * @param hasFigures - 本次成文是否包含附图；无附图不评估。
 * @param thresholdMm - 纸面字号部署内控下限（毫米）。
 * @returns 评估状态；未通过时附带写明实际值、阈值与度量来源的原因。
 */
export function evaluateAbstractFigureFont(
  metrics: readonly FigurePlacementMetric[] | undefined,
  hasFigures: boolean,
  thresholdMm: number,
): AbstractFigureFontEvaluation {
  if (!hasFigures) return { status: 'not-applicable', thresholdMm, thresholdBasis: 'deployment' }
  const metric = metrics?.find(entry => entry.section === 'abstract_figure')
  if (metric === undefined) {
    return {
      status: 'not-measured',
      thresholdMm,
      thresholdBasis: 'deployment',
      message: unmeasuredFontMessage(undefined, thresholdMm),
    }
  }
  if (metric.fontSizeSource === 'not-measured' || metric.paperFontSizeMm === undefined) {
    if (isTextlessLineArt(metric)) {
      return { status: 'not-applicable', thresholdMm, thresholdBasis: 'deployment' }
    }
    return {
      status: 'not-measured',
      thresholdMm,
      thresholdBasis: 'deployment',
      message: unmeasuredFontMessage(metric, thresholdMm),
    }
  }
  if (metric.paperFontSizeMm < thresholdMm) {
    return {
      status: 'below-minimum',
      thresholdMm,
      thresholdBasis: 'deployment',
      message: `摘要附图纸面字号 ${formatMm(metric.paperFontSizeMm)} mm 低于下限 ${formatMm(thresholdMm)} mm（图${String(metric.figureNumber)}，度量来源 ${metric.fontSizeSource}，源 ${describeFigureSource(metric)}）；请增大摘要附图中文字号，或经复核调整 figureAbstractMinFontSizeMm`,
    }
  }
  return { status: 'ok', thresholdMm, thresholdBasis: 'deployment' }
}

/**
 * 摘要样张相对最终嵌入尺寸的缩放比：主图按 40×60 毫米版心适配，摘要附图本身已
 * 在该版心内保持 1。
 * @param metric - 落版度量。
 * @returns 摘要样张的相对缩放比。
 */
function abstractSampleScale(metric: FigurePlacementMetric): number {
  if (metric.section === 'abstract_figure' || metric.layout?.role === 'abstract-view') return 1
  const width = metric.layout?.placedWidthMm ?? metric.placedWidthMm
  const height = metric.layout?.placedHeightMm ?? metric.placedHeightMm
  return Math.min(40 / width, 60 / height)
}

/**
 * 从一张落版度量投影出原尺寸、线性 2/3 与 40×60 毫米摘要样张的字号结论。
 *
 * 每项结论绑定样张类别、缩放比、布局原图引用与布局摘要、阈值及部署内控口径；
 * 无文字线稿返回 `not-applicable`，转轮廓文字或位图返回 `not-measured`。
 * @param metric - 单幅附图的落版度量。
 * @param thresholdMm - 纸面字号部署内控下限（毫米）。
 * @returns 三张样张的字号投影，按原尺寸、线性 2/3、摘要顺序。
 */
export function evaluateFigureFontSamples(
  metric: FigurePlacementMetric,
  thresholdMm: number,
): readonly FigureFontSampleEvaluation[] {
  const bindings = metric.layout === undefined
    ? {}
    : { sourceRef: metric.layout.sourceRef, layoutDigest: metric.layout.layoutDigest }
  const baseFont = metric.fontSizeSource === 'not-measured' ? undefined : metric.paperFontSizeMm
  return FIGURE_FONT_SAMPLE_KINDS.map((kind): FigureFontSampleEvaluation => {
    let scale: number
    if (kind === 'original-size') scale = 1
    else if (kind === 'linear-two-thirds') scale = 2 / 3
    else scale = abstractSampleScale(metric)
    const base = {
      kind,
      unit: 'mm' as const,
      sampleVersion: 1 as const,
      scale,
      thresholdMm,
      thresholdBasis: 'deployment' as const,
      ...bindings,
    }
    if (baseFont === undefined) {
      return {
        ...base,
        status: isTextlessLineArt(metric) ? 'not-applicable' : 'not-measured',
      }
    }
    const fontSizeMm = baseFont * scale
    return {
      ...base,
      status: fontSizeMm < thresholdMm ? 'below-minimum' : 'ok',
      fontSizeMm,
    }
  })
}
