/**
 * React data hooks for the read-only workbench: case list, summary, versions,
 * snapshot/media, and specification paragraphs, each guarded against stale
 * responses with an abort controller and its abort state.
 * @module @deepseek-ai/dsh-client-ui-patent-workbench/client/useWorkbenchData
 */

import { useCallback, useEffect, useState } from 'react'
import type {
  CaseSummary,
  FigureCaseSnapshot,
  ProjectRef,
  ProjectWorkbenchCatalog,
  WorkbenchFigureMediaPayload,
  WorkbenchFigureVersion,
  WorkbenchSpecificationParagraph,
} from '@deepseek-ai/dsh-patent-workbench/types'
import {
  figureResourceKey,
  figureSnapshotLoadKey,
  mediaMatchesSnapshot,
  type WorkbenchApi,
  type WorkbenchClientError,
} from './workbench-model.ts'
import { projectFigureResourceKey, projectSelectionKey } from './project-workbench-model.ts'

/** State returned by the case-list hook. */
export type CaseListState = {
  readonly cases: readonly CaseSummary[]
  readonly loading: boolean
  readonly error?: WorkbenchClientError | undefined
  readonly selectedCaseId?: string | undefined
  readonly selectCase: (caseId: string) => void
  readonly retry: () => void
}

/**
 * Load the case list and auto-select the first case when none is selected.
 * @param api - Injected read-only workbench API.
 * @returns Case list state and actions.
 */
export function useCaseList(api: WorkbenchApi): CaseListState {
  const [cases, setCases] = useState<readonly CaseSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<WorkbenchClientError>()
  const [tick, setTick] = useState(0)
  const [selectedCaseId, setSelectedCaseId] = useState<string>()
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError(undefined)
    void api.listCases(controller.signal).then((result) => {
      if (isAborted(controller.signal)) return
      setLoading(false)
      if (!result.ok) {
        setError(result.error)
        return
      }
      setCases(result.value)
      setSelectedCaseId((previous) => {
        if (previous !== undefined && result.value.some(item => String(item.caseId) === previous)) return previous
        const first = result.value[0]
        return first === undefined ? undefined : String(first.caseId)
      })
    })
    return () => {
      controller.abort()
    }
  }, [api, tick])
  const selectCase = useCallback((caseId: string) => { setSelectedCaseId(caseId) }, [])
  const retry = useCallback(() => { setTick(value => value + 1) }, [])
  return { cases, loading, error, selectedCaseId, selectCase, retry }
}

/** State returned by the managed project catalog hook. */
export type ProjectCatalogState = {
  readonly catalog?: ProjectWorkbenchCatalog | undefined
  readonly loading: boolean
  readonly settled: boolean
  readonly error?: WorkbenchClientError | undefined
  readonly retry: () => void
}

/**
 * Load explicitly selectable managed projects without selecting one automatically.
 * @param api - Injected read-only workbench API.
 * @returns Project catalog, loading state, errors, and retry action.
 */
export function useProjectCatalog(api: WorkbenchApi): ProjectCatalogState {
  const [catalog, setCatalog] = useState<ProjectWorkbenchCatalog>()
  const [loading, setLoading] = useState(true)
  const [settled, setSettled] = useState(false)
  const [error, setError] = useState<WorkbenchClientError>()
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError(undefined)
    void api.listProjects(controller.signal).then((result) => {
      if (isAborted(controller.signal)) return
      setLoading(false)
      setSettled(true)
      if (!result.ok) {
        setError(result.error)
        return
      }
      setCatalog(result.value)
    })
    return () => { controller.abort() }
  }, [api, tick])
  const retry = useCallback(() => { setTick(value => value + 1) }, [])
  return {
    ...(catalog === undefined ? {} : { catalog }), loading, settled,
    ...(error === undefined ? {} : { error }), retry,
  }
}

/** State returned by the case-summary hook. */
export type CaseSummaryState = {
  readonly summary?: CaseSummary | undefined
  readonly loading: boolean
  readonly error?: WorkbenchClientError | undefined
  readonly retry: () => void
}

/**
 * Load the selected case summary.
 * @param api - Injected read-only workbench API.
 * @param caseId - Selected case id.
 * @param refreshKey - Incrementing counter that reloads the current summary while keeping the case selection.
 * @param project - Explicit managed project selection; omitted reads the shared compatibility projection.
 * @returns Case summary state and retry action.
 */
