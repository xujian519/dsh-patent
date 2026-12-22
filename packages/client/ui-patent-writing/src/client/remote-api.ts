/**
 * Maps the generated `patentWriting` Remote namespace onto the view's
 * plain-result API with a bounded client timeout and stable client errors.
 * @module @deepseek-ai/dsh-client-ui-patent-writing/client/remote-api
 */

import type { RemoteFailure, RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import type {
  WritingCaseDetail,
  WritingDocumentContent,
  WritingDocumentInfo,
  WritingMaterialContent,
  WritingMaterialListResult,
} from '@deepseek-ai/dsh-patent-writing/types'
import {
  isWritingErrorCode,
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
  readonly listMaterials: RemoteArgsCall<[matterId: MatterId], WritingMaterialListResult>
  readonly openMaterial: RemoteArgsCall<
    [matterId: MatterId, resourceId: ResourceId, revisionId: RevisionId | null],
    WritingMaterialContent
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
    listMaterials: (matterId, signal) =>
      boundedCall(callSignal => remote.listMaterials(matterId as MatterId, callSignal), signal, timeoutMs),
    openMaterial: (matterId, resourceId, revisionId, signal) =>
      boundedCall(callSignal => remote.openMaterial(
        matterId as MatterId,
        resourceId as ResourceId,
        revisionId as RevisionId | null,
        callSignal,
      ), signal, timeoutMs),
  }
}
