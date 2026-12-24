import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { WORKBENCH_DTO_V2 } from '@deepseek-ai/dsh-patent-core'
import type {
  AnnotationPatchOp,
  AnnotationPatchRequest,
  FigureCaseSnapshot,
} from '@deepseek-ai/dsh-patent-core'
import type * as EngineModule from '@deepseek-ai/dsh-patent-tools/figure/engine'
import type * as ArtifactsModule from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { WorkbenchCaseReader } from '../src/case-reader.ts'
import { WorkbenchReadError } from '../src/errors.ts'
import { WorkbenchRevisionWriter } from '../src/revision-writer.ts'
import type { RevisionApprovalRequest } from '../src/types.ts'
import {
  FIXTURE_APPROVAL_ISSUER,
  FIXTURE_APPROVAL_KEY,
  prepareWorkbenchCaseRoot,
} from '../../patent-tools/tests/workbench-fixture-cases.ts'

const faults = vi.hoisted(() => ({
  renderError: undefined as Error | undefined,
  abortAfterRender: undefined as AbortController | undefined,
  patchedError: undefined as Error | undefined,
  writeError: undefined as Error | undefined,
  abortAfterWrite: undefined as AbortController | undefined,
  publishErrors: [] as Error[],
  approvedError: undefined as Error | undefined,
  abortAfterApproveBuild: undefined as AbortController | undefined,
  storePutError: undefined as Error | undefined,
  storePutRefOverride: undefined as string | undefined,
  receiptPutError: undefined as Error | undefined,
  receiptRefOverride: undefined as string | undefined,
}))

vi.mock('@deepseek-ai/dsh-patent-tools/figure/engine', async (importOriginal) => {
  const actual = await importOriginal<typeof EngineModule>()
  return {
    ...actual,
    renderAnnotatedFigure: (input: Parameters<typeof EngineModule.renderAnnotatedFigure>[0]) => {
      if (faults.renderError !== undefined) throw faults.renderError
      const result = actual.renderAnnotatedFigure(input)
      faults.abortAfterRender?.abort()
      return result
    },
    buildPatchedDrawingArtifact: (input: Parameters<typeof EngineModule.buildPatchedDrawingArtifact>[0]) => {
      if (faults.patchedError !== undefined) throw faults.patchedError
      return actual.buildPatchedDrawingArtifact(input)
    },
    writeImmutableSource: async (...args: Parameters<typeof EngineModule.writeImmutableSource>) => {
      if (faults.writeError !== undefined) throw faults.writeError
      await actual.writeImmutableSource(...args)
      faults.abortAfterWrite?.abort()
    },
    publishCurrentPointer: async (...args: Parameters<typeof EngineModule.publishCurrentPointer>) => {
      const failure = faults.publishErrors.shift()
      if (failure !== undefined) throw failure
      return actual.publishCurrentPointer(...args)
    },
    buildApprovedPatchedArtifact: async (...args: Parameters<typeof EngineModule.buildApprovedPatchedArtifact>) => {
      if (faults.approvedError !== undefined) throw faults.approvedError
      const result = await actual.buildApprovedPatchedArtifact(...args)
      faults.abortAfterApproveBuild?.abort()
      return result
    },
  }
})

vi.mock('@deepseek-ai/dsh-patent-workflow/artifacts', async (importOriginal) => {
  const actual = await importOriginal<typeof ArtifactsModule>()
  return {
    ...actual,
    createArtifactStore: (...args: Parameters<typeof ArtifactsModule.createArtifactStore>) => {
      const store = actual.createArtifactStore(...args)
      return new Proxy(store, {
        get(target, property, receiver): unknown {
          if (property === 'putContentAddressed') {
            return async (...putArgs: Parameters<typeof store.putContentAddressed>) => {
              const isDrawingArtifact = putArgs[1] === 'drawing_artifact'
              if (isDrawingArtifact && faults.storePutError !== undefined) throw faults.storePutError
              const stored = await store.putContentAddressed(...putArgs)
              return isDrawingArtifact && faults.storePutRefOverride !== undefined
                ? { ...stored, ref: faults.storePutRefOverride }
                : stored
            }
          }
          const value: unknown = Reflect.get(target, property, receiver)
          return value
        },
      })
    },
    putApprovalReceipt: async (...args: Parameters<typeof ArtifactsModule.putApprovalReceipt>) => {
      if (faults.receiptPutError !== undefined) throw faults.receiptPutError
      const stored = await actual.putApprovalReceipt(...args)
      return faults.receiptRefOverride === undefined ? stored : { ...stored, receiptRef: faults.receiptRefOverride }
    },
  }
})

