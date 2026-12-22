/**
 * Maps the generated `patentWorkbench` Remote namespace onto the view's
 * plain-result API with a bounded client timeout and stable client errors.
 * @module @deepseek-ai/dsh-client-ui-patent-workbench/client/remote-api
 */

import type { RemoteFailure, RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import type {
  AnnotationPatchRequest,
  AnnotationPatchResult,
  CaseSummary,
  FigureCaseSnapshot,
  ProjectAnnotationPatchRequest,
  ProjectAnnotationPatchResult,
  ProjectCaseSummary,
  ProjectFigureCaseSnapshot,
  ProjectRef,
  ProjectRevisionApprovalRequest,
  ProjectWorkbenchCatalog,
  ProjectWorkbenchFigureMediaPayload,
  ProjectWorkbenchFigureVersion,
  ProjectWorkbenchSpecificationParagraph,
  RevisionApprovalRequest,
  WorkbenchFigureMediaPayload,
  WorkbenchFigureVersion,
  WorkbenchSpecificationParagraph,
} from '@deepseek-ai/dsh-patent-workbench/types'
import type {} from '@deepseek-ai/dsh-patent-workbench/types'
import type { WorkbenchApi, WorkbenchApiResult, WorkbenchClientError } from './workbench-model.ts'

/** Default per-call client timeout in milliseconds. */
export const WORKBENCH_CALL_TIMEOUT_MS = 15_000

type RemoteArgsCall<Args extends readonly unknown[], T> = (
  ...args: [...Args, AbortSignal?]
) => Promise<RemoteResult<T>>

/** Structural face of the generated `patentWorkbench` Remote methods. */
export type PatentWorkbenchRemoteFace = {
  readonly listCases: RemoteArgsCall<[], readonly CaseSummary[]>
  readonly listProjects: RemoteArgsCall<[], ProjectWorkbenchCatalog>
  readonly readCaseSummary: RemoteArgsCall<[caseId: string], CaseSummary>
  readonly listFigureVersions: RemoteArgsCall<[caseId: string, figureId: string], readonly WorkbenchFigureVersion[]>
  readonly readFigureSnapshot: RemoteArgsCall<[caseId: string, figureId: string], FigureCaseSnapshot>
  readonly readFigureVersionSnapshot: RemoteArgsCall<[caseId: string, figureId: string, artifactRef: string], FigureCaseSnapshot>
  readonly readFigureMedia: RemoteArgsCall<[caseId: string, figureId: string], WorkbenchFigureMediaPayload>
  readonly readFigureVersionMedia: RemoteArgsCall<[caseId: string, figureId: string, artifactRef: string], WorkbenchFigureMediaPayload>
  readonly readSpecificationParagraph: RemoteArgsCall<[caseId: string, paragraphRef: string], WorkbenchSpecificationParagraph>
  readonly applyAnnotationPatch: RemoteArgsCall<[request: AnnotationPatchRequest], AnnotationPatchResult>
  readonly approveRevision: RemoteArgsCall<[request: RevisionApprovalRequest], AnnotationPatchResult>
  readonly readProjectCaseSummary: RemoteArgsCall<[ref: ProjectRef], ProjectCaseSummary>
  readonly listProjectFigureVersions: RemoteArgsCall<[ref: ProjectRef, figureId: string], readonly ProjectWorkbenchFigureVersion[]>
  readonly readProjectFigureSnapshot: RemoteArgsCall<[ref: ProjectRef, figureId: string], ProjectFigureCaseSnapshot>
  readonly readProjectFigureVersionSnapshot: RemoteArgsCall<
    [ref: ProjectRef, figureId: string, artifactRef: string], ProjectFigureCaseSnapshot
  >
  readonly readProjectFigureMedia: RemoteArgsCall<[ref: ProjectRef, figureId: string], ProjectWorkbenchFigureMediaPayload>
  readonly readProjectFigureVersionMedia: RemoteArgsCall<
    [ref: ProjectRef, figureId: string, artifactRef: string], ProjectWorkbenchFigureMediaPayload
  >
  readonly readProjectSpecificationParagraph: RemoteArgsCall<
    [ref: ProjectRef, paragraphRef: string], ProjectWorkbenchSpecificationParagraph
  >
  readonly applyProjectAnnotationPatch: RemoteArgsCall<
    [request: ProjectAnnotationPatchRequest], ProjectAnnotationPatchResult
  >
  readonly approveProjectRevision: RemoteArgsCall<
    [request: ProjectRevisionApprovalRequest], ProjectAnnotationPatchResult
  >
}

/** Map one Remote failure branch to the client workbench error vocabulary. */
function mapFailure(error: RemoteFailure, timedOut: boolean): WorkbenchClientError {
  if (timedOut) return { code: 'TIMEOUT', message: error.message }
  if (error.code === 'workbench/request-failed') {
    const workbenchError = error.details.workbenchError
    return {
      code: workbenchError.code,
      message: workbenchError.message,
      ...(workbenchError.details === undefined ? {} : { details: workbenchError.details }),
    }
  }
  return { code: 'NETWORK', message: error.message }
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
): Promise<WorkbenchApiResult<T>> {
  const controller = new AbortController()
  const state = { timedOut: false }
  const timer = setTimeout(() => {
    state.timedOut = true
    controller.abort()
  }, timeoutMs)
  const onOuterAbort = (): void => { controller.abort() }
  if (outer?.aborted === true) controller.abort()
  else outer?.addEventListener('abort', onOuterAbort, { once: true })
  const cleanup = (): void => {
    clearTimeout(timer)
    outer?.removeEventListener('abort', onOuterAbort)
  }
  try {
    const result = await Promise.resolve().then(() => call(controller.signal))
    cleanup()
    if (result.ok) return { ok: true, value: result.value }
    return { ok: false, error: mapFailure(result.error, state.timedOut) }
  } catch (error) {
    cleanup()
    return {
      ok: false,
      error: {
        code: state.timedOut ? 'TIMEOUT' : 'NETWORK',
        message: error instanceof Error ? error.message : String(error),
      },
    }
  }
}

/**
 * Build the injected workbench API from the generated Remote namespace.
 * @param remote - Generated `ctx.remote.patentWorkbench` methods.
 * @param options - Optional timeout override (tests).
 * @returns plain-result read API used by the workbench view.
 */
export function createWorkbenchApi(
  remote: PatentWorkbenchRemoteFace,
  options: { readonly timeoutMs?: number } = {},
): WorkbenchApi {
  const timeoutMs = options.timeoutMs ?? WORKBENCH_CALL_TIMEOUT_MS
  return {
    listCases: signal => boundedCall(callSignal => remote.listCases(callSignal), signal, timeoutMs),
    listProjects: signal => boundedCall(callSignal => remote.listProjects(callSignal), signal, timeoutMs),
    readCaseSummary: (caseId, signal) => boundedCall(callSignal => remote.readCaseSummary(caseId, callSignal), signal, timeoutMs),
    listFigureVersions: (caseId, figureId, signal) =>
      boundedCall(callSignal => remote.listFigureVersions(caseId, figureId, callSignal), signal, timeoutMs),
    readFigureSnapshot: (caseId, figureId, signal) =>
      boundedCall(callSignal => remote.readFigureSnapshot(caseId, figureId, callSignal), signal, timeoutMs),
    readFigureVersionSnapshot: (caseId, figureId, artifactRef, signal) =>
      boundedCall(callSignal => remote.readFigureVersionSnapshot(caseId, figureId, artifactRef, callSignal), signal, timeoutMs),
    readFigureMedia: (caseId, figureId, signal) =>
      boundedCall(callSignal => remote.readFigureMedia(caseId, figureId, callSignal), signal, timeoutMs),
    readFigureVersionMedia: (caseId, figureId, artifactRef, signal) =>
      boundedCall(callSignal => remote.readFigureVersionMedia(caseId, figureId, artifactRef, callSignal), signal, timeoutMs),
    readSpecificationParagraph: (caseId, paragraphRef, signal) =>
      boundedCall(callSignal => remote.readSpecificationParagraph(caseId, paragraphRef, callSignal), signal, timeoutMs),
    applyAnnotationPatch: (request, signal) =>
      boundedCall(callSignal => remote.applyAnnotationPatch(request, callSignal), signal, timeoutMs),
    approveRevision: (request, signal) =>
      boundedCall(callSignal => remote.approveRevision(request, callSignal), signal, timeoutMs),
    readProjectCaseSummary: (ref, signal) =>
      boundedCall(callSignal => remote.readProjectCaseSummary(ref, callSignal), signal, timeoutMs),
    listProjectFigureVersions: (ref, figureId, signal) =>
      boundedCall(callSignal => remote.listProjectFigureVersions(ref, figureId, callSignal), signal, timeoutMs),
    readProjectFigureSnapshot: (ref, figureId, signal) =>
      boundedCall(callSignal => remote.readProjectFigureSnapshot(ref, figureId, callSignal), signal, timeoutMs),
    readProjectFigureVersionSnapshot: (ref, figureId, artifactRef, signal) =>
      boundedCall(callSignal => remote.readProjectFigureVersionSnapshot(ref, figureId, artifactRef, callSignal), signal, timeoutMs),
    readProjectFigureMedia: (ref, figureId, signal) =>
      boundedCall(callSignal => remote.readProjectFigureMedia(ref, figureId, callSignal), signal, timeoutMs),
    readProjectFigureVersionMedia: (ref, figureId, artifactRef, signal) =>
      boundedCall(callSignal => remote.readProjectFigureVersionMedia(ref, figureId, artifactRef, callSignal), signal, timeoutMs),
    readProjectSpecificationParagraph: (ref, paragraphRef, signal) =>
      boundedCall(callSignal => remote.readProjectSpecificationParagraph(ref, paragraphRef, callSignal), signal, timeoutMs),
    applyProjectAnnotationPatch: (request, signal) =>
      boundedCall(callSignal => remote.applyProjectAnnotationPatch(request, callSignal), signal, timeoutMs),
    approveProjectRevision: (request, signal) =>
      boundedCall(callSignal => remote.approveProjectRevision(request, callSignal), signal, timeoutMs),
  }
}
