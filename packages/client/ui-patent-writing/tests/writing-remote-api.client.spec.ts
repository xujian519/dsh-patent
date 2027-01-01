import { describe, expect, it, vi, type Mock } from 'vitest'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import type {
  AdoptedDocumentResult,
  CreatedDocumentSnapshotResult,
  DocumentAnalysisResult,
  DocumentCandidateResult,
  ExportedDocumentResult,
  WriteRecoveryDraftResult,
  WritingCaseDetail,
  WritingDocumentContent,
  WritingDocumentInfo,
  WritingDocumentSnapshotInfo,
  WritingDocumentVersion,
  WritingDocxContent,
  WritingErrorCode,
  WritingMaterialContent,
  WritingMaterialListResult,
  WritingRecoveryDraft,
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

function candidateResult(): DocumentCandidateResult {
  return {
    status: 'recorded',
    candidateId: `candidate_${'6'.repeat(32)}` as DocumentCandidateResult['candidateId'],
    candidateRecordId: `sha256:${'a'.repeat(64)}` as DocumentCandidateResult['candidateRecordId'],
    operationId: `operation_${'6'.repeat(32)}` as DocumentCandidateResult['operationId'],
    resourceId: RESOURCE_ID,
    baseRevisionId: REVISION_ID,
    contentDigest: `sha256:${'a'.repeat(64)}` as DocumentCandidateResult['contentDigest'],
    metadataRecordId: `sha256:${'a'.repeat(64)}` as DocumentCandidateResult['metadataRecordId'],
  }
}

function recoveryDraft(): WritingRecoveryDraft {
  return {
    matterId: MATTER_ID,
    projectId: PROJECT_ID,
    resourceId: RESOURCE_ID,
    baseRevisionId: REVISION_ID,
    profileId: 'default',
    editorInstanceId: 'editor-1',
    editSequence: 1,
    content: '草稿',
    contentDigest: `sha256:${'a'.repeat(64)}` as WritingRecoveryDraft['contentDigest'],
    updatedAt: '2026-12-22T00:00:00.000Z',
  }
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
  const analysis: DocumentAnalysisResult = {
    ...documentInfo(),
    revisionId: REVISION_ID,
    contentDigest: documentContent().contentDigest,
    sections: [{ kind: 'description', start: 0, end: 5, text: '说明书正文' }],
    claims: [],
    numberingIssues: [],
    referenceIssues: [],
  }
  const adopted: AdoptedDocumentResult = {
    status: 'committed',
    candidateId: candidateResult().candidateId,
    commitId: `sha256:${'b'.repeat(64)}` as AdoptedDocumentResult['commitId'],
    resourceId: RESOURCE_ID,
    revisionId: REVISION_ID,
    contentDigest: `sha256:${'a'.repeat(64)}` as AdoptedDocumentResult['contentDigest'],
    relativePath: '04-撰写/说明书.md',
    materializedRelativePath: 'managed/04-撰写/说明书.md',
    materializationStatus: 'written',
  }
  const draft = recoveryDraft()
  const versions: WritingDocumentVersion[] = [{
    revisionId: REVISION_ID,
    parentRevisionIds: [],
    contentDigest: documentContent().contentDigest,
    mediaType: 'text/markdown',
    byteLength: 15,
    createdAt: '2026-12-22T00:00:00.000Z',
    isCurrent: true,
  }]
  const snapshots: WritingDocumentSnapshotInfo[] = [{
    recordId: `sha256:${'c'.repeat(64)}` as WritingDocumentSnapshotInfo['recordId'],
    snapshotId: 'snapshot-1',
    name: '快照',
    resourceId: RESOURCE_ID,
    projectId: PROJECT_ID,
    revisionId: REVISION_ID,
    contentDigest: documentContent().contentDigest,
    byteLength: 15,
    mediaType: 'text/markdown',
    relativePath: '04-撰写/说明书.md',
    createdAt: '2026-12-22T00:00:00.000Z',
  }]
  const createdSnapshot: CreatedDocumentSnapshotResult = {
    status: 'recorded',
    snapshot: snapshots[0]!,
    commitId: `sha256:${'d'.repeat(64)}` as CreatedDocumentSnapshotResult['commitId'],
  }
  const exported: ExportedDocumentResult = {
    resourceId: RESOURCE_ID,
    revisionId: REVISION_ID,
    contentDigest: documentContent().contentDigest,
    format: 'markdown',
    relativePath: 'exports/说明书.md',
    byteLength: 15,
  }
  const docx: WritingDocxContent = {
    matterId: MATTER_ID,
    resourceId: RESOURCE_ID,
    revisionId: REVISION_ID,
    relativePath: '04-撰写/说明书.docx',
    mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    contentDigest: `sha256:${'a'.repeat(64)}` as WritingDocxContent['contentDigest'],
    byteLength: 100,
    text: 'DOCX 正文',
    sections: [{ text: 'DOCX 正文', headingLevel: null }],
    problems: [],
  }
  const writeResult: WriteRecoveryDraftResult = { status: 'applied', draft }
  const calls = {
    listAuthorizedMatters: vi.fn((_signal?: AbortSignal) => ok<readonly MatterId[]>([MATTER_ID])),
    openCase: vi.fn((_matterId: MatterId, _signal?: AbortSignal) => ok(detail)),
    listDocuments: vi.fn((_matterId: MatterId, _projectId: ProjectId, _signal?: AbortSignal) =>
      ok<readonly WritingDocumentInfo[]>([documentInfo()])),
    readDocument: vi.fn((
      _matterId: MatterId, _resourceId: ResourceId, _revisionId: RevisionId | null, _signal?: AbortSignal,
    ) => ok(documentContent())),
    analyzeDocument: vi.fn((
      _matterId: MatterId, _resourceId: ResourceId, _revisionId: RevisionId | null, _signal?: AbortSignal,
    ) => ok(analysis)),
    listMaterials: vi.fn((_matterId: MatterId, _signal?: AbortSignal) =>
      ok<WritingMaterialListResult>({ materials: [materialInfo()], total: 1, truncated: false })),
    openMaterial: vi.fn((
      _matterId: MatterId, _resourceId: ResourceId, _revisionId: RevisionId | null, _signal?: AbortSignal,
    ) => ok(materialContent())),
    createDocumentCandidate: vi.fn((_matterId: MatterId, _request: Parameters<PatentWritingRemoteFace['createDocumentCandidate']>[1]) =>
      ok(candidateResult())),
    saveDocumentCandidate: vi.fn(() => ok(candidateResult())),
    renameDocumentCandidate: vi.fn(() => ok(candidateResult())),
    restoreDocumentCandidate: vi.fn(() => ok(candidateResult())),
    adoptDocumentCandidate: vi.fn(() => ok(adopted)),
    readRecoveryDraft: vi.fn(() => ok<WritingRecoveryDraft | null>(draft)),
    writeRecoveryDraft: vi.fn(() => ok(writeResult)),
    clearRecoveryDraft: vi.fn(() => ok({ cleared: true })),
    listDocumentVersions: vi.fn(() => ok(versions)),
    listDocumentSnapshots: vi.fn(() => ok(snapshots)),
    createDocumentSnapshot: vi.fn(() => ok(createdSnapshot)),
    restoreDocumentSnapshotCandidate: vi.fn(() => ok(candidateResult())),
    exportDocument: vi.fn(() => ok(exported)),
    extractDocxDocument: vi.fn((
      _matterId: MatterId, _resourceId: ResourceId, _revisionId: RevisionId | null, _signal?: AbortSignal,
    ) => ok(docx)),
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

  it('forwards analysis, candidates, drafts, history, export, and DOCX methods', async () => {
    const { remote, calls } = makeSuccessRemote()
    const api = createWritingApi(remote)
    const signal = new AbortController().signal
    const resourceId = String(RESOURCE_ID)
    const revisionId = String(REVISION_ID)
    const operationId = `operation_${'1'.repeat(32)}`
    const candidateId = `candidate_${'6'.repeat(32)}`
    const snapshotRecordId = `sha256:${'c'.repeat(64)}`

    await expect(api.analyzeDocument(String(MATTER_ID), resourceId, revisionId, signal))
      .resolves.toMatchObject({ ok: true })
    await expect(api.analyzeDocument(String(MATTER_ID), resourceId, null, signal))
      .resolves.toMatchObject({ ok: true })
    expect(calls.analyzeDocument).toHaveBeenCalledWith(MATTER_ID, RESOURCE_ID, REVISION_ID, expect.any(AbortSignal))
    expect(calls.analyzeDocument).toHaveBeenCalledWith(MATTER_ID, RESOURCE_ID, null, expect.any(AbortSignal))

    await expect(api.createDocumentCandidate(String(MATTER_ID), {
      operationId,
      projectId: String(PROJECT_ID),
      relativePath: '04-撰写/新文稿.md',
      documentType: 'claims',
      content: '新正文',
    }, signal)).resolves.toMatchObject({ ok: true })
    expect(calls.createDocumentCandidate).toHaveBeenCalledWith(
      MATTER_ID,
      {
        operationId,
        projectId: PROJECT_ID,
        relativePath: '04-撰写/新文稿.md',
        documentType: 'claims',
        content: '新正文',
      },
      expect.any(AbortSignal),
    )
    await expect(api.saveDocumentCandidate(String(MATTER_ID), {
      operationId,
      resourceId,
      baseRevisionId: revisionId,
      content: '保存正文',
    })).resolves.toMatchObject({ ok: true })
    await expect(api.renameDocumentCandidate(String(MATTER_ID), {
      operationId,
      resourceId,
      baseRevisionId: revisionId,
      relativePath: '04-撰写/新名称.md',
    })).resolves.toMatchObject({ ok: true })
    await expect(api.restoreDocumentCandidate(String(MATTER_ID), {
      operationId,
      resourceId,
      baseRevisionId: revisionId,
      sourceRevisionId: `revision_${'2'.repeat(32)}`,
    })).resolves.toMatchObject({ ok: true })
    expect(calls.saveDocumentCandidate).toHaveBeenCalledWith(
      MATTER_ID,
      { operationId, resourceId: RESOURCE_ID, baseRevisionId: REVISION_ID, content: '保存正文' },
      expect.any(AbortSignal),
    )
    expect(calls.renameDocumentCandidate).toHaveBeenCalledWith(
      MATTER_ID,
      { operationId, resourceId: RESOURCE_ID, baseRevisionId: REVISION_ID, relativePath: '04-撰写/新名称.md' },
      expect.any(AbortSignal),
    )
    expect(calls.restoreDocumentCandidate).toHaveBeenCalledWith(
      MATTER_ID,
      {
        operationId,
        resourceId: RESOURCE_ID,
        baseRevisionId: REVISION_ID,
        sourceRevisionId: `revision_${'2'.repeat(32)}`,
      },
      expect.any(AbortSignal),
    )

    await expect(api.adoptDocumentCandidate(String(MATTER_ID), { operationId, candidateId })).resolves.toMatchObject({ ok: true })
    await expect(api.adoptDocumentCandidate(String(MATTER_ID), {
      operationId,
      candidateId,
      materializeRelativePath: 'readable/说明书.md',
    })).resolves.toMatchObject({ ok: true })
    expect(calls.adoptDocumentCandidate).toHaveBeenNthCalledWith(
      1,
      MATTER_ID,
      { operationId, candidateId },
      expect.any(AbortSignal),
    )
    expect(calls.adoptDocumentCandidate).toHaveBeenNthCalledWith(
      2,
      MATTER_ID,
      { operationId, candidateId, materializeRelativePath: 'readable/说明书.md' },
      expect.any(AbortSignal),
    )

    await expect(api.readRecoveryDraft(String(MATTER_ID), {
      resourceId,
      baseRevisionId: revisionId,
      editorInstanceId: 'editor-1',
    })).resolves.toMatchObject({ ok: true })
    await expect(api.writeRecoveryDraft(String(MATTER_ID), {
      resourceId,
      baseRevisionId: revisionId,
      editorInstanceId: 'editor-1',
      profileId: 'profile-1',
      editSequence: 1,
      content: '草稿',
    })).resolves.toMatchObject({ ok: true })
    await expect(api.clearRecoveryDraft(String(MATTER_ID), {
      resourceId,
      baseRevisionId: revisionId,
      editorInstanceId: 'editor-1',
    })).resolves.toMatchObject({ ok: true })
    expect(calls.readRecoveryDraft).toHaveBeenCalledWith(
      MATTER_ID,
      { resourceId: RESOURCE_ID, baseRevisionId: REVISION_ID, editorInstanceId: 'editor-1' },
      expect.any(AbortSignal),
    )
    expect(calls.writeRecoveryDraft).toHaveBeenCalledWith(
      MATTER_ID,
      {
        resourceId: RESOURCE_ID,
        baseRevisionId: REVISION_ID,
        editorInstanceId: 'editor-1',
        profileId: 'profile-1',
        editSequence: 1,
        content: '草稿',
      },
      expect.any(AbortSignal),
    )
    expect(calls.clearRecoveryDraft).toHaveBeenCalledWith(
      MATTER_ID,
      { resourceId: RESOURCE_ID, baseRevisionId: REVISION_ID, editorInstanceId: 'editor-1' },
      expect.any(AbortSignal),
    )

    await expect(api.listDocumentVersions(String(MATTER_ID), resourceId)).resolves.toMatchObject({ ok: true })
    await expect(api.listDocumentSnapshots(String(MATTER_ID), resourceId)).resolves.toMatchObject({ ok: true })
    expect(calls.listDocumentVersions).toHaveBeenCalledWith(MATTER_ID, RESOURCE_ID, expect.any(AbortSignal))
    expect(calls.listDocumentSnapshots).toHaveBeenCalledWith(MATTER_ID, RESOURCE_ID, expect.any(AbortSignal))
    await expect(api.createDocumentSnapshot(String(MATTER_ID), {
      operationId,
      resourceId,
      revisionId: null,
      name: '快照',
    })).resolves.toMatchObject({ ok: true })
    expect(calls.createDocumentSnapshot).toHaveBeenCalledWith(
      MATTER_ID,
      { operationId, resourceId: RESOURCE_ID, revisionId: null, name: '快照' },
      expect.any(AbortSignal),
    )
    await expect(api.restoreDocumentSnapshotCandidate(String(MATTER_ID), {
      operationId,
      resourceId,
      baseRevisionId: revisionId,
      snapshotRecordId,
    })).resolves.toMatchObject({ ok: true })
    expect(calls.restoreDocumentSnapshotCandidate).toHaveBeenCalledWith(
      MATTER_ID,
      {
        operationId,
        resourceId: RESOURCE_ID,
        baseRevisionId: REVISION_ID,
        snapshotRecordId,
      },
      expect.any(AbortSignal),
    )
    await expect(api.exportDocument(String(MATTER_ID), {
      resourceId,
      revisionId: null,
      format: 'markdown',
      relativePath: 'exports/说明书.md',
    })).resolves.toMatchObject({ ok: true })
    expect(calls.exportDocument).toHaveBeenCalledWith(
      MATTER_ID,
      { resourceId: RESOURCE_ID, revisionId: null, format: 'markdown', relativePath: 'exports/说明书.md' },
      expect.any(AbortSignal),
    )
    await expect(api.extractDocxDocument(String(MATTER_ID), resourceId, null)).resolves.toMatchObject({ ok: true })
    expect(calls.extractDocxDocument).toHaveBeenCalledWith(MATTER_ID, RESOURCE_ID, null, expect.any(AbortSignal))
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
