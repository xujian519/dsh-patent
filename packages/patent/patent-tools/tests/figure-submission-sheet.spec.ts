import { describe, expect, it } from 'vitest'
import { officeProfile } from '../src/figure/office-profile.ts'
import {
  ABSTRACT_FIGURE_HEIGHT_MM,
  ABSTRACT_FIGURE_WIDTH_MM,
  buildAbstractFigure,
  buildFigureSheet,
} from '../src/figure/submission-sheet.ts'

const CNIPA = officeProfile('cnipa')

/** 最小图形：声明尺寸与 viewBox 一致，图内一枚 3.5 号正文。 */
function figure(widthMm: number, heightMm: number, body = '<text x="10" y="20" font-size="3.5">1</text>'): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${String(widthMm)}mm" height="${String(heightMm)}mm" viewBox="0 0 ${String(widthMm)} ${String(heightMm)}">
  ${body}
</svg>`
}

describe('submission-sheet：附图集拼版', () => {
  it('单幅：落版到 A4，图号在图形正下方，图内不画页码', () => {
    const sheet = buildFigureSheet({
      profile: CNIPA,
      figures: [{ drawingSvg: figure(100, 150), caption: '图1', bodyFontSize: 3.5 }],
    })
    expect(sheet.svg).toContain('width="210mm" height="297mm"')
    expect(sheet.svg).toContain('data-dsh-role="caption"')
    expect(sheet.svg).toContain('>图1</text>')
    expect(sheet.svg).toContain('<metadata data-dsh-caption="图1"/>')
    expect(sheet.svg).not.toContain('sheet-number')
    expect(sheet.svg).not.toContain('第1页')
    expect(sheet.metrics).toHaveLength(1)
    expect(sheet.metrics[0]?.caption).toBe('图1')
    expect(sheet.metrics[0]?.charHeightMm).toBeCloseTo(3.5 * 0.7 * sheet.metrics[0]!.pageScale, 6)
    expect(sheet.warnings).toEqual([])
  })

  it('两幅：纵向堆叠，两个图号都落在各自图形下方且顺序正确', () => {
    const sheet = buildFigureSheet({
      profile: CNIPA,
      figures: [
        { drawingSvg: figure(100, 150), caption: '图1' },
        { drawingSvg: figure(100, 150), caption: '图2' },
      ],
    })
    expect(sheet.metrics).toHaveLength(2)
    const captionYs = [...sheet.svg.matchAll(/<text[^>]*\sy="([^"]+)"[^>]*data-dsh-role="caption"/g)].map(match => Number(match[1]))
    expect(captionYs).toHaveLength(2)
    expect(captionYs[0]!).toBeLessThan(captionYs[1]!)
    const placedHeights = sheet.metrics.map(metric => metric.placedHeightMm)
    expect(placedHeights[0]).toBeCloseTo(placedHeights[1]!, 6)
    expect(placedHeights[0]!).toBeLessThanOrEqual(122)
  })

  it('方向不一致时拒绝拼版', () => {
    expect(() => buildFigureSheet({
      profile: CNIPA,
      figures: [
        { drawingSvg: figure(100, 150), caption: '图1' },
        { drawingSvg: figure(150, 100), caption: '图2' },
      ],
    })).toThrow(/方向不一致/)
    expect(() => buildFigureSheet({
      profile: CNIPA,
      figures: [
        { drawingSvg: figure(150, 100), caption: '图1' },
        { drawingSvg: figure(100, 150), caption: '图2' },
      ],
    })).toThrow(/方向不一致/)
  })

  it('旋转 90°：占位宽高互换并画出旋转组', () => {
    const sheet = buildFigureSheet({
      profile: CNIPA,
      figures: [{ drawingSvg: figure(100, 150), caption: '图1', rotateDeg: 90 }],
    })
    expect(sheet.metrics[0]?.placedWidthMm).toBeCloseTo(sheet.metrics[0]!.placedHeightMm * 1.5, 3)
    expect(sheet.svg).toContain('rotate(90)')
  })

  it('可绘图区容不下图号时拒绝', () => {
    expect(() => buildFigureSheet({
      profile: CNIPA,
      figures: [{ drawingSvg: figure(100, 150), caption: '图1' }],
      captionFontMm: 1000,
    })).toThrow(/容不下图号与图形/)
  })

  it('零尺寸图形报视口尺寸不可用', () => {
    expect(() => buildFigureSheet({
      profile: CNIPA,
      figures: [{ drawingSvg: figure(0, 0), caption: '图1' }],
    })).toThrow(/视口尺寸不可用/)
  })

  it('一页超过两幅或没有图形时拒绝', () => {
    expect(() => buildFigureSheet({ profile: CNIPA, figures: [] })).toThrow(/1–2/)
    expect(() => buildFigureSheet({
      profile: CNIPA,
      figures: [
        { drawingSvg: figure(100, 150) },
        { drawingSvg: figure(100, 150) },
        { drawingSvg: figure(100, 150) },
      ],
    })).toThrow(/1–2/)
  })

  it('未给图号时不写图号文字与图号证据', () => {
    const sheet = buildFigureSheet({
      profile: CNIPA,
      figures: [{ drawingSvg: figure(100, 150) }],
    })
    expect(sheet.svg).not.toContain('data-dsh-role="caption"')
    expect(sheet.svg).not.toContain('data-dsh-caption')
    expect(sheet.metrics[0]?.caption).toBeUndefined()
  })

  it('极高的图形缩到可绘图区并提示可能不可辨', () => {
    const sheet = buildFigureSheet({
      profile: CNIPA,
      figures: [{ drawingSvg: figure(100, 1200), caption: '图1' }],
    })
    expect(sheet.metrics[0]?.pageScale).toBeLessThan(0.25)
    expect(sheet.warnings.join('\n')).toContain('缩小到原尺寸的')
  })

  it('极小的图形放大被截断在 4 倍并提示', () => {
    const sheet = buildFigureSheet({
      profile: CNIPA,
      figures: [{ drawingSvg: figure(10, 10), caption: '图1' }],
    })
    expect(sheet.metrics[0]?.pageScale).toBe(4)
    expect(sheet.warnings.join('\n')).toContain('放大被限制在 4 倍')
  })

  it('图形声明缺尺寸时把解析提示带入拼版提示', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 150"><text font-size="3.5">1</text></svg>'
    const sheet = buildFigureSheet({ profile: CNIPA, figures: [{ drawingSvg: svg, caption: '图1' }] })
    expect(sheet.warnings.join('\n')).toContain('第1幅：')
    expect(sheet.warnings.join('\n')).toContain('width/height')
  })

  it('图号尺寸非法时报 RangeError', () => {
    expect(() => buildFigureSheet({
      profile: CNIPA,
      figures: [{ drawingSvg: figure(100, 150) }],
      captionGapMm: 0,
    })).toThrow(/图号尺寸必须为正/)
  })
})

describe('submission-sheet：摘要附图', () => {
  it('按 40×60 毫米版心等比缩放，不画图号与页码', () => {
    const abstract = buildAbstractFigure({ drawingSvg: figure(100, 150), bodyFontSize: 3.5 })
    expect(abstract.svg).toContain(`width="${String(ABSTRACT_FIGURE_WIDTH_MM)}mm" height="${String(ABSTRACT_FIGURE_HEIGHT_MM)}mm"`)
    expect(abstract.pageScale).toBeCloseTo(0.4, 6)
    expect(abstract.placedWidthMm).toBeCloseTo(40, 6)
    expect(abstract.placedHeightMm).toBeCloseTo(60, 6)
    expect(abstract.charHeightMm).toBeCloseTo(3.5 * 0.7 * 0.4, 6)
    expect(abstract.svg).not.toContain('data-dsh-role="caption"')
    expect(abstract.svg).not.toContain('sheet-number')
    expect(abstract.warnings).toEqual([])
  })

  it('横向图形按宽度装进版心', () => {
    const abstract = buildAbstractFigure({ drawingSvg: figure(160, 60) })
    expect(abstract.pageScale).toBeCloseTo(0.25, 6)
    expect(abstract.placedWidthMm).toBeCloseTo(40, 6)
    expect(abstract.placedHeightMm).toBeCloseTo(15, 6)
  })

  it('字高低于部署下限时提示改用更简明的附图', () => {
    const abstract = buildAbstractFigure({ drawingSvg: figure(100, 150), bodyFontSize: 3.5, minCharHeightMm: 2 })
    expect(abstract.warnings.join('\n')).toContain('低于部署设定的 2 毫米')
    expect(abstract.warnings.join('\n')).toContain('第二部分第二章 2.4')
  })

  it('不提供正文字号时只缩放，不核算字高', () => {
    const abstract = buildAbstractFigure({ drawingSvg: figure(100, 150) })
    expect(abstract.charHeightMm).toBeUndefined()
    expect(abstract.warnings).toEqual([])
  })

  it('源图缺尺寸声明时把解析提示带入结果', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 150"><text font-size="3.5">1</text></svg>'
    const abstract = buildAbstractFigure({ drawingSvg: svg })
    expect(abstract.warnings.join('\n')).toContain('width/height')
  })

  it('零尺寸图形报视口尺寸不可用', () => {
    expect(() => buildAbstractFigure({ drawingSvg: figure(0, 0) })).toThrow(/视口尺寸不可用/)
  })
})
