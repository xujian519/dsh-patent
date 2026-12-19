import { describe, expect, it } from 'vitest'
import {
  completePlacementsFromMetrics,
  expectationsFromBuildFigures,
  expectationsFromFigures,
  expectationsFromManifest,
  placementsFromMetrics,
  unmeasuredFromMetrics,
} from '../src/filing/document-expectations.ts'
import type { FigureDeliveryPlacement, FigurePlacementMetric } from '../src/types.ts'
import type { FigureDeliveryManifest } from '../src/filing/delivery-manifest.ts'

function metric(overrides: Partial<FigurePlacementMetric> = {}): FigurePlacementMetric {
  return {
    section: 'abstract_figure',
    figureIndex: 0,
    figureNumber: 1,
    widthBasis: 'section-box',
    placedWidthMm: 40,
    placedHeightMm: 60,
    placedScale: 0.5,
    scaleSource: 'raster-dpi',
    source: { kind: 'raster', path: '/in/fig1.png', widthMm: 80, heightMm: 120, hasGenerationMetadata: false },
    fontSizeSource: 'not-measured',
    charHeightSource: 'not-measured',
    ...overrides,
  }
}

function layout(overrides: Partial<NonNullable<FigurePlacementMetric['layout']>> = {}): NonNullable<FigurePlacementMetric['layout']> {
  return {
    role: 'abstract-view',
    pagePolicy: 'abstract-box',
    rotationDeg: 0,
    captionRole: 'none',
    pageWidthMm: 40,
    pageHeightMm: 60,
    areaWidthMm: 40,
    areaHeightMm: 60,
    sourceWidthMm: 80,
    sourceHeightMm: 120,
    placedWidthMm: 40,
    placedHeightMm: 60,
    scale: 0.5,
    translateXMm: 0,
    translateYMm: 0,
    sourceRef: `sha256:${'a'.repeat(64)}`,
    layoutDigest: `sha256:${'b'.repeat(64)}`,
    ...overrides,
  }
}

function placement(overrides: Partial<FigureDeliveryPlacement> = {}): FigureDeliveryPlacement {
  return {
    order: 0,
    figureNumber: 1,
    section: 'abstract_figure',
    role: 'abstract-view',
    widthMm: 40,
    heightMm: 60,
    areaWidthMm: 40,
    areaHeightMm: 60,
    layoutDigest: `sha256:${'b'.repeat(64)}`,
    ...overrides,
  }
}

const bindings = [
  { figureNumber: 2, preparedRasterSha256: '2'.repeat(64), preparedImage: { format: 'png' as const, pixelSha256: 'c'.repeat(64) } },
  { figureNumber: 1, preparedRasterSha256: '1'.repeat(64) },
]

describe('placements and unmeasured derivation', () => {
  it('maps metrics with and without layout and returns undefined for no metrics', () => {
    expect(placementsFromMetrics([])).toBeUndefined()
    expect(placementsFromMetrics([
      metric({ layout: layout() }),
      metric({ section: 'figures', figureNumber: 2, placedWidthMm: 100, placedHeightMm: 80 }),
      metric({ section: 'figures', figureNumber: 3, layout: layout({ role: 'main-page', pagePolicy: 'document-one-per-page' }) }),
    ])).toEqual([
      placement(),
      {
        order: 1,
        figureNumber: 2,
        section: 'figures',
        role: 'main-page',
        widthMm: 100,
        heightMm: 80,
        areaWidthMm: 100,
        areaHeightMm: 80,
      },
      {
        order: 2,
        figureNumber: 3,
        section: 'figures',
        role: 'main-page',
        widthMm: 40,
        heightMm: 60,
        areaWidthMm: 40,
        areaHeightMm: 60,
        layoutDigest: `sha256:${'b'.repeat(64)}`,
      },
    ])
  })

  it('collects unmeasured font, character-height and pixel-digest items', () => {
    expect(unmeasuredFromMetrics(
      [
        metric(),
        metric({
          section: 'figures',
          figureNumber: 2,
          fontSizeSource: 'svg-text',
          charHeightSource: 'text-outline',
        }),
      ],
      [
        ...bindings,
        { figureNumber: 3, preparedRasterSha256: '3'.repeat(64), preparedImage: { format: 'other', unmeasuredReason: 'unsupported' } },
        { figureNumber: 4, preparedRasterSha256: '4'.repeat(64), preparedImage: { format: 'png', pixelSha256: 'd'.repeat(64) } },
      ],
    )).toEqual([
      '图1（abstract_figure）纸面字号未测',
      '图1（abstract_figure）纸面字高未测',
      '图3 像素摘要未测：unsupported',
    ])
  })
})

