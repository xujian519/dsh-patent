import { describe, expect, it, vi, type Mock } from 'vitest'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import type {
  WritingCaseDetail,
  WritingDocumentContent,
  WritingDocumentInfo,
  WritingErrorCode,
  WritingMaterialContent,
  WritingMaterialListResult,
} from '@deepseek-ai/dsh-patent-writing/types'
import {
  createWritingApi,
  WRITING_CALL_TIMEOUT_MS,
  type PatentWritingRemoteFace,
} from '../src/client/remote-api.ts'
import {
  documentTypeKey,
  errorCopyKey,
  isWritingErrorCode,
} from '../src/client/writing-model.ts'

type MatterId = WritingCaseDetail['matterId']
type ProjectId = WritingCaseDetail['projects'][number]['projectId']
type ResourceId = WritingDocumentInfo['resourceId']
type RevisionId = WritingDocumentInfo['currentRevision']

const MATTER_ID = `matter_${'1'.repeat(32)}` as MatterId
const PROJECT_ID = `project_${'2'.repeat(32)}` as ProjectId
const RESOURCE_ID = `resource_${'3'.repeat(32)}` as ResourceId
const REVISION_ID = `revision_${'4'.repeat(32)}` as RevisionId
const MATERIAL_ID = `resource_${'5'.repeat(32)}` as ResourceId

function ok<T>(value: T): Promise<RemoteResult<T>> {
  return Promise.resolve({ ok: true as const, value })
}

function documentInfo(): WritingDocumentInfo {
  return {
    matterId: MATTER_ID,
    projectId: PROJECT_ID,
    resourceId: RESOURCE_ID,
    relativePath: '04-撰写/说明书.md',
    documentType: 'spec',
    currentRevision: REVISION_ID,
    createdAt: '2026-12-22T00:00:00.000Z',
  }
}

function documentContent(): WritingDocumentContent {
  return {
    ...documentInfo(),
    revisionId: REVISION_ID,
    parentRevisionIds: [],
    contentDigest: `sha256:${'a'.repeat(64)}` as WritingDocumentContent['contentDigest'],
    content: '说明书正文',
  }
}

function materialInfo() {
  return {
    matterId: MATTER_ID,
    resourceId: MATERIAL_ID,
    revisionId: REVISION_ID,
    relativePath: '01-检索/附图材料.pdf',
    fileName: '附图材料.pdf',
    mediaType: 'application/pdf',
    byteLength: 4,
    contentDigest: `sha256:${'b'.repeat(64)}` as WritingMaterialListResult['materials'][number]['contentDigest'],
  }
}

function materialContent(): WritingMaterialContent {
  return { ...materialInfo(), dataBase64: 'JVBERi0=' }
}

function makeSuccessRemote(): {
  readonly remote: PatentWritingRemoteFace
  readonly calls: { [K in keyof PatentWritingRemoteFace]: Mock<PatentWritingRemoteFace[K]> }
} {
  const detail: WritingCaseDetail = {
    matterId: MATTER_ID,
    projects: [{
      projectId: PROJECT_ID,
      title: '示例项目',
      documents: [documentInfo()],
    }],
  }
  const calls = {
    listAuthorizedMatters: vi.fn((_signal?: AbortSignal) => ok<readonly MatterId[]>([MATTER_ID])),
    openCase: vi.fn((_matterId: MatterId, _signal?: AbortSignal) => ok(detail)),
    listDocuments: vi.fn((_matterId: MatterId, _projectId: ProjectId, _signal?: AbortSignal) =>
      ok<readonly WritingDocumentInfo[]>([documentInfo()])),
    readDocument: vi.fn((
      _matterId: MatterId, _resourceId: ResourceId, _revisionId: RevisionId | null, _signal?: AbortSignal,
    ) => ok(documentContent())),
    listMaterials: vi.fn((_matterId: MatterId, _signal?: AbortSignal) =>
      ok<WritingMaterialListResult>({ materials: [materialInfo()], total: 1, truncated: false })),
    openMaterial: vi.fn((
      _matterId: MatterId, _resourceId: ResourceId, _revisionId: RevisionId | null, _signal?: AbortSignal,
    ) => ok(materialContent())),
  }
  return { remote: calls, calls }
}

