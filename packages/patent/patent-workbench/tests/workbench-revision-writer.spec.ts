import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { WORKBENCH_DTO_V2 } from '@deepseek-ai/dsh-patent-core'
import type {
  AnnotationPatchOp,
  AnnotationPatchRequest,
  AnnotationPatchResult,
  DrawingArtifact,
  FigureCaseSnapshot,
} from '@deepseek-ai/dsh-patent-core'
import { createApprovalReceiptVerifier } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import { WorkbenchCaseReader } from '../src/case-reader.ts'
import {
  officeForStyle,
  rememberRevisionCommandResult,
  WorkbenchRevisionWriter,
  type RevisionCommandReplayEntry,
} from '../src/revision-writer.ts'
import { PatentWorkbenchService } from '../src/rpc.ts'
import type { RevisionApprovalRequest } from '../src/types.ts'
import {
  FIXTURE_APPROVAL_ISSUER,
  FIXTURE_APPROVAL_KEY,
  prepareWorkbenchCaseRoot,
} from '../../patent-tools/tests/workbench-fixture-cases.ts'

const CASE = 'utility-model-shell-spring'
const FIGURE = 'fig-1'
const VIEW = 'view:fig-1'
const LABEL_0 = 'ann:fig-1:label:0'
const LABEL_1 = 'ann:fig-1:label:1'
const ANCHOR_0 = 'anchor:view:fig-1:section_part_fig-1_0:0'
const ANCHOR_1 = 'anchor:view:fig-1:section_part_fig-1_1:0'

const tempRoots: string[] = []
let requestCounter = 0

function tempRoot(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempRoots.push(dir)
  return dir
}

afterAll(() => {
  for (const dir of tempRoots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function treeDigest(root: string): string {
  const hash = createHash('sha256')
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name)
      const info = statSync(path)
      if (info.isDirectory()) {
        walk(path)
      } else {
        hash.update(path.slice(root.length))
        hash.update(readFileSync(path))
        hash.update(String(info.size))
      }
    }
  }
  walk(root)
  return hash.digest('hex')
}

function verifier() {
  return createApprovalReceiptVerifier({
    trustedIssuers: [FIXTURE_APPROVAL_ISSUER],
    signatureKey: FIXTURE_APPROVAL_KEY,
  })
}

function makeReader(root: string, restrictedEdit = true, withApprovals = true): WorkbenchCaseReader {
  return new WorkbenchCaseReader(root, {
    restrictedEdit,
    ...(withApprovals ? { approvals: verifier() } : {}),
  })
}

function makeWriter(
  root: string,
  reader: WorkbenchCaseReader,
  options: {
    readonly restrictedEdit?: boolean
    readonly approvalIssuer?: string
    readonly approvalKey?: string
  } = {},
): WorkbenchRevisionWriter {
  return new WorkbenchRevisionWriter(root, reader, {
    restrictedEdit: options.restrictedEdit ?? true,
    approvalIssuer: options.approvalIssuer ?? FIXTURE_APPROVAL_ISSUER,
    approvalKey: options.approvalKey ?? FIXTURE_APPROVAL_KEY,
    now: () => new Date('2026-12-18T01:02:03.000Z'),
  })
}

function patchRequest(
  snapshot: FigureCaseSnapshot,
  ops: readonly AnnotationPatchOp[],
  overrides: Partial<AnnotationPatchRequest> = {},
): AnnotationPatchRequest {
  requestCounter += 1
  const artifactRef = overrides.artifactRef ?? snapshot.artifactRef
  const artifactDigest = overrides.artifactDigest ?? snapshot.artifactDigest
  return {
    version: WORKBENCH_DTO_V2,
    requestId: `req-${String(requestCounter)}`,
    caseId: snapshot.caseId,
    figureId: snapshot.figureId,
    artifactRef,
    artifactDigest,
    svgSha256: snapshot.svgSha256,
    patch: {
      version: 1,
      artifactRef,
      artifactDigest,
      ops,
      unresolved: [],
    },
    ...overrides,
  }
}

function approvalRequest(snapshot: FigureCaseSnapshot): RevisionApprovalRequest {
  requestCounter += 1
  return {
    version: WORKBENCH_DTO_V2,
    requestId: `approve-${String(requestCounter)}`,
    caseId: snapshot.caseId,
    figureId: snapshot.figureId,
    artifactRef: snapshot.artifactRef,
    artifactDigest: snapshot.artifactDigest,
    semanticDigest: snapshot.pdir.semanticDigest,
    reviewer: 'fixture-reviewer',
  }
}

function moveLabel(label: string, xMm: number, yMm: number): AnnotationPatchOp {
  return {
    op: 'move-annotation',
    annotationId: label as never,
    to: { viewId: VIEW as never, positionHintMm: { xMm, yMm } },
  }
}

