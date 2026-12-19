import { describe, expect, it } from 'vitest'
import { evaluateAbstractFigureFont, evaluateFigureFontSamples, FIGURE_FONT_SAMPLE_KINDS } from '../src/filing/figure-font.ts'
import type { FigurePlacementMetric, FigureSourceSummary } from '../src/types.ts'

const BASE_SOURCE: FigureSourceSummary = {
  kind: 'svg',
  path: '/in/fig1.svg',
  widthMm: 210,
  heightMm: 297,
  textCount: 5,
  hasGenerationMetadata: false,
}

const BASE_METRIC: FigurePlacementMetric = {
  section: 'abstract_figure',
  figureIndex: 0,
  figureNumber: 1,
  widthBasis: 'section-box',
  boxMm: [40, 60],
  placedWidthMm: 40,
  placedHeightMm: 60,
  placedScale: 0.190476,
  scaleSource: 'svg-viewport',
  source: BASE_SOURCE,
  paperFontSizeMm: 1.3333,
  fontSizeSource: 'svg-text',
  charHeightSource: 'not-measured',
}

type SourceOverrides = {
  readonly [K in keyof FigureSourceSummary]?: FigureSourceSummary[K] | undefined
}

type MetricOverrides = {
  readonly section?: FigurePlacementMetric['section']
  readonly figureIndex?: FigurePlacementMetric['figureIndex']
  readonly figureNumber?: FigurePlacementMetric['figureNumber']
  readonly widthBasis?: FigurePlacementMetric['widthBasis']
  readonly boxMm?: FigurePlacementMetric['boxMm'] | undefined
  readonly placedWidthMm?: FigurePlacementMetric['placedWidthMm']
  readonly placedHeightMm?: FigurePlacementMetric['placedHeightMm']
  readonly placedScale?: FigurePlacementMetric['placedScale']
  readonly scaleSource?: FigurePlacementMetric['scaleSource']
  readonly source?: SourceOverrides
  readonly paperFontSizeMm?: FigurePlacementMetric['paperFontSizeMm'] | undefined
  readonly fontSizeSource?: FigurePlacementMetric['fontSizeSource']
  readonly paperCharHeightMm?: FigurePlacementMetric['paperCharHeightMm'] | undefined
  readonly charHeightSource?: FigurePlacementMetric['charHeightSource']
  readonly shadow?: FigurePlacementMetric['shadow'] | undefined
  readonly layout?: FigurePlacementMetric['layout'] | undefined
}

function source(overrides: SourceOverrides = {}): FigureSourceSummary {
  const pixelWidth = overrides.pixelWidth
  const pixelHeight = overrides.pixelHeight
  const dpiX = overrides.dpiX
  const dpiY = overrides.dpiY
  const textCount = Object.hasOwn(overrides, 'textCount') ? overrides.textCount : BASE_SOURCE.textCount
  return {
    kind: overrides.kind ?? BASE_SOURCE.kind,
    path: overrides.path ?? BASE_SOURCE.path,
    widthMm: overrides.widthMm ?? BASE_SOURCE.widthMm,
    heightMm: overrides.heightMm ?? BASE_SOURCE.heightMm,
    ...(pixelWidth === undefined ? {} : { pixelWidth }),
    ...(pixelHeight === undefined ? {} : { pixelHeight }),
    ...(dpiX === undefined ? {} : { dpiX }),
    ...(dpiY === undefined ? {} : { dpiY }),
    ...(textCount === undefined ? {} : { textCount }),
    ...(overrides.outlinedText === undefined ? {} : { outlinedText: overrides.outlinedText }),
    hasGenerationMetadata: overrides.hasGenerationMetadata ?? BASE_SOURCE.hasGenerationMetadata,
  }
}

function metric(overrides: MetricOverrides = {}): FigurePlacementMetric {
  const boxMm = overrides.boxMm
  const paperFontSizeMm = overrides.paperFontSizeMm
  const paperCharHeightMm = overrides.paperCharHeightMm
  const shadow = overrides.shadow
  const layout = overrides.layout
  return {
    section: overrides.section ?? BASE_METRIC.section,
    figureIndex: overrides.figureIndex ?? BASE_METRIC.figureIndex,
    figureNumber: overrides.figureNumber ?? BASE_METRIC.figureNumber,
    widthBasis: overrides.widthBasis ?? BASE_METRIC.widthBasis,
    ...(boxMm === undefined ? {} : { boxMm }),
    placedWidthMm: overrides.placedWidthMm ?? BASE_METRIC.placedWidthMm,
    placedHeightMm: overrides.placedHeightMm ?? BASE_METRIC.placedHeightMm,
    placedScale: overrides.placedScale ?? BASE_METRIC.placedScale,
    scaleSource: overrides.scaleSource ?? BASE_METRIC.scaleSource,
    source: source(overrides.source),
    ...(paperFontSizeMm === undefined ? {} : { paperFontSizeMm }),
    fontSizeSource: overrides.fontSizeSource ?? BASE_METRIC.fontSizeSource,
    ...(paperCharHeightMm === undefined ? {} : { paperCharHeightMm }),
    charHeightSource: overrides.charHeightSource ?? BASE_METRIC.charHeightSource,
    ...(shadow === undefined ? {} : { shadow }),
    ...(layout === undefined ? {} : { layout }),
  }
}

