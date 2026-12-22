/**
 * React state and command handlers for restricted patches and semantic re-approval.
 *
 * The hook binds each command to the visible immutable snapshot, exposes busy,
 * error, and feedback states, refreshes the current version after a successful
 * write, and automatically selects the prior version for side-by-side readback.
 * @module @deepseek-ai/dsh-client-ui-patent-workbench/client/useRevisionCommands
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { AnnotationPatchOp, FigureCaseSnapshot, ProjectRef } from '@deepseek-ai/dsh-patent-workbench/types'
import {
  buildAnnotationPatchRequest,
  buildRevisionApprovalRequest,
  figureVersionKey,
  nextRevisionRequestId,
  revisionResultError,
  type RevisionFeedback,
  type WorkbenchApi,
  type WorkbenchApiResult,
  type WorkbenchClientError,
} from './workbench-model.ts'
import { buildProjectAnnotationPatchRequest, buildProjectRevisionApprovalRequest } from './project-workbench-model.ts'

/** Inputs supplied by the workbench view to the revision command hook. */
export type RevisionCommandsOptions = {
  readonly api: WorkbenchApi
  readonly snapshot?: FigureCaseSnapshot | undefined
  readonly selectionKey: string
  readonly restrictedEditAvailable: boolean
  readonly project?: ProjectRef | undefined
  readonly selectVersion: (artifactRef: string | undefined) => void
  readonly onRefresh: () => void
}

/** State and actions returned to the workbench view. */
export type RevisionCommandsState = {
  readonly comparedArtifactRef?: string | undefined
  readonly selectCompareVersion: (artifactRef: string | undefined) => void
  readonly busy: boolean
  readonly error?: WorkbenchClientError | undefined
  readonly feedback?: RevisionFeedback | undefined
  readonly apply: (ops: readonly AnnotationPatchOp[]) => void
  readonly approve: () => void
}

/** Settle one command result only while the originating figure and version remain active. */
function settleActiveCommand<T>(
  activeFigure: string,
  activeVersion: string | undefined,
  startedFigure: string,
  startedVersion: string | undefined,
  controller: AbortController,
  controllerRef: { current: AbortController | undefined },
  setBusy: (value: boolean) => void,
  setError: (value: WorkbenchClientError | undefined) => void,
  result: WorkbenchApiResult<T>,
): T | undefined {
  if (activeFigure !== startedFigure || activeVersion !== startedVersion) return undefined
  return settleCommand(controller, controllerRef, setBusy, setError, result)
}

/** Clear command busy state and return the value, or undefined when ignored or failed. */
function settleCommand<T>(
  controller: AbortController,
  controllerRef: { current: AbortController | undefined },
  setBusy: (value: boolean) => void,
  setError: (value: WorkbenchClientError | undefined) => void,
  result: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: WorkbenchClientError },
): T | undefined {
  if (controller.signal.aborted) return undefined
  controllerRef.current = undefined
  setBusy(false)
  if (!result.ok) {
    setError(result.error)
    return undefined
  }
  return result.value
}

/**
 * Manage restricted edit and approval commands for the selected snapshot.
 * @param options - API, snapshot, capability, version selection, and refresh callback.
 * @returns Command state, comparison selection, and action callbacks.
 */
