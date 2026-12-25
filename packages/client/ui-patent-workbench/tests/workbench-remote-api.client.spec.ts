import { describe, expect, it, vi, type Mock } from 'vitest'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import type {
  AnnotationPatchRequest,
  AnnotationPatchResult,
  CaseSummary,
  ProjectAnnotationPatchRequest,
  ProjectAnnotationPatchResult,
  ProjectRef,
  ProjectRevisionApprovalRequest,
  RevisionApprovalRequest,
  WorkbenchFigureMediaPayload,
  WorkbenchFigureVersion,
} from '@deepseek-ai/dsh-patent-workbench/types'
import {
  createWorkbenchApi,
  WORKBENCH_CALL_TIMEOUT_MS,
  type PatentWorkbenchRemoteFace,
} from '../src/client/remote-api.ts'
import {
  buildAnnotationPatchRequest,
  buildRevisionApprovalRequest,
} from '../src/client/workbench-model.ts'
import { buildProjectAnnotationPatchRequest, buildProjectRevisionApprovalRequest } from '../src/client/project-workbench-model.ts'
import {
  makeEditableSnapshot,
  makeMedia,
  makeSnapshot,
  makeSummary,
  paragraphResult,
} from './workbench-test-fixtures.client.ts'

function ok<T>(value: T): Promise<RemoteResult<T>> {
  return Promise.resolve({ ok: true as const, value })
}

function makeSuccessRemote(): {
  readonly remote: PatentWorkbenchRemoteFace
  readonly calls: { [K in keyof PatentWorkbenchRemoteFace]: Mock<PatentWorkbenchRemoteFace[K]> }
} {
  const snapshot = makeSnapshot()
  const summary = makeSummary()
  const media = makeMedia(snapshot)
  const project: ProjectRef = {
    matterId: `matter_${'a'.repeat(32)}` as ProjectRef['matterId'],
    projectId: `project_${'b'.repeat(32)}` as ProjectRef['projectId'],
  }
  const calls = {
    listCases: vi.fn(() => ok<readonly CaseSummary[]>([summary])),
    listProjects: vi.fn(() => ok({ supported: true, projects: [{ ref: project, title: 'Project A', applicationType: 'invention' as const }] })),
    readCaseSummary: vi.fn((_caseId: string, _signal?: AbortSignal) => ok(summary)),
    listFigureVersions: vi.fn((_caseId: string, _figureId: string, _signal?: AbortSignal) =>
      ok<readonly WorkbenchFigureVersion[]>([{
        artifactRef: snapshot.artifactRef,
        artifactDigest: snapshot.artifactDigest,
        evidenceGrade: 'pdir' as const,
        current: true,
      }])),
    readFigureSnapshot: vi.fn((_caseId: string, _figureId: string, _signal?: AbortSignal) => ok(snapshot)),
    readFigureVersionSnapshot: vi.fn((_caseId: string, _figureId: string, _artifactRef: string, _signal?: AbortSignal) => ok(snapshot)),
    readFigureMedia: vi.fn((_caseId: string, _figureId: string, _signal?: AbortSignal) => ok(media)),
    readFigureVersionMedia: vi.fn((_caseId: string, _figureId: string, _artifactRef: string, _signal?: AbortSignal) => ok(media)),
    readSpecificationParagraph: vi.fn((_caseId: string, paragraphRef: string, _signal?: AbortSignal) =>
      ok(paragraphResult(paragraphRef))),
    applyAnnotationPatch: vi.fn((_request: AnnotationPatchRequest, _signal?: AbortSignal) =>
      ok<AnnotationPatchResult>({ version: 2, requestId: 'patch', status: 'awaiting-approval' })),
    approveRevision: vi.fn((_request: RevisionApprovalRequest, _signal?: AbortSignal) =>
      ok<AnnotationPatchResult>({ version: 2, requestId: 'approve', status: 'applied' })),
    readProjectCaseSummary: vi.fn((_ref: ProjectRef, _signal?: AbortSignal) =>
      ok({ ...summary, projectId: project.projectId })),
    listProjectFigureVersions: vi.fn((_ref: ProjectRef, _figureId: string, _signal?: AbortSignal) =>
      ok([{
        artifactRef: snapshot.artifactRef,
        artifactDigest: snapshot.artifactDigest,
        evidenceGrade: 'pdir' as const,
        current: true,
        projectId: project.projectId,
      }])),
    readProjectFigureSnapshot: vi.fn((_ref: ProjectRef, _figureId: string, _signal?: AbortSignal) =>
      ok({ ...snapshot, projectId: project.projectId })),
    readProjectFigureVersionSnapshot: vi.fn((
      _ref: ProjectRef, _figureId: string, _artifactRef: string, _signal?: AbortSignal,
    ) => ok({ ...snapshot, projectId: project.projectId })),
    readProjectFigureMedia: vi.fn((_ref: ProjectRef, _figureId: string, _signal?: AbortSignal) =>
      ok({ ...media, projectId: project.projectId })),
    readProjectFigureVersionMedia: vi.fn((
      _ref: ProjectRef, _figureId: string, _artifactRef: string, _signal?: AbortSignal,
    ) => ok({ ...media, projectId: project.projectId })),
    readProjectSpecificationParagraph: vi.fn((_ref: ProjectRef, paragraphRef: string, _signal?: AbortSignal) =>
      ok({ ...paragraphResult(paragraphRef), projectId: project.projectId })),
    applyProjectAnnotationPatch: vi.fn((
      _request: ProjectAnnotationPatchRequest, _signal?: AbortSignal,
    ) => ok<ProjectAnnotationPatchResult>({
      version: 2,
      requestId: 'project-patch',
      projectId: project.projectId,
      status: 'awaiting-approval',
    })),
    approveProjectRevision: vi.fn((
      _request: ProjectRevisionApprovalRequest, _signal?: AbortSignal,
    ) => ok<ProjectAnnotationPatchResult>({
      version: 2,
      requestId: 'project-approve',
      projectId: project.projectId,
      status: 'applied',
    })),
  }
  return { remote: calls, calls }
}

