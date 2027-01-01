import { describe, expect, it } from 'vitest'
import type { ResolvedStyle } from '../src/figure/drawing-style.ts'
import type { OcsDrawingEntity } from '../src/figure/ocs-drawing-port.ts'
import type { RenderCheckReport } from '../src/figure/render-check.ts'
import {
  DRAFT_RENDERERS,
  DraftRenderError,
  appendOcsCaption,
  draftClearanceType,
  draftFindingsFromCompliance,
  draftFindingsFromRenderCheck,
  draftVectorLegacyType,
} from '../src/tool/draft-render.ts'
import type { DraftRenderRequest, DraftRendererEntry } from '../src/tool/draft-render.ts'

/** 草稿渲染器：矢量直绘边角、OCS 图号定位与检查映射。 */

const SECTION_INPUT = {
  sections: {
    parts: [{ outline: [[0, 0], [40, 0], [40, 20], [0, 20]], hatch: { angle_deg: 45, spacing_mm: 3, direction: 'forward' } }],
    labels: [{ text: '1', at: [52, 10], from: [40, 10] }],
  },
}

function rendererOf(id: string): DraftRendererEntry {
  const entry = DRAFT_RENDERERS.find(item => item.id === id)
  if (entry === undefined) throw new Error(`missing renderer ${id}`)
  return entry
}

function requestOf(overrides: Partial<DraftRenderRequest> = {}): DraftRenderRequest {
  return {
    typeId: 'mechanical.section',
    input: SECTION_INPUT,
    caseDir: '/tmp',
    outputs: { svgPath: '/tmp/fig.svg', dxfPath: '/tmp/fig.dxf' },
    captionFontMm: 3.5,
    ...overrides,
  }
}

async function rejectionOf(run: () => unknown): Promise<unknown> {
  try {
    await run()
  } catch (error) {
    return error
  }
  throw new Error('expected rejection')
}

describe('draft vector renderer', () => {
  it('rejects a type without a legacy vector name when invoked directly', async () => {
    const error = await rejectionOf(() => rendererOf('vector').render(requestOf({
      typeId: 'mechanical.structure',
      input: {},
    })))
    expect(error).toBeInstanceOf(DraftRenderError)
    expect((error as DraftRenderError).code).toBe('invalid-input')
  })

  it('passes through deployment thresholds and rejects non-vector errors unchanged', async () => {
    const product = await rendererOf('vector').render(requestOf({
      fontMm: 3.2,
      leaderClearanceMm: 1.5,
      requireCuttingMarks: false,
    }))
    expect(product.kind).toBe('figure')
    const exploding = new Proxy({}, {
      get() {
        throw new Error('style boom')
      },
    }) as ResolvedStyle
    const error = await rejectionOf(() => rendererOf('vector').render(requestOf({ style: exploding })))
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toBe('style boom')
  })

  it('rejects malformed vector input fields with invalid-input', async () => {
    const cases: Record<string, unknown>[] = [
      { circuit: 'bad' },
      { plot: 'bad' },
      { sequence: 'bad' },
      { appearance_views: 'bad' },
      { sections: SECTION_INPUT.sections, require_explicit_hatch: 'yes' },
      { sections: SECTION_INPUT.sections, require_cutting_marks: 'yes' },
      { sections: SECTION_INPUT.sections, view_name: 5 },
      { sections: SECTION_INPUT.sections, invention_name: 5 },
    ]
    for (const input of cases) {
      const error = await rejectionOf(() => rendererOf('vector').render(requestOf({ input })))
      expect(error).toBeInstanceOf(DraftRenderError)
      expect((error as DraftRenderError).code).toBe('invalid-input')
    }
  })

  it('accepts every optional vector field at once', async () => {
    const product = await rendererOf('vector').render(requestOf({
      input: {
        ...SECTION_INPUT,
        circuit: {},
        plot: {},
        sequence: {},
        appearance_views: {},
        require_explicit_hatch: false,
        require_cutting_marks: false,
        view_name: '主视图',
        invention_name: '一种测试装置',
      },
    }))
    expect(product.kind).toBe('figure')
  })
})

describe('appendOcsCaption', () => {
  const shapes: OcsDrawingEntity[] = [
    { type: 'circle', role: 'ink', center: [10, 10], radius: 5 },
    { type: 'arc', role: 'ink', center: [30, 10], radius: 4, startAngleDeg: 0, endAngleDeg: 90 },
  ]

  it('appends a measured caption below circle and arc bounds and skips blank captions', () => {
    const captioned = appendOcsCaption(shapes, '图1A', 4)
    expect(captioned).toHaveLength(3)
    const caption = captioned[2]
    expect(caption).toMatchObject({ type: 'text', role: 'caption', text: '图1A', heightMm: 4 })
    if (caption?.type !== 'text') throw new Error('expected caption text entity')
    expect(caption.at[0]).toBeCloseTo(15.3, 5)
    expect(caption.at[1]).toBeCloseTo(-2, 5)
    expect(appendOcsCaption(shapes, '   ', 4)).toBe(shapes)
  })

  it('rejects entities without measurable coordinates', () => {
    let error: unknown
    try {
      appendOcsCaption([], '图1', 4)
    } catch (reason) {
      error = reason
    }
    expect(error).toBeInstanceOf(DraftRenderError)
    expect((error as DraftRenderError).code).toBe('invalid-input')
  })
})

describe('draft findings and clearance helpers', () => {
  it('maps not-measured findings to info with notAssessed and keeps advisory and blocking severity', () => {
    const report: RenderCheckReport = {
      textCount: 0,
      strokeWidthMm: [],
      orientationDeg: [],
      labelGaps: [],
      findings: [
        { check: 'not-measured', message: '未量测' },
        { check: 'label-gap', message: '标号过近' },
        { check: 'sheet-underfill', message: '版面利用率低', advisory: true },
      ],
    }
    expect(draftFindingsFromRenderCheck(report)).toEqual([
      { check: 'not-measured', severity: 'info', message: '未量测', notAssessed: true },
      { check: 'label-gap', severity: 'error', message: '标号过近' },
      { check: 'sheet-underfill', severity: 'warning', message: '版面利用率低' },
    ])
  })

  it('carries compliance severity and notAssessed flags through', () => {
    expect(draftFindingsFromCompliance([
      { id: 'char-height', severity: 'info', message: '缺少字高', notAssessed: true },
      { id: 'stroke-width', severity: 'error', message: '线宽过细' },
    ])).toEqual([
      { check: 'char-height', severity: 'info', message: '缺少字高', notAssessed: true },
      { check: 'stroke-width', severity: 'error', message: '线宽过细' },
    ])
  })

  it('maps direct-drawing types to legacy names and keeps canonical ids for the rest', () => {
    expect(draftVectorLegacyType('mechanical.section')).toBe('cross_section')
    expect(draftClearanceType('mechanical.section')).toBe('cross_section')
    expect(draftClearanceType('mechanical.structure')).toBe('mechanical.structure')
  })
})
