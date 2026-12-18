/**
 * React data hooks for the read-only workbench: case list, summary, versions,
 * snapshot/media, and specification paragraphs, each guarded against stale
 * responses with an abort controller and its abort state.
 * @module @deepseek-ai/dsh-client-ui-patent-workbench/client/useWorkbenchData
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  CaseSummary,
  FigureCaseSnapshot,
  WorkbenchFigureMediaPayload,
  WorkbenchFigureVersion,
  WorkbenchSpecificationParagraph,
} from '@deepseek-ai/dsh-patent-workbench/types'
import { mediaMatchesSnapshot, type WorkbenchApi, type WorkbenchClientError } from './workbench-model.ts'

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
 * @returns Case summary state and retry action.
 */
export function useCaseSummary(api: WorkbenchApi, caseId: string | undefined, refreshKey = 0): CaseSummaryState {
  const [summary, setSummary] = useState<CaseSummary>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<WorkbenchClientError>()
  const [tick, setTick] = useState(0)
  const loadedCaseId = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (caseId === undefined) {
      loadedCaseId.current = undefined
      setSummary(undefined)
      setLoading(false)
      setError(undefined)
      return
    }
    const controller = new AbortController()
    const sameCase = loadedCaseId.current === caseId
    setLoading(true)
    setError(undefined)
    if (!sameCase) setSummary(undefined)
    void api.readCaseSummary(caseId, controller.signal).then((result) => {
      if (isAborted(controller.signal)) return
      setLoading(false)
      if (!result.ok) {
        setError(result.error)
        return
      }
      loadedCaseId.current = caseId
      setSummary(result.value)
    })
    return () => {
      controller.abort()
    }
  }, [api, caseId, tick, refreshKey])
  const retry = useCallback(() => { setTick(value => value + 1) }, [])
  return { summary, loading, error, retry }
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
 * @returns Figure/version selection state and actions.
 */
export function useFigureSelection(summary: CaseSummary | undefined): FigureSelectionState {
  const [selectedFigureId, setSelectedFigureId] = useState<string>()
  const [selectedArtifactRef, setSelectedArtifactRef] = useState<string>()
  const lastCaseId = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (summary === undefined) {
      lastCaseId.current = undefined
      setSelectedFigureId(undefined)
      setSelectedArtifactRef(undefined)
      return
    }
    const caseId = String(summary.caseId)
    const caseChanged = lastCaseId.current !== caseId
    lastCaseId.current = caseId
    setSelectedFigureId((previous) => {
      if (!caseChanged && previous !== undefined
        && summary.currentVersions.some(version => String(version.figureId) === previous)) {
        return previous
      }
      const first = summary.currentVersions[0]
      return first === undefined ? undefined : String(first.figureId)
    })
    setSelectedArtifactRef(undefined)
  }, [summary])
  const selectFigure = useCallback((figureId: string) => {
    setSelectedFigureId(figureId)
    setSelectedArtifactRef(undefined)
  }, [])
  const selectVersion = useCallback((artifactRef: string | undefined) => { setSelectedArtifactRef(artifactRef) }, [])
  const selectAbstractFigure = useCallback(() => {
    const abstractFigure = summary?.currentVersions.find(version => version.figureNumber === summary.abstractFigureNumber)
    if (abstractFigure === undefined) return
    setSelectedFigureId(String(abstractFigure.figureId))
    setSelectedArtifactRef(undefined)
  }, [summary])
  return { selectedFigureId, selectedArtifactRef, selectFigure, selectVersion, selectAbstractFigure }
}

/**
 * Load immutable artifact versions for the selected figure.
 * @param api - Injected read-only workbench API.
 * @param caseId - Selected case id.
 * @param figureId - Selected figure id.
 * @param refreshKey - Incrementing counter that reloads versions after a revision.
 * @returns Available versions, current first.
 */
