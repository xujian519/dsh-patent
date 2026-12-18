/**
 * `build.py` 落版度量的 DSL 解析：把引擎报告的 `figure_metrics` 转成包内类型，
 * 并核对带 `layout` 记录的主图/摘要尺寸、原图引用与布局摘要。
 *
 * 报告来自 JSON 跨进程序列化，所有字段都按不可信 JSON 校验；旧引擎报告缺 `layout`
 * 字段时调用方保留 undefined，不伪造空度量。
 * @module @deepseek-ai/dsh-patent-filing/filing/figure-metrics
 */

import { isJsonRecord } from '@deepseek-ai/dsh-patent-core'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { PatentFilingError } from '../types.ts'
import type {
  FigureCaptionRole,
  FigureCharHeightSource,
  FigureFontSizeSource,
  FigureMetricShadow,
  FigurePlacementLayout,
  FigurePlacementMetric,
  FigurePlacementPolicy,
  FigurePlacementRole,
  FigureSourceSummary,
} from '../types.ts'

/** 读取 JSON 对象。 */
function asObject(value: JsonValue, where: string): Record<string, JsonValue> {
  if (!isJsonRecord(value)) throw new PatentFilingError(`${where} 不是 JSON 对象`)
  return value
}

/** 读取字符串字段。 */
function asString(source: Record<string, JsonValue>, key: string, where: string): string {
  const value = source[key]
  if (typeof value !== 'string') throw new PatentFilingError(`${where} 缺少字符串字段 ${key}`)
  return value
}

/** 读取数字字段。 */
function asNumber(source: Record<string, JsonValue>, key: string, where: string): number {
  const value = source[key]
  if (typeof value !== 'number') throw new PatentFilingError(`${where} 缺少数字字段 ${key}`)
  return value
}

/** 读取可选数字；null/缺省视为未量测。 */
function optionalNum(source: Record<string, JsonValue>, key: string, where: string): number | undefined {
  const value = source[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new PatentFilingError(`${where}.${key} 不是有限数字`)
  }
  return value
}

/** 读取可选布尔；缺省时返回 false。 */
function optionalBool(source: Record<string, JsonValue>, key: string): boolean {
  const value = source[key]
  if (value === undefined) return false
  if (typeof value !== 'boolean') throw new PatentFilingError(`${key} 不是布尔值`)
  return value
}

/** 解析一幅附图的源件摘要。 */
function parseFigureSource(value: JsonValue, where: string): FigureSourceSummary {
  const source = asObject(value, where)
  const kind = asString(source, 'kind', where)
  if (kind !== 'svg' && kind !== 'raster') throw new PatentFilingError(`${where}.kind 非法：${kind}`)
  const pixelWidth = optionalNum(source, 'pixel_width', where)
  const pixelHeight = optionalNum(source, 'pixel_height', where)
  const dpiX = optionalNum(source, 'dpi_x', where)
  const dpiY = optionalNum(source, 'dpi_y', where)
  const textCount = optionalNum(source, 'text_count', where)
  return {
    kind,
    path: asString(source, 'path', where),
    widthMm: asNumber(source, 'width_mm', where),
    heightMm: asNumber(source, 'height_mm', where),
    ...(pixelWidth === undefined ? {} : { pixelWidth }),
    ...(pixelHeight === undefined ? {} : { pixelHeight }),
    ...(dpiX === undefined ? {} : { dpiX }),
    ...(dpiY === undefined ? {} : { dpiY }),
    ...(textCount === undefined ? {} : { textCount }),
    hasGenerationMetadata: optionalBool(source, 'has_generation_metadata'),
  }
}

/** 解析摘要附图 shadow 判定（引擎报告字段，成文门禁按实际字号重新评估）。 */
function parseFigureMetricShadow(value: JsonValue, where: string): FigureMetricShadow {
  const source = asObject(value, where)
  const metric = asString(source, 'metric', where)
  if (metric !== 'paper_font_size_mm') throw new PatentFilingError(`${where}.metric 非法：${metric}`)
  const status = asString(source, 'status', where)
  if (status !== 'below-minimum' && status !== 'ok' && status !== 'not-measured') {
    throw new PatentFilingError(`${where}.status 非法：${status}`)
  }
  return {
    metric,
    thresholdMm: asNumber(source, 'threshold_mm', where),
    status,
  }
}