export function useCaseSummary(
  api: WorkbenchApi,
  caseId: string | undefined,
  refreshKey = 0,
  project?: ProjectRef,
): CaseSummaryState {
  const [loaded, setLoaded] = useState<{ readonly key: string; readonly summary: CaseSummary }>()
  const [loading, setLoading] = useState(false)
  const [failure, setFailure] = useState<{ readonly key: string; readonly error: WorkbenchClientError }>()
  const [tick, setTick] = useState(0)
  let key: string | undefined
  if (caseId !== undefined) {
    key = project === undefined
      ? JSON.stringify(['shared', caseId])
      : JSON.stringify([projectSelectionKey(project), caseId])
  }
  useEffect(() => {
    if (caseId === undefined || key === undefined) {
      setLoading(false)
      setFailure(undefined)
      return
    }
    const controller = new AbortController()
    setLoading(true)
    setFailure(undefined)
    const load = project === undefined
      ? api.readCaseSummary(caseId, controller.signal)
      : api.readProjectCaseSummary(project, controller.signal)
    void load.then((result) => {
      if (isAborted(controller.signal)) return
      setLoading(false)
      if (!result.ok) {
        setFailure({ key, error: result.error })
        return
      }
      setLoaded({ key, summary: result.value })
    })
    return () => {
      controller.abort()
    }
  }, [api, caseId, key, project, tick, refreshKey])
  const retry = useCallback(() => { setTick(value => value + 1) }, [])
  const matched = key !== undefined && loaded?.key === key ? loaded : undefined
  return {
    ...(matched === undefined ? {} : { summary: matched.summary }),
    loading: caseId !== undefined && loading,
    ...(key !== undefined && failure?.key === key ? { error: failure.error } : {}),
    retry,
  }
}

/** State returned by the figure-selection hook. */
export type FigureSelectionState = {
  readonly selectedFigureId?: string | undefined
  readonly selectedArtifactRef?: string | undefined
  readonly selectFigure: (figureId: string) => void
  readonly selectVersion: (artifactRef: string | undefined) => void
  readonly selectAbstractFigure: () => void
}

/**
 * Reset figure selection when the summary changes and expose selection actions.
 * @param summary - Selected case summary.
 * @param selectionIdentity - Case or project identity; changing it always resets figure selection.
 * @returns Figure/version selection state and actions.
 */
export function useFigureSelection(
  summary: CaseSummary | undefined,
  selectionIdentity?: string,
): FigureSelectionState {
  const identity = selectionIdentity ?? (summary === undefined ? undefined : JSON.stringify(['shared', String(summary.caseId)]))
  const [selection, setSelection] = useState<{
    readonly identity: string
    readonly figureId?: string
    readonly artifactRef?: string | undefined
  }>()
  useEffect(() => {
    if (summary === undefined || identity === undefined) {
      setSelection(undefined)
      return
    }
    setSelection((previous) => {
      if (previous?.identity === identity && previous.figureId !== undefined
        && summary.currentVersions.some(version => String(version.figureId) === previous.figureId)) {
        return previous
      }
      const first = summary.currentVersions[0]
      return { identity, ...(first === undefined ? {} : { figureId: String(first.figureId) }) }
    })
  }, [identity, summary])
  const matched = selection?.identity === identity ? selection : undefined
  const selectFigure = useCallback((figureId: string) => {
    if (identity === undefined) return
    setSelection({ identity, figureId })
  }, [identity])
  const selectVersion = useCallback((artifactRef: string | undefined) => {
    setSelection((previous) => {
      if (previous === undefined || identity === undefined || previous.identity !== identity) return previous
      return {
        identity: previous.identity,
        ...(previous.figureId === undefined ? {} : { figureId: previous.figureId }),
        artifactRef,
      }
    })
  }, [identity])
  const selectAbstractFigure = useCallback(() => {
    const abstractFigure = summary?.currentVersions.find(version => version.figureNumber === summary.abstractFigureNumber)
    if (abstractFigure === undefined || identity === undefined) return
    setSelection({ identity, figureId: String(abstractFigure.figureId) })
  }, [identity, summary])
  return {
    ...(matched?.figureId === undefined ? {} : { selectedFigureId: matched.figureId }),
    ...(matched?.artifactRef === undefined ? {} : { selectedArtifactRef: matched.artifactRef }),
    selectFigure,
    selectVersion,
    selectAbstractFigure,
  }
}

/**
 * Load immutable artifact versions for the selected figure.
 * @param api - Injected read-only workbench API.
 * @param caseId - Selected case id.
 * @param figureId - Selected figure id.
 * @param refreshKey - Incrementing counter that reloads versions after a revision.
 * @param project - Explicit managed project selection; omitted reads the shared compatibility projection.
 * @returns Available versions, current first.
 */
