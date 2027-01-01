import { describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CaseId, DrawingTypeId } from '@deepseek-ai/dsh-patent-core'
import {
  createFigureDraft,
  FIGURE_DRAFT_VERSION,
  FigureDraftError,
  finalizeFigureDraft,
  readFigureDraft,
  reviseFigureDraft,
} from '../src/figure/draft.ts'
import type { FigureDraftErrorCode, FigureDraftRender } from '../src/figure/draft.ts'
import {
  FIGURE_DRAFTS_DIR,
  figureDraftPath,
  publishFigureDraft,
  readFigureDraftFile,
} from '../src/figure/draft-store.ts'

/** 附图草稿状态与案卷存储。 */

const CASE_ID = brandString<CaseId>('2026-TEST-UM-001')
const TYPE_ID: DrawingTypeId = 'mechanical.section'
const PAGE_DIGEST = 'f'.repeat(64)

function renderOf(overrides: Partial<FigureDraftRender> = {}): FigureDraftRender {
  return {
    svgDigest: 'a'.repeat(64),
    previewPath: '04-撰写/figures/_preview/fig1.png',
    findings: [{ check: 'leader-gap', severity: 'info', message: '标号净距 1.2 毫米' }],
    ...overrides,
  }
}

function initOf(overrides: Partial<Parameters<typeof createFigureDraft>[0]> = {}): Parameters<typeof createFigureDraft>[0] {
  return {
    caseId: CASE_ID,
    figureNumber: 1,
    typeId: TYPE_ID,
    input: { figure_number: 1, figure_type: 'cross_section' },
    render: renderOf(),
    ...overrides,
  }
}

function errorCode(run: () => unknown): FigureDraftErrorCode | undefined {
  try {
    run()
  } catch (error) {
    if (error instanceof FigureDraftError) return error.code
    throw error
  }
  return undefined
}

async function rejectionCode(run: () => Promise<unknown>): Promise<FigureDraftErrorCode | undefined> {
  try {
    await run()
  } catch (error) {
    if (error instanceof FigureDraftError) return error.code
    throw error
  }
  return undefined
}