describe('evaluateAbstractFigureFont', () => {
  it('skips evaluation when the filing has no figures', () => {
    expect(evaluateAbstractFigureFont(undefined, false, 1)).toEqual({
      status: 'not-applicable',
      thresholdMm: 1,
      thresholdBasis: 'deployment',
    })
    expect(evaluateAbstractFigureFont([metric({ paperFontSizeMm: 0.5 })], false, 1)).toEqual({
      status: 'not-applicable',
      thresholdMm: 1,
      thresholdBasis: 'deployment',
    })
  })

  it('treats missing figure metrics as not measured and names the threshold', () => {
    expect(evaluateAbstractFigureFont(undefined, true, 1.25)).toEqual({
      status: 'not-measured',
      thresholdMm: 1.25,
      thresholdBasis: 'deployment',
      message: '成文报告缺少摘要附图落版度量（figure_metrics.abstract_figure），无法确认纸面字号达到下限 1.25 mm（度量来源 not-measured）；请确认成文引擎输出 figure_metrics 后重试',
    })
    const nonAbstract = metric({
      section: 'figures',
      widthBasis: 'template-width',
      placedWidthMm: 145,
      placedHeightMm: 217.5,
      boxMm: undefined,
    })
    expect(evaluateAbstractFigureFont([nonAbstract], true, 1)).toEqual({
      status: 'not-measured',
      thresholdMm: 1,
      thresholdBasis: 'deployment',
      message: '成文报告缺少摘要附图落版度量（figure_metrics.abstract_figure），无法确认纸面字号达到下限 1 mm（度量来源 not-measured）；请确认成文引擎输出 figure_metrics 后重试',
    })
  })

  it('rejects a measured font below the threshold with actual value, threshold and source', () => {
    const result = evaluateAbstractFigureFont([metric({ paperFontSizeMm: 0.8571 })], true, 1)
    expect(result).toEqual({
      status: 'below-minimum',
      thresholdMm: 1,
      thresholdBasis: 'deployment',
      message: '摘要附图纸面字号 0.8571 mm 低于下限 1 mm（图1，度量来源 svg-text，源 SVG /in/fig1.svg（textCount=5，hasGenerationMetadata=false））；请增大摘要附图中文字号，或经复核调整 figureAbstractMinFontSizeMm',
    })
  })

  it.each([
    ['at 1.0 mm', 1.0, 1, 'svg-text'],
    ['in the 1.0-1.5 mm band', 1.3333, 1, 'svg-text'],
    ['at 1.5 mm', 1.5, 1, 'svg-text'],
    ['above 1.5 mm', 1.619, 1, 'svg-text'],
    ['text-to-path with generation metadata at the minimum', 1.0, 1, 'figure-input-json'],
  ] as const)('accepts %s', (_label, paperFontSizeMm, thresholdMm, fontSizeSource) => {
    expect(evaluateAbstractFigureFont(
      [metric({ paperFontSizeMm, fontSizeSource, source: { textCount: 0, hasGenerationMetadata: true } })],
      true,
      thresholdMm,
    )).toEqual({ status: 'ok', thresholdMm, thresholdBasis: 'deployment' })
  })

  it('reports the configured threshold without rounding it to the displayed measurement precision', () => {
    expect(evaluateAbstractFigureFont([metric({ paperFontSizeMm: 1.2345 })], true, 1.234567)).toEqual({
      status: 'below-minimum',
      thresholdMm: 1.234567,
      thresholdBasis: 'deployment',
      message: '摘要附图纸面字号 1.2345 mm 低于下限 1.234567 mm（图1，度量来源 svg-text，源 SVG /in/fig1.svg（textCount=5，hasGenerationMetadata=false））；请增大摘要附图中文字号，或经复核调整 figureAbstractMinFontSizeMm',
    })
  })

  it('compares against a configured threshold above the 1.0 mm default', () => {
    expect(evaluateAbstractFigureFont([metric({ paperFontSizeMm: 1.3333 })], true, 1.5)).toEqual({
      status: 'below-minimum',
      thresholdMm: 1.5,
      thresholdBasis: 'deployment',
      message: '摘要附图纸面字号 1.3333 mm 低于下限 1.5 mm（图1，度量来源 svg-text，源 SVG /in/fig1.svg（textCount=5，hasGenerationMetadata=false））；请增大摘要附图中文字号，或经复核调整 figureAbstractMinFontSizeMm',
    })
  })

  it('treats raster sources without font metadata as not measured', () => {
    const result = evaluateAbstractFigureFont([
      metric({
        source: { kind: 'raster', path: '/in/fig1.png', textCount: undefined },
        paperFontSizeMm: undefined,
        fontSizeSource: 'not-measured',
      }),
    ], true, 1)
    expect(result).toEqual({
      status: 'not-measured',
      thresholdMm: 1,
      thresholdBasis: 'deployment',
      message: '摘要附图纸面字号未量测（图1，fontSizeSource=not-measured，源 位图 /in/fig1.png），下限 1 mm；请改用带可量测 <text> 字号的 SVG 或补充生成侧 figure-input.json 元数据，或经复核调整 figureAbstractMinFontSizeMm',
    })
  })

  it('treats text-to-path SVGs without generation metadata as not measured', () => {
    const result = evaluateAbstractFigureFont([
      metric({
        source: { textCount: 0, hasGenerationMetadata: false, path: '/in/outlined.svg' },
        paperFontSizeMm: undefined,
        fontSizeSource: 'not-measured',
      }),
    ], true, 1)
    expect(result).toEqual({
      status: 'not-measured',
      thresholdMm: 1,
      thresholdBasis: 'deployment',
      message: '摘要附图纸面字号未量测（图1，fontSizeSource=not-measured，源 SVG /in/outlined.svg（textCount=0，hasGenerationMetadata=false）），下限 1 mm；请改用带可量测 <text> 字号的 SVG 或补充生成侧 figure-input.json 元数据，或经复核调整 figureAbstractMinFontSizeMm',
    })
  })

  it('includes an inconsistent measured value when its source is not-measured', () => {
    const result = evaluateAbstractFigureFont([
      metric({
        source: { textCount: undefined, hasGenerationMetadata: true },
        paperFontSizeMm: 1.2,
        fontSizeSource: 'not-measured',
      }),
    ], true, 1)
    expect(result).toEqual({
      status: 'not-measured',
      thresholdMm: 1,
      thresholdBasis: 'deployment',
      message: '摘要附图纸面字号未量测（图1，paperFontSizeMm=1.2，fontSizeSource=not-measured，源 SVG /in/fig1.svg（hasGenerationMetadata=true）），下限 1 mm；请改用带可量测 <text> 字号的 SVG 或补充生成侧 figure-input.json 元数据，或经复核调整 figureAbstractMinFontSizeMm',
    })
  })

  it('uses only the abstract figure metric among mixed figure sources', () => {
    const other = metric({
      section: 'figures',
      figureIndex: 1,
      figureNumber: 2,
      source: { kind: 'raster', path: '/in/fig2.png', textCount: undefined },
      paperFontSizeMm: undefined,
      fontSizeSource: 'not-measured',
    })
    const abstract = metric({
      paperFontSizeMm: 0.9,
      fontSizeSource: 'figure-input-json',
      source: { textCount: 4, hasGenerationMetadata: true, path: '/in/outlined.svg' },
    })
    expect(evaluateAbstractFigureFont([other, abstract], true, 1)).toEqual({
      status: 'below-minimum',
      thresholdMm: 1,
      thresholdBasis: 'deployment',
      message: '摘要附图纸面字号 0.9 mm 低于下限 1 mm（图1，度量来源 figure-input-json，源 SVG /in/outlined.svg（textCount=4，hasGenerationMetadata=true））；请增大摘要附图中文字号，或经复核调整 figureAbstractMinFontSizeMm',
    })
  })
})


