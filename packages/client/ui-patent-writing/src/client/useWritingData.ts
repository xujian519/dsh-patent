/**
 * React data hooks for the read-only writing view: cases, project documents,
 * document content, and PDF materials. Each request is keyed by its exact
 * selection and aborts the previous request when the selection changes.
 * @module @deepseek-ai/dsh-client-ui-patent-writing/client/useWritingData
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  WritingCaseDetail,
  WritingDocumentContent,
  WritingDocumentInfo,
  WritingMaterialContent,
  WritingMaterialListResult,
} from '@deepseek-ai/dsh-patent-writing/types'
import type { WritingApi, WritingApiResult, WritingClientError } from './writing-model.ts'

/** Selection of one committed document or material revision. */
export interface WritingResourceSelection {
  readonly resourceId: string
  readonly revisionId: string
}

/** State returned by a read request hook. */
export interface WritingLoadState<T> {
  readonly value?: T
  readonly loading: boolean
  readonly error?: WritingClientError
  readonly retry: () => void
}

interface LoadedState<T> {
  readonly key?: string
  readonly loading: boolean
  readonly value?: T
  readonly error?: WritingClientError
}

function useWritingLoad<T>(
  key: string | undefined,
  load: ((signal: AbortSignal) => Promise<WritingApiResult<T>>) | undefined,
): WritingLoadState<T> {
  const [tick, setTick] = useState(0)
  const [state, setState] = useState<LoadedState<T>>({ loading: false })
  useEffect(() => {
    if (key === undefined || load === undefined) {
      setState({ loading: false })
      return
    }
    const controller = new AbortController()
    setState({ key, loading: true })
    void load(controller.signal).then((result) => {
      if (controller.signal.aborted) return
      setState(result.ok
        ? { key, loading: false, value: result.value }
        : { key, loading: false, error: result.error })
    })
    return () => { controller.abort() }
  }, [key, load, tick])
  const retry = useCallback(() => { setTick(value => value + 1) }, [])
  const matched = state.key === key ? state : { loading: key !== undefined }
  return {
    ...(matched.value === undefined ? {} : { value: matched.value }),
    loading: matched.loading,
    ...(matched.error === undefined ? {} : { error: matched.error }),
    retry,
  }
}

/**
 * Load the authorized managed case list.
 * @param api - Injected read-only writing API.
 * @returns Case identifiers, loading state, error, and retry action.
 */
export function useWritingMatters(api: WritingApi): WritingLoadState<readonly string[]> {
  const load = useCallback((signal: AbortSignal) => api.listAuthorizedMatters(signal), [api])
  return useWritingLoad('matters', load)
}

/**
 * Load one case's committed projects and documents.
 * @param api - Injected read-only writing API.
 * @param matterId - Selected case identity, or undefined before selection.
 * @returns Case detail state and retry action.
 */
export function useWritingCase(
  api: WritingApi,
  matterId: string | undefined,
): WritingLoadState<WritingCaseDetail> {
  const key = matterId === undefined ? undefined : `case:${matterId}`
  const load = useMemo(() => matterId === undefined
    ? undefined
    : (signal: AbortSignal) => api.openCase(matterId, signal), [api, matterId])
  return useWritingLoad(key, load)
}

/**
 * Load committed documents for one project in the selected case.
 * @param api - Injected read-only writing API.
 * @param matterId - Selected case identity.
 * @param projectId - Selected project identity.
 * @returns Project document list state and retry action.
 */
export function useWritingDocuments(
  api: WritingApi,
  matterId: string | undefined,
  projectId: string | undefined,
): WritingLoadState<readonly WritingDocumentInfo[]> {
  const key = matterId === undefined || projectId === undefined
    ? undefined
    : `documents:${matterId}:${projectId}`
  const load = useMemo(() => matterId === undefined || projectId === undefined
    ? undefined
    : (signal: AbortSignal) => api.listDocuments(matterId, projectId, signal), [api, matterId, projectId])
  return useWritingLoad(key, load)
}

/**
 * Read the exact committed text of one selected document.
 * @param api - Injected read-only writing API.
 * @param matterId - Selected case identity.
 * @param selection - Selected document resource and revision.
 * @returns Document content state and retry action.
 */
export function useWritingDocument(
  api: WritingApi,
  matterId: string | undefined,
  selection: WritingResourceSelection | undefined,
): WritingLoadState<WritingDocumentContent> {
  const resourceId = selection?.resourceId
  const revisionId = selection?.revisionId
  const key = matterId === undefined || resourceId === undefined || revisionId === undefined
    ? undefined
    : `document:${matterId}:${resourceId}:${revisionId}`
  const load = useMemo(() => matterId === undefined || resourceId === undefined || revisionId === undefined
    ? undefined
    : (signal: AbortSignal) => api.readDocument(matterId, resourceId, revisionId, signal),
  [api, matterId, resourceId, revisionId])
  return useWritingLoad(key, load)
}

/**
 * Load the bounded committed PDF material list for one case.
 * @param api - Injected read-only writing API.
 * @param matterId - Selected case identity.
 * @returns Material list state and retry action.
 */
export function useWritingMaterials(
  api: WritingApi,
  matterId: string | undefined,
): WritingLoadState<WritingMaterialListResult> {
  const key = matterId === undefined ? undefined : `materials:${matterId}`
  const load = useMemo(() => matterId === undefined
    ? undefined
    : (signal: AbortSignal) => api.listMaterials(matterId, signal), [api, matterId])
  return useWritingLoad(key, load)
}

/**
 * Read one exact committed PDF material and its base64 bytes.
 * @param api - Injected read-only writing API.
 * @param matterId - Selected case identity.
 * @param selection - Selected material resource and revision.
 * @returns Material content state and retry action.
 */
export function useWritingMaterial(
  api: WritingApi,
  matterId: string | undefined,
  selection: WritingResourceSelection | undefined,
): WritingLoadState<WritingMaterialContent> {
  const resourceId = selection?.resourceId
  const revisionId = selection?.revisionId
  const key = matterId === undefined || resourceId === undefined || revisionId === undefined
    ? undefined
    : `material:${matterId}:${resourceId}:${revisionId}`
  const load = useMemo(() => matterId === undefined || resourceId === undefined || revisionId === undefined
    ? undefined
    : (signal: AbortSignal) => api.openMaterial(matterId, resourceId, revisionId, signal),
  [api, matterId, resourceId, revisionId])
  return useWritingLoad(key, load)
}