describe('figure draft state', () => {
  it('creates a revision 1 draft with the render fields and no frozen revisions', () => {
    const draft = createFigureDraft(initOf())
    expect(draft).toEqual({
      version: FIGURE_DRAFT_VERSION,
      caseId: CASE_ID,
      figureNumber: 1,
      typeId: TYPE_ID,
      status: 'draft',
      revision: 1,
      input: { figure_number: 1, figure_type: 'cross_section' },
      svgDigest: 'a'.repeat(64),
      previewPath: '04-撰写/figures/_preview/fig1.png',
      findings: [{ check: 'leader-gap', severity: 'info', message: '标号净距 1.2 毫米' }],
      frozenRevisions: [],
    })
  })

  it('rejects invalid create inputs', () => {
    expect(errorCode(() => createFigureDraft(initOf({ figureNumber: 0 })))).toBe('shape-invalid')
    expect(errorCode(() => createFigureDraft(initOf({ typeId: 'no.such.type' })))).toBe('shape-invalid')
    expect(errorCode(() => createFigureDraft(initOf({ typeId: 'cross_section' })))).toBe('shape-invalid')
    expect(errorCode(() => createFigureDraft(initOf({ render: renderOf({ svgDigest: 'short' }) })))).toBe('shape-invalid')
    expect(errorCode(() => createFigureDraft(initOf({ render: renderOf({ previewPath: '  ' }) })))).toBe('shape-invalid')
    expect(errorCode(() => createFigureDraft(initOf({ input: { bad: Number.NaN } })))).toBe('shape-invalid')
  })

  it('revises to the next revision and rejects a stale baseline', () => {
    const first = createFigureDraft(initOf())
    const second = reviseFigureDraft(first, {
      expectedRevision: 1,
      input: { figure_number: 1, figure_type: 'cross_section', note: 'changed' },
      render: renderOf({ svgDigest: 'b'.repeat(64), findings: [] }),
    })
    expect(second.revision).toBe(2)
    expect(second.status).toBe('draft')
    expect(second.input).toEqual({ figure_number: 1, figure_type: 'cross_section', note: 'changed' })
    expect(second.svgDigest).toBe('b'.repeat(64))
    expect(second.findings).toEqual([])
    expect(second.frozenRevisions).toEqual([])
    expect(first.revision).toBe(1)

    expect(errorCode(() => reviseFigureDraft(second, {
      expectedRevision: 1,
      input: {},
      render: renderOf(),
    }))).toBe('stale-revision')
    expect(errorCode(() => reviseFigureDraft(second, {
      expectedRevision: 1.5,
      input: {},
      render: renderOf(),
    }))).toBe('stale-revision')
  })

  it('finalizes the current revision and freezes its page digest', () => {
    const first = createFigureDraft(initOf())
    const finalized = finalizeFigureDraft(first, { expectedRevision: 1, pageDigest: PAGE_DIGEST })
    expect(finalized.status).toBe('finalized')
    expect(finalized.revision).toBe(1)
    expect(finalized.frozenRevisions).toEqual([{ revision: 1, pageDigest: PAGE_DIGEST }])

    expect(errorCode(() => finalizeFigureDraft(finalized, { expectedRevision: 1, pageDigest: PAGE_DIGEST }))).toBe('invalid-transition')
    expect(errorCode(() => finalizeFigureDraft(first, { expectedRevision: 2, pageDigest: PAGE_DIGEST }))).toBe('stale-revision')
    expect(errorCode(() => finalizeFigureDraft(first, { expectedRevision: 1, pageDigest: 'not-a-digest' }))).toBe('shape-invalid')
  })

  it('reopens a finalized draft into the next revision with the frozen page intact', () => {
    const finalized = finalizeFigureDraft(createFigureDraft(initOf()), { expectedRevision: 1, pageDigest: PAGE_DIGEST })
    const reopened = reviseFigureDraft(finalized, {
      expectedRevision: 1,
      input: { figure_number: 1, figure_type: 'cross_section', note: 'client change' },
      render: renderOf({ svgDigest: 'c'.repeat(64) }),
    })
    expect(reopened.status).toBe('draft')
    expect(reopened.revision).toBe(2)
    expect(reopened.frozenRevisions).toEqual([{ revision: 1, pageDigest: PAGE_DIGEST }])

    const refinalized = finalizeFigureDraft(reopened, { expectedRevision: 2, pageDigest: 'e'.repeat(64) })
    expect(refinalized.status).toBe('finalized')
    expect(refinalized.frozenRevisions).toEqual([
      { revision: 1, pageDigest: PAGE_DIGEST },
      { revision: 2, pageDigest: 'e'.repeat(64) },
    ])
  })

  it('round-trips through JSON and rejects malformed states', () => {
    const draft = finalizeFigureDraft(createFigureDraft(initOf()), { expectedRevision: 1, pageDigest: PAGE_DIGEST })
    const parsed: unknown = JSON.parse(JSON.stringify(draft))
    expect(readFigureDraft(parsed)).toEqual(draft)

    const base: Record<string, unknown> = { ...draft }
    expect(errorCode(() => readFigureDraft({ ...base, version: 2 }))).toBe('shape-invalid')
    expect(errorCode(() => readFigureDraft({ ...base, extra: true }))).toBe('shape-invalid')
    expect(errorCode(() => readFigureDraft({ ...base, status: 'done' }))).toBe('shape-invalid')
    expect(errorCode(() => readFigureDraft({ ...base, revision: 0 }))).toBe('shape-invalid')
    expect(errorCode(() => readFigureDraft({ ...base, svgDigest: 'xyz' }))).toBe('shape-invalid')
    expect(errorCode(() => readFigureDraft({ ...base, findings: [{ check: 'x', severity: 'fatal', message: 'm' }] }))).toBe('shape-invalid')
    expect(errorCode(() => readFigureDraft({ ...base, frozenRevisions: [] }))).toBe('shape-invalid')
    expect(errorCode(() => readFigureDraft({ ...base, status: 'draft' }))).toBe('shape-invalid')
    expect(errorCode(() => readFigureDraft({ ...base, revision: 2 }))).toBe('shape-invalid')
    expect(errorCode(() => readFigureDraft({
      ...base,
      revision: 2,
      frozenRevisions: [
        { revision: 2, pageDigest: PAGE_DIGEST },
        { revision: 1, pageDigest: PAGE_DIGEST },
      ],
    }))).toBe('shape-invalid')
  })
})

