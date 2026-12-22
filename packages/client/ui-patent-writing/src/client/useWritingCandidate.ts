/** Reusable pending-candidate adoption and idempotent operation-key state. */
import { useCallback, useRef, useState } from 'react'
import type {
  AdoptedDocumentResult,
  DocumentCandidateResult,
} from '@deepseek-ai/dsh-patent-writing/types'
import {
  createOperationId,
  type CandidateKind,
  type WritingApi,
  type WritingClientError,
} from './writing-model.ts'

/** One staged candidate awaiting explicit adoption. */
export interface PendingWritingCandidate {
  readonly kind: CandidateKind
  readonly result: DocumentCandidateResult
}

/** State and actions for one pending candidate workflow. */
export interface WritingCandidateFlow {
  readonly candidate: PendingWritingCandidate | undefined
  readonly confirming: boolean
  readonly adopting: boolean
  readonly error: WritingClientError | undefined
  readonly stage: (kind: CandidateKind, result: DocumentCandidateResult) => void
  readonly dismiss: () => void
  readonly requestAdopt: () => void
  readonly cancelAdopt: () => void
  readonly adopt: (pending: PendingWritingCandidate) => Promise<void>
}

/**
 * Manage one pending candidate and its confirmed adoption through the injected API.
 * @param api - Injected writing API.
 * @param matterId - Selected managed case identity.
 * @param onAdopted - Called after the Host commits and materializes the candidate.
 * @returns Pending candidate state and actions.
 */
export function useWritingCandidate(
  api: WritingApi,
  matterId: string,
  onAdopted: (result: AdoptedDocumentResult) => void,
): WritingCandidateFlow {
  const [candidate, setCandidate] = useState<PendingWritingCandidate>()
  const [confirming, setConfirming] = useState(false)
  const [adopting, setAdopting] = useState(false)
  const [error, setError] = useState<WritingClientError>()
  const adoptAttempt = useRef<{ readonly candidateId: string; readonly operationId: string } | undefined>(undefined)

  const stage = useCallback((kind: CandidateKind, result: DocumentCandidateResult) => {
    adoptAttempt.current = undefined
    setCandidate({ kind, result })
    setConfirming(false)
    setAdopting(false)
    setError(undefined)
  }, [])
  const dismiss = useCallback(() => {
    adoptAttempt.current = undefined
    setCandidate(undefined)
    setConfirming(false)
    setAdopting(false)
    setError(undefined)
  }, [])
  const requestAdopt = useCallback(() => {
    setConfirming(true)
    setError(undefined)
  }, [])
  const cancelAdopt = useCallback(() => { setConfirming(false) }, [])
  const adopt = useCallback(async (pending: PendingWritingCandidate) => {
    const candidateId = String(pending.result.candidateId)
    const operationId = adoptAttempt.current?.candidateId === candidateId
      ? adoptAttempt.current.operationId
      : createOperationId()
    adoptAttempt.current = { candidateId, operationId }
    setAdopting(true)
    setError(undefined)
    const result = await api.adoptDocumentCandidate(matterId, { operationId, candidateId })
    setAdopting(false)
    if (!result.ok) {
      setError(result.error)
      return
    }
    adoptAttempt.current = undefined
    setCandidate(undefined)
    setConfirming(false)
    onAdopted(result.value)
  }, [api, matterId, onAdopted])
  return { candidate, confirming, adopting, error, stage, dismiss, requestAdopt, cancelAdopt, adopt }
}

/** Idempotent operation-id allocator for repeated attempts with the same request key. */
export interface WritingOperation {
  readonly idFor: (key: string) => string
  readonly complete: () => void
}

/**
 * Reuse the operation id for an unchanged failed request and rotate it after success.
 * @returns Operation-id allocator.
 */
export function useWritingOperation(): WritingOperation {
  const attempt = useRef<{ readonly key: string; readonly id: string } | undefined>(undefined)
  const idFor = useCallback((key: string): string => {
    if (attempt.current?.key === key) return attempt.current.id
    const id = createOperationId()
    attempt.current = { key, id }
    return id
  }, [])
  const complete = useCallback(() => { attempt.current = undefined }, [])
  return { idFor, complete }
}
