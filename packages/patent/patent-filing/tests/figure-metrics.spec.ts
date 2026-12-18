import { describe, expect, it } from 'vitest'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { figureLayoutIssues, parseFigureMetrics } from '../src/filing/figure-metrics.ts'
import { PatentFilingError } from '../src/types.ts'

type Raw = Record<string, JsonValue>

const DIGEST_A = `sha256:${'a'.repeat(64)}`
const DIGEST_B = `sha256:${'b'.repeat(64)}`

/** 引擎报告的落版记录（主图默认；测试按需覆盖字段）。 */
function placementLayout(overrides: Raw = {}): Raw {
  return {
    role: 'main-page',
    page_policy: 'document-one-per-page',
    rotation_deg: 0,
    caption_role: 'none',
    page_width_mm: 210,
    page_height_mm: 297,
    area_width_mm: 146.5086,
    area_height_mm: 246.23,
    source_width_mm: 100,
    source_height_mm: 150,
    placed_width_mm: 146.5086,
    placed_height_mm: 219.7629,
    scale: 1.465086,
    translate_x_mm: 0,
    translate_y_mm: 0,
    source_ref: DIGEST_A,
    layout_digest: DIGEST_B,
    ...overrides,
  }
}

/** 摘要视图的落版记录：与同图主图共用原图引用，布局摘要不同。 */
function abstractLayout(overrides: Raw = {}): Raw {
  return placementLayout({
    role: 'abstract-view',
    page_policy: 'abstract-box',
    page_width_mm: 40,
    page_height_mm: 60,
    area_width_mm: 40,
    area_height_mm: 60,
    placed_width_mm: 40,
    placed_height_mm: 60,
    scale: 0.4,
    translate_x_mm: 0,
    translate_y_mm: 0,
    layout_digest: `sha256:${'c'.repeat(64)}`,
    ...overrides,
  })
}

function source(overrides: Raw = {}): Raw {
  return {
    kind: 'raster',
    path: '/in/fig1.png',
    width_mm: 100,
    height_mm: 150,
    has_generation_metadata: false,
    ...overrides,
  }
}

function metric(overrides: Raw = {}): Raw {
  return {
    section: 'figures',
    figure_index: 0,
    figure_number: 1,
    width_basis: 'template-width',
    placed_width_mm: 145,
    placed_height_mm: 217.5,
    placed_scale: 1.45,
    scale_source: 'raster-dpi',
    source: source(),
    font_size_source: 'not-measured',
    char_height_source: 'not-measured',
    ...overrides,
  }
}

function parseOne(overrides: Raw = {}): ReturnType<typeof parseFigureMetrics>[number] {
  return parseFigureMetrics([metric(overrides)])[0]!
}

