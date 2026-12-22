/**
 * Maps the generated `patentWriting` Remote namespace onto the view's
 * plain-result API with a bounded client timeout and stable client errors.
 * @module @deepseek-ai/dsh-client-ui-patent-writing/client/remote-api
 */

import type { RemoteFailure, RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import type {
  AdoptDocumentCandidateRequest,
  AdoptedDocumentResult,
  CreateDocumentCandidateRequest,
  CreateDocumentSnapshotRequest,
  DocumentAnalysisResult,
  DocumentCandidateResult,
  ExportedDocumentResult,
  RenameDocumentCandidateRequest,
  RestoreDocumentCandidateRequest,
  RestoreDocumentSnapshotRequest,
  SaveDocumentCandidateRequest,
  WriteRecoveryDraftRequest,
  WriteRecoveryDraftResult,
  WritingCaseDetail,
  WritingDocumentContent,
  WritingDocumentInfo,
  WritingDocumentSnapshotInfo,
  WritingDocumentVersion,
  WritingDocxContent,
  WritingMaterialContent,
  WritingMaterialListResult,
  WritingRecoveryDraft,
  ClearRecoveryDraftResult,
  CreatedDocumentSnapshotResult,
  ExportDocumentRequest,
  RecoveryDraftScope,
} from '@deepseek-ai/dsh-patent-writing/types'
import {
  isWritingErrorCode,
  type AdoptDocumentCandidateInput,
  type CreateDocumentCandidateInput,
  type CreateDocumentSnapshotInput,
  type ExportDocumentInput,
  type RecoveryDraftScopeInput,
  type RenameDocumentCandidateInput,
  type RestoreDocumentCandidateInput,
  type RestoreDocumentSnapshotInput,
  type SaveDocumentCandidateInput,
  type WriteRecoveryDraftInput,
  type WritingApi,
  type WritingApiResult,
  type WritingClientError,
} from './writing-model.ts'

/** Default per-call client timeout in milliseconds. */
export const WRITING_CALL_TIMEOUT_MS = 15_000

type RemoteArgsCall<Args extends readonly unknown[], T> = (
  ...args: [...Args, AbortSignal?]
) => Promise<RemoteResult<T>>

type MatterId = WritingCaseDetail['matterId']
type ProjectId = WritingCaseDetail['projects'][number]['projectId']
type ResourceId = WritingDocumentInfo['resourceId']
type RevisionId = WritingDocumentInfo['currentRevision']

/** Structural face of the generated `patentWriting` Remote methods read by this view. */
export type PatentWritingRemoteFace = {
  readonly listAuthorizedMatters: RemoteArgsCall<[], readonly MatterId[]>
  readonly openCase: RemoteArgsCall<[matterId: MatterId], WritingCaseDetail>
  readonly listDocuments: RemoteArgsCall<[matterId: MatterId, projectId: ProjectId], readonly WritingDocumentInfo[]>
  readonly readDocument: RemoteArgsCall<
    [matterId: MatterId, resourceId: ResourceId, revisionId: RevisionId | null],
    WritingDocumentContent
  >
  readonly analyzeDocument: RemoteArgsCall<
    [matterId: MatterId, resourceId: ResourceId, revisionId: RevisionId | null],
    DocumentAnalysisResult
  >
  readonly listMaterials: RemoteArgsCall<[matterId: MatterId], WritingMaterialListResult>
  readonly openMaterial: RemoteArgsCall<
    [matterId: MatterId, resourceId: ResourceId, revisionId: RevisionId | null],
    WritingMaterialContent
  >
  readonly createDocumentCandidate: RemoteArgsCall<
    [matterId: MatterId, request: CreateDocumentCandidateRequest],
    DocumentCandidateResult
  >
  readonly saveDocumentCandidate: RemoteArgsCall<
    [matterId: MatterId, request: SaveDocumentCandidateRequest],
    DocumentCandidateResult
  >
  readonly renameDocumentCandidate: RemoteArgsCall<
    [matterId: MatterId, request: RenameDocumentCandidateRequest],
    DocumentCandidateResult
  >
  readonly restoreDocumentCandidate: RemoteArgsCall<
    [matterId: MatterId, request: RestoreDocumentCandidateRequest],
    DocumentCandidateResult
  >
  readonly adoptDocumentCandidate: RemoteArgsCall<
    [matterId: MatterId, request: AdoptDocumentCandidateRequest],
    AdoptedDocumentResult
  >
  readonly readRecoveryDraft: RemoteArgsCall<
    [matterId: MatterId, scope: RecoveryDraftScope],
    WritingRecoveryDraft | null
  >
  readonly writeRecoveryDraft: RemoteArgsCall<
    [matterId: MatterId, request: WriteRecoveryDraftRequest],
    WriteRecoveryDraftResult
  >
  readonly clearRecoveryDraft: RemoteArgsCall<
    [matterId: MatterId, scope: RecoveryDraftScope],
    ClearRecoveryDraftResult
  >
  readonly listDocumentVersions: RemoteArgsCall<
    [matterId: MatterId, resourceId: ResourceId],
    WritingDocumentVersion[]
  >
  readonly listDocumentSnapshots: RemoteArgsCall<
    [matterId: MatterId, resourceId: ResourceId],
    WritingDocumentSnapshotInfo[]
  >
  readonly createDocumentSnapshot: RemoteArgsCall<
    [matterId: MatterId, request: CreateDocumentSnapshotRequest],
    CreatedDocumentSnapshotResult
  >
  readonly restoreDocumentSnapshotCandidate: RemoteArgsCall<
    [matterId: MatterId, request: RestoreDocumentSnapshotRequest],
    DocumentCandidateResult
  >
  readonly exportDocument: RemoteArgsCall<
    [matterId: MatterId, request: ExportDocumentRequest],
    ExportedDocumentResult
  >
  readonly extractDocxDocument: RemoteArgsCall<
    [matterId: MatterId, resourceId: ResourceId, revisionId: RevisionId | null],
    WritingDocxContent
  >
}

function patentCaseCodeOf(details: RemoteFailure['details']): string | undefined {
  if (!('patentCaseCode' in details)) return undefined
  const value: unknown = (details as { readonly patentCaseCode?: unknown }).patentCaseCode
  return typeof value === 'string' ? value : undefined
}

/** Map one Remote failure branch to the client writing error vocabulary. */
function mapFailure(error: RemoteFailure, timedOut: boolean): WritingClientError {
  if (timedOut) return { code: 'TIMEOUT', message: error.message }
  if (isWritingErrorCode(error.code)) {
    const patentCaseCode = patentCaseCodeOf(error.details)
    return {
      code: error.code,
      message: error.message,
      ...(patentCaseCode === undefined ? {} : { patentCaseCode }),
    }
  }
  return { code: 'UNKNOWN', message: error.message }
}

function scopeRequest(scope: RecoveryDraftScopeInput): RecoveryDraftScope {
  return {
    resourceId: scope.resourceId as ResourceId,
    baseRevisionId: scope.baseRevisionId as RevisionId,
    editorInstanceId: scope.editorInstanceId,
    ...(scope.profileId === undefined ? {} : { profileId: scope.profileId }),
  }
}

function createCandidateRequest(request: CreateDocumentCandidateInput): CreateDocumentCandidateRequest {
  return {
    operationId: request.operationId as CreateDocumentCandidateRequest['operationId'],
    projectId: request.projectId as CreateDocumentCandidateRequest['projectId'],
    relativePath: request.relativePath,
    documentType: request.documentType,
    content: request.content,
  }
}

function saveCandidateRequest(request: SaveDocumentCandidateInput): SaveDocumentCandidateRequest {
  return {
    operationId: request.operationId as SaveDocumentCandidateRequest['operationId'],
    resourceId: request.resourceId as ResourceId,
    baseRevisionId: request.baseRevisionId as RevisionId,
    content: request.content,
  }
}

function renameCandidateRequest(request: RenameDocumentCandidateInput): RenameDocumentCandidateRequest {
  return {
    operationId: request.operationId as RenameDocumentCandidateRequest['operationId'],
    resourceId: request.resourceId as ResourceId,
    baseRevisionId: request.baseRevisionId as RevisionId,
    relativePath: request.relativePath,
  }
}

function restoreCandidateRequest(request: RestoreDocumentCandidateInput): RestoreDocumentCandidateRequest {
  return {
    operationId: request.operationId as RestoreDocumentCandidateRequest['operationId'],
    resourceId: request.resourceId as ResourceId,
    baseRevisionId: request.baseRevisionId as RevisionId,
    sourceRevisionId: request.sourceRevisionId as RevisionId,
  }
}

function adoptCandidateRequest(request: AdoptDocumentCandidateInput): AdoptDocumentCandidateRequest {
  return {
    operationId: request.operationId as AdoptDocumentCandidateRequest['operationId'],
    candidateId: request.candidateId as AdoptDocumentCandidateRequest['candidateId'],
    ...(request.materializeRelativePath === undefined
      ? {}
      : { materializeRelativePath: request.materializeRelativePath }),
  }
}

function writeRecoveryRequest(request: WriteRecoveryDraftInput): WriteRecoveryDraftRequest {
  return {
    ...scopeRequest(request),
    editSequence: request.editSequence,
    content: request.content,
  }
}

function createSnapshotRequest(request: CreateDocumentSnapshotInput): CreateDocumentSnapshotRequest {
  return {
    operationId: request.operationId as CreateDocumentSnapshotRequest['operationId'],
    resourceId: request.resourceId as ResourceId,
    revisionId: request.revisionId as RevisionId | null,
    name: request.name,
  }
}

function restoreSnapshotRequest(request: RestoreDocumentSnapshotInput): RestoreDocumentSnapshotRequest {
  return {
    operationId: request.operationId as RestoreDocumentSnapshotRequest['operationId'],
    resourceId: request.resourceId as ResourceId,
    baseRevisionId: request.baseRevisionId as RevisionId,
    snapshotRecordId: request.snapshotRecordId as RestoreDocumentSnapshotRequest['snapshotRecordId'],
  }
}

function exportRequest(request: ExportDocumentInput): ExportDocumentRequest {
  return {
    resourceId: request.resourceId as ResourceId,
    revisionId: request.revisionId as RevisionId | null,
    format: request.format,
    relativePath: request.relativePath,
  }
}

/**
 * Wrap one Remote call with timeout, cancellation, and error normalization.
 * @param call - Remote method invocation receiving the composed signal.
 * @param outer - Optional caller cancellation signal.
 * @param timeoutMs - Per-call timeout in milliseconds.
 * @returns normalized client result.
 */
async function boundedCall<T>(
  call: (signal: AbortSignal) => Promise<RemoteResult<T>>,
  outer: AbortSignal | undefined,
  timeoutMs: number,
): Promise<WritingApiResult<T>> {
  const timeout = AbortSignal.timeout(timeoutMs)
  const signal = outer === undefined ? timeout : AbortSignal.any([outer, timeout])
  try {
    const result = await call(signal)
    return result.ok
      ? { ok: true, value: result.value }
      : { ok: false, error: mapFailure(result.error, timeout.aborted) }
  } catch (error) {
    return {
      ok: false,
      error: {
        code: timeout.aborted ? 'TIMEOUT' : 'NETWORK',
        message: error instanceof Error ? error.message : String(error),
      },
    }
  }
}

/**
 * Build the injected writing API from the generated Remote namespace.
 * @param remote - Generated `ctx.remote.patentWriting` read methods.
 * @param options - Optional timeout override (tests).
 * @returns Plain-result read API used by the writing view.
 */
export function createWritingApi(
  remote: PatentWritingRemoteFace,
  options: { readonly timeoutMs?: number } = {},
): WritingApi {
  const timeoutMs = options.timeoutMs ?? WRITING_CALL_TIMEOUT_MS
  return {
    listAuthorizedMatters: signal => boundedCall(async (callSignal) => {
      const result = await remote.listAuthorizedMatters(callSignal)
      return result.ok ? { ok: true as const, value: result.value.map(id => String(id)) } : result
    }, signal, timeoutMs),
    openCase: (matterId, signal) =>
      boundedCall(callSignal => remote.openCase(matterId as MatterId, callSignal), signal, timeoutMs),
    listDocuments: (matterId, projectId, signal) =>
      boundedCall(callSignal =>
        remote.listDocuments(matterId as MatterId, projectId as ProjectId, callSignal), signal, timeoutMs),
    readDocument: (matterId, resourceId, revisionId, signal) =>
      boundedCall(callSignal => remote.readDocument(
        matterId as MatterId,
        resourceId as ResourceId,
        revisionId as RevisionId | null,
        callSignal,
      ), signal, timeoutMs),
    analyzeDocument: (matterId, resourceId, revisionId, signal) =>
      boundedCall(callSignal => remote.analyzeDocument(
        matterId as MatterId,
        resourceId as ResourceId,
        revisionId as RevisionId | null,
        callSignal,
      ), signal, timeoutMs),
    listMaterials: (matterId, signal) =>
      boundedCall(callSignal => remote.listMaterials(matterId as MatterId, callSignal), signal, timeoutMs),
    openMaterial: (matterId, resourceId, revisionId, signal) =>
      boundedCall(callSignal => remote.openMaterial(
        matterId as MatterId,
        resourceId as ResourceId,
        revisionId as RevisionId | null,
        callSignal,
      ), signal, timeoutMs),
    createDocumentCandidate: (matterId, request, signal) =>
      boundedCall(callSignal => remote.createDocumentCandidate(
        matterId as MatterId,
        createCandidateRequest(request),
        callSignal,
      ), signal, timeoutMs),
    saveDocumentCandidate: (matterId, request, signal) =>
      boundedCall(callSignal => remote.saveDocumentCandidate(
        matterId as MatterId,
        saveCandidateRequest(request),
        callSignal,
      ), signal, timeoutMs),
    renameDocumentCandidate: (matterId, request, signal) =>
      boundedCall(callSignal => remote.renameDocumentCandidate(
        matterId as MatterId,
        renameCandidateRequest(request),
        callSignal,
      ), signal, timeoutMs),
    restoreDocumentCandidate: (matterId, request, signal) =>
      boundedCall(callSignal => remote.restoreDocumentCandidate(
        matterId as MatterId,
        restoreCandidateRequest(request),
        callSignal,
      ), signal, timeoutMs),
    adoptDocumentCandidate: (matterId, request, signal) =>
      boundedCall(callSignal => remote.adoptDocumentCandidate(
        matterId as MatterId,
        adoptCandidateRequest(request),
        callSignal,
      ), signal, timeoutMs),
    readRecoveryDraft: (matterId, scope, signal) =>
      boundedCall(callSignal => remote.readRecoveryDraft(
        matterId as MatterId,
        scopeRequest(scope),
        callSignal,
      ), signal, timeoutMs),
    writeRecoveryDraft: (matterId, request, signal) =>
      boundedCall(callSignal => remote.writeRecoveryDraft(
        matterId as MatterId,
        writeRecoveryRequest(request),
        callSignal,
      ), signal, timeoutMs),
    clearRecoveryDraft: (matterId, scope, signal) =>
      boundedCall(callSignal => remote.clearRecoveryDraft(
        matterId as MatterId,
        scopeRequest(scope),
        callSignal,
      ), signal, timeoutMs),
    listDocumentVersions: (matterId, resourceId, signal) =>
      boundedCall(callSignal => remote.listDocumentVersions(
        matterId as MatterId,
        resourceId as ResourceId,
        callSignal,
      ), signal, timeoutMs),
    listDocumentSnapshots: (matterId, resourceId, signal) =>
      boundedCall(callSignal => remote.listDocumentSnapshots(
        matterId as MatterId,
        resourceId as ResourceId,
        callSignal,
      ), signal, timeoutMs),
    createDocumentSnapshot: (matterId, request, signal) =>
      boundedCall(callSignal => remote.createDocumentSnapshot(
        matterId as MatterId,
        createSnapshotRequest(request),
        callSignal,
      ), signal, timeoutMs),
    restoreDocumentSnapshotCandidate: (matterId, request, signal) =>
      boundedCall(callSignal => remote.restoreDocumentSnapshotCandidate(
        matterId as MatterId,
        restoreSnapshotRequest(request),
        callSignal,
      ), signal, timeoutMs),
    exportDocument: (matterId, request, signal) =>
      boundedCall(callSignal => remote.exportDocument(
        matterId as MatterId,
        exportRequest(request),
        callSignal,
      ), signal, timeoutMs),
    extractDocxDocument: (matterId, resourceId, revisionId, signal) =>
      boundedCall(callSignal => remote.extractDocxDocument(
        matterId as MatterId,
        resourceId as ResourceId,
        revisionId as RevisionId | null,
        callSignal,
      ), signal, timeoutMs),
  }
}