export function useFigureVersions(
  api: WorkbenchApi,
  caseId: string | undefined,
  figureId: string | undefined,
  refreshKey = 0,
): readonly WorkbenchFigureVersion[] {
  const [versions, setVersions] = useState<readonly WorkbenchFigureVersion[]>([])
  useEffect(() => {
    if (caseId === undefined || figureId === undefined) {
      setVersions([])
      return
    }
    const controller = new AbortController()
    void api.listFigureVersions(caseId, figureId, controller.signal).then((result) => {
      if (isAborted(controller.signal)) return
      setVersions(result.ok ? result.value : [])
    })
    return () => {
      controller.abort()
    }
  }, [api, caseId, figureId, refreshKey])
  return versions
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
 * @returns Snapshot/media state and retry action.
 */
export function useFigureSnapshot(
  api: WorkbenchApi,
  caseId: string | undefined,
  figureId: string | undefined,
  artifactRef: string | undefined,
  refreshKey = 0,
  requireVersionRef = false,
): FigureSnapshotState {
  const [snapshot, setSnapshot] = useState<FigureCaseSnapshot>()
  const [snapshotLoading, setSnapshotLoading] = useState(false)
  const [snapshotError, setSnapshotError] = useState<WorkbenchClientError>()
  const [media, setMedia] = useState<WorkbenchFigureMediaPayload>()
  const [mediaLoading, setMediaLoading] = useState(false)
  const [mediaError, setMediaError] = useState<WorkbenchClientError>()
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (caseId === undefined || figureId === undefined || (requireVersionRef && artifactRef === undefined)) {
      setSnapshot(undefined)
      setMedia(undefined)
      setSnapshotLoading(false)
      setMediaLoading(false)
      setSnapshotError(undefined)
      setMediaError(undefined)
      return
    }
    const controller = new AbortController()
    setSnapshotLoading(true)
    setMediaLoading(true)
    setSnapshotError(undefined)
    setMediaError(undefined)
    setMedia(undefined)
    void (async () => {
      const snapshotResult = artifactRef === undefined
        ? await api.readFigureSnapshot(caseId, figureId, controller.signal)
        : await api.readFigureVersionSnapshot(caseId, figureId, artifactRef, controller.signal)
      if (isAborted(controller.signal)) return
      if (!snapshotResult.ok) {
        setSnapshotLoading(false)
        setMediaLoading(false)
        setSnapshot(undefined)
        setSnapshotError(snapshotResult.error)
        return
      }
      setSnapshot(snapshotResult.value)
      setSnapshotLoading(false)
      const mediaResult = artifactRef === undefined
        ? await api.readFigureMedia(caseId, figureId, controller.signal)
        : await api.readFigureVersionMedia(caseId, figureId, artifactRef, controller.signal)
      if (isAborted(controller.signal)) return
      setMediaLoading(false)
      if (!mediaResult.ok) {
        setMediaError(mediaResult.error)
        return
      }
      if (!mediaMatchesSnapshot(snapshotResult.value, mediaResult.value)) {
        setMediaError({ code: 'STALE_VERSION', message: '' })
        return
      }
      setMedia(mediaResult.value)
    })()
    return () => {
      controller.abort()
    }
  }, [api, caseId, figureId, artifactRef, tick, refreshKey, requireVersionRef])
  const retry = useCallback(() => { setTick(value => value + 1) }, [])
  return { snapshot, snapshotLoading, snapshotError, media, mediaLoading, mediaError, retry }
}

/**
 * Resolve one specification paragraph for the selected issue.
 * @param api - Injected read-only workbench API.
 * @param caseId - Selected case id.
 * @param paragraphRef - Specification paragraph locator.
 * @returns Resolved paragraph and loading flag.
 */
export function useSpecParagraph(
  api: WorkbenchApi,
  caseId: string | undefined,
  paragraphRef: string | undefined,
): { readonly paragraph?: WorkbenchSpecificationParagraph | undefined; readonly loading: boolean } {
  const [paragraph, setParagraph] = useState<WorkbenchSpecificationParagraph>()
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    if (caseId === undefined || paragraphRef === undefined) {
      setParagraph(undefined)
      setLoading(false)
      return
    }
    const controller = new AbortController()
    setParagraph(undefined)
    setLoading(true)
    void api.readSpecificationParagraph(caseId, paragraphRef, controller.signal).then((result) => {
      if (isAborted(controller.signal)) return
      setLoading(false)
      if (result.ok) setParagraph(result.value)
    })
    return () => {
      controller.abort()
    }
  }, [api, caseId, paragraphRef])
  return { paragraph, loading }
}

/** Read the abort state through a helper so awaiting a promise does not freeze flow narrowing. */
function isAborted(signal: AbortSignal): boolean {
  return signal.aborted
}