describe('evaluateFigureFontSamples 与无文字线稿', () => {
  it('无文字线稿判不适用，旧报告缺 outlined_text 与转轮廓线索保持未量测', () => {
    const lineArt = metric({
      source: { textCount: 0, outlinedText: false, hasGenerationMetadata: false },
      paperFontSizeMm: undefined,
      fontSizeSource: 'not-measured',
    })
    expect(evaluateAbstractFigureFont([lineArt], true, 1)).toEqual({
      status: 'not-applicable',
      thresholdMm: 1,
      thresholdBasis: 'deployment',
    })
    const outlined = metric({
      source: { textCount: 0, outlinedText: true, hasGenerationMetadata: false },
      paperFontSizeMm: undefined,
      fontSizeSource: 'not-measured',
    })
    expect(evaluateAbstractFigureFont([outlined], true, 1).status).toBe('not-measured')
    const legacyUnknown = metric({
      source: { textCount: 0, hasGenerationMetadata: false },
      paperFontSizeMm: undefined,
      fontSizeSource: 'not-measured',
    })
    expect(evaluateAbstractFigureFont([legacyUnknown], true, 1).status).toBe('not-measured')
  })

  it('投影三张样张字号并绑定布局引用与部署阈值口径', () => {
    const layout = {
      role: 'main-page',
      pagePolicy: 'document-one-per-page',
      rotationDeg: 0,
      captionRole: 'none',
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
      sourceRef: `sha256:${'a'.repeat(64)}`,
      layoutDigest: `sha256:${'b'.repeat(64)}`,
    } as const
    const result = evaluateFigureFontSamples(metric({
      section: 'figures',
      widthBasis: 'template-width',
      placedWidthMm: 146.5086,
      placedHeightMm: 219.7629,
      paperFontSizeMm: 1.5,
      fontSizeSource: 'svg-text',
      layout,
    }), 1)
    expect(result.map(sample => sample.kind)).toEqual([...FIGURE_FONT_SAMPLE_KINDS])
    expect(result[0]).toMatchObject({
      kind: 'original-size',
      unit: 'mm',
      sampleVersion: 1,
      scale: 1,
      status: 'ok',
      fontSizeMm: 1.5,
      thresholdMm: 1,
      thresholdBasis: 'deployment',
      sourceRef: layout.sourceRef,
      layoutDigest: layout.layoutDigest,
    })
    expect(result[1]?.scale).toBeCloseTo(2 / 3, 10)
    expect(result[1]?.fontSizeMm).toBeCloseTo(1, 10)
    expect(result[1]?.status).toBe('ok')
    expect(result[2]?.scale).toBeCloseTo(Math.min(40 / 146.5086, 60 / 219.7629), 10)
    expect(result[2]?.fontSizeMm).toBeCloseTo(1.5 * Math.min(40 / 146.5086, 60 / 219.7629), 10)
    expect(result[2]?.status).toBe('below-minimum')
  })

  it('摘要附图自身与缺布局度量按各自口径投影，未量测样张保持 not-measured', () => {
    const abstractWithoutLayout = metric({
      paperFontSizeMm: 1.2,
      fontSizeSource: 'svg-text',
      boxMm: undefined,
    })
    const abstractSamples = evaluateFigureFontSamples({ ...abstractWithoutLayout, section: 'abstract_figure' }, 1)
    expect(abstractSamples[0]?.scale).toBe(1)
    expect(abstractSamples[1]?.scale).toBeCloseTo(2 / 3, 10)
    expect(abstractSamples[2]?.scale).toBe(1)
    expect(abstractSamples[0]?.sourceRef).toBeUndefined()
    expect(abstractSamples[0]?.layoutDigest).toBeUndefined()
    const abstractWithLayout = evaluateFigureFontSamples({
      ...abstractWithoutLayout,
      section: 'abstract_figure',
      layout: {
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
        placedWidthMm: 40,
        placedHeightMm: 60,
        scale: 0.4,
        translateXMm: 0,
        translateYMm: 0,
        sourceRef: `sha256:${'c'.repeat(64)}`,
        layoutDigest: `sha256:${'d'.repeat(64)}`,
      },
    }, 1)
    expect(abstractWithLayout[2]?.scale).toBe(1)
    const noLayoutMain = evaluateFigureFontSamples(metric({
      section: 'figures',
      widthBasis: 'template-width',
      placedWidthMm: 200,
      placedHeightMm: 100,
    }), 1)
    expect(noLayoutMain[2]?.scale).toBeCloseTo(0.2, 10)
    const abstractLayoutMain = evaluateFigureFontSamples(metric({
      section: 'figures',
      widthBasis: 'template-width',
      layout: {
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
        placedWidthMm: 40,
        placedHeightMm: 60,
        scale: 0.4,
        translateXMm: 0,
        translateYMm: 0,
        sourceRef: `sha256:${'e'.repeat(64)}`,
        layoutDigest: `sha256:${'f'.repeat(64)}`,
      },
    }), 1)
    expect(abstractLayoutMain[2]?.scale).toBe(1)
    const noText = evaluateFigureFontSamples(metric({
      paperFontSizeMm: undefined,
      fontSizeSource: 'not-measured',
      source: { textCount: 0, outlinedText: false, hasGenerationMetadata: false },
    }), 1)
    expect(noText.every(sample => sample.status === 'not-applicable' && sample.fontSizeMm === undefined)).toBe(true)
    const outlined = evaluateFigureFontSamples(metric({
      paperFontSizeMm: undefined,
      fontSizeSource: 'not-measured',
      source: { textCount: 0, outlinedText: true, hasGenerationMetadata: false },
    }), 1)
    expect(outlined.every(sample => sample.status === 'not-measured')).toBe(true)
  })
})
