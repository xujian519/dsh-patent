import { describe, expect, it } from 'vitest'
import { annotateSvgWithLeaderLines } from '../src/figure/leader-line.ts'
import { officeProfile } from '../src/figure/office-profile.ts'
import { checkFigureRendering } from '../src/figure/render-check.ts'
import type { RenderCheckReport } from '../src/figure/render-check.ts'
import { captionFigureNumber, buildSubmissionPage, visibleCaptionRange, visibleCaptionTexts } from '../src/figure/submission-page.ts'
import {
  ABSTRACT_FIGURE_HEIGHT_MM,
  ABSTRACT_FIGURE_WIDTH_MM,
  buildAbstractFigure,
  buildFigureSheet,
  judgePaperLabelGaps,
  paperLabelGapMeasurements,
} from '../src/figure/submission-sheet.ts'

const CNIPA = officeProfile('cnipa')

/**
 * 一张 120×80 毫米、按源图净距 1 毫米放置引线标号的图；同时返回复核量测。
 * @param label - 图内组件名。
 * @param numeral - 标号。
 * @returns 标注后的 SVG 与源图净距量测。
 */
function measuredFigure(
  label: string,
  numeral: string,
): { svg: string; gaps: RenderCheckReport['labelGaps'] } {
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="120mm" height="80mm" viewBox="0 0 120 80">
  <g id="node-a" class="node"><title>a</title><polygon fill="none" stroke="black" points="40,30 40,50 80,50 80,30"/><text text-anchor="middle" x="60" y="44" font-size="4">${label}</text></g>
</svg>`
  const svg = annotateSvgWithLeaderLines(source, [{ label, numeral }], { labelGapMm: 1 }).svg
  return { svg, gaps: checkFigureRendering(svg, { labelGapMm: 1, labelGapToleranceMm: 0.2 }).labelGaps }
}

/** 最小图形：声明尺寸与 viewBox 一致，图内一枚 3.5 号正文。 */
function figure(widthMm: number, heightMm: number, body = '<text x="10" y="20" font-size="3.5">1</text>'): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${String(widthMm)}mm" height="${String(heightMm)}mm" viewBox="0 0 ${String(widthMm)} ${String(heightMm)}">
  ${body}
</svg>`
}

