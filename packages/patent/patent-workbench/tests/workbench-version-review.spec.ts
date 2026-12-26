import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { WORKBENCH_DTO_V2 } from '@deepseek-ai/dsh-patent-core'
import type { DrawingArtifact } from '@deepseek-ai/dsh-patent-core'
import { WorkbenchCaseReader } from '../src/case-reader.ts'
import { PatentWorkbenchService } from '../src/rpc.ts'
import { capabilitiesFor } from '../src/validation.ts'
import {
  buildFixtureFigure,
  prepareWorkbenchCaseRoot,
  readWorkbenchFixture,
} from '../../patent-tools/tests/workbench-fixture-cases.ts'

let root: string

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'dsh-workbench-version-review-'))
  await prepareWorkbenchCaseRoot(root)
}, 120_000)

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('workbench D4 coverage matrix and E2 version review', () => {
  it('builds the coverage matrix from the immutable artifact and marks missing plan as degraded', async () => {
    const reader = new WorkbenchCaseReader(root, { capabilities: { coverageMatrix: true } })
    const matrix = await reader.readCoverageMatrix({
      version: WORKBENCH_DTO_V2,
      caseId: 'utility-model-shell-spring' as never,
      figureId: 'fig-1' as never,
      features: [
        { claimId: 'claim_1', feature: '壳体1支撑弹簧2' },
        { claimId: 'claim_1', feature: '限位套3与弹簧2抵靠' },
        { claimId: 'claim_1', feature: '采用塑料制成', figureNeeded: false },
      ],
    })
    expect(matrix.counts.shown).toBe(2)
    expect(matrix.counts.no_figure_needed).toBe(1)
    expect(matrix.degraded).toContain('未提供 FigurePlan：图号/视图按 PDIR 直接映射，未核对规划范围')
    expect(matrix.complete).toBe(false)
    expect(matrix.rows[0]?.specification?.paragraph).toMatch(/^具体实施方式#/u)
    expect(matrix.rows[0]?.figures[0]?.figureNumber).toBe(1)
    expect(matrix.rows[0]?.evidence.some(item => item.objectKind === 'component')).toBe(true)
    expect(matrix.rows[2]?.figures).toEqual([])
    expect(matrix.summary).toContain('已图示 2')
  })

  it('compares two immutable versions read-only and marks the old receipt stale', async () => {
    const caseId = 'utility-model-shell-spring'
    const reader = new WorkbenchCaseReader(root)
    const oldSnapshot = await reader.readFigureSnapshot(caseId, 'fig-1')
    const fixture = readWorkbenchFixture('utility-model-shell-spring.json')
    const figure = fixture.figures[0]!
    const modified = structuredClone(figure.input)
    const sections = modified['sections'] as { parts: Array<{ outline: number[][] }> }
    sections.parts[0]!.outline[0]![0] = 6
    const rebuilt = await buildFixtureFigure(join(root, caseId), fixture, figure, modified)
    expect(rebuilt.artifactRef).not.toBe(oldSnapshot.artifactRef)
    const review = await reader.compareFigureVersions(caseId, 'fig-1', oldSnapshot.artifactRef)
    expect(review.original.artifactRef).toBe(oldSnapshot.artifactRef)
    expect(review.current.artifactRef).toBe(rebuilt.artifactRef)
    expect(review.technicalChanged).toBe(true)
    expect(review.requiresProfessionalReview).toBe(true)
    expect(review.status).toBe('requires-professional-review')
    expect(review.differences.some(diff => diff.code === 'geometry-element-changed')).toBe(true)
    expect(review.differences.some(diff => diff.code === 'figure-payload-changed')).toBe(true)
    expect(review.previousReceipt).toMatchObject({ status: 'unverified', verified: false, boundToCurrent: false })
    await expect(reader.compareFigureVersions(caseId, 'fig-1', 'bad-ref')).rejects.toMatchObject({
      workbenchError: { code: 'INVALID_INPUT' },
    })
    await expect(reader.compareFigureVersions('missing-case', 'fig-1', oldSnapshot.artifactRef)).rejects.toMatchObject({
      workbenchError: { code: 'CASE_NOT_FOUND' },
    })
    const claimed = await reader.compareFigureVersions(caseId, 'fig-1', oldSnapshot.artifactRef, undefined, undefined, {
      claimedOriginal: [{ subject: 'component', id: 'shell', quote: '原文不存在的新增部件' }, { subject: 'component', id: 'shell', quote: '壳体' }],
      previousReceipt: {
        receiptRef: `figure_review@${'a'.repeat(64)}`,
        semanticDigest: 'b'.repeat(64),
      },
    })
    expect(claimed.claimedOriginalFindings[0]?.status).toBe('not-found')
    expect(claimed.claimedOriginalFindings[1]?.status).not.toBe('unverified')
    expect(claimed.previousReceipt).toMatchObject({ status: 'unverified', verified: false, boundToCurrent: false })
    await expect(reader.compareFigureVersions(caseId, 'fig-1', oldSnapshot.artifactRef, undefined, undefined, {
      claimedOriginal: [{ subject: 'component', id: '', quote: 'x' }],
    })).rejects.toMatchObject({ workbenchError: { code: 'INVALID_INPUT' } })
    await expect(reader.compareFigureVersions(caseId, 'fig-1', oldSnapshot.artifactRef, undefined, undefined, {
      previousReceipt: { receiptRef: '' },
    })).rejects.toMatchObject({ workbenchError: { code: 'INVALID_INPUT' } })
    await expect(reader.compareFigureVersions(caseId, 'fig-1', oldSnapshot.artifactRef, undefined, undefined, {
      previousReceipt: { receiptRef: `figure_review@${'a'.repeat(64)}`, semanticDigest: 'bad' },
    })).rejects.toMatchObject({ workbenchError: { code: 'INVALID_INPUT' } })
  })

  it('validates claimed original entries and previous receipt digests', async () => {
    const caseId = 'utility-model-shell-spring'
    const reader = new WorkbenchCaseReader(root)
    const snapshot = await reader.readFigureSnapshot(caseId, 'fig-1')
    const options = (claimedOriginal: unknown, previousReceipt?: unknown) => ({
      ...(claimedOriginal === undefined ? {} : { claimedOriginal }),
      ...(previousReceipt === undefined ? {} : { previousReceipt }),
    }) as never
    const relationClaim = await reader.compareFigureVersions(
      caseId,
      'fig-1',
      snapshot.artifactRef,
      undefined,
      undefined,
      options([{ subject: 'relation', id: 'r1', quote: '壳体' }]),
    )
    expect(relationClaim.claimedOriginalFindings).toHaveLength(1)
    const invalidClaims = [
      [{ subject: 'figure', id: 'x', quote: 'x' }],
      [{ subject: 'component', id: 1, quote: 'x' }],
      [{ subject: 'component', id: 'shell', quote: 1 }],
      [{ subject: 'component', id: 'shell', quote: ' ' }],
    ]
    for (const claimedOriginal of invalidClaims) {
      await expect(reader.compareFigureVersions(
        caseId,
        'fig-1',
        snapshot.artifactRef,
        undefined,
        undefined,
        options(claimedOriginal),
      )).rejects.toMatchObject({ workbenchError: { code: 'INVALID_INPUT' } })
    }
    const receiptRef = `figure_review@${'a'.repeat(64)}`
    const noDigest = await reader.compareFigureVersions(
      caseId,
      'fig-1',
      snapshot.artifactRef,
      undefined,
      undefined,
      options(undefined, { receiptRef }),
    )
    expect(noDigest.previousReceipt?.status).toBe('unverified')
    const artifactBound = await reader.compareFigureVersions(
      caseId,
      'fig-1',
      snapshot.artifactRef,
      undefined,
      undefined,
      options(undefined, { receiptRef, artifactDigest: snapshot.artifactDigest }),
    )
    expect(artifactBound.previousReceipt).toMatchObject({ status: 'unverified', verified: false })
    await expect(reader.compareFigureVersions(
      caseId,
      'fig-1',
      snapshot.artifactRef,
      undefined,
      undefined,
      options(undefined, { receiptRef, artifactDigest: 'bad' }),
    )).rejects.toMatchObject({ workbenchError: { code: 'INVALID_INPUT' } })
    const verifiedReader = new WorkbenchCaseReader(root, {
      approvals: {
        verify: async request => ({
          receiptRef: request.receiptRef,
          issuer: 'host',
          decision: 'approved' as const,
        }),
      },
    })
    const verified = await verifiedReader.compareFigureVersions(
      caseId,
      'fig-1',
      snapshot.artifactRef,
      undefined,
      undefined,
      options(undefined, { receiptRef }),
    )
    expect(verified.previousReceipt).toMatchObject({ status: 'verified', verified: true, boundToCurrent: true })
  })

  it('reports a verified old receipt as stale when its digest differs from the current version', async () => {
    const caseId = 'utility-model-shell-spring'
    const reader = new WorkbenchCaseReader(root, {
      approvals: {
        verify: async request => ({
          receiptRef: request.receiptRef,
          issuer: 'host',
          decision: 'approved' as const,
        }),
      },
    })
    const oldSnapshot = await reader.readFigureSnapshot(caseId, 'fig-1')
    const fixture = readWorkbenchFixture('utility-model-shell-spring.json')
    const figure = fixture.figures[0]!
    const modified = structuredClone(figure.input)
    const sections = modified['sections'] as {
      parts: Array<{ label: string }>
      relations: Array<{ from: string; to: string }>
    }
    sections.parts[0]!.label = '外壳'
    for (const relation of sections.relations) {
      if (relation.from === '壳体') relation.from = '外壳'
      if (relation.to === '壳体') relation.to = '外壳'
    }
    await buildFixtureFigure(join(root, caseId), fixture, figure, modified)
    const review = await reader.compareFigureVersions(caseId, 'fig-1', oldSnapshot.artifactRef)
    expect(review.current.semanticDigest).not.toBe(review.original.semanticDigest)
    expect(review.previousReceipt).toMatchObject({ status: 'stale', verified: true, boundToCurrent: false })
    await buildFixtureFigure(join(root, caseId), fixture, figure, figure.input)
  })

  it('accepts a verified figure-delivery receipt when the semantic scope throws', async () => {
    const caseId = 'utility-model-shell-spring'
    const receiptRef = `figure_review@${'a'.repeat(64)}`
    const snapshot = await new WorkbenchCaseReader(root).readFigureSnapshot(caseId, 'fig-1')
    const scopes: string[] = []
    const reader = new WorkbenchCaseReader(root, {
      approvals: {
        verify: async (request) => {
          if (request.receiptRef === receiptRef) scopes.push(request.expected.scope)
          if (request.receiptRef === receiptRef && request.expected.scope === 'figure-semantic') {
            throw new Error('semantic verification failed')
          }
          return { receiptRef: request.receiptRef, issuer: 'host', decision: 'approved' as const }
        },
      },
    })
    const review = await reader.compareFigureVersions(
      caseId,
      'fig-1',
      snapshot.artifactRef,
      undefined,
      undefined,
      { previousReceipt: { receiptRef } },
    )
    expect(scopes).toEqual(['figure-semantic', 'figure-delivery'])
    expect(review.previousReceipt).toMatchObject({
      status: 'verified',
      verified: true,
      boundToCurrent: true,
    })
  })

  it('leaves a previous receipt unverified when verification rejects, mismatches, or omits the issuer', async () => {
    const caseId = 'utility-model-shell-spring'
    const receiptRef = `figure_review@${'c'.repeat(64)}`
    const snapshot = await new WorkbenchCaseReader(root).readFigureSnapshot(caseId, 'fig-1')
    const variants = [
      () => ({ receiptRef: `figure_review@${'f'.repeat(64)}`, issuer: 'host', decision: 'approved' as const }),
      (request: { readonly receiptRef: string }) => ({ receiptRef: request.receiptRef, issuer: 'host', decision: 'rejected' as const }),
      (request: { readonly receiptRef: string }) => ({ receiptRef: request.receiptRef, issuer: '   ', decision: 'approved' as const }),
    ]
    for (const variant of variants) {
      const reader = new WorkbenchCaseReader(root, {
        approvals: {
          verify: async request => request.receiptRef === receiptRef
            ? variant(request)
            : { receiptRef: request.receiptRef, issuer: 'host', decision: 'approved' as const },
        },
      })
      const review = await reader.compareFigureVersions(
        caseId,
        'fig-1',
        snapshot.artifactRef,
        undefined,
        undefined,
        { previousReceipt: { receiptRef } },
      )
      expect(review.previousReceipt).toMatchObject({
        status: 'unverified',
        verified: false,
        boundToCurrent: false,
      })
    }
    const throwing = new WorkbenchCaseReader(root, {
      approvals: {
        verify: async (request) => {
          if (request.receiptRef === receiptRef) throw new Error('verification exploded')
          return { receiptRef: request.receiptRef, issuer: 'host', decision: 'approved' as const }
        },
      },
    })
    const review = await throwing.compareFigureVersions(
      caseId,
      'fig-1',
      snapshot.artifactRef,
      undefined,
      undefined,
      { previousReceipt: { receiptRef } },
    )
    expect(review.previousReceipt).toMatchObject({
      status: 'unverified',
      verified: false,
      boundToCurrent: false,
    })
  })

  it('omits the figure-delivery scope when the current snapshot has no SVG digest', async () => {
    const caseId = 'utility-model-shell-spring'
    const receiptRef = `figure_review@${'d'.repeat(64)}`
    const states: Array<{ stripped: boolean }> = []
    class NoSvgDigestReader extends WorkbenchCaseReader {
      protected override async readArtifact(
        caseDir: string,
        caseId: string,
        figureId: string,
        ref: string,
      ): Promise<DrawingArtifact> {
        const artifact = await super.readArtifact(caseDir, caseId, figureId, ref)
        const state = { stripped: false }
        states.push(state)
        const chain = artifact.chain
        const copy = { ...artifact } as DrawingArtifact
        Object.defineProperty(copy, 'chain', {
          enumerable: true,
          configurable: true,
          get: () => state.stripped
            ? { ...chain, deliveredSvgSha256: undefined as never }
            : chain,
        })
        return copy
      }
    }
    const scopes: string[] = []
    const reader = new NoSvgDigestReader(root, {
      approvals: {
        verify: async (request) => {
          scopes.push(request.expected.scope)
          if (request.expected.scope === 'figure-semantic') {
            for (const state of states) state.stripped = true
          }
          return { receiptRef: request.receiptRef, issuer: 'host', decision: 'approved' as const }
        },
      },
    })
    const snapshot = await new WorkbenchCaseReader(root).readFigureSnapshot(caseId, 'fig-1')
    const review = await reader.compareFigureVersions(
      caseId,
      'fig-1',
      snapshot.artifactRef,
      undefined,
      undefined,
      { previousReceipt: { receiptRef } },
    )
    expect(scopes).toContain('figure-semantic')
    expect(scopes).not.toContain('figure-delivery')
    expect(review.original.svgSha256).toBeUndefined()
    expect(review.current.svgSha256).toBeUndefined()
    expect(review.previousReceipt).toMatchObject({
      status: 'verified',
      verified: true,
      boundToCurrent: true,
    })
  })

  it('reports opt-in D4 and mechanical capabilities and exposes both Remote methods', async () => {
    const defaults = capabilitiesFor(false)
    expect(defaults.find(item => item.name === 'd4-coverage-matrix')?.available).toBe(false)
    expect(defaults.find(item => item.name === 'mechanical-structure')?.available).toBe(false)
    expect(defaults.find(item => item.name === 'mechanical-assembly')?.available).toBe(false)
    const refused = new WorkbenchCaseReader(root)
    await expect(refused.readCoverageMatrix({
      version: WORKBENCH_DTO_V2,
      caseId: 'utility-model-shell-spring' as never,
      figureId: 'fig-1' as never,
      features: [],
    })).rejects.toMatchObject({ workbenchError: { code: 'OPERATION_NOT_ALLOWED' } })
    const enabled = capabilitiesFor(true, {
      coverageMatrix: true,
      mechanicalStructure: true,
      mechanicalAssembly: true,
    })
    expect(enabled.filter(item => item.available).map(item => item.name)).toEqual([
      'read-only',
      'cad-source-review-threads',
      'restricted-edit',
      'd4-coverage-matrix',
      'mechanical-structure',
      'mechanical-assembly',
    ])

    const ctx = new Context()
    try {
      await ctx.plugin(PatentWorkbenchService, {
        caseRoot: root,
        coverageMatrix: true,
        mechanicalStructure: true,
        mechanicalAssembly: true,
      })
      const service = ctx.get('patentWorkbench') as PatentWorkbenchService
      const signal = new AbortController().signal
      const summary = await service.readCaseSummary('utility-model-shell-spring', signal)
      expect(summary.capabilities.find(item => item.name === 'd4-coverage-matrix')?.available).toBe(true)
      expect(summary.capabilities.find(item => item.name === 'mechanical-structure')?.available).toBe(true)
      expect(summary.capabilities.find(item => item.name === 'mechanical-assembly')?.available).toBe(true)
      const matrix = await service.readCoverageMatrix({
        version: WORKBENCH_DTO_V2,
        caseId: 'utility-model-shell-spring' as never,
        figureId: 'fig-1' as never,
        features: [{ claimId: 'claim_1', feature: '壳体1支撑弹簧2' }],
      }, signal)
      expect(matrix.rows[0]?.status).toBe('shown')
      const snapshot = await service.readFigureSnapshot('utility-model-shell-spring', 'fig-1', signal)
      const review = await service.compareFigureVersions({
        version: WORKBENCH_DTO_V2,
        caseId: 'utility-model-shell-spring' as never,
        figureId: 'fig-1' as never,
        originalRef: snapshot.artifactRef,
      }, signal)
      expect(review.status).toBe('unchanged')
      const withExtras = await service.compareFigureVersions({
        version: WORKBENCH_DTO_V2,
        caseId: 'utility-model-shell-spring' as never,
        figureId: 'fig-1' as never,
        originalRef: snapshot.artifactRef,
        claimedOriginal: [{ subject: 'component', id: 'shell', quote: '壳体' }],
        previousReceipt: { receiptRef: `figure_review@${'a'.repeat(64)}` },
      }, signal)
      expect(withExtras.claimedOriginalFindings).toHaveLength(1)
      expect(withExtras.previousReceipt).toBeDefined()
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