describe('createWritingApi remote wrappers', () => {
  it('forwards every read method and argument and resolves successful values', async () => {
    const { remote, calls } = makeSuccessRemote()
    const api = createWritingApi(remote)
    expect(WRITING_CALL_TIMEOUT_MS).toBeGreaterThan(0)
    const signal = new AbortController().signal
    await expect(api.listAuthorizedMatters(signal)).resolves.toEqual({ ok: true, value: [String(MATTER_ID)] })
    await expect(api.openCase(String(MATTER_ID), signal)).resolves.toMatchObject({ ok: true })
    await expect(api.listDocuments(String(MATTER_ID), String(PROJECT_ID), signal))
      .resolves.toMatchObject({ ok: true })
    await expect(api.readDocument(String(MATTER_ID), String(RESOURCE_ID), String(REVISION_ID), signal))
      .resolves.toMatchObject({ ok: true, value: { content: '说明书正文' } })
    await expect(api.readDocument(String(MATTER_ID), String(RESOURCE_ID), null, signal))
      .resolves.toMatchObject({ ok: true })
    await expect(api.listMaterials(String(MATTER_ID), signal)).resolves.toMatchObject({ ok: true })
    await expect(api.openMaterial(String(MATTER_ID), String(MATERIAL_ID), null, signal))
      .resolves.toMatchObject({ ok: true, value: { dataBase64: 'JVBERi0=' } })

    expect(calls.listAuthorizedMatters).toHaveBeenCalledWith(expect.any(AbortSignal))
    expect(calls.openCase).toHaveBeenCalledWith(MATTER_ID, expect.any(AbortSignal))
    expect(calls.listDocuments).toHaveBeenCalledWith(MATTER_ID, PROJECT_ID, expect.any(AbortSignal))
    expect(calls.readDocument).toHaveBeenCalledWith(MATTER_ID, RESOURCE_ID, REVISION_ID, expect.any(AbortSignal))
    expect(calls.readDocument).toHaveBeenCalledWith(MATTER_ID, RESOURCE_ID, null, expect.any(AbortSignal))
    expect(calls.listMaterials).toHaveBeenCalledWith(MATTER_ID, expect.any(AbortSignal))
    expect(calls.openMaterial).toHaveBeenCalledWith(MATTER_ID, MATERIAL_ID, null, expect.any(AbortSignal))
  })

  it('aborts the remote signal when the outer signal is already aborted or aborts later', async () => {
    const { remote, calls } = makeSuccessRemote()
    const api = createWritingApi(remote, { timeoutMs: 500 })
    const preAborted = AbortSignal.abort()
    await api.openCase(String(MATTER_ID), preAborted)
    expect((calls.openCase.mock.calls[0]?.[1] as AbortSignal).aborted).toBe(true)

    const controller = new AbortController()
    let settle!: (value: RemoteResult<WritingDocumentContent>) => void
    calls.readDocument.mockReturnValueOnce(new Promise((resolve) => { settle = resolve }))
    const pending = api.readDocument(String(MATTER_ID), String(RESOURCE_ID), null, controller.signal)
    await vi.waitFor(() => { expect(calls.readDocument).toHaveBeenCalledTimes(1) })
    const seenSignal = calls.readDocument.mock.calls[0]?.[3]
    expect(seenSignal?.aborted).toBe(false)
    controller.abort()
    expect(seenSignal?.aborted).toBe(true)
    settle({ ok: false, error: new RemoteError('gateway/cancelled', 'cancelled', {}) })
    await expect(pending).resolves.toMatchObject({ ok: false, error: { code: 'UNKNOWN' } })
  })

  it('normalizes thrown errors and timeouts with and without Error instances', async () => {
    const { remote, calls } = makeSuccessRemote()
    const api = createWritingApi(remote, { timeoutMs: 500 })
    calls.openCase.mockImplementationOnce(() => { throw new Error('boom') })
    await expect(api.openCase(String(MATTER_ID))).resolves.toEqual({
      ok: false,
      error: { code: 'NETWORK', message: 'boom' },
    })
    calls.openCase.mockImplementationOnce(() => { throw 'raw-failure' })
    await expect(api.openCase(String(MATTER_ID))).resolves.toEqual({
      ok: false,
      error: { code: 'NETWORK', message: 'raw-failure' },
    })

    const timed = createWritingApi(remote, { timeoutMs: 1 })
    calls.openCase.mockImplementationOnce((_matterId, signal) =>
      new Promise<RemoteResult<WritingCaseDetail>>((_resolve, reject) => {
        signal?.addEventListener('abort', () => { reject(new Error('late-failure')) })
      }))
    await expect(timed.openCase(String(MATTER_ID))).resolves.toEqual({
      ok: false,
      error: { code: 'TIMEOUT', message: 'late-failure' },
    })
    calls.openCase.mockImplementationOnce((_matterId, signal) =>
      new Promise<RemoteResult<WritingCaseDetail>>((resolve) => {
        signal?.addEventListener('abort', () => {
          resolve({ ok: false, error: new RemoteError('gateway/cancelled', 'late-result', {}) })
        })
      }))
    await expect(timed.openCase(String(MATTER_ID))).resolves.toEqual({
      ok: false,
      error: { code: 'TIMEOUT', message: 'late-result' },
    })
    calls.openCase.mockImplementationOnce((_matterId, signal) =>
      new Promise<RemoteResult<WritingCaseDetail>>((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Exercises non-Error rejection normalization.
          reject('late-string')
        })
      }))
    await expect(timed.openCase(String(MATTER_ID))).resolves.toEqual({
      ok: false,
      error: { code: 'TIMEOUT', message: 'late-string' },
    })
  })

  it('preserves writing protocol codes, case details, and unknown failures', async () => {
    const { remote, calls } = makeSuccessRemote()
    calls.openCase.mockResolvedValueOnce({
      ok: false,
      error: new RemoteError('writing/operation-not-allowed', 'denied', { patentCaseCode: 'POLICY_DENIED' }),
    })
    const api = createWritingApi(remote)
    await expect(api.openCase(String(MATTER_ID))).resolves.toEqual({
      ok: false,
      error: { code: 'writing/operation-not-allowed', message: 'denied', patentCaseCode: 'POLICY_DENIED' },
    })
    calls.openCase.mockResolvedValueOnce({
      ok: false,
      error: new RemoteError('writing/case-not-adopted', 'not adopted', {}),
    })
    await expect(api.openCase(String(MATTER_ID))).resolves.toEqual({
      ok: false,
      error: { code: 'writing/case-not-adopted', message: 'not adopted' },
    })
    calls.openCase.mockResolvedValueOnce({
      ok: false,
      error: new RemoteError('gateway/cancelled', 'cancelled', {}),
    })
    await expect(api.openCase(String(MATTER_ID))).resolves.toEqual({
      ok: false,
      error: { code: 'UNKNOWN', message: 'cancelled' },
    })
    calls.listAuthorizedMatters.mockResolvedValueOnce({
      ok: false,
      error: new RemoteError('writing/operation-not-allowed', 'denied', {}),
    })
    await expect(api.listAuthorizedMatters()).resolves.toEqual({
      ok: false,
      error: { code: 'writing/operation-not-allowed', message: 'denied' },
    })
  })

  it('maps every writing code, unknown codes, document types, and malformed case details', () => {
    const codes: readonly WritingErrorCode[] = [
      'writing/invalid-input',
      'writing/project-not-found',
      'writing/document-not-found',
      'writing/document-conflict',
      'writing/document-unreadable',
      'writing/document-too-large',
      'writing/revision-stale',
      'writing/material-not-found',
      'writing/material-too-large',
      'writing/material-unreadable',
      'writing/service-unavailable',
      'writing/operation-not-allowed',
      'writing/case-not-adopted',
      'writing/restriction-changed',
      'writing/content-waiting',
      'writing/case-unreadable',
      'writing/operation-outcome-unknown',
    ]
    for (const code of codes) {
      expect(isWritingErrorCode(code)).toBe(true)
      expect(errorCopyKey({ code, message: code })).toMatch(/^error\./)
    }
    expect(isWritingErrorCode('gateway/cancelled')).toBe(false)
    expect(errorCopyKey({ code: 'TIMEOUT', message: 'timeout' })).toBe('error.timeout')
    expect(errorCopyKey({ code: 'NETWORK', message: 'network' })).toBe('error.network')
    expect(errorCopyKey({ code: 'UNKNOWN', message: 'unknown' })).toBe('error.generic')
    expect(documentTypeKey('claims')).toBe('documentType.claims')
    expect(documentTypeKey('spec')).toBe('documentType.spec')
    expect(documentTypeKey('response')).toBe('documentType.response')
    expect(documentTypeKey('other')).toBe('documentType.other')
  })

  it('ignores malformed non-string case details', async () => {
    const { remote, calls } = makeSuccessRemote()
    calls.listMaterials.mockResolvedValueOnce({
      ok: false,
      error: new RemoteError('writing/material-unreadable', 'bad', { patentCaseCode: 7 } as never),
    })
    await expect(createWritingApi(remote).listMaterials(String(MATTER_ID))).resolves.toEqual({
      ok: false,
      error: { code: 'writing/material-unreadable', message: 'bad' },
    })
  })
})
