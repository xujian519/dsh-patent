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

/** Figure and version identity a revision command was started for. */
type RevisionScope = {
  readonly figureKey: string
  readonly versionKey: string | undefined
}

/** In-flight revision command and the scope that owns its abort signal. */
type ActiveRevisionCommand = RevisionScope & {
  readonly controller: AbortController
}

/** Latest revision error or feedback, tagged with the figure that produced it. */
type RevisionOutcome = {
  readonly figureKey: string
  readonly error?: WorkbenchClientError
  readonly feedback?: RevisionFeedback
}

/** Settle one command result only while the originating figure and version remain active. */
function settleActiveCommand<T>(
  activeFigure: string,
  activeVersion: string | undefined,
  startedFigure: string,
  startedVersion: string | undefined,
  controller: AbortController,
  clearActive: () => void,
  setError: (value: WorkbenchClientError) => void,
  result: WorkbenchApiResult<T>,
): T | undefined {
  if (activeFigure !== startedFigure || activeVersion !== startedVersion) return undefined
  return settleCommand(controller, clearActive, setError, result)
}

/** Clear the active command and return the value, or undefined when ignored or failed. */
function settleCommand<T>(
  controller: AbortController,
  clearActive: () => void,
  setError: (value: WorkbenchClientError) => void,
  result: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: WorkbenchClientError },
): T | undefined {
  if (controller.signal.aborted) return undefined
  clearActive()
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
  const [active, setActive] = useState<ActiveRevisionCommand>()
  const [outcome, setOutcome] = useState<RevisionOutcome>()
  const figureKey = selectionKey
  const activeFigureKey = useRef(figureKey)
  activeFigureKey.current = figureKey
  const versionKey = snapshot === undefined ? undefined : figureVersionKey(snapshot, project)
  const activeVersionKey = useRef(versionKey)
  activeVersionKey.current = versionKey
  const busy = active !== undefined && active.figureKey === figureKey && active.versionKey === versionKey
  const visible = outcome !== undefined && outcome.figureKey === figureKey ? outcome : undefined
  const error = visible?.error
  const feedback = visible?.feedback
  useEffect(() => {
    if (active === undefined) return
    if (active.figureKey !== figureKey || active.versionKey !== versionKey) {
      active.controller.abort()
      setActive(undefined)
      return
    }
    return () => {
      active.controller.abort()
    }
  }, [active, figureKey, versionKey])
  useEffect(() => {
    if (outcome === undefined || outcome.figureKey === figureKey) return
    setOutcome(undefined)
  }, [figureKey, outcome])
  const selectCompareVersion = useCallback((artifactRef: string | undefined) => {
    setComparedArtifactRef(artifactRef)
  }, [])
  const apply = useCallback((ops: readonly AnnotationPatchOp[]) => {
    if (snapshot === undefined || busy || !restrictedEditAvailable) return
    const controller = new AbortController()
    const startedFigure = activeFigureKey.current
    const startedVersion = activeVersionKey.current
    setActive({ controller, figureKey: startedFigure, versionKey: startedVersion })
    setOutcome(undefined)
    const previousRef = snapshot.artifactRef
    const requestId = nextRevisionRequestId('patch')
    const pending = project === undefined
      ? api.applyAnnotationPatch(buildAnnotationPatchRequest(snapshot, ops, requestId), controller.signal)
      : api.applyProjectAnnotationPatch(
        buildProjectAnnotationPatchRequest(project, snapshot, ops, requestId), controller.signal,
      )
    void pending.then((result) => {
      const value = settleActiveCommand(
        activeFigureKey.current, activeVersionKey.current, startedFigure, startedVersion,
        controller, () => { setActive(undefined) }, (error) => { setOutcome({ figureKey: startedFigure, error }) }, result,
      )
      if (value === undefined) return
      if (value.status === 'rejected' || value.status === 'stale' || value.status === 'conflict') {
        setOutcome({ figureKey: startedFigure, error: revisionResultError(value) })
        if (value.status !== 'rejected') {
          selectVersion(undefined)
          onRefresh()
        }
        return
      }
      setOutcome({
        figureKey: startedFigure,
        feedback: {
          status: value.status,
          ...(value.artifactDigest === undefined ? {} : { artifactDigest: value.artifactDigest }),
        },
      })
      selectVersion(undefined)
      setComparedArtifactRef(previousRef)
      onRefresh()
    })
  }, [api, busy, onRefresh, project, restrictedEditAvailable, selectVersion, snapshot])
  const approve = useCallback(() => {
    if (snapshot === undefined || busy || !restrictedEditAvailable) return
    const controller = new AbortController()
    const startedFigure = activeFigureKey.current
    const startedVersion = activeVersionKey.current
    setActive({ controller, figureKey: startedFigure, versionKey: startedVersion })
    setOutcome(undefined)
    const requestId = nextRevisionRequestId('approve')
    const pending = project === undefined
      ? api.approveRevision(buildRevisionApprovalRequest(snapshot, requestId), controller.signal)
      : api.approveProjectRevision(
        buildProjectRevisionApprovalRequest(project, snapshot, requestId), controller.signal,
      )
    void pending.then((result) => {
      const value = settleActiveCommand(
        activeFigureKey.current, activeVersionKey.current, startedFigure, startedVersion,
        controller, () => { setActive(undefined) }, (error) => { setOutcome({ figureKey: startedFigure, error }) }, result,
      )
      if (value === undefined) return
      if (value.status !== 'applied' && value.status !== 'awaiting-approval') {
        setOutcome({ figureKey: startedFigure, error: revisionResultError(value) })
        if (value.status === 'stale' || value.status === 'conflict') {
          selectVersion(undefined)
          onRefresh()
        }
        return
      }
      setOutcome({
        figureKey: startedFigure,
        feedback: {
          status: value.status,
          ...(value.artifactDigest === undefined ? {} : { artifactDigest: value.artifactDigest }),
        },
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
