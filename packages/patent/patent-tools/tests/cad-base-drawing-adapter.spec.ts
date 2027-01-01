import { describe, expect, it } from 'vitest'
import {
  DEFAULT_CAD_BASE_DRAWING_PLOT_CONFIG,
  buildCadBaseDrawingPlotRequest,
  inspectCadBaseDrawingPlotPdf,
  inspectCadBaseDrawingPlotSvg,
  paddedPlotWindow,
  resolveCadBaseDrawingPlotConfig,
} from '../src/figure/cad-base-drawing-adapter.ts'

const S1_BOUNDS = [9.0, 33.0, 255.64, 128.2] as const

describe('CAD base drawing adapter plot defaults', () => {
  it('keeps the defaults verified against OpenCADStudio 2026.53', () => {
    expect(DEFAULT_CAD_BASE_DRAWING_PLOT_CONFIG).toEqual({
      layout: 'Model',
      paper: 'ISO_A4_(210.00_x_297.00_MM)',
      fit: true,
      center: true,
      plotStyle: 'monochrome.ctb',
      textAsOutlines: true,
      windowPaddingRatio: 0.05,
    })
  })

  it('resolves overrides over defaults and rejects invalid values', () => {
    expect(resolveCadBaseDrawingPlotConfig()).toEqual(DEFAULT_CAD_BASE_DRAWING_PLOT_CONFIG)
    expect(resolveCadBaseDrawingPlotConfig({ layout: 'Layout1', windowPaddingRatio: 0.1 })).toEqual({
      ...DEFAULT_CAD_BASE_DRAWING_PLOT_CONFIG,
      layout: 'Layout1',
      windowPaddingRatio: 0.1,
    })
    expect(() => resolveCadBaseDrawingPlotConfig({ layout: ' ' })).toThrow(/layout/)
    expect(() => resolveCadBaseDrawingPlotConfig({ paper: '' })).toThrow(/paper/)
    expect(() => resolveCadBaseDrawingPlotConfig({ plotStyle: '' })).toThrow(/plotStyle/)
    expect(() => resolveCadBaseDrawingPlotConfig({ windowPaddingRatio: 0 })).toThrow(/windowPaddingRatio/)
    expect(() => resolveCadBaseDrawingPlotConfig({ windowPaddingRatio: -0.01 })).toThrow(/windowPaddingRatio/)
    expect(() => resolveCadBaseDrawingPlotConfig({ windowPaddingRatio: 1.01 })).toThrow(/windowPaddingRatio/)
    expect(() => resolveCadBaseDrawingPlotConfig({ windowPaddingRatio: Number.NaN })).toThrow(/windowPaddingRatio/)
    expect(() => resolveCadBaseDrawingPlotConfig({ orientation: 'diagonal' as never })).toThrow(/orientation/)
  })

  it('pads the plot window on every side by the ratio of each axis span', () => {
    const window = paddedPlotWindow(S1_BOUNDS, 0.05)
    expect(window[0]).toBeCloseTo(9.0 - 246.64 * 0.05, 6)
    expect(window[1]).toBeCloseTo(33.0 - 95.2 * 0.05, 6)
    expect(window[2]).toBeCloseTo(255.64 + 246.64 * 0.05, 6)
    expect(window[3]).toBeCloseTo(128.2 + 95.2 * 0.05, 6)
  })

  it('rejects degenerate or non-finite bounds and invalid padding ratios', () => {
    expect(() => paddedPlotWindow([0, 0, 0, 10], 0.05)).toThrow(/xMax > xMin/)
    expect(() => paddedPlotWindow([0, 10, 10, 10], 0.05)).toThrow(/xMax > xMin/)
    expect(() => paddedPlotWindow([0, 0, 10, Number.POSITIVE_INFINITY], 0.05)).toThrow(/有限数值/)
    expect(() => paddedPlotWindow([0, 0, 10, 10], 0)).toThrow(/windowPaddingRatio/)
    expect(() => paddedPlotWindow([0, 0, 10, 10], -0.1)).toThrow(/windowPaddingRatio/)
    expect(() => paddedPlotWindow([0, 0, 10, 10], 1.2)).toThrow(/windowPaddingRatio/)
    expect(() => paddedPlotWindow([-1e308, 0, 1e308, 10], 0.5)).toThrow(/有限数值范围/)
  })

  it('builds the SVG plot request with window padding, monochrome style, and outlined text', () => {
    const request = buildCadBaseDrawingPlotRequest({
      documentId: 3,
      requestId: 'plot-1',
      outputPath: '/tmp/out/page-01.svg',
      bounds: S1_BOUNDS,
    })
    expect(request).toEqual({
      protocol: 1,
      op: 'plot',
      request_id: 'plot-1',
      document_id: 3,
      path: '/tmp/out/page-01.svg',
      layout: 'Model',
      area: 'window',
      window: paddedPlotWindow(S1_BOUNDS, 0.05),
      paper: 'ISO_A4_(210.00_x_297.00_MM)',
      fit: true,
      center: true,
      plot_style: 'monochrome.ctb',
      text_as_outlines: true,
    })
  })

  it('omits the SVG-only outline field for PDF output', () => {
    const request = buildCadBaseDrawingPlotRequest({
      documentId: 1,
      requestId: 'plot-2',
      outputPath: '/tmp/out/page-01.PDF',
      bounds: S1_BOUNDS,
    })
    expect(request.text_as_outlines).toBeUndefined()
    expect('text_as_outlines' in request).toBe(false)
    expect(request.path).toBe('/tmp/out/page-01.PDF')
  })

  it('applies configuration overrides to the request', () => {
    const request = buildCadBaseDrawingPlotRequest({
      documentId: 2,
      requestId: 'plot-3',
      outputPath: '/tmp/out/plan.svg',
      bounds: [0, 0, 100, 50],
      config: { layout: 'Layout1', windowPaddingRatio: 0.1, plotStyle: 'ocad.ctb', textAsOutlines: false },
    })
    expect(request.layout).toBe('Layout1')
    expect(request.plot_style).toBe('ocad.ctb')
    expect(request.text_as_outlines).toBe(false)
    expect(request.window).toEqual([-10, -5, 110, 55])
  })

  it('rejects invalid request inputs', () => {
    const base = { documentId: 1, requestId: 'plot-4', outputPath: '/tmp/out/page.svg', bounds: S1_BOUNDS }
    expect(() => buildCadBaseDrawingPlotRequest({ ...base, documentId: 0 })).toThrow(/documentId/)
    expect(() => buildCadBaseDrawingPlotRequest({ ...base, documentId: 1.5 })).toThrow(/documentId/)
    expect(() => buildCadBaseDrawingPlotRequest({ ...base, requestId: '' })).toThrow(/requestId/)
    expect(() => buildCadBaseDrawingPlotRequest({ ...base, outputPath: '/tmp/out/page.png' })).toThrow(/\.svg/)
    expect(() => buildCadBaseDrawingPlotRequest({ ...base, outputPath: '/tmp/out/page' })).toThrow(/\.svg/)
  })
})