describe('parseFigureMetrics', () => {
  it('accepts a minimal metric and omits unmeasured fields', () => {
    expect(parseOne()).toEqual({
      section: 'figures',
      figureIndex: 0,
      figureNumber: 1,
      widthBasis: 'template-width',
      placedWidthMm: 145,
      placedHeightMm: 217.5,
      placedScale: 1.45,
      scaleSource: 'raster-dpi',
      source: {
        kind: 'raster',
        path: '/in/fig1.png',
        widthMm: 100,
        heightMm: 150,
        hasGenerationMetadata: false,
      },
      fontSizeSource: 'not-measured',
      charHeightSource: 'not-measured',
    })
  })

  it('defaults a missing generation-metadata flag to false', () => {
    const parsed = parseFigureMetrics([metric({
      source: { kind: 'svg', path: '/in/fig1.svg', width_mm: 10, height_mm: 10 },
    })] as JsonValue)
    expect(parsed[0]?.source.hasGenerationMetadata).toBe(false)
  })

  it('rejects a metric without a source object', () => {
    const { source: _omitted, ...entry } = metric()
    expect(() => parseFigureMetrics([entry])).toThrow(/不是 JSON 对象/)
  })

  it('parses the optional placement layout and keeps old reports without one', () => {
    expect(parseOne().layout).toBeUndefined()
    const parsed = parseOne({ layout: placementLayout({ caption_role: 'in-image' }) })
    expect(parsed.layout).toEqual({
      role: 'main-page',
      pagePolicy: 'document-one-per-page',
      rotationDeg: 0,
      captionRole: 'in-image',
      pageWidthMm: 210,
      pageHeightMm: 297,
      areaWidthMm: 146.5086,
      areaHeightMm: 246.23,
      sourceWidthMm: 100,
      sourceHeightMm: 150,
      placedWidthMm: 146.5086,
      placedHeightMm: 219.7629,
      scale: 1.465086,
      translateXMm: 0,
      translateYMm: 0,
      sourceRef: DIGEST_A,
      layoutDigest: DIGEST_B,
    })
    expect(parseOne({ layout: null }).layout).toBeUndefined()
  })

  it('rejects malformed placement layouts', () => {
    expect(() => parseOne({ layout: 'x' })).toThrow(/不是 JSON 对象/)
    expect(() => parseOne({ layout: placementLayout({ role: 'sheet' }) })).toThrow(/role 非法/)
    expect(() => parseOne({ layout: placementLayout({ page_policy: 'other' }) })).toThrow(/page_policy 非法/)
    expect(() => parseOne({ layout: abstractLayout({ page_policy: 'document-one-per-page' }) }))
      .toThrow(/与 role=abstract-view 不匹配/)
    expect(() => parseOne({ layout: placementLayout({ rotation_deg: 45 }) })).toThrow(/rotation_deg 非法/)
    expect(() => parseOne({ layout: placementLayout({ caption_role: 'other' }) })).toThrow(/caption_role 非法/)
    expect(() => parseOne({ layout: placementLayout({ source_ref: 'sha256:short' }) })).toThrow(/source_ref 必须是/)
    expect(() => parseOne({ layout: placementLayout({ layout_digest: 'abc' }) })).toThrow(/layout_digest 必须是/)
    expect(() => parseOne({ layout: placementLayout({ page_width_mm: 'x' }) })).toThrow(/缺少数字字段 page_width_mm/)
  })

  it('accepts a comparable main/abstract pair and flags crop or mismatched refs', () => {
    const main = parseOne({
      section: 'figures',
      width_basis: 'template-width',
      layout: placementLayout(),
    })
    const abstract = parseOne({
      section: 'abstract_figure',
      width_basis: 'section-box',
      box_mm: [40, 60],
      layout: abstractLayout(),
    })
    expect(figureLayoutIssues([main, abstract])).toEqual([])
    expect(figureLayoutIssues([{ ...main }])).toEqual([])
    expect(figureLayoutIssues([parseOne()])).toEqual([])

    const cropped = parseOne({
      section: 'figures',
      layout: placementLayout({ placed_height_mm: 300, area_height_mm: 246.23 }),
    })
    expect(figureLayoutIssues([cropped]).join('\n')).toContain('超出可用区')
    expect(figureLayoutIssues([cropped]).join('\n')).toContain('会裁边')

    const otherRef = parseOne({
      section: 'abstract_figure',
      layout: abstractLayout({ source_ref: DIGEST_B }),
    })
    expect(figureLayoutIssues([main, otherRef]).join('\n')).toContain('原图引用不一致')

    const sameDigest = parseOne({
      section: 'abstract_figure',
      layout: abstractLayout({ layout_digest: DIGEST_B }),
    })
    expect(figureLayoutIssues([main, sameDigest]).join('\n')).toContain('布局摘要相同')

    const zeroScale = parseOne({
      section: 'figures',
      layout: placementLayout({ scale: 0 }),
    })
    expect(figureLayoutIssues([zeroScale]).join('\n')).toContain('缩放比非法')
  })

  it('parses optional source fields, box, font metrics and shadow', () => {
    const parsed = parseOne({
      width_basis: 'section-box',
      box_mm: [40, 60],
      scale_source: 'svg-viewport',
      source: source({
        kind: 'svg',
        pixel_width: 1260,
        pixel_height: 1782,
        dpi_x: 72,
        dpi_y: 72,
        text_count: 5,
        outlined_text: false,
        has_generation_metadata: true,
      }),
      paper_font_size_mm: 1.23,
      font_size_source: 'svg-text',
      paper_char_height_mm: 0.86,
      char_height_source: 'path-outline',
      shadow: { metric: 'paper_font_size_mm', threshold_mm: 1, status: 'ok' },
    })
    expect(parsed).toMatchObject({
      widthBasis: 'section-box',
      boxMm: [40, 60],
      scaleSource: 'svg-viewport',
      source: {
        kind: 'svg',
        pixelWidth: 1260,
        pixelHeight: 1782,
        dpiX: 72,
        dpiY: 72,
        textCount: 5,
        outlinedText: false,
        hasGenerationMetadata: true,
      },
      paperFontSizeMm: 1.23,
      fontSizeSource: 'svg-text',
      paperCharHeightMm: 0.86,
      charHeightSource: 'path-outline',
      shadow: { metric: 'paper_font_size_mm', thresholdMm: 1, status: 'ok' },
    })
  })

  it('treats null metric values as not measured', () => {
    const parsed = parseOne({
      box_mm: null,
      paper_font_size_mm: null,
      paper_char_height_mm: null,
      shadow: null,
      font_size_source: 'figure-input-json',
      char_height_source: 'text-outline',
    })
    expect(parsed.boxMm).toBeUndefined()
    expect(parsed.paperFontSizeMm).toBeUndefined()
    expect(parsed.paperCharHeightMm).toBeUndefined()
    expect(parsed.shadow).toBeUndefined()
    expect(parsed.fontSizeSource).toBe('figure-input-json')
    expect(parsed.charHeightSource).toBe('text-outline')
  })

  it('rejects malformed top-level fields', () => {
    expect(() => parseFigureMetrics('x')).toThrow(/figure_metrics 不是数组/)
    expect(() => parseFigureMetrics(['x'])).toThrow(/figure_metrics\[0\] 不是 JSON 对象/)
    expect(() => parseOne({ width_basis: 'other' })).toThrow(/width_basis 非法/)
    expect(() => parseOne({ scale_source: 'other' })).toThrow(/scale_source 非法/)
    expect(() => parseOne({ font_size_source: 'other' })).toThrow(/font_size_source 非法/)
    expect(() => parseOne({ char_height_source: 'other' })).toThrow(/char_height_source 非法/)
    expect(() => parseOne({ box_mm: [40] })).toThrow(/box_mm 必须是两个数字/)
    expect(() => parseOne({ box_mm: [40, '60'] })).toThrow(/box_mm 必须是两个数字/)
    expect(() => parseOne({ paper_font_size_mm: 'x' })).toThrow(/不是有限数字/)
    expect(() => parseOne({ paper_font_size_mm: Number.NaN })).toThrow(/不是有限数字/)
    expect(() => parseOne({ paper_char_height_mm: 'x' })).toThrow(/不是有限数字/)
  })

  it('rejects malformed source and shadow records', () => {
    expect(() => parseOne({ source: 'x' })).toThrow(/不是 JSON 对象/)
    expect(() => parseOne({ source: source({ kind: 'pdf' }) })).toThrow(/kind 非法/)
    expect(() => parseOne({ source: source({ path: 1 }) })).toThrow(/缺少字符串字段 path/)
    expect(() => parseOne({ source: source({ width_mm: 'x' }) })).toThrow(/缺少数字字段 width_mm/)
    expect(() => parseOne({ source: source({ pixel_width: 'x' }) })).toThrow(/不是有限数字/)
    expect(() => parseOne({ source: source({ has_generation_metadata: 'x' }) })).toThrow(/不是布尔值/)
    expect(() => parseOne({ source: source({ outlined_text: 'x' }) })).toThrow(/outlined_text 不是布尔值/)
    expect(() => parseOne({ shadow: 'x' })).toThrow(/不是 JSON 对象/)
    expect(() => parseOne({ shadow: { metric: 'other', threshold_mm: 1, status: 'ok' } })).toThrow(/metric 非法/)
    expect(() => parseOne({ shadow: { metric: 'paper_font_size_mm', threshold_mm: 1, status: 'bad' } })).toThrow(/status 非法/)
    expect(() => parseOne({ shadow: { metric: 'paper_font_size_mm', threshold_mm: 'x', status: 'ok' } }))
      .toThrow(/缺少数字字段 threshold_mm/)
  })

  it('throws PatentFilingError from the parser seam', () => {
    expect(() => parseOne({ width_basis: 'other' })).toThrow(PatentFilingError)
  })
})