export function useFigureVersions(
  api: WorkbenchApi,
  caseId: string | undefined,
  figureId: string | undefined,
  refreshKey = 0,
  project?: ProjectRef,
): readonly WorkbenchFigureVersion[] {
  let resourceKey: string | undefined
  if (caseId !== undefined && figureId !== undefined) {
    resourceKey = project === undefined
      ? figureResourceKey(caseId, figureId)
      : projectFigureResourceKey(project, figureId)
  }
  const loadKey = resourceKey === undefined ? undefined : JSON.stringify([resourceKey, refreshKey])
  const [loaded, setLoaded] = useState<{
    readonly key: string
    readonly versions: readonly WorkbenchFigureVersion[]
  }>()
  useEffect(() => {
    if (caseId === undefined || figureId === undefined || loadKey === undefined) return
    const controller = new AbortController()
    const load = project === undefined
      ? api.listFigureVersions(caseId, figureId, controller.signal)
      : api.listProjectFigureVersions(project, figureId, controller.signal)
    void load.then((result) => {
      if (isAborted(controller.signal)) return
      setLoaded({ key: loadKey, versions: result.ok ? result.value : [] })
    })
    return () => {
      controller.abort()
    }
  }, [api, caseId, figureId, loadKey, project])
  return loadKey !== undefined && loaded?.key === loadKey ? loaded.versions : []
}

/** Snapshot and media state for one selected figure version. */
export type FigureSnapshotState = {
  readonly snapshot?: FigureCaseSnapshot | undefined
  readonly snapshotLoading: boolean
  readonly snapshotError?: WorkbenchClientError | undefined
  readonly media?: WorkbenchFigureMediaPayload | undefined
  readonly mediaLoading: boolean
  readonly mediaError?: WorkbenchClientError | undefined
  readonly retry: () => void
}

/**
 * Load the snapshot and its media, accepting media only when digests match.
 * @param api - Injected read-only workbench API.
 * @param caseId - Selected case id.
 * @param figureId - Selected figure id.
 * @param artifactRef - Optional historical artifact ref.
 * @param refreshKey - Incrementing counter that reloads the current snapshot and media.
 * @param requireVersionRef - When true, skip loading unless an explicit artifact ref is given.
 * @param project - Explicit managed project selection; omitted reads the shared compatibility projection.
 * @returns Snapshot/media state and retry action.
 */