describe('createWorkbenchApi remote wrappers', () => {
  it('forwards every method and argument and resolves successful values', async () => {
    const { remote, calls } = makeSuccessRemote()
    const api = createWorkbenchApi(remote)
    expect(WORKBENCH_CALL_TIMEOUT_MS).toBeGreaterThan(0)
    const outer = new AbortController()
    const snapshot = makeSnapshot()
    const project: ProjectRef = {
      matterId: `matter_${'a'.repeat(32)}` as ProjectRef['matterId'],
      projectId: `project_${'b'.repeat(32)}` as ProjectRef['projectId'],
    }
    const summary = await api.listCases(outer.signal)
    expect(summary).toMatchObject({ ok: true })
    await expect(api.readCaseSummary('c1', outer.signal)).resolves.toMatchObject({ ok: true, value: { caseId: 'case-a' } })
    await expect(api.listFigureVersions('c1', 'f1', outer.signal)).resolves.toMatchObject({ ok: true })
    await expect(api.readFigureSnapshot('c1', 'f1', outer.signal)).resolves.toMatchObject({ ok: true })
    await expect(api.readFigureVersionSnapshot('c1', 'f1', 'v1', outer.signal)).resolves.toMatchObject({ ok: true })
    await expect(api.readFigureMedia('c1', 'f1', outer.signal)).resolves.toMatchObject({ ok: true })
    await expect(api.readFigureVersionMedia('c1', 'f1', 'v1', outer.signal)).resolves.toMatchObject({ ok: true })
    await expect(api.readSpecificationParagraph('c1', 'p1', outer.signal)).resolves.toMatchObject({ ok: true })
    const patch = buildAnnotationPatchRequest(makeEditableSnapshot(), [], 'patch-req')
    await expect(api.applyAnnotationPatch(patch, outer.signal)).resolves.toMatchObject({ ok: true })
    const approval = buildRevisionApprovalRequest(makeEditableSnapshot(), 'approve-req')
    await expect(api.approveRevision(approval, outer.signal)).resolves.toMatchObject({ ok: true })
    await expect(api.listProjects(outer.signal)).resolves.toMatchObject({ ok: true, value: { supported: true } })
    await expect(api.readProjectCaseSummary(project, outer.signal)).resolves.toMatchObject({ ok: true })
    await expect(api.listProjectFigureVersions(project, 'f1', outer.signal)).resolves.toMatchObject({ ok: true })
    await expect(api.readProjectFigureSnapshot(project, 'f1', outer.signal)).resolves.toMatchObject({ ok: true })
    await expect(api.readProjectFigureVersionSnapshot(project, 'f1', 'v1', outer.signal))
      .resolves.toMatchObject({ ok: true })
    await expect(api.readProjectFigureMedia(project, 'f1', outer.signal)).resolves.toMatchObject({ ok: true })
    await expect(api.readProjectFigureVersionMedia(project, 'f1', 'v1', outer.signal))
      .resolves.toMatchObject({ ok: true })
    await expect(api.readProjectSpecificationParagraph(project, 'p1', outer.signal)).resolves.toMatchObject({ ok: true })
    const projectPatch = buildProjectAnnotationPatchRequest(project, makeEditableSnapshot(), [], 'project-patch-req')
    await expect(api.applyProjectAnnotationPatch(projectPatch, outer.signal)).resolves.toMatchObject({ ok: true })
    const projectApproval = buildProjectRevisionApprovalRequest(project, makeEditableSnapshot(), 'project-approve-req')
    await expect(api.approveProjectRevision(projectApproval, outer.signal)).resolves.toMatchObject({ ok: true })

    expect(calls.listCases).toHaveBeenCalledWith(expect.any(AbortSignal))
    expect(calls.readCaseSummary).toHaveBeenCalledWith('c1', expect.any(AbortSignal))
    expect(calls.listFigureVersions).toHaveBeenCalledWith('c1', 'f1', expect.any(AbortSignal))
    expect(calls.readFigureSnapshot).toHaveBeenCalledWith('c1', 'f1', expect.any(AbortSignal))
    expect(calls.readFigureVersionSnapshot).toHaveBeenCalledWith('c1', 'f1', 'v1', expect.any(AbortSignal))
    expect(calls.readFigureMedia).toHaveBeenCalledWith('c1', 'f1', expect.any(AbortSignal))
    expect(calls.readFigureVersionMedia).toHaveBeenCalledWith('c1', 'f1', 'v1', expect.any(AbortSignal))
    expect(calls.readSpecificationParagraph).toHaveBeenCalledWith('c1', 'p1', expect.any(AbortSignal))
    expect(calls.applyAnnotationPatch).toHaveBeenCalledWith(patch, expect.any(AbortSignal))
    expect(calls.approveRevision).toHaveBeenCalledWith(approval, expect.any(AbortSignal))
    expect(calls.listProjects).toHaveBeenCalledWith(expect.any(AbortSignal))
    expect(calls.readProjectCaseSummary).toHaveBeenCalledWith(project, expect.any(AbortSignal))
    expect(calls.listProjectFigureVersions).toHaveBeenCalledWith(project, 'f1', expect.any(AbortSignal))
    expect(calls.readProjectFigureSnapshot).toHaveBeenCalledWith(project, 'f1', expect.any(AbortSignal))
    expect(calls.readProjectFigureVersionSnapshot).toHaveBeenCalledWith(project, 'f1', 'v1', expect.any(AbortSignal))
    expect(calls.readProjectFigureMedia).toHaveBeenCalledWith(project, 'f1', expect.any(AbortSignal))
    expect(calls.readProjectFigureVersionMedia).toHaveBeenCalledWith(project, 'f1', 'v1', expect.any(AbortSignal))
    expect(calls.readProjectSpecificationParagraph).toHaveBeenCalledWith(project, 'p1', expect.any(AbortSignal))
    expect(calls.applyProjectAnnotationPatch).toHaveBeenCalledWith(projectPatch, expect.any(AbortSignal))
    expect(calls.approveProjectRevision).toHaveBeenCalledWith(projectApproval, expect.any(AbortSignal))
    void snapshot
  })

  it('aborts the remote signal when the outer signal is already aborted or aborts later', async () => {
    const { remote, calls } = makeSuccessRemote()
    const api = createWorkbenchApi(remote, { timeoutMs: 500 })
    const preAborted = AbortSignal.abort()
    await api.readCaseSummary('c1', preAborted)
    expect((calls.readCaseSummary.mock.calls[0]?.[1] as AbortSignal).aborted).toBe(true)

    const controller = new AbortController()
    let settleMedia!: (value: RemoteResult<WorkbenchFigureMediaPayload>) => void
    calls.readFigureMedia.mockReturnValueOnce(new Promise((resolve) => { settleMedia = resolve }))
    const pending = api.readFigureMedia('c1', 'f1', controller.signal)
    await vi.waitFor(() => { expect(calls.readFigureMedia).toHaveBeenCalledTimes(1) })
    const seenSignal = calls.readFigureMedia.mock.calls[0]?.[2]
    expect(seenSignal?.aborted).toBe(false)
    controller.abort()
    expect(seenSignal?.aborted).toBe(true)
    settleMedia({ ok: false, error: new RemoteError('gateway/cancelled', 'cancelled', {}) })
    await expect(pending).resolves.toMatchObject({ ok: false })
  })

  it('normalizes thrown errors and timeouts with and without Error instances', async () => {
    const { remote, calls } = makeSuccessRemote()
    const api = createWorkbenchApi(remote, { timeoutMs: 500 })
    calls.readFigureSnapshot.mockImplementationOnce(() => { throw new Error('boom') })
    await expect(api.readFigureSnapshot('c1', 'f1')).resolves.toEqual({
      ok: false,
      error: { code: 'NETWORK', message: 'boom' },
    })
    calls.readFigureSnapshot.mockImplementationOnce(() => { throw 'raw-failure' })
    await expect(api.readFigureSnapshot('c1', 'f1')).resolves.toEqual({
      ok: false,
      error: { code: 'NETWORK', message: 'raw-failure' },
    })

    const timed = createWorkbenchApi(remote, { timeoutMs: 1 })
    calls.readFigureMedia.mockImplementationOnce((_c1, _f1, signal) =>
      new Promise<RemoteResult<WorkbenchFigureMediaPayload>>((_resolve, reject) => {
        signal?.addEventListener('abort', () => { reject(new Error('late-failure')) })
      }))
    await expect(timed.readFigureMedia('c1', 'f1')).resolves.toEqual({
      ok: false,
      error: { code: 'TIMEOUT', message: 'late-failure' },
    })
    calls.readFigureMedia.mockImplementationOnce((_c1, _f1, signal) =>
      new Promise<RemoteResult<WorkbenchFigureMediaPayload>>((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Exercises non-Error rejection normalization.
          reject('late-string')
        })
      }))
    await expect(timed.readFigureMedia('c1', 'f1')).resolves.toEqual({
      ok: false,
      error: { code: 'TIMEOUT', message: 'late-string' },
    })
  })

  it('preserves managed protocol details and forwards stable case ids unchanged', async () => {
    const { remote, calls } = makeSuccessRemote()
    const stableCaseId = `matter_${'a'.repeat(32)}`
    calls.readCaseSummary.mockResolvedValueOnce({
      ok: false,
      error: new RemoteError('workbench/request-failed', 'waiting', {
        workbenchError: {
          code: 'ARTIFACT_UNREADABLE',
          message: 'content waiting',
          details: { patentCaseCode: 'CONTENT_WAITING' },
        },
      }),
    })
    const api = createWorkbenchApi(remote)
    await expect(api.readCaseSummary(stableCaseId)).resolves.toEqual({
      ok: false,
      error: {
        code: 'ARTIFACT_UNREADABLE',
        message: 'content waiting',
        details: { patentCaseCode: 'CONTENT_WAITING' },
      },
    })
    expect(calls.readCaseSummary).toHaveBeenLastCalledWith(stableCaseId, expect.any(AbortSignal))
  })
})
