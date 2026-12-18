/**
 * React state and command handlers for restricted patches and semantic re-approval.
 *
 * The hook binds each command to the visible immutable snapshot, exposes busy,
 * error, and feedback states, refreshes the current version after a successful
 * write, and automatically selects the prior version for side-by-side readback.
 * @module @deepseek-ai/dsh-client-ui-patent-workbench/client/useRevisionCommands
 */

import { useCallback, useState } from 'react'
import type { AnnotationPatchOp, FigureCaseSnapshot } from '@deepseek-ai/dsh-patent-workbench/types'
import {
  buildAnnotationPatchRequest,
  buildRevisionApprovalRequest,
  nextRevisionRequestId,
  revisionResultError,
  type RevisionFeedback,
  type WorkbenchApi,
  type WorkbenchClientError,
} from './workbench-model.ts'

/** Inputs supplied by the workbench view to the revision command hook. */
export type RevisionCommandsOptions = {
  readonly api: WorkbenchApi
  readonly snapshot?: FigureCaseSnapshot | undefined
  readonly restrictedEditAvailable: boolean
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

/**
 * Manage restricted edit and approval commands for the selected snapshot.
 * @param options - API, snapshot, capability, version selection, and refresh callback.
 * @returns Command state, comparison selection, and action callbacks.
 */
export function useRevisionCommands(options: RevisionCommandsOptions): RevisionCommandsState {
  const { api, snapshot, restrictedEditAvailable, selectVersion, onRefresh } = options
  const [comparedArtifactRef, setComparedArtifactRef] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<WorkbenchClientError>()
  const [feedback, setFeedback] = useState<RevisionFeedback>()
  const selectCompareVersion = useCallback((artifactRef: string | undefined) => {
    setComparedArtifactRef(artifactRef)
  }, [])
  const apply = useCallback((ops: readonly AnnotationPatchOp[]) => {
    if (snapshot === undefined || busy || !restrictedEditAvailable) return
    setBusy(true)
    setError(undefined)
    setFeedback(undefined)
    const previousRef = snapshot.artifactRef
    const request = buildAnnotationPatchRequest(snapshot, ops, nextRevisionRequestId('patch'))
    void api.applyAnnotationPatch(request).then((result) => {
      setBusy(false)
      if (!result.ok) {
        setError(result.error)
        return
      }
      const value = result.value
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
  }, [api, busy, onRefresh, restrictedEditAvailable, selectVersion, snapshot])
  const approve = useCallback(() => {
    if (snapshot === undefined || busy || !restrictedEditAvailable) return
    setBusy(true)
    setError(undefined)
    setFeedback(undefined)
    const request = buildRevisionApprovalRequest(snapshot, nextRevisionRequestId('approve'))
    void api.approveRevision(request).then((result) => {
      setBusy(false)
      if (!result.ok) {
        setError(result.error)
        return
      }
      const value = result.value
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
  }, [api, busy, onRefresh, restrictedEditAvailable, selectVersion, snapshot])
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