const PAGE_OPEN = '<svg xmlns="http://www.w3.org/2000/svg" width="297mm" height="210mm" viewBox="0 0 297 210">'
const WHITE_BG = '<rect x="0" y="0" width="297" height="210" fill="#ffffff"/>'

function svgOutlined(body: string): string {
  return `${PAGE_OPEN}${WHITE_BG}${body}</svg>`
}

describe('CAD base drawing plot output inspection', () => {
  it('accepts an outlined monochrome SVG with margins', () => {
    const result = inspectCadBaseDrawingPlotSvg(svgOutlined(
      '<!-- <text>comment only</text> --><path d="M 20 20 L 60 20 L 60 40 Z" fill="none" stroke="#000000" stroke-width="0.5"/>',
    ))
    expect(result.ok).toBe(true)
    expect(result.checks.map(check => check.name)).toEqual([
      'svg-text-outlined', 'svg-vector-only', 'svg-monochrome', 'svg-inside-page', 'svg-margins',
    ])
    expect(result.checks.find(check => check.name === 'svg-margins')?.detail).toContain('左 19.75 / 上 19.75 / 右 236.75 / 下 169.75')
  })

  it('flags remaining text, raster images, and non-monochrome paints', () => {
    const result = inspectCadBaseDrawingPlotSvg(svgOutlined(
      '<text x="10" y="10">图1</text><textPath href="#p">x</textPath><image href="a.png"/>'
      + '<path d="M 20 20 L 30 20" stroke=\'#808080\' fill="#00ff00"/>',
    ))
    expect(result.ok).toBe(false)
    expect(result.checks.find(check => check.name === 'svg-text-outlined')?.ok).toBe(false)
    expect(result.checks.find(check => check.name === 'svg-vector-only')?.ok).toBe(false)
    const mono = result.checks.find(check => check.name === 'svg-monochrome')
    expect(mono?.ok).toBe(false)
    expect(mono?.detail).toContain('#808080')
    expect(mono?.detail).toContain('#00ff00')
  })

  it('requires parseable page dimensions in millimetres', () => {
    const result = inspectCadBaseDrawingPlotSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M 1 1 L 2 2" stroke="#000000"/></svg>')
    expect(result.ok).toBe(false)
    expect(result.checks.find(check => check.name === 'svg-inside-page')?.detail).toContain('width/height')
    expect(result.checks.find(check => check.name === 'svg-margins')?.ok).toBe(false)
  })

  it('reports unsafe SVG and empty visible ink', () => {
    const unsafe = inspectCadBaseDrawingPlotSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" width="297mm" height="210mm" viewBox="0 0 297 210"><![CDATA[x]]><path d="M 10 10 L 20 20" stroke="#000000"/></svg>',
    )
    expect(unsafe.checks.find(check => check.name === 'svg-inside-page')?.detail).toContain('量测失败')

    const empty = inspectCadBaseDrawingPlotSvg(svgOutlined(''))
    expect(empty.checks.find(check => check.name === 'svg-inside-page')?.detail).toContain('未量测到')
    expect(empty.ok).toBe(false)
  })

  it('flags ink outside the canvas and zero margins', () => {
    const outside = inspectCadBaseDrawingPlotSvg(svgOutlined('<path d="M 290 200 L 320 230" stroke="#000000" fill="none"/>'))
    expect(outside.checks.find(check => check.name === 'svg-inside-page')?.ok).toBe(false)
    expect(outside.checks.find(check => check.name === 'svg-margins')?.ok).toBe(false)

    const touching = inspectCadBaseDrawingPlotSvg(svgOutlined('<path d="M 0 0 L 50 50" stroke="#000000" stroke-width="0.01" fill="none"/>'))
    expect(touching.checks.find(check => check.name === 'svg-inside-page')?.ok).toBe(true)
    expect(touching.checks.find(check => check.name === 'svg-margins')?.ok).toBe(false)
  })

  it('checks the PDF signature header', () => {
    const pdf = new TextEncoder().encode('%PDF-1.7\nbody')
    expect(inspectCadBaseDrawingPlotPdf(pdf).ok).toBe(true)
    expect(inspectCadBaseDrawingPlotPdf(pdf).checks[0]?.detail).toContain('PDF 文件头有效')
    expect(inspectCadBaseDrawingPlotPdf(new TextEncoder().encode('not a pdf')).ok).toBe(false)
    expect(inspectCadBaseDrawingPlotPdf(new Uint8Array()).ok).toBe(false)
  })
})

