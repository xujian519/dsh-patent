import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkFigureRendering } from '@deepseek-ai/dsh-patent-tools/src/figure/render-check-findings.ts'
import { buildSectionDiagram } from '@deepseek-ai/dsh-patent-tools/src/figure/section-diagram.ts'
import { parseSectionGeometry } from '@deepseek-ai/dsh-patent-tools/src/figure/freecad-section-geometry.ts'
import { readHatchGeometry } from '@deepseek-ai/dsh-patent-tools/src/figure/freecad-hatch-geometry.ts'
import { buildPlotDiagram } from '@deepseek-ai/dsh-patent-tools/src/figure/plot-diagram.ts'
import { vectorFigureSvg } from '@deepseek-ai/dsh-patent-tools/src/figure/vector-figure.ts'
import {
  complexGeometryPayload,
  complexHatchCase,
  complexHatchLayoutInput,
  denseAnnotationCase,
  flowchartDot,
  forceDirectedDot,
  fontMetricSvg,
  parseInkscapeQueryWidthsMm,
  solidPng,
  svgPixelSize,
  chinesePlotInput,
} from './fixtures.ts'
import { pngSize } from './sample-helpers.ts'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('synthetic figure fixtures', () => {
  it('builds deterministic flowchart DOT for hierarchical and force-directed samples', () => {
    const flow = flowchartDot(20, 'PingFang SC')
    expect(flow).toBe(flowchartDot(20, 'PingFang SC'))
    expect(flow).toContain('开始')
    expect(flow).toContain('结束')
    expect(flow.length).toBeLessThan(flowchartDot(100, 'PingFang SC').length)
    const force = forceDirectedDot(20, 'PingFang SC')
    expect(force).toBe(forceDirectedDot(20, 'PingFang SC'))
    expect(force).toContain('节点0')
    expect(force).toContain('节点19')
  })

  it('rejects invalid flowchart node counts', () => {
    expect(() => flowchartDot(1, 'PingFang SC')).toThrow(RangeError)
    expect(() => flowchartDot(2.5, 'PingFang SC')).toThrow(RangeError)
  })

  it('builds a dense annotation sample whose expected crossings are detected', () => {
    const fixture = denseAnnotationCase(20)
    expect(fixture).toEqual(denseAnnotationCase(20))
    expect(fixture.crossingPairs).toBe(10)
    expect(fixture.svg.match(/data-dsh-role="leader"/g)).toHaveLength(20)
    const report = checkFigureRendering(fixture.svg, { textClearanceMm: 1.5 })
    expect(report.textCount).toBe(20)
    expect(report.findings.filter(finding => finding.check === 'leader-crossing')).toHaveLength(10)
    expect(report.findings.some(finding => finding.check === 'not-measured')).toBe(false)
    expect(() => denseAnnotationCase(21)).toThrow(RangeError)
    expect(() => denseAnnotationCase(202)).toThrow(RangeError)
  })

  it('builds a complex-hole geometry payload whose rings classify at both sizes', () => {
    for (const holeCount of [20, 200]) {
      const geometry = parseSectionGeometry(JSON.stringify(complexGeometryPayload(holeCount)))
      expect(geometry.rings).toHaveLength(holeCount + 1)
      expect(geometry.regions).toHaveLength(1)
      expect(geometry.regions[0]?.holes).toHaveLength(holeCount)
      expect(geometry.rings.every((ring, index) => ring.depth === (index === 0 ? 0 : 1))).toBe(true)
    }
    expect(() => complexGeometryPayload(0)).toThrow(RangeError)
  })

  it('builds complex-hole hatch payloads that pass validation, layout, and render review', () => {
    for (const holeCount of [20, 120]) {
      const fixture = complexHatchCase(holeCount)
      expect(fixture.segments.length).toBeGreaterThan(10)
      const geometry = readHatchGeometry(fixture.payload, fixture.request)
      expect(geometry.segments).toHaveLength(fixture.segments.length)
      expect(geometry.regionCounts).toEqual([fixture.segments.length])
      const spec = buildSectionDiagram(complexHatchLayoutInput(fixture))
      const svg = vectorFigureSvg(spec)
      const report = checkFigureRendering(svg, { textClearanceMm: 1.5 })
      expect(report.findings.some(finding => finding.check === 'not-measured')).toBe(false)
      expect(report.findings.filter(finding => finding.advisory !== true)).toEqual([])
    }
    expect(() => complexHatchCase(0)).toThrow(RangeError)
  })

  it('builds Chinese legend plots with every legend entry present', () => {
    for (const [count, long] of [[6, false], [40, true]] as const) {
      const input = chinesePlotInput(count, long)
      const spec = buildPlotDiagram(input)
      const svg = vectorFigureSvg(spec)
      for (const series of input.series) expect(svg).toContain(series.name ?? '')
      expect(svg).toContain('<svg')
      expect(svg).toContain('</svg>')
    }
    expect(buildPlotDiagram(chinesePlotInput(6, false)).heightMm).toBe(80)
    expect(buildPlotDiagram(chinesePlotInput(40, true)).heightMm).toBe(260)
  })

  it('renders font metric SVG rows and parses Inkscape query widths into millimetres', () => {
    const svg = fontMetricSvg('PingFang SC')
    expect(svg.match(/<text /g)?.length).toBe(20)
    expect(svg).toContain('id="t0"')
    const widths = parseInkscapeQueryWidthsMm([
      't0,10,20,96,24',
      't1,10,40,192,48',
      'ignored,1,2',
      '',
    ].join('\n'))
    expect(widths.get('t0')?.widthMm).toBeCloseTo(25.4, 10)
    expect(widths.get('t0')?.heightMm).toBeCloseTo(6.35, 10)
    expect(widths.get('t1')?.widthMm).toBeCloseTo(50.8, 10)
    expect(widths.has('ignored')).toBe(false)
  })

  it('converts SVG root dimensions to CSS pixels and rejects unsupported units', () => {
    expect(svgPixelSize('<svg width="120mm" height="80mm"></svg>')).toEqual({ widthPx: 454, heightPx: 303 })
    expect(svgPixelSize('<svg width="100pt" height="50px"></svg>')).toEqual({ widthPx: 134, heightPx: 50 })
    expect(svgPixelSize('<svg width="2cm" height="1in"></svg>')).toEqual({ widthPx: 76, heightPx: 96 })
    expect(() => svgPixelSize('<svg height="10mm"></svg>')).toThrow('width')
    expect(() => svgPixelSize('<svg width="10em" height="10mm"></svg>')).toThrow('单位')
    expect(() => svgPixelSize('<div></div>')).toThrow('根元素')
  })

  it('generates byte-distinct valid PNG fixtures', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-figbench-fixture-'))
    dirs.push(dir)
    const first = join(dir, 'a.png')
    const second = join(dir, 'b.png')
    writeFileSync(first, solidPng(10, 20, 10))
    writeFileSync(second, solidPng(10, 20, 20))
    expect(pngSize(first)).toEqual({ widthPx: 10, heightPx: 20 })
    expect(pngSize(second)).toEqual({ widthPx: 10, heightPx: 20 })
    expect(pngSize(first)).not.toBeUndefined()
    const firstBytes = solidPng(10, 20, 10)
    expect(firstBytes.equals(solidPng(10, 20, 20))).toBe(false)
    expect(pngSize(join(dir, 'missing.png'))).toBeUndefined()
  })
})
