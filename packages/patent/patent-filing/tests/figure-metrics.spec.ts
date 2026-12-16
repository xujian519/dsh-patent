import { describe, expect, it } from 'vitest'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { parseFigureMetrics } from '../src/filing/figure-metrics.ts'
import { PatentFilingError } from '../src/types.ts'

type Raw = Record<string, JsonValue>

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