describe('CAD base drawing plot SVG inspection edge cases', () => {
  it('fails page checks when no svg root tag exists', () => {
    const result = inspectCadBaseDrawingPlotSvg('plain text without any svg element')
    expect(result.ok).toBe(false)
    expect(result.checks.find(check => check.name === 'svg-inside-page')?.detail).toContain('width/height')
  })
})


describe('CAD base drawing plot SVG inspection paint and viewport edge cases', () => {
  it('accepts monochrome paints in style attributes, style blocks, and rgb/currentColor/transparent spellings', () => {
    const styleAttr = inspectCadBaseDrawingPlotSvg(svgOutlined(
      '<path style="fill: rgb(0, 0, 0); stroke: currentColor; opacity: .5" d="M 20 20 L 60 20" stroke-width="0.5"/>'
      + '<path d="M 20 30 L 60 30" fill="transparent" stroke="#fff" data-fill="red"/>'
      + "<path style='fill:#000000;stroke:none' d='M 20 40 L 60 40'/>",
    ))
    expect(styleAttr.ok).toBe(true)
    const styleBlock = inspectCadBaseDrawingPlotSvg(svgOutlined(
      '<style>.a{fill:#000000;stroke:rgb(255, 255, 255)}</style><path class="a" d="M 20 20 L 60 20"/>',
    ))
    expect(styleBlock.checks.find(check => check.name === 'svg-monochrome')?.ok).toBe(true)
  })

  it('flags non-monochrome paints declared in style attributes and style blocks', () => {
    const styleAttr = inspectCadBaseDrawingPlotSvg(svgOutlined(
      '<path style="fill:#ff0000;stroke:none" d="M 20 20 L 60 20"/>',
    ))
    expect(styleAttr.checks.find(check => check.name === 'svg-monochrome')?.ok).toBe(false)
    expect(styleAttr.checks.find(check => check.name === 'svg-monochrome')?.detail).toContain('#ff0000')

    const styleBlock = inspectCadBaseDrawingPlotSvg(svgOutlined(
      '<style>.bad{fill:#00ff00 !important;}</style><path class="bad" d="M 20 20 L 60 20"/>',
    ))
    expect(styleBlock.checks.find(check => check.name === 'svg-monochrome')?.ok).toBe(false)
    expect(styleBlock.checks.find(check => check.name === 'svg-monochrome')?.detail).toContain('#00ff00')
  })

  it('ignores an svg open tag inside a leading comment', () => {
    const svg = `<!-- <svg width="1mm" height="1mm" viewBox="0 0 1 1"></svg> -->${svgOutlined(
      '<path d="M 20 20 L 60 20 L 60 40 Z" fill="none" stroke="#000000" stroke-width="0.5"/>',
    )}`
    const result = inspectCadBaseDrawingPlotSvg(svg)
    expect(result.ok).toBe(true)
    expect(result.checks.find(check => check.name === 'svg-inside-page')?.detail).toContain('297×210')
  })

  it('fails closed on unmeasured SVG content and inflates bounds by half the stroke width', () => {
    const unmeasured = inspectCadBaseDrawingPlotSvg(svgOutlined('<use href="#missing"/>'))
    expect(unmeasured.checks.find(check => check.name === 'svg-inside-page')?.detail).toContain('未量测')

    const thick = inspectCadBaseDrawingPlotSvg(svgOutlined(
      '<path d="M 0.5 0.5 L 50 50" stroke="#000000" stroke-width="2" fill="none"/>',
    ))
    expect(thick.checks.find(check => check.name === 'svg-inside-page')?.ok).toBe(false)
  })
})