describe('expectationsFromFigures', () => {
  it('uses placements in order and binds media and image identity', () => {
    const expected = expectationsFromFigures({
      placements: [
        placement({ order: 2, figureNumber: 2, section: 'figures', role: 'main-page' }),
        placement({ order: 0, figureNumber: 1, section: 'abstract_figure', role: 'abstract-view' }),
        placement({ order: 1, figureNumber: 1, section: 'figures', role: 'main-page' }),
      ],
      figures: bindings,
      abstractFigureNumber: 1,
      unmeasured: ['x'],
    })
    expect(expected?.drawings.map(drawing => [drawing.order, drawing.figureNumber, drawing.mediaSha256])).toEqual([
      [0, 1, '1'.repeat(64)],
      [1, 1, '1'.repeat(64)],
      [2, 2, '2'.repeat(64)],
    ])
    expect(expected?.drawings[2]?.image).toEqual(bindings[0]?.preparedImage)
    expect(expected).toMatchObject({ abstractFigureNumber: 1, unmeasured: ['x'] })

    const withoutAbstract = expectationsFromFigures({
      placements: [placement({ order: 0, figureNumber: 1, section: 'figures', role: 'main-page' })],
      figures: [{ figureNumber: 1, preparedRasterSha256: '1'.repeat(64) }],
      unmeasured: [],
    })
    expect(withoutAbstract?.abstractFigureNumber).toBeUndefined()
    expect(withoutAbstract?.unmeasured).toBeUndefined()
  })

  it('returns undefined for unknown placement figure and derives default order otherwise', () => {
    expect(expectationsFromFigures({
      placements: [placement({ figureNumber: 9 })],
      figures: bindings,
    })).toBeUndefined()

    const derived = expectationsFromFigures({
      figures: bindings,
      abstractFigureNumber: 2,
      unmeasured: ['u'],
    })
    expect(derived?.drawings.map(drawing => [drawing.order, drawing.figureNumber, drawing.section, drawing.role])).toEqual([
      [0, 2, 'abstract_figure', 'abstract-view'],
      [1, 1, 'figures', 'main-page'],
      [2, 2, 'figures', 'main-page'],
    ])
    expect(derived?.drawings[0]?.image).toEqual(bindings[0]?.preparedImage)
    expect(derived?.drawings[1]?.image).toBeUndefined()

    const empty = expectationsFromFigures({ figures: [], unmeasured: ['u'] })
    expect(empty).toEqual({ drawings: [], unmeasured: ['u'] })
    expect(expectationsFromFigures({ figures: [] })).toEqual({ drawings: [] })
    expect(expectationsFromFigures({ figures: bindings })).toBeUndefined()
    expect(expectationsFromFigures({ figures: bindings, abstractFigureNumber: 9 })).toBeUndefined()
  })
})