/** 读取成文路径的落版记录；旧引擎没有该字段时调用方保留 undefined。 */
function parseFigurePlacementLayout(value: JsonValue, where: string): FigurePlacementLayout {
  const source = asObject(value, where)
  const roleRaw = asString(source, 'role', where)
  if (roleRaw !== 'main-page' && roleRaw !== 'abstract-view') {
    throw new PatentFilingError(`${where}.role 非法：${roleRaw}`)
  }
  const role: FigurePlacementRole = roleRaw
  const policyRaw = asString(source, 'page_policy', where)
  if (policyRaw !== 'single-page' && policyRaw !== 'packed-sheet'
    && policyRaw !== 'document-one-per-page' && policyRaw !== 'abstract-box') {
    throw new PatentFilingError(`${where}.page_policy 非法：${policyRaw}`)
  }
  const pagePolicy: FigurePlacementPolicy = policyRaw
  const expectedPolicy = role === 'main-page' ? 'document-one-per-page' : 'abstract-box'
  if (pagePolicy !== expectedPolicy) {
    throw new PatentFilingError(`${where}.page_policy=${pagePolicy} 与 role=${role} 不匹配（应为 ${expectedPolicy}）`)
  }
  const rotationDeg = asNumber(source, 'rotation_deg', where)
  if (![0, 90, 180, 270].includes(rotationDeg)) {
    throw new PatentFilingError(`${where}.rotation_deg 非法：${String(rotationDeg)}`)
  }
  const captionRaw = asString(source, 'caption_role', where)
  if (captionRaw !== 'none' && captionRaw !== 'page' && captionRaw !== 'in-image') {
    throw new PatentFilingError(`${where}.caption_role 非法：${captionRaw}`)
  }
  const captionRole: FigureCaptionRole = captionRaw
  const sourceRef = asString(source, 'source_ref', where)
  const layoutDigest = asString(source, 'layout_digest', where)
  for (const [label, digest] of [['source_ref', sourceRef], ['layout_digest', layoutDigest]] as const) {
    if (!/^sha256:[0-9a-f]{64}$/u.test(digest)) {
      throw new PatentFilingError(`${where}.${label} 必须是 sha256:<64 位小写十六进制>：${digest}`)
    }
  }
  return {
    role,
    pagePolicy,
    rotationDeg,
    captionRole,
    pageWidthMm: asNumber(source, 'page_width_mm', where),
    pageHeightMm: asNumber(source, 'page_height_mm', where),
    areaWidthMm: asNumber(source, 'area_width_mm', where),
    areaHeightMm: asNumber(source, 'area_height_mm', where),
    sourceWidthMm: asNumber(source, 'source_width_mm', where),
    sourceHeightMm: asNumber(source, 'source_height_mm', where),
    placedWidthMm: asNumber(source, 'placed_width_mm', where),
    placedHeightMm: asNumber(source, 'placed_height_mm', where),
    scale: asNumber(source, 'scale', where),
    translateXMm: asNumber(source, 'translate_x_mm', where),
    translateYMm: asNumber(source, 'translate_y_mm', where),
    sourceRef,
    layoutDigest,
  }
}

/**
 * 逐项核对带落版记录的成文度量：无裁边、主图与摘要引用同一原图且各自持有不同布局摘要。
 * 旧引擎报告缺 `layout` 时跳过该项，不伪造结论。
 * @param metrics - 已解析的逐图落版度量。
 * @returns 问题描述列表；空数组表示全部可核对项一致。
 */
