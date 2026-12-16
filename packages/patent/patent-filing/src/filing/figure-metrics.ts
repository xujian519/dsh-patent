/**
 * `build.py` 落版度量的 DSL 解析：把引擎报告的 `figure_metrics` 转成包内类型。
 *
 * 报告来自 JSON 跨进程序列化，所有字段都按不可信 JSON 校验；旧引擎报告缺该字段时
 * 调用方保留 undefined，不伪造空度量。
 * @module @deepseek-ai/dsh-patent-filing/filing/figure-metrics
 */

import { isJsonRecord } from '@deepseek-ai/dsh-patent-core'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { PatentFilingError } from '../types.ts'
import type {
  FigureCharHeightSource,
  FigureFontSizeSource,
  FigureMetricShadow,
  FigurePlacementMetric,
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

/** 解析摘要附图 shadow 判定。 */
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

/** 解析 build.py 报告的落版度量。 */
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
    }
  })
}