describe('completePlacementsFromMetrics', () => {
  it('accepts only a complete one-main-per-figure plus optional abstract set', () => {
    const complete = [
      metric({ figureNumber: 1, layout: layout({ role: 'main-page', pagePolicy: 'document-one-per-page' }) }),
      metric({ figureNumber: 2, layout: layout({ role: 'main-page', pagePolicy: 'document-one-per-page' }) }),
    ]
    expect(completePlacementsFromMetrics(complete, [1, 2], undefined)).toHaveLength(2)
    expect(completePlacementsFromMetrics(
      [metric({ figureNumber: 2, layout: layout() }), ...complete],
      [1, 2],
      2,
    )).toHaveLength(3)

    expect(completePlacementsFromMetrics([], [1], 1)).toBeUndefined()
    expect(completePlacementsFromMetrics(complete, [], undefined)).toBeUndefined()
    expect(completePlacementsFromMetrics(complete, [1], undefined)).toBeUndefined()
    expect(completePlacementsFromMetrics(complete, [1, 2, 3], undefined)).toBeUndefined()
    expect(completePlacementsFromMetrics([
      metric({ figureNumber: 1, layout: layout({ role: 'main-page', pagePolicy: 'document-one-per-page' }) }),
      metric({ figureNumber: 1, layout: layout({ role: 'main-page', pagePolicy: 'document-one-per-page' }) }),
    ], [1, 2], undefined)).toBeUndefined()
    expect(completePlacementsFromMetrics([
      metric({ figureNumber: 1, layout: layout() }),
      metric({ figureNumber: 1, layout: layout({ role: 'main-page', pagePolicy: 'document-one-per-page' }) }),
    ], [1, 1], undefined)).toBeUndefined()
    expect(completePlacementsFromMetrics(complete, [1, 2], 1)).toBeUndefined()
    expect(completePlacementsFromMetrics(
      [metric({ figureNumber: 2, layout: layout() }), ...complete],
      [1, 2],
      1,
    )).toBeUndefined()
    expect(completePlacementsFromMetrics(
      [metric({ figureNumber: 2, layout: layout() }), ...complete],
      [1, 2],
      2,
    )).toHaveLength(3)
    expect(completePlacementsFromMetrics(
      [...complete, metric({ figureNumber: 2, layout: layout({ role: 'abstract-view' }) })],
      [1, 2],
      undefined,
    )).toBeUndefined()
  })
})

describe('expectationsFromBuildFigures', () => {
  it('prefers complete metrics and propagates unmeasured items', () => {
    const metrics = [
      metric({ figureNumber: 2, layout: layout() }),
      metric({ figureNumber: 1, layout: layout({ role: 'main-page', pagePolicy: 'document-one-per-page' }) }),
      metric({ figureNumber: 2, layout: layout({ role: 'main-page', pagePolicy: 'document-one-per-page' }) }),
    ]
    const value = expectationsFromBuildFigures({
      figures: bindings,
      abstractFigureNumber: 2,
      metrics,
      unmeasured: ['u'],
    })
    expect(value?.drawings.map(drawing => drawing.order)).toEqual([0, 1, 2])
    expect(value?.drawings[0]?.widthMm).toBe(40)
    expect(value?.unmeasured).toEqual(['u'])
    const withoutAbstract = expectationsFromBuildFigures({
      figures: [{ figureNumber: 1, preparedRasterSha256: '1'.repeat(64) }],
      metrics: [metric({ figureNumber: 1, layout: layout({ role: 'main-page', pagePolicy: 'document-one-per-page' }) })],
    })
    expect(withoutAbstract?.drawings).toHaveLength(1)
    expect(withoutAbstract?.abstractFigureNumber).toBeUndefined()
  })

  it('falls back to summary-first order with partial metrics', () => {
    const value = expectationsFromBuildFigures({
      figures: bindings,
      abstractFigureNumber: 2,
      metrics: [metric({ figureNumber: 2, layout: layout() })],
      unmeasured: ['u'],
    })
    expect(value?.drawings.map(drawing => [drawing.order, drawing.figureNumber, drawing.section, drawing.widthMm])).toEqual([
      [0, 2, 'abstract_figure', 40],
      [1, 1, 'figures', undefined],
      [2, 2, 'figures', undefined],
    ])
    expect(value?.drawings[0]?.layoutDigest).toBe(`sha256:${'b'.repeat(64)}`)
    expect(value?.drawings[0]?.image).toEqual(bindings[0]?.preparedImage)
    expect(value?.unmeasured).toEqual(['u'])

    const withoutLayout = expectationsFromBuildFigures({
      figures: bindings,
      abstractFigureNumber: 2,
      metrics: [
        metric({ figureNumber: 2 }),
        metric({ figureNumber: 1, section: 'figures' }),
      ],
    })
    expect(withoutLayout?.drawings[0]).toMatchObject({ widthMm: 40, heightMm: 60, areaWidthMm: 40, areaHeightMm: 60 })
    expect(withoutLayout?.drawings[0]?.layoutDigest).toBeUndefined()
    expect(withoutLayout?.drawings[0]?.image).toEqual(bindings[0]?.preparedImage)
    expect(withoutLayout?.unmeasured).toBeUndefined()
  })

  it('returns empty or undefined expectations when figures or abstract designation are missing', () => {
    expect(expectationsFromBuildFigures({ figures: [] })).toEqual({ drawings: [] })
    expect(expectationsFromBuildFigures({ figures: [], unmeasured: ['u'] })).toEqual({ drawings: [], unmeasured: ['u'] })
    expect(expectationsFromBuildFigures({ figures: bindings })).toEqual({ drawings: [] })
    expect(expectationsFromBuildFigures({ figures: bindings, unmeasured: ['u'] })).toEqual({ drawings: [], unmeasured: ['u'] })
    expect(expectationsFromBuildFigures({ figures: bindings, abstractFigureNumber: 9 })).toEqual({ drawings: [] })
    expect(expectationsFromBuildFigures({ figures: bindings, abstractFigureNumber: 9, unmeasured: ['u'] }))
      .toEqual({ drawings: [], unmeasured: ['u'] })
  })
})