export function figureLayoutIssues(metrics: readonly FigurePlacementMetric[]): string[] {
  const issues: string[] = []
  const byFigure = new Map<number, FigurePlacementMetric[]>()
  for (const metric of metrics) {
    const layout = metric.layout
    if (layout === undefined) continue
    const where = `图${String(metric.figureNumber)}（${metric.section}）`
    if (!Number.isFinite(layout.scale) || layout.scale <= 0) {
      issues.push(`${where}缩放比非法：${String(layout.scale)}`)
    }
    if (layout.placedWidthMm > layout.areaWidthMm + 1e-4 || layout.placedHeightMm > layout.areaHeightMm + 1e-4) {
      issues.push(
        `${where}落版尺寸 ${formatMm(layout.placedWidthMm)}×${formatMm(layout.placedHeightMm)} mm 超出可用区 `
        + `${formatMm(layout.areaWidthMm)}×${formatMm(layout.areaHeightMm)} mm，会裁边`,
      )
    }
    const group = byFigure.get(metric.figureNumber) ?? []
    group.push(metric)
    byFigure.set(metric.figureNumber, group)
  }
  for (const [figureNumber, group] of byFigure) {
    const main = group.find(metric => metric.layout?.role === 'main-page')?.layout
    const abstract = group.find(metric => metric.layout?.role === 'abstract-view')?.layout
    if (main === undefined || abstract === undefined) continue
    if (main.sourceRef !== abstract.sourceRef) {
      issues.push(
        `图${String(figureNumber)}主图与摘要的原图引用不一致：主图 ${main.sourceRef}，摘要 ${abstract.sourceRef}；不得用不同原图冒充同一图`,
      )
    }
    if (main.layoutDigest === abstract.layoutDigest) {
      issues.push(`图${String(figureNumber)}主图与摘要的布局摘要相同：两种落版必须各自记录独立布局摘要`)
    }
  }
  return issues
}