export function useRevisionCommands(options: RevisionCommandsOptions): RevisionCommandsState {
  const { api, snapshot, selectionKey, restrictedEditAvailable, project, selectVersion, onRefresh } = options
  const [comparedArtifactRef, setComparedArtifactRef] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<WorkbenchClientError>()
  const [feedback, setFeedback] = useState<RevisionFeedback>()
  const controllerRef = useRef<AbortController | undefined>(undefined)
  const figureKey = selectionKey
  const activeFigureKey = useRef(figureKey)
  activeFigureKey.current = figureKey
  const previousFigureKey = useRef<string>(figureKey)
  const versionKey = snapshot === undefined ? undefined : figureVersionKey(snapshot, project)
  const activeVersionKey = useRef(versionKey)
  activeVersionKey.current = versionKey
  const previousVersionKey = useRef(versionKey)
  useEffect(() => {
    if (previousFigureKey.current === figureKey) return
    previousFigureKey.current = figureKey
    controllerRef.current?.abort()
    controllerRef.current = undefined
    setBusy(false)
    setError(undefined)
    setFeedback(undefined)
  }, [figureKey])
  useEffect(() => {
    if (previousVersionKey.current === versionKey) return
    previousVersionKey.current = versionKey
    if (controllerRef.current === undefined) return
    controllerRef.current.abort()
    controllerRef.current = undefined
    setBusy(false)
  }, [versionKey])
  useEffect(() => () => {
    controllerRef.current?.abort()
  }, [])
  const selectCompareVersion = useCallback((artifactRef: string | undefined) => {
    setComparedArtifactRef(artifactRef)
  }, [])
  const apply = useCallback((ops: readonly AnnotationPatchOp[]) => {
    if (snapshot === undefined || busy || !restrictedEditAvailable) return
    const controller = new AbortController()
    controllerRef.current = controller
    setBusy(true)
    setError(undefined)
    setFeedback(undefined)
    const previousRef = snapshot.artifactRef
    const requestId = nextRevisionRequestId('patch')
    const startedFigure = activeFigureKey.current
    const startedVersion = activeVersionKey.current
    const pending = project === undefined
      ? api.applyAnnotationPatch(buildAnnotationPatchRequest(snapshot, ops, requestId), controller.signal)
      : api.applyProjectAnnotationPatch(
        buildProjectAnnotationPatchRequest(project, snapshot, ops, requestId), controller.signal,
      )
    void pending.then((result) => {
      const value = settleActiveCommand(
        activeFigureKey.current, activeVersionKey.current, startedFigure, startedVersion,
        controller, controllerRef, setBusy, setError, result,
      )
      if (value === undefined) return
      if (value.status === 'rejected' || value.status === 'stale' || value.status === 'conflict') {
        setError(revisionResultError(value))
        if (value.status !== 'rejected') {
          selectVersion(undefined)
          onRefresh()
        }
        return
      }
      setFeedback({
        status: value.status,
        ...(value.artifactDigest === undefined ? {} : { artifactDigest: value.artifactDigest }),
      })
      selectVersion(undefined)
      setComparedArtifactRef(previousRef)
      onRefresh()
    })
  }, [api, busy, onRefresh, project, restrictedEditAvailable, selectVersion, snapshot])
  const approve = useCallback(() => {
    if (snapshot === undefined || busy || !restrictedEditAvailable) return
    const controller = new AbortController()
    controllerRef.current = controller
    setBusy(true)
    setError(undefined)
    setFeedback(undefined)
    const requestId = nextRevisionRequestId('approve')
    const startedFigure = activeFigureKey.current
    const startedVersion = activeVersionKey.current
    const pending = project === undefined
      ? api.approveRevision(buildRevisionApprovalRequest(snapshot, requestId), controller.signal)
      : api.approveProjectRevision(
        buildProjectRevisionApprovalRequest(project, snapshot, requestId), controller.signal,
      )
    void pending.then((result) => {
      const value = settleActiveCommand(
        activeFigureKey.current, activeVersionKey.current, startedFigure, startedVersion,
        controller, controllerRef, setBusy, setError, result,
      )
      if (value === undefined) return
      if (value.status !== 'applied' && value.status !== 'awaiting-approval') {
        setError(revisionResultError(value))
        if (value.status === 'stale' || value.status === 'conflict') {
          selectVersion(undefined)
          onRefresh()
        }
        return
      }
      setFeedback({
        status: value.status,
        ...(value.artifactDigest === undefined ? {} : { artifactDigest: value.artifactDigest }),
      })
      selectVersion(undefined)
      onRefresh()
    })
  }, [api, busy, onRefresh, project, restrictedEditAvailable, selectVersion, snapshot])
  return {
    ...(comparedArtifactRef === undefined ? {} : { comparedArtifactRef }),
    selectCompareVersion,
    busy,
    ...(error === undefined ? {} : { error }),
    ...(feedback === undefined ? {} : { feedback }),
    apply,
    approve,
  }
}