export function useFigureSnapshot(
  api: WorkbenchApi,
  caseId: string | undefined,
  figureId: string | undefined,
  artifactRef: string | undefined,
  refreshKey = 0,
  requireVersionRef = false,
  project?: ProjectRef,
): FigureSnapshotState {
  type LoadState = {
    readonly identityKey?: string | undefined
    readonly key?: string
    readonly snapshot?: FigureCaseSnapshot | undefined
    readonly snapshotLoading: boolean
    readonly snapshotError?: WorkbenchClientError
    readonly media?: WorkbenchFigureMediaPayload
    readonly mediaLoading: boolean
    readonly mediaError?: WorkbenchClientError
  }
  const [state, setState] = useState<LoadState>({ snapshotLoading: false, mediaLoading: false })
  const [tick, setTick] = useState(0)
  const artifact = artifactRef === undefined ? {} : { artifactRef }
  const projectField = project === undefined ? {} : { project }
  const identityInput = caseId !== undefined && figureId !== undefined && (!requireVersionRef || artifactRef !== undefined)
    ? {
      caseId,
      figureId,
      ...artifact,
      requireVersionRef,
      ...projectField,
    }
    : undefined
  const identityKey = identityInput === undefined
    ? undefined
    : figureSnapshotLoadKey({ ...identityInput, refreshKey: 0, retryKey: 0 })
  const key = identityInput === undefined
    ? undefined
    : figureSnapshotLoadKey({ ...identityInput, refreshKey, retryKey: tick })
  const active = key !== undefined
  useEffect(() => {
    if (key === undefined || caseId === undefined || figureId === undefined) {
      setState({ snapshotLoading: false, mediaLoading: false })
      return
    }
    const controller = new AbortController()
    setState((previous) => {
      if (previous.identityKey !== identityKey) {
        return { identityKey, key, snapshotLoading: true, mediaLoading: true }
      }
      return {
        identityKey,
        key,
        snapshotLoading: true,
        mediaLoading: true,
        snapshot: previous.snapshot,
      }
    })
    void (async () => {
      let snapshotResult: Awaited<ReturnType<WorkbenchApi['readFigureSnapshot']>>
      if (artifactRef === undefined) {
        snapshotResult = project === undefined
          ? await api.readFigureSnapshot(caseId, figureId, controller.signal)
          : await api.readProjectFigureSnapshot(project, figureId, controller.signal)
      } else {
        snapshotResult = project === undefined
          ? await api.readFigureVersionSnapshot(caseId, figureId, artifactRef, controller.signal)
          : await api.readProjectFigureVersionSnapshot(project, figureId, artifactRef, controller.signal)
      }
      if (isAborted(controller.signal)) return
      if (!snapshotResult.ok) {
        setState({ identityKey, key, snapshotLoading: false, mediaLoading: false, snapshotError: snapshotResult.error })
        return
      }
      setState(prev => ({ ...prev, key, snapshot: snapshotResult.value, snapshotLoading: false }))
      let mediaResult: Awaited<ReturnType<WorkbenchApi['readFigureMedia']>>
      if (artifactRef === undefined) {
        mediaResult = project === undefined
          ? await api.readFigureMedia(caseId, figureId, controller.signal)
          : await api.readProjectFigureMedia(project, figureId, controller.signal)
      } else {
        mediaResult = project === undefined
          ? await api.readFigureVersionMedia(caseId, figureId, artifactRef, controller.signal)
          : await api.readProjectFigureVersionMedia(project, figureId, artifactRef, controller.signal)
      }
      if (isAborted(controller.signal)) return
      setState((prev) => {
        if (!mediaResult.ok) {
          return { ...prev, key, mediaLoading: false, mediaError: mediaResult.error }
        }
        if (!mediaMatchesSnapshot(snapshotResult.value, mediaResult.value)) {
          return { ...prev, key, mediaLoading: false, mediaError: { code: 'STALE_VERSION', message: '' } }
        }
        return { ...prev, key, mediaLoading: false, media: mediaResult.value }
      })
    })()
    return () => {
      controller.abort()
    }
  }, [api, active, artifactRef, caseId, figureId, identityKey, key, project, requireVersionRef])
  const matched = key !== undefined && state.key === key
  const retainedSnapshot = identityKey !== undefined && state.identityKey === identityKey
    ? state.snapshot
    : undefined
  const retry = useCallback(() => { setTick(value => value + 1) }, [])
  return {
    ...(retainedSnapshot === undefined ? {} : { snapshot: retainedSnapshot }),
    snapshotLoading: active && (!matched || state.snapshotLoading),
    ...(matched && state.snapshotError !== undefined ? { snapshotError: state.snapshotError } : {}),
    ...(matched && state.media !== undefined ? { media: state.media } : {}),
    mediaLoading: active && (!matched || state.mediaLoading),
    ...(matched && state.mediaError !== undefined ? { mediaError: state.mediaError } : {}),
    retry,
  }
}

/**
 * Resolve one specification paragraph for the selected issue.
 * @param api - Injected read-only workbench API.
 * @param caseId - Selected case id.
 * @param paragraphRef - Specification paragraph locator.
 * @param project - Explicit managed project selection; omitted reads the shared compatibility projection.
 * @returns Resolved paragraph and loading flag.
 */
export function useSpecParagraph(
  api: WorkbenchApi,
  caseId: string | undefined,
  paragraphRef: string | undefined,
  project?: ProjectRef,
): {
  readonly paragraph?: (WorkbenchSpecificationParagraph & {
    readonly projectId?: ProjectRef['projectId']
  }) | undefined
  readonly loading: boolean
} {
  const [loaded, setLoaded] = useState<{
    readonly key: string
    readonly paragraph: WorkbenchSpecificationParagraph & { readonly projectId?: ProjectRef['projectId'] }
  }>()
  const [loading, setLoading] = useState(false)
  const selectionIdentity = project === undefined ? null : projectSelectionKey(project)
  const key = caseId === undefined || paragraphRef === undefined
    ? undefined
    : JSON.stringify([selectionIdentity, caseId, paragraphRef])
  useEffect(() => {
    if (caseId === undefined || paragraphRef === undefined || key === undefined) {
      setLoading(false)
      return
    }
    const controller = new AbortController()
    setLoading(true)
    const load = project === undefined
      ? api.readSpecificationParagraph(caseId, paragraphRef, controller.signal)
      : api.readProjectSpecificationParagraph(project, paragraphRef, controller.signal)
    void load.then((result) => {
      if (isAborted(controller.signal)) return
      setLoading(false)
      if (result.ok) setLoaded({ key, paragraph: result.value })
    })
    return () => {
      controller.abort()
    }
  }, [api, caseId, key, paragraphRef, project])
  return {
    ...(key !== undefined && loaded?.key === key ? { paragraph: loaded.paragraph } : {}),
    loading: key !== undefined && loading,
  }
}

/** Read the abort state through a helper so awaiting a promise does not freeze flow narrowing. */
function isAborted(signal: AbortSignal): boolean {
  return signal.aborted
}