/** 摘要附图字号评估结果；只有不通过的状态携带可读原因。 */
export type AbstractFigureFontEvaluation =
  | {
    /** 无附图，或摘要附图纸面字号达到下限。 */
    readonly status: 'not-applicable' | 'ok'
    /** 本次成文采用的部署阈值（毫米）。 */
    readonly thresholdMm: number
  }
  | {
    /** 摘要附图纸面字号低于下限或无法量测。 */
    readonly status: 'below-minimum' | 'not-measured'
    /** 本次成文采用的部署阈值（毫米）。 */
    readonly thresholdMm: number
    /** 面向调用方的原因，含实际值、阈值与度量来源。 */
    readonly message: string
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
 * 按部署阈值评估摘要附图纸面字号。
 *
 * 只对 `section=abstract_figure` 的度量取实际字号，不信任 `shadow.status`：有附图
 * 但缺少度量、来源为 `not-measured` 或字号低于阈值都返回未通过；等于阈值视为达标。
 * @param metrics - 已解析的逐图落版度量；旧引擎报告未提供时为 undefined。
 * @param hasFigures - 本次成文是否包含附图；无附图不评估。
 * @param thresholdMm - 纸面字号下限（毫米）。
 * @returns 评估状态；未通过时附带写明实际值、阈值与度量来源的原因。
 */
export function evaluateAbstractFigureFont(
  metrics: readonly FigurePlacementMetric[] | undefined,
  hasFigures: boolean,
  thresholdMm: number,
): AbstractFigureFontEvaluation {
  if (!hasFigures) return { status: 'not-applicable', thresholdMm }
  const metric = metrics?.find(entry => entry.section === 'abstract_figure')
  if (metric === undefined) {
    return { status: 'not-measured', thresholdMm, message: unmeasuredFontMessage(undefined, thresholdMm) }
  }
  if (metric.fontSizeSource === 'not-measured' || metric.paperFontSizeMm === undefined) {
    return { status: 'not-measured', thresholdMm, message: unmeasuredFontMessage(metric, thresholdMm) }
  }
  if (metric.paperFontSizeMm < thresholdMm) {
    return {
      status: 'below-minimum',
      thresholdMm,
      message: `摘要附图纸面字号 ${formatMm(metric.paperFontSizeMm)} mm 低于下限 ${formatMm(thresholdMm)} mm（图${String(metric.figureNumber)}，度量来源 ${metric.fontSizeSource}，源 ${describeFigureSource(metric)}）；请增大摘要附图中文字号，或经复核调整 figureAbstractMinFontSizeMm`,
    }
  }
  return { status: 'ok', thresholdMm }
}

/**
 * 解析 build.py 报告的落版度量。
 * @param value - 引擎报告中的 `figure_metrics` JSON 值。
 * @returns 已校验的逐图落版度量。
 */
export function parseFigureMetrics(value: JsonValue): FigurePlacementMetric[] {
  if (!Array.isArray(value)) throw new PatentFilingError('figure_metrics 不是数组')
  return value.map((entry, index) => {
    const where = `figure_metrics[${String(index)}]`
    const source = asObject(entry, where)
    const widthBasis = asString(source, 'width_basis', where)
    if (widthBasis !== 'section-box' && widthBasis !== 'template-width') {
      throw new PatentFilingError(`${where}.width_basis 非法：${widthBasis}`)
    }
    const scaleSource = asString(source, 'scale_source', where)
    if (scaleSource !== 'svg-viewport' && scaleSource !== 'raster-dpi') {
      throw new PatentFilingError(`${where}.scale_source 非法：${scaleSource}`)
    }
    const fontSizeRaw = asString(source, 'font_size_source', where)
    if (fontSizeRaw !== 'figure-input-json' && fontSizeRaw !== 'svg-text' && fontSizeRaw !== 'not-measured') {
      throw new PatentFilingError(`${where}.font_size_source 非法：${fontSizeRaw}`)
    }
    const fontSizeSource: FigureFontSizeSource = fontSizeRaw
    const charHeightRaw = asString(source, 'char_height_source', where)
    if (charHeightRaw !== 'not-measured' && charHeightRaw !== 'text-outline' && charHeightRaw !== 'path-outline') {
      throw new PatentFilingError(`${where}.char_height_source 非法：${charHeightRaw}`)
    }
    const charHeightSource: FigureCharHeightSource = charHeightRaw
    const boxRaw = source['box_mm']
    let boxMm: number[] | undefined
    if (boxRaw !== undefined && boxRaw !== null) {
      if (!Array.isArray(boxRaw) || boxRaw.length !== 2 || boxRaw.some(item => typeof item !== 'number')) {
        throw new PatentFilingError(`${where}.box_mm 必须是两个数字`)
      }
      boxMm = [boxRaw[0] as number, boxRaw[1] as number]
    }
    const paperFontSizeMm = optionalNum(source, 'paper_font_size_mm', where)
    const paperCharHeightMm = optionalNum(source, 'paper_char_height_mm', where)
    const shadowRaw = source['shadow']
    const layoutRaw = source['layout']
    return {
      section: asString(source, 'section', where),
      figureIndex: asNumber(source, 'figure_index', where),
      figureNumber: asNumber(source, 'figure_number', where),
      widthBasis,
      ...(boxMm === undefined ? {} : { boxMm }),
      placedWidthMm: asNumber(source, 'placed_width_mm', where),
      placedHeightMm: asNumber(source, 'placed_height_mm', where),
      placedScale: asNumber(source, 'placed_scale', where),
      scaleSource,
      source: parseFigureSource(source['source'] ?? null, `${where}.source`),
      ...(paperFontSizeMm === undefined ? {} : { paperFontSizeMm }),
      fontSizeSource,
      ...(paperCharHeightMm === undefined ? {} : { paperCharHeightMm }),
      charHeightSource,
      ...(shadowRaw === undefined || shadowRaw === null
        ? {}
        : { shadow: parseFigureMetricShadow(shadowRaw, `${where}.shadow`) }),
      ...(layoutRaw === undefined || layoutRaw === null
        ? {}
        : { layout: parseFigurePlacementLayout(layoutRaw, `${where}.layout`) }),
    }
  })
}