describe('expectationsFromManifest', () => {
  const binding = {
    figureNumber: 1,
    acceptanceRef: `figure_acceptance@${'a'.repeat(64)}`,
    artifactRef: `drawing_artifact@${'b'.repeat(64)}`,
    artifactDigest: 'c'.repeat(64),
    sourceFigureSha256: 'd'.repeat(64),
    sourceFigureKind: 'svg' as const,
    preparedRasterSha256: '1'.repeat(64),
  }
  const common = {
    caseId: 'case-1',
    docxSha256: 'f'.repeat(64),
    media: [],
    generatedBy: { tool: 'build_patent_filing' as const, version: '3' },
    verification: { passed: true, errors: [] },
  }

  it('returns undefined for legacy, figureless or undesignated records', () => {
    const v1: FigureDeliveryManifest = {
      version: 1,
      caseId: 'case-1',
      ...binding,
      docxSha256: common.docxSha256,
      media: [],
      generatedBy: common.generatedBy,
    }
    expect(expectationsFromManifest(v1)).toBeUndefined()
    const v2: FigureDeliveryManifest = {
      version: 2,
      caseId: 'case-1',
      figures: [binding],
      docxSha256: common.docxSha256,
      media: [],
      generatedBy: common.generatedBy,
    }
    expect(expectationsFromManifest(v2)).toBeUndefined()
    const v3Empty: FigureDeliveryManifest = { version: 3, deliveryProfile: 'review', ...common, figures: [] }
    expect(expectationsFromManifest(v3Empty)).toBeUndefined()
    const noAbstract: FigureDeliveryManifest = {
      version: 3,
      deliveryProfile: 'review',
      ...common,
      figures: [binding],
    }
    expect(expectationsFromManifest(noAbstract)).toBeUndefined()
  })

  it('derives from abstract designation and uses recorded placements when present', () => {
    const derived: FigureDeliveryManifest = {
      version: 3,
      deliveryProfile: 'review',
      ...common,
      figures: [{ ...binding, preparedImage: { format: 'png', pixelSha256: 'e'.repeat(64) } }],
      abstractFigureNumber: 1,
    }
    expect(expectationsFromManifest(derived)?.drawings).toHaveLength(2)
    expect(expectationsFromManifest(derived)?.drawings[0]?.image).toEqual({ format: 'png', pixelSha256: 'e'.repeat(64) })

    const placed: FigureDeliveryManifest = {
      version: 3,
      deliveryProfile: 'review',
      ...common,
      figures: [binding],
      abstractFigureNumber: 1,
      placements: [
        placement({ order: 0, figureNumber: 1, section: 'figures', role: 'main-page' }),
        placement({ order: 1, figureNumber: 1, section: 'abstract_figure', role: 'abstract-view' }),
      ],
    }
    expect(expectationsFromManifest(placed)?.drawings.map(drawing => [drawing.order, drawing.section])).toEqual([
      [0, 'figures'],
      [1, 'abstract_figure'],
    ])
  })
})