function moveAnchor(label: string, anchorId: string): AnnotationPatchOp {
  return {
    op: 'move-annotation',
    annotationId: label as never,
    to: { viewId: VIEW as never, anchorId },
  }
}

function pointerPath(root: string): string {
  return join(root, CASE, 'figure-sources', 'current', 'fig1.json')
}

function readPointer(root: string): Record<string, unknown> {
  return JSON.parse(readFileSync(pointerPath(root), 'utf8')) as Record<string, unknown>
}

async function serviceFor(root: string): Promise<{ ctx: Context; service: PatentWorkbenchService }> {
  const ctx = new Context()
  await ctx.use(PatentWorkbenchService, {
    caseRoot: root,
    restrictedEdit: true,
    approvalIssuer: FIXTURE_APPROVAL_ISSUER,
    approvalKey: FIXTURE_APPROVAL_KEY,
  })
  return { ctx, service: ctx.get('patentWorkbench') as PatentWorkbenchService }
}

describe('WorkbenchRevisionWriter', () => {
  it('moves a label through the Solver, recomputes checks, keeps the old version readable, and re-approves with a new receipt', async () => {
    const root = tempRoot('dsh-workbench-revision-')
    await prepareWorkbenchCaseRoot(root, ['utility-model-shell-spring.json'])
    const reader = makeReader(root)
    const writer = makeWriter(root, reader)
    const base = await reader.readFigureSnapshot(CASE, FIGURE)
    const baseMedia = await reader.readFigureMedia(CASE, FIGURE)
    expect(base.pdir.semantic.document.semanticConfirmation).toBeDefined()

    const applied = await writer.applyAnnotationPatch(patchRequest(base, [moveLabel(LABEL_0, 20, 62)]))
    expect(applied.status).toBe('awaiting-approval')
    expect(applied.error).toBeUndefined()
    expect(applied.approvalRequired).toBe(true)
    expect(applied.invalidatesApproval).toBe(true)
    expect(applied.artifactRef).not.toBe(base.artifactRef)
    expect(applied.artifactDigest).not.toBe(base.artifactDigest)
    const shadow = applied.snapshot
    expect(shadow).toBeDefined()
    if (shadow === undefined) throw new Error('missing shadow snapshot')
    expect(shadow.artifactRef).toBe(applied.artifactRef)
    expect(shadow.artifactDigest).toBe(applied.artifactDigest)
    expect(shadow.svgSha256).not.toBe(base.svgSha256)
    expect(shadow.pdir.semantic.document.semanticConfirmation).toBeUndefined()
    expect(shadow.checks.renderCheck.status).toBe('failed')
    expect(shadow.checks.evidenceCheck.status).toBe('not_assessed')
    const numeral = shadow.pdir.geometry?.elements.find(element =>
      element.owner.kind === 'annotation' && String(element.owner.id) === LABEL_0 && element.shape.kind === 'text')
    expect(numeral?.shape.kind === 'text' ? numeral.shape.origin : undefined).toEqual({ xMm: 20, yMm: 62 })
    const leader = shadow.pdir.geometry?.elements.find(element =>
      element.owner.kind === 'annotation' && String(element.owner.id) === LABEL_0 && element.role === 'leader')
    expect(leader?.shape.kind === 'line' ? leader.shape.from : undefined).toEqual({ xMm: 28, yMm: 36.8 })

    const versions = await reader.listFigureVersions(CASE, FIGURE)
    expect(versions.map(version => ({ ref: version.artifactRef, current: version.current }))).toEqual([
      { ref: shadow.artifactRef, current: true },
      { ref: base.artifactRef, current: false },
    ])
    const historical = await reader.readFigureVersionSnapshot(CASE, FIGURE, base.artifactRef)
    expect(historical.artifactDigest).toBe(base.artifactDigest)
    expect(historical.svgSha256).toBe(base.svgSha256)
    const historicalMedia = await reader.readFigureVersionMedia(CASE, FIGURE, base.artifactRef)
    expect(historicalMedia.svgText).toBe(baseMedia.svgText)

    const approval = await writer.approveRevision(approvalRequest(shadow))
    expect(approval.status).toBe('applied')
    expect(approval.error).toBeUndefined()
    expect(approval.approvalRequired).toBe(false)
    expect(approval.artifactRef).not.toBe(shadow.artifactRef)
    const approved = approval.snapshot
    expect(approved).toBeDefined()
    if (approved === undefined) throw new Error('missing approved snapshot')
    const confirmation = approved.pdir.semantic.document.semanticConfirmation
    expect(confirmation).toMatchObject({
      status: 'approved',
      semanticDigest: shadow.pdir.semanticDigest,
    })
    expect(confirmation?.approvalReceiptRef).toMatch(/^figure_review@[0-9a-f]{64}$/u)
    expect(approved.checks.evidenceCheck.status).toBe('passed')
    expect(await reader.readFigureVersionMedia(CASE, FIGURE, base.artifactRef)).toEqual(historicalMedia)

    const oldReceiptRef = base.pdir.semantic.document.semanticConfirmation?.approvalReceiptRef
    expect(oldReceiptRef).toBeDefined()
    const oldReceiptVerification = await verifier().verify({
      caseDir: join(root, CASE),
      receiptRef: oldReceiptRef as string,
      caseId: base.caseId,
      expected: { scope: 'figure-semantic', semanticDigest: shadow.pdir.semanticDigest },
    }).catch((error: unknown) => error)
    expect(oldReceiptVerification).toMatchObject({ code: 'digest-mismatch' })
    await expect(verifier().verify({
      caseDir: join(root, CASE),
      receiptRef: confirmation?.approvalReceiptRef as string,
      caseId: approved.caseId,
      expected: { scope: 'figure-semantic', semanticDigest: approved.pdir.semanticDigest },
    })).resolves.toMatchObject({ decision: 'approved' })

    const retried = await writer.approveRevision(approvalRequest(shadow))
    expect(retried.status).toBe('stale')
    expect(retried.error?.code).toBe('STALE_VERSION')
    const idempotent = await writer.approveRevision(approvalRequest(approved))
    expect(idempotent.status).toBe('applied')
    expect(idempotent.snapshot?.artifactRef).toBe(approved.artifactRef)
  })

  it('applies anchor moves, relabel, view rename, and numeral-group removal in one restricted revision', async () => {
    const root = tempRoot('dsh-workbench-revision-ops-')
    await prepareWorkbenchCaseRoot(root, ['utility-model-shell-spring.json'])
    const reader = makeReader(root)
    const writer = makeWriter(root, reader)
    const base = await reader.readFigureSnapshot(CASE, FIGURE)
    const ops: AnnotationPatchOp[] = [
      moveAnchor(LABEL_0, ANCHOR_0),
      { op: 'relabel', componentId: 'section_part_fig-1_0' as never, name: '外壳' },
      { op: 'set-view-name', viewId: VIEW as never, name: '整体外观图' },
      { op: 'remove-numeral', groupId: LABEL_1 as never },
    ]
    const applied = await writer.applyAnnotationPatch(patchRequest(base, ops))
    expect(applied.status).toBe('awaiting-approval')
    const snapshot = applied.snapshot
    expect(snapshot).toBeDefined()
    if (snapshot === undefined) throw new Error('missing snapshot')
    const figure = snapshot.pdir.semantic.figures.find(candidate => candidate.id === FIGURE)
    expect(figure?.components).toBeDefined()
    expect(figure?.views[0]?.name).toBe('整体外观图')
    expect(snapshot.pdir.semantic.document.components.find(component =>
      String(component.id) === 'section_part_fig-1_0')?.name).toBe('外壳')
    expect(figure?.annotations.some(annotation => String(annotation.id) === LABEL_1)).toBe(false)
    expect(figure?.annotations.find(annotation => String(annotation.id) === LABEL_0)?.target).toMatchObject({
      kind: 'component',
      anchorId: ANCHOR_0,
    })
    expect(snapshot.svgSha256).not.toBe(base.svgSha256)
    expect(snapshot.checks.annotationCheck.status).toBeDefined()
    expect(snapshot.checks.analysisComparison.status).toBeDefined()
  })

  it('rejects stale bindings, invalid operations, anchors, names, narrow moves, and disabled editing with zero writes', async () => {
    const root = tempRoot('dsh-workbench-revision-invalid-')
    await prepareWorkbenchCaseRoot(root, ['utility-model-shell-spring.json'])
    const reader = makeReader(root)
    const writer = makeWriter(root, reader)
    const base = await reader.readFigureSnapshot(CASE, FIGURE)
    const before = treeDigest(root)
    const cases: readonly (readonly [AnnotationPatchRequest, AnnotationPatchResult['status'], string])[] = [
      [patchRequest(base, [moveLabel(LABEL_0, 20, 62)], {
        artifactDigest: '0'.repeat(64),
      }), 'stale', 'STALE_VERSION'],
      [patchRequest(base, [moveLabel(LABEL_0, 20, 62)], {
        svgSha256: '0'.repeat(64),
      }), 'stale', 'STALE_VERSION'],
      [patchRequest(base, [moveLabel(LABEL_0, 20, 62), moveLabel(LABEL_0, 22, 62)]), 'rejected', 'INVALID_INPUT'],
      [patchRequest(base, [moveAnchor(LABEL_0, ANCHOR_1)]), 'rejected', 'INVALID_ANCHOR'],
      [patchRequest(base, [moveAnchor(LABEL_0, 'anchor:missing:0')]), 'rejected', 'INVALID_ANCHOR'],
      [patchRequest(base, [{ op: 'relabel', componentId: 'section_part_fig-1_0' as never, name: '  ' }]), 'rejected', 'EMPTY_NAME'],
      [patchRequest(base, [{ op: 'set-view-name', viewId: VIEW as never, name: '' }]), 'rejected', 'EMPTY_NAME'],
      [patchRequest(base, [{ op: 'remove-numeral', groupId: 'missing-group' as never }]), 'rejected', 'OPERATION_NOT_ALLOWED'],
      [patchRequest(base, []), 'rejected', 'INVALID_INPUT'],
      [patchRequest(base, [moveLabel(LABEL_0, 20, 62)], { mode: 'narrow' }), 'rejected', 'OPERATION_NOT_ALLOWED'],
      [(() => {
        const request = patchRequest(base, [moveLabel(LABEL_0, 20, 62)])
        return {
          ...request,
          patch: { ...request.patch, unresolved: [{ markId: 'm1', reason: 'target-ambiguous' as const }] },
        }
      })(), 'rejected', 'INVALID_INPUT'],
    ]
    for (const [request, expectedStatus, expectedCode] of cases) {
      const result = await writer.applyAnnotationPatch(request)
      expect(result.status, JSON.stringify(result)).toBe(expectedStatus)
      expect(result.error?.code, JSON.stringify(result)).toBe(expectedCode)
      expect(treeDigest(root)).toBe(before)
    }
    const disabledReader = makeReader(root, false)
    const disabledWriter = makeWriter(root, disabledReader, { restrictedEdit: false })
    const disabled = await disabledWriter.applyAnnotationPatch(patchRequest(base, [moveLabel(LABEL_0, 20, 62)]))
    expect(disabled).toMatchObject({ status: 'rejected', error: { code: 'OPERATION_NOT_ALLOWED' } })
    const disabledApproval = await disabledWriter.approveRevision(approvalRequest(base))
    expect(disabledApproval).toMatchObject({ status: 'rejected', error: { code: 'OPERATION_NOT_ALLOWED' } })
    expect(treeDigest(root)).toBe(before)
  })

  it('rejects narrow relabel approval qualification while keeping the shadow version readable', async () => {
    const root = tempRoot('dsh-workbench-revision-narrow-')
    await prepareWorkbenchCaseRoot(root, ['utility-model-shell-spring.json'])
    const reader = makeReader(root)
    const writer = makeWriter(root, reader)
    const base = await reader.readFigureSnapshot(CASE, FIGURE)
    const applied = await writer.applyAnnotationPatch(patchRequest(base, [
      { op: 'relabel', componentId: 'section_part_fig-1_0' as never, name: '外壳' },
    ], { mode: 'narrow' }))
    expect(applied.status).toBe('awaiting-approval')
    expect(readPointer(root)['deliveryEligible']).toBe(false)
    const approval = await writer.approveRevision(approvalRequest(applied.snapshot as FigureCaseSnapshot))
    expect(approval).toMatchObject({ status: 'rejected', error: { code: 'OPERATION_NOT_ALLOWED' } })
    const current = await reader.readFigureSnapshot(CASE, FIGURE)
    expect(current.artifactRef).toBe(applied.snapshot?.artifactRef)
    expect(current.pdir.semantic.document.semanticConfirmation).toBeUndefined()
    expect((await reader.readFigureVersionSnapshot(CASE, FIGURE, base.artifactRef)).artifactRef).toBe(base.artifactRef)
  })

  it('serializes concurrent submissions on one base so the later one gets stale and the winner stays current', async () => {
    const root = tempRoot('dsh-workbench-revision-concurrent-')
    await prepareWorkbenchCaseRoot(root, ['utility-model-shell-spring.json'])
    const reader = makeReader(root)
    const writer = makeWriter(root, reader)
    const base = await reader.readFigureSnapshot(CASE, FIGURE)
    const [first, second] = await Promise.all([
      writer.applyAnnotationPatch(patchRequest(base, [moveLabel(LABEL_0, 20, 62)])),
      writer.applyAnnotationPatch(patchRequest(base, [moveLabel(LABEL_0, 24, 64)])),
    ])
    const statuses = [first.status, second.status].sort()
    expect(statuses).toEqual(['awaiting-approval', 'stale'])
    const winner = first.status === 'awaiting-approval' ? first : second
    const loser = first.status === 'stale' ? first : second
    expect(loser.error?.code).toBe('STALE_VERSION')
    const current = await reader.readFigureSnapshot(CASE, FIGURE)
    expect(current.artifactRef).toBe(winner.artifactRef)
    expect((await reader.listFigureVersions(CASE, FIGURE))).toHaveLength(2)
    const recovered = await writer.applyAnnotationPatch(patchRequest(current, [moveLabel(LABEL_1, 40, 62)]))
    expect(recovered.status).toBe('awaiting-approval')
  })

  it('replays identical requestId results once, rejects reuse with a different payload, and tolerates snapshot read failure after commit', async () => {
    const root = tempRoot('dsh-workbench-revision-idempotent-')
    await prepareWorkbenchCaseRoot(root, ['utility-model-shell-spring.json'])
    const reader = makeReader(root)
    const writer = makeWriter(root, reader)
    const base = await reader.readFigureSnapshot(CASE, FIGURE)
    const request = patchRequest(base, [moveLabel(LABEL_0, 20, 62)])
    const first = await writer.applyAnnotationPatch(request)
    expect(first.status).toBe('awaiting-approval')
    const replay = await writer.applyAnnotationPatch(request)
    expect(replay).toMatchObject({ status: 'awaiting-approval', artifactRef: first.artifactRef })
    expect((await reader.listFigureVersions(CASE, FIGURE))).toHaveLength(2)
    const conflicting = await writer.applyAnnotationPatch({
      ...request,
      patch: { ...request.patch, ops: [moveLabel(LABEL_0, 24, 64)] },
    })
    expect(conflicting).toMatchObject({ status: 'conflict', error: { code: 'CONFLICT' } })

    const freshWriter = makeWriter(root, reader)
    const current = await reader.readFigureSnapshot(CASE, FIGURE)
    const nextRequest = patchRequest(current, [moveLabel(LABEL_1, 30, 62)])
    vi.spyOn(reader, 'readFigureSnapshot').mockRejectedValueOnce(new Error('snapshot offline'))
    const committed = await freshWriter.applyAnnotationPatch(nextRequest)
    expect(committed.status).toBe('awaiting-approval')
    expect(committed.snapshot).toBeUndefined()
    expect((await reader.readFigureSnapshot(CASE, FIGURE)).artifactRef).toBe(committed.artifactRef)
  })

  it('retries after a partial source conflict without publishing a half-built version and keeps the old version readable', async () => {
    const probeRoot = tempRoot('dsh-workbench-revision-probe-')
    await prepareWorkbenchCaseRoot(probeRoot, ['utility-model-shell-spring.json'])
    const probeReader = makeReader(probeRoot)
    const probeWriter = makeWriter(probeRoot, probeReader)
    const probeBase = await probeReader.readFigureSnapshot(CASE, FIGURE)
    const probeResult = await probeWriter.applyAnnotationPatch(patchRequest(probeBase, [moveLabel(LABEL_0, 20, 62)]))
    expect(probeResult.status).toBe('awaiting-approval')
    const probeSources = readPointer(probeRoot)['sources'] as { geometry: { ref: string } }

    const failureRoot = tempRoot('dsh-workbench-revision-fail-')
    await prepareWorkbenchCaseRoot(failureRoot, ['utility-model-shell-spring.json'])
    const reader = makeReader(failureRoot)
    const writer = makeWriter(failureRoot, reader)
    const base = await reader.readFigureSnapshot(CASE, FIGURE)
    const request = patchRequest(base, [moveLabel(LABEL_0, 20, 62)])
    const geometryPath = join(failureRoot, CASE, probeSources.geometry.ref)
    mkdirSync(join(geometryPath, '..'), { recursive: true })
    writeFileSync(geometryPath, '{"corrupt":true}', 'utf8')
    chmodSync(geometryPath, 0o444)
    const conflict = await writer.applyAnnotationPatch(request)
    expect(conflict).toMatchObject({ status: 'conflict', error: { code: 'CONFLICT' } })
    expect(readPointer(failureRoot)['artifactRef']).toBe(base.artifactRef)
    expect((await reader.readFigureSnapshot(CASE, FIGURE)).artifactRef).toBe(base.artifactRef)
    expect((await reader.listFigureVersions(CASE, FIGURE))).toHaveLength(1)
    chmodSync(geometryPath, 0o644)
    rmSync(geometryPath)
    const retried = await writer.applyAnnotationPatch(request)
    expect(retried.status).toBe('awaiting-approval')
    expect((await reader.readFigureSnapshot(CASE, FIGURE)).artifactRef).toBe(retried.artifactRef)
  })

  it('aborts a queued command when cancellation arrives before its turn', async () => {
    const root = tempRoot('dsh-workbench-revision-queue-abort-')
    await prepareWorkbenchCaseRoot(root, ['utility-model-shell-spring.json'])
    const reader = makeReader(root)
    const writer = makeWriter(root, reader)
    const base = await reader.readFigureSnapshot(CASE, FIGURE)
    const first = writer.applyAnnotationPatch(patchRequest(base, [moveLabel(LABEL_0, 20, 62)]))
    const controller = new AbortController()
    const queued = writer.applyAnnotationPatch(patchRequest(base, [moveLabel(LABEL_0, 24, 64)]), controller.signal)
    controller.abort()
    await expect(queued).rejects.toMatchObject({ name: 'AbortError' })
    expect((await first).status).toBe('awaiting-approval')
  })

  it('bounds the replay cache and derives style offices', () => {
    const cache = new Map<string, RevisionCommandReplayEntry>()
    const result = {
      version: WORKBENCH_DTO_V2,
      requestId: 'req-cache',
      status: 'awaiting-approval',
      artifactRef: `drawing_artifact@${'a'.repeat(64)}`,
      artifactDigest: 'b'.repeat(64),
      approvalRequired: true,
      invalidatesApproval: true,
    } satisfies AnnotationPatchResult
    rememberRevisionCommandResult(cache, 'key-0', 'fp-0', result)
    expect(cache.size).toBe(1)
    for (let index = 1; index < 200; index += 1) {
      rememberRevisionCommandResult(cache, `key-${String(index)}`, `fp-${String(index)}`, result)
    }
    expect(cache.size).toBe(200)
    expect(cache.has('key-0')).toBe(true)
    rememberRevisionCommandResult(cache, 'key-200', 'fp-200', result)
    expect(cache.size).toBe(200)
    expect(cache.has('key-0')).toBe(false)
    expect(cache.has('key-200')).toBe(true)

    const style = (
      id: string,
      chain: readonly { readonly id: string; readonly version: number }[] = [],
    ): DrawingArtifact['styleRef'] => ({
      id,
      version: 1,
      digest: 'c'.repeat(64),
      chain,
      overrides: [],
    })
    expect(officeForStyle(style('pct.general'))).toBe('pct')
    expect(officeForStyle(style('uspto.general'))).toBe('uspto')
    expect(officeForStyle(style('cnipa.general'))).toBe('cnipa')
    expect(officeForStyle(style('custom', [{ id: 'pct.general', version: 1 }]))).toBe('pct')
    expect(officeForStyle(style('custom', [{ id: 'uspto.general', version: 1 }]))).toBe('uspto')
  })

  it('rejects aborted commands before writing and keeps the shadow revision pending when approval config is missing', async () => {
    const root = tempRoot('dsh-workbench-revision-abort-')
    await prepareWorkbenchCaseRoot(root, ['utility-model-shell-spring.json'])
    const reader = makeReader(root)
    const writer = makeWriter(root, reader)
    const base = await reader.readFigureSnapshot(CASE, FIGURE)
    const before = treeDigest(root)
    const controller = new AbortController()
    controller.abort()
    await expect(writer.applyAnnotationPatch(patchRequest(base, [moveLabel(LABEL_0, 20, 62)]), controller.signal))
      .rejects.toMatchObject({ name: 'AbortError' })
    expect(treeDigest(root)).toBe(before)

    const noApprovalWriter = makeWriter(root, reader, { approvalIssuer: '', approvalKey: '' })
    const applied = await noApprovalWriter.applyAnnotationPatch(patchRequest(base, [moveLabel(LABEL_0, 20, 62)]))
    expect(applied.status).toBe('awaiting-approval')
    const shadow = applied.snapshot as FigureCaseSnapshot
    const abortApproval = new AbortController()
    abortApproval.abort()
    await expect(noApprovalWriter.approveRevision(approvalRequest(shadow), abortApproval.signal))
      .rejects.toMatchObject({ name: 'AbortError' })
    const missing = await noApprovalWriter.approveRevision(approvalRequest(shadow))
    expect(missing).toMatchObject({ status: 'rejected', error: { code: 'APPROVAL_REQUIRED' } })
    const current = await reader.readFigureSnapshot(CASE, FIGURE)
    expect(current.artifactRef).toBe(shadow.artifactRef)
    expect(current.pdir.semantic.document.semanticConfirmation).toBeUndefined()
    expect((await reader.readFigureVersionSnapshot(CASE, FIGURE, base.artifactRef)).artifactRef).toBe(base.artifactRef)

    const approval = await writer.approveRevision(approvalRequest(shadow))
    expect(approval.status).toBe('applied')
  })

  it('exposes edit and approval commands through the Remote service and maps cancellation to gateway/cancelled', async () => {
    const root = tempRoot('dsh-workbench-revision-rpc-')
    await prepareWorkbenchCaseRoot(root, ['utility-model-shell-spring.json'])
    const { ctx, service } = await serviceFor(root)
    try {
      const summary = await service.readCaseSummary(CASE, new AbortController().signal)
      expect(summary.capabilities.find(capability => capability.name === 'restricted-edit')?.available).toBe(true)
      const base = await service.readFigureSnapshot(CASE, FIGURE, new AbortController().signal)
      const request = patchRequest(base, [moveLabel(LABEL_0, 20, 62)])
      const applied = await service.applyAnnotationPatch(request, new AbortController().signal)
      expect(applied.status).toBe('awaiting-approval')
      const approval = await service.approveRevision(approvalRequest(applied.snapshot as FigureCaseSnapshot), new AbortController().signal)
      expect(approval.status).toBe('applied')

      const aborted = new AbortController()
      aborted.abort()
      const cancelled = await service.applyAnnotationPatch(
        patchRequest(base, [moveLabel(LABEL_1, 20, 62)]),
        aborted.signal,
      ).catch((error: unknown) => error)
      expect(remoteErrorOf(cancelled)).toMatchObject({ code: 'gateway/cancelled' })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('fails loud when restrictedEdit is enabled without both approval signer fields', async () => {
    const root = tempRoot('dsh-workbench-revision-config-')
    const ctx = new Context()
    try {
      await expect(ctx.use(PatentWorkbenchService, {
        caseRoot: root,
        restrictedEdit: true,
      })).rejects.toThrow(/approvalIssuer/u)
      await expect(ctx.use(PatentWorkbenchService, {
        caseRoot: root,
        restrictedEdit: true,
        approvalIssuer: ' ',
        approvalKey: 'key',
      })).rejects.toThrow(/approvalIssuer|approvalKey/u)
      await expect(ctx.use(PatentWorkbenchService, {
        caseRoot: root,
        approvalIssuer: 'issuer',
        approvalKey: '\t',
      })).rejects.toThrow(/approvalIssuer|approvalKey/u)
      const reader = makeReader(root)
      expect(() => makeWriter(root, reader, { approvalIssuer: ' ', approvalKey: 'key' }))
        .toThrow(/approvalIssuer|approvalKey/u)
      expect(() => makeWriter(root, reader, { approvalIssuer: 'issuer', approvalKey: ' ' }))
        .toThrow(/approvalIssuer|approvalKey/u)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('validates request ids, patch bindings, reviewer text, rootless writers, and missing figures or style digests', async () => {
    const root = tempRoot('dsh-workbench-revision-validation-')
    await prepareWorkbenchCaseRoot(root, ['utility-model-shell-spring.json'])
    const reader = makeReader(root)
    const writer = makeWriter(root, reader)
    const base = await reader.readFigureSnapshot(CASE, FIGURE)
    const invalidId = await writer.applyAnnotationPatch({
      ...patchRequest(base, [moveLabel(LABEL_0, 20, 62)]),
      requestId: 'bad id',
    })
    expect(invalidId).toMatchObject({ status: 'rejected', error: { code: 'INVALID_INPUT' } })
    const request = patchRequest(base, [moveLabel(LABEL_0, 20, 62)])
    const mismatchedPatch = await writer.applyAnnotationPatch({
      ...request,
      patch: { ...request.patch, artifactRef: `drawing_artifact@${'c'.repeat(64)}` },
    })
    expect(mismatchedPatch).toMatchObject({ status: 'stale', error: { code: 'STALE_VERSION' } })
    const blankReviewer = await writer.approveRevision({ ...approvalRequest(base), reviewer: '   ' })
    expect(blankReviewer).toMatchObject({ status: 'rejected', error: { code: 'INVALID_INPUT' } })
    const longReviewer = await writer.approveRevision({ ...approvalRequest(base), reviewer: 'x'.repeat(201) })
    expect(longReviewer).toMatchObject({ status: 'rejected', error: { code: 'INVALID_INPUT' } })

    const rootless = new WorkbenchRevisionWriter(undefined, reader, { restrictedEdit: true })
    expect(await rootless.applyAnnotationPatch(patchRequest(base, [moveLabel(LABEL_0, 20, 62)]))).toMatchObject({
      status: 'rejected',
      error: { code: 'CASE_NOT_FOUND' },
    })
    const blankRoot = new WorkbenchRevisionWriter('   ', reader, { restrictedEdit: true })
    expect(await blankRoot.applyAnnotationPatch(patchRequest(base, [moveLabel(LABEL_0, 20, 62)]))).toMatchObject({
      status: 'rejected',
      error: { code: 'CASE_NOT_FOUND' },
    })

    const context = await reader.readCurrentRevisionContext(CASE, FIGURE)
    vi.spyOn(reader, 'readCurrentRevisionContext').mockResolvedValueOnce({
      ...context,
      artifact: { ...context.artifact, pdir: { ...context.artifact.pdir, figures: [] } },
    })
    expect(await writer.applyAnnotationPatch(patchRequest(base, [moveLabel(LABEL_0, 20, 62)]))).toMatchObject({
      status: 'rejected',
      error: { code: 'ARTIFACT_UNREADABLE' },
    })
    const styleContext = await reader.readCurrentRevisionContext(CASE, FIGURE)
    vi.spyOn(reader, 'readCurrentRevisionContext').mockResolvedValueOnce({
      ...styleContext,
      artifact: {
        ...styleContext.artifact,
        styleRef: { ...styleContext.artifact.styleRef, digest: '0'.repeat(64) },
      },
    })
    expect(await writer.applyAnnotationPatch(patchRequest(base, [moveLabel(LABEL_0, 20, 62)]))).toMatchObject({
      status: 'rejected',
      error: { code: 'INVALID_INPUT' },
    })
  })

  it('rejects semantic digest mismatches, invalid existing approval receipts, and handles snapshot failures and default reviewers', async () => {
    const root = tempRoot('dsh-workbench-revision-approval-')
    await prepareWorkbenchCaseRoot(root, ['utility-model-shell-spring.json'])
    const reader = makeReader(root)
    const writer = makeWriter(root, reader)
    const base = await reader.readFigureSnapshot(CASE, FIGURE)
    const semanticMismatch = await writer.approveRevision({
      ...approvalRequest(base),
      semanticDigest: '0'.repeat(64),
    })
    expect(semanticMismatch).toMatchObject({ status: 'stale', error: { code: 'STALE_VERSION' } })
    const wrongKeyWriter = makeWriter(root, reader, { approvalKey: 'wrong-key' })
    const badExisting = await wrongKeyWriter.approveRevision(approvalRequest(base))
    expect(badExisting).toMatchObject({ status: 'rejected', error: { code: 'APPROVAL_REQUIRED' } })
    vi.spyOn(reader, 'readFigureSnapshot').mockRejectedValueOnce(new Error('snapshot offline'))
    const existingNoSnapshot = await writer.approveRevision(approvalRequest(base))
    expect(existingNoSnapshot.status).toBe('applied')
    expect(existingNoSnapshot.snapshot).toBeUndefined()

    const applied = await writer.applyAnnotationPatch(patchRequest(base, [moveLabel(LABEL_0, 20, 62)]))
    expect(applied.status).toBe('awaiting-approval')
    const shadow = applied.snapshot as FigureCaseSnapshot
    const approval = approvalRequest(shadow)
    const { reviewer: _reviewer, ...withoutReviewer } = approval
    vi.spyOn(reader, 'readFigureSnapshot').mockRejectedValueOnce(new Error('snapshot offline'))
    const approved = await writer.approveRevision(withoutReviewer)
    expect(approved.status).toBe('applied')
    expect(approved.snapshot).toBeUndefined()
  })

  it('publishes panel revisions without a specification source and defaults delivery eligibility', async () => {
    const root = tempRoot('dsh-workbench-revision-panel-')
    await prepareWorkbenchCaseRoot(root, ['utility-model-shell-spring.json'])
    const reader = makeReader(root)
    const writer = makeWriter(root, reader)
    const pointerPath = join(root, CASE, 'figure-sources', 'current', 'fig1.json')
    const panelPath = join(root, CASE, 'figure-sources', 'current', 'fig1A.json')
    const original = JSON.parse(readFileSync(pointerPath, 'utf8')) as {
      sources: Record<string, unknown>
    } & Record<string, unknown>
    const { specification: _specification, ...sources } = original.sources
    chmodSync(pointerPath, 0o644)
    writeFileSync(panelPath, JSON.stringify({ ...original, panelSuffix: 'A', sources }), 'utf8')
    rmSync(pointerPath)
    const snapshot = await reader.readFigureSnapshot(CASE, FIGURE)
    const applied = await writer.applyAnnotationPatch(patchRequest(snapshot, [moveLabel(LABEL_0, 20, 62)]))
    expect(applied.status).toBe('awaiting-approval')
    expect(applied.snapshot?.panelSuffix).toBe('A')
    const revisedPointer = JSON.parse(readFileSync(panelPath, 'utf8')) as Record<string, unknown>
    delete revisedPointer['deliveryEligible']
    writeFileSync(panelPath, JSON.stringify(revisedPointer), 'utf8')
    const approved = await writer.approveRevision(approvalRequest(applied.snapshot as FigureCaseSnapshot))
    expect(approved.status).toBe('applied')
    expect(approved.snapshot?.panelSuffix).toBe('A')
  })
})