const CASE = 'utility-model-shell-spring'
const FIGURE = 'fig-1'
const VIEW = 'view:fig-1'
const LABEL_0 = 'ann:fig-1:label:0'
const tempRoots: string[] = []
let requestCounter = 0

afterAll(() => {
  for (const dir of tempRoots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function resetFaults(): void {
  faults.renderError = undefined
  faults.abortAfterRender = undefined
  faults.patchedError = undefined
  faults.writeError = undefined
  faults.abortAfterWrite = undefined
  faults.publishErrors = []
  faults.approvedError = undefined
  faults.abortAfterApproveBuild = undefined
  faults.storePutError = undefined
  faults.storePutRefOverride = undefined
  faults.receiptPutError = undefined
  faults.receiptRefOverride = undefined
}

afterEach(resetFaults)

function tempRoot(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempRoots.push(dir)
  return dir
}

function makeReader(root: string): WorkbenchCaseReader {
  return new WorkbenchCaseReader(root, { restrictedEdit: true })
}

function makeWriter(root: string, reader: WorkbenchCaseReader): WorkbenchRevisionWriter {
  return new WorkbenchRevisionWriter(root, reader, {
    restrictedEdit: true,
    approvalIssuer: FIXTURE_APPROVAL_ISSUER,
    approvalKey: FIXTURE_APPROVAL_KEY,
    now: () => new Date('2026-12-18T01:02:03.000Z'),
  })
}

async function setup(prefix: string): Promise<{
  root: string
  reader: WorkbenchCaseReader
  writer: WorkbenchRevisionWriter
  base: FigureCaseSnapshot
}> {
  const root = tempRoot(prefix)
  await prepareWorkbenchCaseRoot(root, ['utility-model-shell-spring.json'])
  const reader = makeReader(root)
  const writer = makeWriter(root, reader)
  const base = await reader.readFigureSnapshot(CASE, FIGURE)
  return { root, reader, writer, base }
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
    requestId: `fault-req-${String(requestCounter)}`,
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
    requestId: `fault-approve-${String(requestCounter)}`,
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

function conflictError(): Error {
  return Object.assign(new Error('文件锁冲突'), { code: 'file_conflict' })
}

async function shadowSetup(prefix: string): Promise<{
  writer: WorkbenchRevisionWriter
  shadow: FigureCaseSnapshot
}> {
  const { writer, base } = await setup(prefix)
  const applied = await writer.applyAnnotationPatch(patchRequest(base, [moveLabel(LABEL_0, 20, 62)]))
  expect(applied.status).toBe('awaiting-approval')
  return { writer, shadow: applied.snapshot as FigureCaseSnapshot }
}

describe('WorkbenchRevisionWriter failure mapping', () => {
  it('maps bridge, solver, render, workbench and generic errors onto stable codes', async () => {
    const { writer, base } = await setup('dsh-workbench-fault-map-')
    const { AnnotationBridgeError, AnnotationRenderError, AnnotationSolveError } = await import(
      '@deepseek-ai/dsh-patent-tools/figure/engine',
    )
    const cases: readonly (readonly [Error, AnnotationPatchResultStatus, string])[] = [
      [new WorkbenchReadError('INVALID_INPUT', 'already typed'), 'rejected', 'INVALID_INPUT'],
      [new AnnotationBridgeError('stale-artifact', 'artifact changed'), 'stale', 'STALE_VERSION'],
      [new AnnotationBridgeError('invalid-patch', '名称不能为空'), 'rejected', 'EMPTY_NAME'],
      [new AnnotationBridgeError('scope-forbidden', '锚点不可见'), 'rejected', 'ANCHOR_NOT_VISIBLE'],
      [new AnnotationBridgeError('scope-forbidden', '目标锚点缺失'), 'rejected', 'INVALID_ANCHOR'],
      [new AnnotationBridgeError('invalid-patch', '操作重复'), 'rejected', 'INVALID_INPUT'],
      [new AnnotationBridgeError('scope-forbidden', '不允许的操作'), 'rejected', 'OPERATION_NOT_ALLOWED'],
      [new AnnotationSolveError('target-missing', '锚点不可见'), 'rejected', 'ANCHOR_NOT_VISIBLE'],
      [new AnnotationSolveError('target-missing', '目标锚点缺失'), 'rejected', 'INVALID_ANCHOR'],
      [new AnnotationSolveError('target-missing', '目标不存在'), 'rejected', 'OPERATION_NOT_ALLOWED'],
      [new AnnotationRenderError('stale-style', '体例过期'), 'stale', 'STALE_VERSION'],
      [new AnnotationRenderError('style-missing', '体例缺失'), 'rejected', 'INVALID_INPUT'],
      [new Error('generic render failure'), 'rejected', 'INVALID_INPUT'],
    ]
    type AnnotationPatchResultStatus = 'applied' | 'awaiting-approval' | 'stale' | 'conflict' | 'rejected'
    for (const [error, expectedStatus, expectedCode] of cases) {
      faults.renderError = error
      const result = await writer.applyAnnotationPatch(patchRequest(base, [moveLabel(LABEL_0, 20, 62)]))
      expect(result, error.message).toMatchObject({ status: expectedStatus, error: { code: expectedCode } })
    }
  })
})

describe('WorkbenchRevisionWriter write-path failures', () => {
  it('aborts after render and after immutable source writes', async () => {
    const { writer, base } = await setup('dsh-workbench-fault-abort-')
    const afterRender = new AbortController()
    faults.abortAfterRender = afterRender
    await expect(writer.applyAnnotationPatch(
      patchRequest(base, [moveLabel(LABEL_0, 20, 62)]),
      afterRender.signal,
    )).rejects.toMatchObject({ name: 'AbortError' })
    faults.abortAfterRender = undefined
    const afterWrite = new AbortController()
    faults.abortAfterWrite = afterWrite
    await expect(writer.applyAnnotationPatch(
      patchRequest(base, [moveLabel(LABEL_0, 24, 64)]),
      afterWrite.signal,
    )).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('reports patched artifact, source write, store write and publish failures', async () => {
    resetFaults()
    const patchFailure = await setup('dsh-workbench-fault-patch-')
    faults.patchedError = new Error('artifact build failed')
    expect(await patchFailure.writer.applyAnnotationPatch(
      patchRequest(patchFailure.base, [moveLabel(LABEL_0, 20, 62)]),
    )).toMatchObject({ status: 'rejected', error: { code: 'INVALID_INPUT' } })

    resetFaults()
    const sourceFailure = await setup('dsh-workbench-fault-source-')
    faults.writeError = new Error('disk full')
    expect(await sourceFailure.writer.applyAnnotationPatch(
      patchRequest(sourceFailure.base, [moveLabel(LABEL_0, 20, 62)]),
    )).toMatchObject({ status: 'rejected', error: { code: 'ARTIFACT_UNREADABLE' } })

    resetFaults()
    const storeFailure = await setup('dsh-workbench-fault-store-')
    faults.storePutError = new Error('store rejected')
    expect(await storeFailure.writer.applyAnnotationPatch(
      patchRequest(storeFailure.base, [moveLabel(LABEL_0, 20, 62)]),
    )).toMatchObject({ status: 'rejected', error: { code: 'ARTIFACT_UNREADABLE' } })

    resetFaults()
    const storeMismatch = await setup('dsh-workbench-fault-store-ref-')
    faults.storePutRefOverride = `drawing_artifact@${'f'.repeat(64)}`
    expect(await storeMismatch.writer.applyAnnotationPatch(
      patchRequest(storeMismatch.base, [moveLabel(LABEL_0, 20, 62)]),
    )).toMatchObject({ status: 'rejected', error: { code: 'ARTIFACT_UNREADABLE' } })

    resetFaults()
    const publishConflict = await setup('dsh-workbench-fault-publish-conflict-')
    faults.publishErrors = [conflictError()]
    expect(await publishConflict.writer.applyAnnotationPatch(
      patchRequest(publishConflict.base, [moveLabel(LABEL_0, 20, 62)]),
    )).toMatchObject({ status: 'stale', error: { code: 'STALE_VERSION' } })

    resetFaults()
    const publishFailure = await setup('dsh-workbench-fault-publish-failure-')
    faults.publishErrors = [new Error('pointer publish failed')]
    expect(await publishFailure.writer.applyAnnotationPatch(
      patchRequest(publishFailure.base, [moveLabel(LABEL_0, 20, 62)]),
    )).toMatchObject({ status: 'rejected', error: { code: 'ARTIFACT_UNREADABLE' } })
  })
})

describe('WorkbenchRevisionWriter approval-path failures', () => {
  it('aborts after the approved artifact is built', async () => {
    const { writer, shadow } = await shadowSetup('dsh-workbench-fault-approve-abort-')
    const controller = new AbortController()
    faults.abortAfterApproveBuild = controller
    await expect(writer.approveRevision(approvalRequest(shadow), controller.signal))
      .rejects.toMatchObject({ name: 'AbortError' })
  })

  it('reports approved artifact build, receipt write, store write and publish failures', async () => {
    resetFaults()
    const buildFailure = await shadowSetup('dsh-workbench-fault-approve-build-')
    faults.approvedError = new Error('approval build failed')
    expect(await buildFailure.writer.approveRevision(approvalRequest(buildFailure.shadow))).toMatchObject({
      status: 'rejected',
      error: { code: 'APPROVAL_REQUIRED' },
    })

    resetFaults()
    const receiptFailure = await shadowSetup('dsh-workbench-fault-receipt-')
    faults.receiptPutError = new Error('receipt write failed')
    expect(await receiptFailure.writer.approveRevision(approvalRequest(receiptFailure.shadow))).toMatchObject({
      status: 'rejected',
      error: { code: 'APPROVAL_REQUIRED' },
    })

    resetFaults()
    const receiptMismatch = await shadowSetup('dsh-workbench-fault-receipt-ref-')
    faults.receiptRefOverride = `figure_review@${'f'.repeat(64)}`
    expect(await receiptMismatch.writer.approveRevision(approvalRequest(receiptMismatch.shadow))).toMatchObject({
      status: 'rejected',
      error: { code: 'APPROVAL_REQUIRED' },
    })

    resetFaults()
    const storeFailure = await shadowSetup('dsh-workbench-fault-approve-store-')
    faults.storePutError = new Error('approved store failed')
    expect(await storeFailure.writer.approveRevision(approvalRequest(storeFailure.shadow))).toMatchObject({
      status: 'rejected',
      error: { code: 'ARTIFACT_UNREADABLE' },
    })

    resetFaults()
    const storeMismatch = await shadowSetup('dsh-workbench-fault-approve-store-ref-')
    faults.storePutRefOverride = `drawing_artifact@${'f'.repeat(64)}`
    expect(await storeMismatch.writer.approveRevision(approvalRequest(storeMismatch.shadow))).toMatchObject({
      status: 'rejected',
      error: { code: 'ARTIFACT_UNREADABLE' },
    })

    resetFaults()
    const publishConflict = await shadowSetup('dsh-workbench-fault-approve-publish-conflict-')
    faults.publishErrors = [conflictError()]
    expect(await publishConflict.writer.approveRevision(approvalRequest(publishConflict.shadow))).toMatchObject({
      status: 'stale',
      error: { code: 'STALE_VERSION' },
    })

    resetFaults()
    const publishFailure = await shadowSetup('dsh-workbench-fault-approve-publish-failure-')
    faults.publishErrors = [new Error('approve publish failed')]
    expect(await publishFailure.writer.approveRevision(approvalRequest(publishFailure.shadow))).toMatchObject({
      status: 'rejected',
      error: { code: 'ARTIFACT_UNREADABLE' },
    })
  })
})