describe('figure draft store', () => {
  it('publishes a new draft and reads it back', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-draft-store-'))
    try {
      const draft = createFigureDraft(initOf())
      const path = await publishFigureDraft(caseDir, draft, null)
      expect(path).toBe(join(caseDir, FIGURE_DRAFTS_DIR, 'fig-1.json'))
      expect(path).toBe(figureDraftPath(caseDir, 1))
      expect(readFileSync(path, 'utf8').endsWith('\n')).toBe(true)
      expect(await readFigureDraftFile(caseDir, 1)).toEqual(draft)
      expect(await readFigureDraftFile(caseDir, 2)).toBeUndefined()
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('guards the on-disk revision baseline for create, revise, and finalize', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-draft-store-'))
    try {
      const first = createFigureDraft(initOf())
      await publishFigureDraft(caseDir, first, null)
      expect(await rejectionCode(() => publishFigureDraft(caseDir, first, null))).toBe('stale-revision')

      const second = reviseFigureDraft(first, { expectedRevision: 1, input: { note: 'b' }, render: renderOf({ svgDigest: 'b'.repeat(64) }) })
      const third = reviseFigureDraft(second, { expectedRevision: 2, input: { note: 'c' }, render: renderOf({ svgDigest: 'c'.repeat(64) }) })
      expect(await rejectionCode(() => publishFigureDraft(caseDir, third, 1))).toBe('invalid-transition')
      expect(await rejectionCode(() => publishFigureDraft(caseDir, second, 2))).toBe('stale-revision')
      await publishFigureDraft(caseDir, second, 1)
      expect(await rejectionCode(() => publishFigureDraft(caseDir, second, 1))).toBe('stale-revision')

      const finalized = finalizeFigureDraft(second, { expectedRevision: 2, pageDigest: PAGE_DIGEST })
      await publishFigureDraft(caseDir, finalized, 2)
      const stored = await readFigureDraftFile(caseDir, 1)
      expect(stored?.status).toBe('finalized')
      expect(stored?.revision).toBe(2)
      expect(stored?.frozenRevisions).toEqual([{ revision: 2, pageDigest: PAGE_DIGEST }])
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects a missing baseline, corrupt JSON, and a mismatched figure number', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-draft-store-'))
    try {
      const first = createFigureDraft(initOf())
      expect(await rejectionCode(() => publishFigureDraft(caseDir, first, 1))).toBe('stale-revision')

      const path = figureDraftPath(caseDir, 1)
      const second = createFigureDraft(initOf({ figureNumber: 2 }))
      await publishFigureDraft(caseDir, second, null)
      writeFileSync(path, JSON.stringify(second))
      expect(await rejectionCode(() => readFigureDraftFile(caseDir, 1))).toBe('shape-invalid')

      writeFileSync(path, '{')
      expect(await rejectionCode(() => readFigureDraftFile(caseDir, 1))).toBe('shape-invalid')
      expect(() => figureDraftPath(caseDir, 0)).toThrow(FigureDraftError)
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects invalid baselines, mismatched cases, unreadable drafts, and lock contention', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-draft-store-'))
    const otherDir = mkdtempSync(join(tmpdir(), 'dsh-draft-store-'))
    try {
      const first = createFigureDraft(initOf())
      expect(await rejectionCode(() => publishFigureDraft(caseDir, first, 0))).toBe('shape-invalid')
      expect(await rejectionCode(() => publishFigureDraft(caseDir, first, 1.5))).toBe('shape-invalid')

      const foreign = createFigureDraft(initOf({ caseId: brandString<CaseId>('2026-OTHER-UM-002') }))
      await publishFigureDraft(otherDir, foreign, null)
      expect(await rejectionCode(() => publishFigureDraft(otherDir, first, 1))).toBe('shape-invalid')

      const revised = reviseFigureDraft(first, {
        expectedRevision: 1,
        input: { note: 'x' },
        render: renderOf({ svgDigest: 'b'.repeat(64) }),
      })
      expect(await rejectionCode(() => publishFigureDraft(caseDir, revised, null))).toBe('shape-invalid')

      mkdirSync(figureDraftPath(caseDir, 3), { recursive: true })
      expect(await rejectionCode(() => readFigureDraftFile(caseDir, 3))).toBe('io-failed')

      mkdirSync(join(caseDir, FIGURE_DRAFTS_DIR), { recursive: true })
      writeFileSync(`${figureDraftPath(caseDir, 1)}.lock`, `${process.pid}\n`, 'utf8')
      expect(await rejectionCode(() => publishFigureDraft(caseDir, first, null))).toBe('conflict')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
      rmSync(otherDir, { recursive: true, force: true })
    }
  }, 10_000)

  it('persists the render context snapshot and rejects malformed context fields', () => {
    const renderContext = {
      figureCount: 2,
      hasCaption: true,
      metrics: {
        pageScale: 0.8,
        charHeightMm: 2.1,
        drawingWidthMm: 100,
        drawingHeightMm: 60,
        placedWidthMm: 80,
        placedHeightMm: 48,
      },
      renderOptions: { textClearanceMm: 1.5, minFontMm: 3, labelGapMm: 1, labelGapToleranceMm: 0.2 },
    }
    const draft = createFigureDraft(initOf({ render: renderOf({ renderContext }) }))
    expect(draft.renderContext).toEqual(renderContext)
    const minimal = createFigureDraft(initOf({
      render: renderOf({
        renderContext: {
          figureCount: 1,
          hasCaption: false,
          metrics: { pageScale: 1, drawingWidthMm: 10, drawingHeightMm: 10, placedWidthMm: 10, placedHeightMm: 10 },
          renderOptions: {},
        },
      }),
    }))
    expect(minimal.renderContext?.renderOptions).toEqual({})
    expect(() => readFigureDraft('x')).toThrow(FigureDraftError)
    expect(() => readFigureDraft({ ...draft, typeId: 5 })).toThrow(FigureDraftError)
    expect(() => readFigureDraft({ ...draft, typeId: ' ' })).toThrow(FigureDraftError)
    expect(() => readFigureDraft({ ...draft, input: null })).toThrow(FigureDraftError)
    expect(() => readFigureDraft({ ...draft, findings: 'x' })).toThrow(FigureDraftError)
    expect(() => readFigureDraft({ ...draft, findings: [{ check: 'a', severity: 'info', message: 'm', notAssessed: true }] }))
      .not.toThrow()
    expect(() => readFigureDraft({ ...draft, findings: [{ check: 'a', severity: 'info', message: 'm', notAssessed: 'yes' }] }))
      .toThrow(FigureDraftError)
    expect(() => readFigureDraft({ ...draft, frozenRevisions: 'x' })).toThrow(FigureDraftError)
    expect(() => readFigureDraft({ ...draft, frozenRevisions: [{ revision: 2, pageDigest: PAGE_DIGEST }] }))
      .toThrow(FigureDraftError)
    expect(() => readFigureDraft({ ...draft, renderContext: null })).toThrow(FigureDraftError)
    expect(() => readFigureDraft({ ...draft, renderContext: { ...renderContext, figureCount: 0 } })).toThrow(FigureDraftError)
    expect(() => readFigureDraft({ ...draft, renderContext: { ...renderContext, hasCaption: 'yes' } })).toThrow(FigureDraftError)
    expect(() => readFigureDraft({ ...draft, renderContext: { ...renderContext, metrics: null } })).toThrow(FigureDraftError)
    expect(() => readFigureDraft({
      ...draft,
      renderContext: { ...renderContext, metrics: { ...renderContext.metrics, pageScale: 0 } },
    })).toThrow(FigureDraftError)
    expect(() => readFigureDraft({
      ...draft,
      renderContext: { ...renderContext, metrics: { ...renderContext.metrics, charHeightMm: -1 } },
    })).toThrow(FigureDraftError)
    expect(() => readFigureDraft({
      ...draft,
      renderContext: { ...renderContext, metrics: { ...renderContext.metrics, drawingWidthMm: -1 } },
    })).toThrow(FigureDraftError)
    expect(() => readFigureDraft({
      ...draft,
      renderContext: { ...renderContext, renderOptions: null },
    })).toThrow(FigureDraftError)
    expect(() => readFigureDraft({
      ...draft,
      renderContext: { ...renderContext, renderOptions: { ...renderContext.renderOptions, textClearanceMm: -1 } },
    })).toThrow(FigureDraftError)
    expect(() => readFigureDraft({
      ...draft,
      renderContext: { ...renderContext, renderOptions: { ...renderContext.renderOptions, labelGapMm: 0 } },
    })).toThrow(FigureDraftError)
    expect(() => readFigureDraft({
      ...draft,
      renderContext: { ...renderContext, renderOptions: { ...renderContext.renderOptions, labelGapToleranceMm: -1 } },
    })).toThrow(FigureDraftError)
  })
})