describe('可见图号范围辅助', () => {
  it('按法域解析图号文本并提取可见图号文本', () => {
    expect(captionFigureNumber(undefined, '图2')).toBe(2)
    expect(captionFigureNumber(undefined, '图2A')).toBeUndefined()
    expect(captionFigureNumber(undefined, 'Fig. 2')).toBeUndefined()
    expect(captionFigureNumber(officeProfile('pct'), 'Fig. 2')).toBe(2)
    expect(captionFigureNumber(officeProfile('uspto'), 'FIG. 2')).toBe(2)
    expect(visibleCaptionTexts('<svg><text data-dsh-role="label">图1</text><text data-dsh-role="caption"> </text><text data-dsh-role="caption">图1</text></svg>')).toEqual(['图1'])
    expect(visibleCaptionRange('<svg><!-- <text data-dsh-role="caption">图9</text> --><defs><text data-dsh-role="caption">图9</text></defs><text data-dsh-role="caption">图1</text></svg>', CNIPA))
      .toEqual({ captions: ['图1'], figureNumbers: [1] })
    expect(visibleCaptionRange('<svg><text data-dsh-role="caption">图1A</text></svg>', CNIPA))
      .toEqual({ captions: ['图1A'], figureNumbers: [] })
    expect(visibleCaptionRange('<svg><g display="none"><text data-dsh-role="caption">图1</text></g></svg>', CNIPA))
      .toEqual({ captions: [], figureNumbers: [] })
    expect(visibleCaptionRange('<svg><style>.hide{display:none}</style><text class="hide" data-dsh-role="caption">图1</text></svg>', CNIPA))
      .toEqual({ captions: [], figureNumbers: [] })
    expect(visibleCaptionRange('<svg><text data-dsh-role="caption"><tspan display="none">图1</tspan></text></svg>', CNIPA))
      .toEqual({ captions: [], figureNumbers: [] })
    expect(visibleCaptionRange('<svg><style>@media print{.hide{display:none}}</style><text class="hide" data-dsh-role="caption">图1</text></svg>', CNIPA))
      .toEqual({ captions: [], figureNumbers: [] })
  })

  it('全角图号与半角解析为同一图号', () => {
    expect(captionFigureNumber(undefined, '图２')).toBe(2)
    expect(captionFigureNumber(officeProfile('pct'), 'Ｆｉｇ．２')).toBe(2)
    expect(captionFigureNumber(undefined, '图２A')).toBeUndefined()
    expect(visibleCaptionRange('<svg><text data-dsh-role="caption">图１</text></svg>', CNIPA))
      .toEqual({ captions: ['图１'], figureNumbers: [1] })
  })
})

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
    expect(sheet.metrics[0]?.visibleFigureNumbers).toEqual([1])
    expect(sheet.visibleCaptions).toEqual(['图1'])
    expect(sheet.visibleFigureNumbers).toEqual([1])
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
    expect(sheet.visibleFigureNumbers).toEqual([1, 2])
    expect(sheet.metrics.map(metric => metric.visibleFigureNumbers)).toEqual([[1], [2]])
  })

  it('可见图号范围反映源图自带图号，无法识别或被隐藏的图号不静默计入', () => {
    const own = figure(100, 150, '<text x="50" y="130" data-dsh-role="caption" font-size="4">图9</text>')
    const sheet = buildFigureSheet({ profile: CNIPA, figures: [{ drawingSvg: own }] })
    expect(sheet.visibleCaptions).toEqual(['图9'])
    expect(sheet.visibleFigureNumbers).toEqual([9])
    expect(sheet.metrics[0]?.visibleFigureNumbers).toEqual([9])
    expect(buildFigureSheet({
      profile: CNIPA,
      figures: [{ drawingSvg: figure(100, 150, '<text x="50" y="130" data-dsh-role="caption" font-size="4">图1A</text>') }],
    }).visibleFigureNumbers).toEqual([])
    expect(buildFigureSheet({
      profile: CNIPA,
      figures: [{ drawingSvg: figure(100, 150, '<text x="50" y="130" data-dsh-role="caption" display="none" font-size="4">图1</text>') }],
    }).visibleFigureNumbers).toEqual([])
    expect(buildFigureSheet({
      profile: CNIPA,
      figures: [{ drawingSvg: figure(100, 150, '<!-- <text data-dsh-role="caption">图1</text> --><defs><text data-dsh-role="caption">图1</text></defs>') }],
    }).visibleFigureNumbers).toEqual([])
    expect(buildFigureSheet({
      profile: CNIPA,
      figures: [{ drawingSvg: figure(100, 150, '<text x="50" y="130" data-dsh-role="caption" style="opacity:0" font-size="4">图1</text>') }],
    }).visibleFigureNumbers).toEqual([])
  })

  it('两幅：分别报告源图值、pageScale 与纸面净距', () => {
    const sheet = buildFigureSheet({
      profile: CNIPA,
      figures: [
        {
          drawingSvg: figure(100, 150),
          caption: '图1',
          labelGaps: [{ text: '1', gapMm: 1 }, { text: '2', gapMm: 0.5 }],
        },
        {
          drawingSvg: figure(100, 150),
          caption: '图2',
          labelGaps: [{ text: '10', gapMm: 2 }],
        },
      ],
    })
    expect(sheet.paperLabelGaps.map(gap => gap.figure)).toEqual([1, 1, 2])
    expect(sheet.paperLabelGaps.map(gap => gap.text)).toEqual(['1', '2', '10'])
    for (const gap of sheet.paperLabelGaps) {
      const metric = sheet.metrics[gap.figure - 1]
      expect(metric).toBeDefined()
      expect(gap.pageScale).toBe(metric!.pageScale)
      expect(gap.paperMm).toBeCloseTo(gap.sourceMm * gap.pageScale, 9)
    }
    expect(sheet.paperLabelGaps[0]?.sourceMm).toBe(1)
    expect(sheet.paperLabelGaps[1]?.sourceMm).toBe(0.5)
    expect(sheet.paperLabelGaps[2]?.sourceMm).toBe(2)
  })

  it('未给源图净距量测时报告为空数组', () => {
    const sheet = buildFigureSheet({ profile: CNIPA, figures: [{ drawingSvg: figure(100, 150), caption: '图1' }] })
    expect(sheet.paperLabelGaps).toEqual([])
    expect(buildAbstractFigure({ drawingSvg: figure(100, 150) }).paperLabelGaps).toEqual([])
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

  it('摘要附图去掉源图可见图号与 metadata，可见图号范围为空', () => {
    const captioned = figure(100, 150, '<metadata data-dsh-caption="图1"/><text x="50" y="130" data-dsh-role="caption" font-size="4">图1</text>')
    const abstract = buildAbstractFigure({ drawingSvg: captioned })
    expect(abstract.svg).not.toContain('data-dsh-role="caption"')
    expect(abstract.svg).not.toContain('data-dsh-caption')
    expect(abstract.visibleCaptions).toEqual([])
    expect(abstract.visibleFigureNumbers).toEqual([])
  })

  it('文字转路径的图号在拼版中保留图内角色与追踪证据，在摘要图中连同轮廓删除', () => {
    const outlined = figure(
      100,
      150,
      '<metadata data-dsh-caption="图1"/><path aria-label="图1" d="M 45 130 h 10 v 4 h -10 z"/><path d="M 10 10 h 20 v 20 h -20 z"/>',
    )
    const sheet = buildFigureSheet({ profile: CNIPA, figures: [{ drawingSvg: outlined }] })
    expect(sheet.visibleCaptions).toEqual(['图1'])
    expect(sheet.visibleFigureNumbers).toEqual([1])
    expect(sheet.layouts[0]?.captionRole).toBe('in-image')
    expect(sheet.svg).toContain('<metadata data-dsh-caption="图1"/>')
    expect(sheet.svg).toContain('aria-label="图1"')
    expect(sheet.svg.match(/data-dsh-role="caption"/g)).toBeNull()
    const abstract = buildAbstractFigure({ drawingSvg: outlined })
    expect(abstract.svg).not.toContain('aria-label="图1"')
    expect(abstract.svg).not.toContain('data-dsh-caption')
    expect(abstract.svg).toContain('d="M 10 10 h 20 v 20 h -20 z"')
  })

  it('横向图形按宽度装进版心', () => {
    const abstract = buildAbstractFigure({ drawingSvg: figure(160, 60) })
    expect(abstract.pageScale).toBeCloseTo(0.25, 6)
    expect(abstract.placedWidthMm).toBeCloseTo(40, 6)
    expect(abstract.placedHeightMm).toBeCloseTo(15, 6)
  })

  it('报告源图净距、缩略比与纸面净距', () => {
    const abstract = buildAbstractFigure({
      drawingSvg: figure(100, 150),
      labelGaps: [{ text: '1', gapMm: 1 }, { text: '10', gapMm: 2 }],
    })
    expect(abstract.paperLabelGaps).toEqual([
      { text: '1', sourceMm: 1, pageScale: abstract.pageScale, paperMm: abstract.pageScale },
      { text: '10', sourceMm: 2, pageScale: abstract.pageScale, paperMm: abstract.pageScale * 2 },
    ])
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

describe('配置净距的实测链路', () => {
  it('两图一页逐幅使用自己的落版比例换算实测源图净距', () => {
    const first = measuredFigure('主板', '1')
    const second = measuredFigure('底板', '10')
    expect(first.gaps[0]?.gapMm).toBeCloseTo(1, 6)
    expect(second.gaps[0]?.gapMm).toBeCloseTo(1, 6)
    const sheet = buildFigureSheet({
      profile: CNIPA,
      figures: [
        { drawingSvg: first.svg, caption: '图1', labelGaps: first.gaps },
        { drawingSvg: second.svg, caption: '图2', labelGaps: second.gaps },
      ],
    })
    expect(sheet.paperLabelGaps.map(gap => gap.figure)).toEqual([1, 2])
    for (const gap of sheet.paperLabelGaps) {
      expect(gap.sourceMm).toBeCloseTo(1, 6)
      expect(gap.pageScale).toBe(sheet.metrics[gap.figure - 1]!.pageScale)
      expect(gap.paperMm).toBeCloseTo(gap.sourceMm * gap.pageScale, 9)
    }
  })

  it('摘要附图按缩略比换算实测源图净距', () => {
    const { svg, gaps } = measuredFigure('主板', '1')
    const abstract = buildAbstractFigure({ drawingSvg: svg, labelGaps: gaps })
    expect(abstract.pageScale).toBeCloseTo(ABSTRACT_FIGURE_WIDTH_MM / 120, 6)
    expect(abstract.paperLabelGaps).toEqual([
      { text: '1', sourceMm: 1, pageScale: abstract.pageScale, paperMm: abstract.pageScale },
    ])
  })
})

describe('纸面净距下限', () => {
  it('主附图低于下限记为 failed 并给出阻断发现', () => {
    const base = buildFigureSheet({
      profile: CNIPA,
      figures: [{ drawingSvg: figure(100, 150), caption: '图1', labelGaps: [{ text: '1', gapMm: 1 }] }],
    })
    const paperMm = base.paperLabelGaps[0]!.paperMm
    const sheet = buildFigureSheet({
      profile: CNIPA,
      figures: [{ drawingSvg: figure(100, 150), caption: '图1', labelGaps: [{ text: '1', gapMm: 1 }] }],
      paperGapMinMm: paperMm + 0.1,
    })
    expect(sheet.paperGapCheck).toMatchObject({
      layout: 'main-sheet',
      status: 'failed',
      minMm: paperMm + 0.1,
      smallestMm: paperMm,
    })
    expect(sheet.paperGapCheck?.findings).toHaveLength(1)
    expect(sheet.paperGapCheck?.findings[0]?.severity).toBe('blocking')
    expect(sheet.paperGapCheck?.findings[0]?.message).toContain('标号 1')
    expect(sheet.warnings.join('\n')).toContain('小于下限')
  })

  it('主附图达到下限时通过', () => {
    const base = buildFigureSheet({
      profile: CNIPA,
      figures: [{ drawingSvg: figure(100, 150), caption: '图1', labelGaps: [{ text: '1', gapMm: 1 }] }],
    })
    const sheet = buildFigureSheet({
      profile: CNIPA,
      figures: [{ drawingSvg: figure(100, 150), caption: '图1', labelGaps: [{ text: '1', gapMm: 1 }] }],
      paperGapMinMm: base.paperLabelGaps[0]!.paperMm,
    })
    expect(sheet.paperGapCheck?.status).toBe('passed')
    expect(sheet.paperGapCheck?.findings).toEqual([])
  })

  it('摘要附图低于下限只报 advisory，状态保持 passed', () => {
    const base = buildAbstractFigure({
      drawingSvg: figure(100, 150),
      labelGaps: [{ text: '1', gapMm: 1 }],
    })
    const paperMm = base.paperLabelGaps[0]!.paperMm
    const abstract = buildAbstractFigure({
      drawingSvg: figure(100, 150),
      labelGaps: [{ text: '1', gapMm: 1 }],
      paperGapMinMm: paperMm + 0.1,
    })
    expect(abstract.paperGapCheck).toMatchObject({ layout: 'abstract-figure', status: 'passed' })
    expect(abstract.paperGapCheck?.findings[0]?.severity).toBe('advisory')
    expect(abstract.warnings.join('\n')).toContain('小于下限')
  })

  it('未设置下限时只报告纸面值，不产生判定', () => {
    const sheet = buildFigureSheet({
      profile: CNIPA,
      figures: [{ drawingSvg: figure(100, 150), caption: '图1', labelGaps: [{ text: '1', gapMm: 0.1 }] }],
    })
    expect(sheet.paperGapCheck).toBeUndefined()
    expect(sheet.paperLabelGaps).toHaveLength(1)
    expect(buildAbstractFigure({ drawingSvg: figure(100, 150), labelGaps: [{ text: '1', gapMm: 0.1 }] }).paperGapCheck)
      .toBeUndefined()
    expect(judgePaperLabelGaps([], 'main-sheet')).toBeUndefined()
    expect(judgePaperLabelGaps([], 'main-sheet', 0)).toBeUndefined()
    expect(judgePaperLabelGaps([], 'main-sheet', 0.8)).toMatchObject({ status: 'not_assessed', findings: [] })
  })

  it('同一图用于两个版式时各自持有独立产物哈希', () => {
    const svg = figure(100, 150)
    const sheet = buildFigureSheet({ profile: CNIPA, figures: [{ drawingSvg: svg, caption: '图1' }] })
    const abstract = buildAbstractFigure({ drawingSvg: svg })
    expect(sheet.layoutArtifact.layout).toBe('main-sheet')
    expect(abstract.layoutArtifact.layout).toBe('abstract-figure')
    expect(sheet.layoutArtifact.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(abstract.layoutArtifact.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(sheet.layoutArtifact.sha256).not.toBe(abstract.layoutArtifact.sha256)
  })
})

describe('submission-sheet：统一落版记录与防二次落版', () => {
  it('同一图形本体的主图页与摘要视图共用原图引用，各自持有策略、图号角色与布局摘要', () => {
    const svg = figure(100, 150)
    const sheet = buildFigureSheet({
      profile: CNIPA,
      figures: [{ drawingSvg: svg, caption: '图1', bodyFontSize: 3.5 }],
    })
    const abstract = buildAbstractFigure({ drawingSvg: svg, bodyFontSize: 3.5 })
    const mainLayout = sheet.layouts[0]
    expect(mainLayout).toMatchObject({
      role: 'main-page',
      pagePolicy: 'packed-sheet',
      rotationDeg: 0,
      captionRole: 'page',
      pageWidthMm: 210,
      pageHeightMm: 297,
      areaWidthMm: 170,
      areaHeightMm: 250,
      sourceWidthMm: 100,
      sourceHeightMm: 150,
    })
    expect(mainLayout?.sourceRef).toBe(abstract.layout.sourceRef)
    expect(mainLayout?.layoutDigest).not.toBe(abstract.layout.layoutDigest)
    expect(mainLayout?.sourceRef).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(mainLayout?.layoutDigest).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(sheet.metrics[0]?.layout).toEqual(mainLayout)
    expect(mainLayout?.placedWidthMm).toBeCloseTo(sheet.metrics[0]!.placedWidthMm, 6)
    expect(mainLayout?.offsetXMm).toBeCloseTo((170 - sheet.metrics[0]!.placedWidthMm) / 2, 6)
    expect(abstract.layout).toMatchObject({
      role: 'abstract-view',
      pagePolicy: 'abstract-box',
      rotationDeg: 0,
      captionRole: 'none',
      pageWidthMm: 40,
      pageHeightMm: 60,
      areaWidthMm: 40,
      areaHeightMm: 60,
      sourceWidthMm: 100,
      sourceHeightMm: 150,
    })
    expect(abstract.layout.placedWidthMm).toBeCloseTo(abstract.placedWidthMm, 6)
    expect(abstract.layout.placedHeightMm).toBeCloseTo(abstract.placedHeightMm, 6)
    expect(abstract.layout.layoutDigest).not.toBe(mainLayout?.layoutDigest)
  })

  it('源图自带可见图号时记录 in-image 角色，另行传入图号则拒绝重复标注', () => {
    const own = figure(100, 150, '<text x="50" y="130" data-dsh-role="caption" font-size="4">图1</text>')
    const sheet = buildFigureSheet({ profile: CNIPA, figures: [{ drawingSvg: own }] })
    expect(sheet.layouts[0]?.captionRole).toBe('in-image')
    expect(sheet.layouts[0]?.sourceRef).toMatch(/^sha256:/)
    expect(() => buildFigureSheet({
      profile: CNIPA,
      figures: [{ drawingSvg: own, caption: '图1' }],
    })).toThrow(/不得重复标注/)
  })

  it('拒绝已落版主图页或摘要视图作为拼版/摘要输入，避免双重缩放与裁边', () => {
    const body = figure(100, 150)
    const page = buildSubmissionPage({ drawingSvg: body, profile: CNIPA, caption: '图1' })
    expect(() => buildFigureSheet({ profile: CNIPA, figures: [{ drawingSvg: page.svg }] }))
      .toThrow(/已落版的主图页/)
    expect(() => buildAbstractFigure({ drawingSvg: page.svg })).toThrow(/已落版的主图页/)
    const abstract = buildAbstractFigure({ drawingSvg: body })
    expect(() => buildFigureSheet({ profile: CNIPA, figures: [{ drawingSvg: abstract.svg }] }))
      .toThrow(/已落版的摘要视图/)
    expect(() => buildAbstractFigure({ drawingSvg: abstract.svg })).toThrow(/已落版的摘要视图/)
  })

  it('横长图、超高图与旋转 270 共享适配规则，不越界、不裁边', () => {
    const wide = figure(400, 100)
    const plain = buildFigureSheet({ profile: CNIPA, figures: [{ drawingSvg: wide, caption: '图1' }] })
    const leftFacing = buildFigureSheet({
      profile: CNIPA,
      figures: [{ drawingSvg: wide, caption: '图1', rotateDeg: 270 }],
    })
    expect(leftFacing.layouts[0]?.rotationDeg).toBe(270)
    expect(leftFacing.layouts[0]!.placedHeightMm).toBeGreaterThan(leftFacing.layouts[0]!.placedWidthMm)
    expect(leftFacing.layouts[0]!.placedWidthMm).toBeLessThanOrEqual(leftFacing.layouts[0]!.areaWidthMm)
    expect(leftFacing.layouts[0]!.placedHeightMm).toBeLessThanOrEqual(leftFacing.layouts[0]!.areaHeightMm)
    expect(leftFacing.layouts[0]?.layoutDigest).not.toBe(plain.layouts[0]?.layoutDigest)
    expect(leftFacing.warnings).toEqual([])
    const wrongWay = buildFigureSheet({
      profile: CNIPA,
      figures: [{ drawingSvg: wide, caption: '图1', rotateDeg: 90 }],
    })
    expect(wrongWay.warnings.join('\n')).toContain('图顶朝右')
    const tall = figure(100, 800)
    const tallSheet = buildFigureSheet({
      profile: CNIPA,
      figures: [{ drawingSvg: tall, caption: '图1' }],
    })
    expect(tallSheet.layouts[0]?.placedWidthMm).toBeCloseTo(31.25, 6)
    expect(tallSheet.layouts[0]?.placedHeightMm).toBeCloseTo(250, 6)
    expect(tallSheet.layouts[0]!.placedHeightMm).toBeLessThanOrEqual(tallSheet.layouts[0]!.areaHeightMm)
    const abstract = buildAbstractFigure({ drawingSvg: wide, rotateDeg: 270 })
    expect(abstract.layout.rotationDeg).toBe(270)
    expect(abstract.svg).toContain('rotate(270)')
    expect(abstract.layout.placedWidthMm).toBeLessThanOrEqual(40)
    expect(abstract.layout.placedHeightMm).toBeLessThanOrEqual(60)
    expect(abstract.layout.pagePolicy).toBe('abstract-box')
  })
})

describe('paperLabelGapMeasurements', () => {
  it('逐条把源图净距乘上落版比例，保持输入顺序', () => {
    expect(paperLabelGapMeasurements([
      { text: '1', gapMm: 1 },
      { text: '10', gapMm: 0.75 },
    ], 2)).toEqual([
      { text: '1', sourceMm: 1, pageScale: 2, paperMm: 2 },
      { text: '10', sourceMm: 0.75, pageScale: 2, paperMm: 1.5 },
    ])
    expect(paperLabelGapMeasurements([], 3)).toEqual([])
  })
})
