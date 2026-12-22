/** Editor session state: recovery drafts, candidate staging, and adoption. */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import type {
  AdoptedDocumentResult,
  DocumentCandidateResult,
  WritingDocumentContent,
  WritingRecoveryDraft,
} from '@deepseek-ai/dsh-patent-writing/types'
import {
  useWritingCandidate,
  useWritingOperation,
  type WritingCandidateFlow,
} from './useWritingCandidate.ts'
import { getEditorInstanceId, type WritingApi, type WritingClientError } from './writing-model.ts'

/** Debounce before persisting one local recovery draft. */
export const RECOVERY_SAVE_DELAY_MS = 500

/** Visible state of the latest local recovery-draft write. */
export type RecoverySaveState = 'idle' | 'pending' | 'saved' | 'ignored'

type StageResult =
  | { readonly ok: true; readonly value: DocumentCandidateResult }
  | { readonly ok: false; readonly error: WritingClientError }

interface RecoveryDraftPersistence {
  readonly draft: WritingRecoveryDraft | undefined
  readonly error: WritingClientError | undefined
  readonly busy: boolean
  readonly saveState: RecoverySaveState
  readonly reset: () => void
  readonly read: () => Promise<void>
  readonly update: (content: string) => void
  readonly acknowledgeLoad: (draft: WritingRecoveryDraft) => void
  readonly discard: () => Promise<void>
  readonly resetOnCommit: () => void
}

/** Editing session state and actions for one committed document revision. */
export interface WritingEditorSession {
  readonly editing: boolean
  readonly draftText: string
  readonly textareaRef: RefObject<HTMLTextAreaElement | null>
  readonly recoveryDraft: WritingRecoveryDraft | undefined
  readonly recoveryError: WritingClientError | undefined
  readonly recoveryBusy: boolean
  readonly recoverySave: RecoverySaveState
  readonly actionBusy: boolean
  readonly actionError: WritingClientError | undefined
  readonly candidate: WritingCandidateFlow
  readonly beginEditing: () => void
  readonly cancelEditing: () => void
  readonly updateDraftText: (value: string) => void
  readonly locate: (start: number, end: number) => void
  readonly loadRecoveryDraft: (draft: WritingRecoveryDraft) => void
  readonly discardRecoveryDraft: () => Promise<void>
  readonly stageSave: () => Promise<void>
  readonly stageRename: (relativePath: string) => Promise<void>
}

function useRecoveryDraftPersistence(
  api: WritingApi,
  matterId: string,
  resourceId: string,
  baseRevisionId: string,
  editorInstanceId: string,
  committedContent: string,
): RecoveryDraftPersistence {
  const [draft, setDraft] = useState<WritingRecoveryDraft>()
  const [error, setError] = useState<WritingClientError>()
  const [busy, setBusy] = useState(false)
  const [saveState, setSaveState] = useState<RecoverySaveState>('idle')
  const sequenceRef = useRef(0)
  const pendingRef = useRef<{
    readonly timer: ReturnType<typeof setTimeout>
    readonly editSequence: number
    readonly content: string
  } | undefined>(undefined)
  const scope = useCallback(() => ({ resourceId, baseRevisionId, editorInstanceId }), [
    resourceId, baseRevisionId, editorInstanceId,
  ])
  const clearTimer = useCallback(() => {
    const pending = pendingRef.current
    if (pending === undefined) return
    clearTimeout(pending.timer)
    pendingRef.current = undefined
  }, [])
  useEffect(() => () => {
    const pending = pendingRef.current
    if (pending === undefined) return
    clearTimeout(pending.timer)
    pendingRef.current = undefined
    void api.writeRecoveryDraft(matterId, {
      ...scope(),
      editSequence: pending.editSequence,
      content: pending.content,
    })
  }, [api, matterId, scope])
  const reset = useCallback(() => {
    clearTimer()
    sequenceRef.current = 0
    setDraft(undefined)
    setError(undefined)
    setSaveState('idle')
  }, [clearTimer])
  const read = useCallback(async () => {
    setBusy(true)
    setError(undefined)
    const result = await api.readRecoveryDraft(matterId, scope())
    setBusy(false)
    if (!result.ok) {
      setError(result.error)
      return
    }
    sequenceRef.current = result.value?.editSequence ?? 0
    if (result.value !== null && result.value.content !== committedContent) setDraft(result.value)
  }, [api, committedContent, matterId, scope])
  const update = useCallback((content: string) => {
    setSaveState('pending')
    setError(undefined)
    sequenceRef.current += 1
    const editSequence = sequenceRef.current
    clearTimer()
    const timer = setTimeout(() => {
      pendingRef.current = undefined
      void api.writeRecoveryDraft(matterId, { ...scope(), editSequence, content }).then((result) => {
        if (!result.ok) {
          setSaveState('idle')
          setError(result.error)
          return
        }
        setSaveState(result.value.status === 'applied' ? 'saved' : 'ignored')
      })
    }, RECOVERY_SAVE_DELAY_MS)
    pendingRef.current = { timer, editSequence, content }
  }, [api, clearTimer, matterId, scope])
  const acknowledgeLoad = useCallback((loaded: WritingRecoveryDraft) => {
    clearTimer()
    sequenceRef.current = loaded.editSequence
    setDraft(undefined)
    setSaveState('idle')
    setError(undefined)
  }, [clearTimer])
  const discard = useCallback(async () => {
    setBusy(true)
    setError(undefined)
    const result = await api.clearRecoveryDraft(matterId, scope())
    setBusy(false)
    if (!result.ok) {
      setError(result.error)
      return
    }
    sequenceRef.current = 0
    setDraft(undefined)
    setSaveState('idle')
  }, [api, matterId, scope])
  const resetOnCommit = useCallback(() => {
    clearTimer()
    sequenceRef.current = 0
    setDraft(undefined)
    setSaveState('idle')
    setError(undefined)
    void api.clearRecoveryDraft(matterId, scope()).then((cleared) => {
      if (!cleared.ok) setError(cleared.error)
    })
  }, [api, clearTimer, matterId, scope])
  return { draft, error, busy, saveState, reset, read, update, acknowledgeLoad, discard, resetOnCommit }
}

/**
 * Build one editor session for a committed document and its recovery/candidate flows.
 * @param api - Injected writing API.
 * @param matterId - Selected managed case identity.
 * @param document - Committed document content serving as the edit base.
 * @param onCommitted - Called after a staged candidate is adopted and committed.
 * @returns Editor state and actions.
 */
export function useWritingEditorSession(
  api: WritingApi,
  matterId: string,
  document: WritingDocumentContent,
  onCommitted: (result: AdoptedDocumentResult) => void,
): WritingEditorSession {
  const resourceId = String(document.resourceId)
  const baseRevisionId = String(document.revisionId)
  const [editorInstanceId] = useState(() => getEditorInstanceId(`${matterId}:${resourceId}:${baseRevisionId}`))
  const [editing, setEditing] = useState(false)
  const [draftText, setDraftText] = useState(document.content)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const [pendingRange, setPendingRange] = useState<{ readonly start: number; readonly end: number }>()
  const [actionBusy, setActionBusy] = useState(false)
  const [actionError, setActionError] = useState<WritingClientError>()
  const operation = useWritingOperation()
  const recovery = useRecoveryDraftPersistence(
    api, matterId, resourceId, baseRevisionId, editorInstanceId, document.content,
  )

  useEffect(() => {
    const area = textareaRef.current
    if (!editing || pendingRange === undefined || area === null) return
    area.focus()
    area.setSelectionRange(pendingRange.start, pendingRange.end)
    setPendingRange(undefined)
  }, [editing, pendingRange])

  const handleAdopted = useCallback((result: AdoptedDocumentResult) => {
    setEditing(false)
    setPendingRange(undefined)
    recovery.resetOnCommit()
    onCommitted(result)
  }, [onCommitted, recovery])
  const candidate = useWritingCandidate(api, matterId, handleAdopted)

  const beginEditing = useCallback(() => {
    setEditing(true)
    setDraftText(document.content)
    setPendingRange(undefined)
    setActionError(undefined)
    recovery.reset()
    void recovery.read()
  }, [document.content, recovery])
  const cancelEditing = useCallback(() => {
    setEditing(false)
    setPendingRange(undefined)
    setActionError(undefined)
  }, [])
  const updateDraftText = useCallback((value: string) => {
    setDraftText(value)
    recovery.update(value)
  }, [recovery])
  const locate = useCallback((start: number, end: number) => {
    if (editing && textareaRef.current !== null) {
      textareaRef.current.focus()
      textareaRef.current.setSelectionRange(start, end)
      return
    }
    beginEditing()
    setPendingRange({ start, end })
  }, [beginEditing, editing])
  const loadRecoveryDraft = useCallback((draft: WritingRecoveryDraft) => {
    setDraftText(draft.content)
    recovery.acknowledgeLoad(draft)
  }, [recovery])

  const stage = useCallback(async (
    key: string,
    operationCall: (operationId: string) => Promise<StageResult>,
    kind: 'save' | 'rename',
  ) => {
    setActionBusy(true)
    setActionError(undefined)
    const operationId = operation.idFor(key)
    const result = await operationCall(operationId)
    setActionBusy(false)
    if (!result.ok) {
      setActionError(result.error)
      return
    }
    operation.complete()
    candidate.stage(kind, result.value)
    setEditing(false)
  }, [candidate, operation])
  const stageSave = useCallback(() => stage(
    `save:${resourceId}:${baseRevisionId}:${draftText}`,
    operationId => api.saveDocumentCandidate(matterId, {
      operationId, resourceId, baseRevisionId, content: draftText,
    }),
    'save',
  ), [api, baseRevisionId, draftText, matterId, resourceId, stage])
  const stageRename = useCallback((relativePath: string) => stage(
    `rename:${resourceId}:${baseRevisionId}:${relativePath}`,
    operationId => api.renameDocumentCandidate(matterId, {
      operationId, resourceId, baseRevisionId, relativePath,
    }),
    'rename',
  ), [api, baseRevisionId, matterId, resourceId, stage])

  return {
    editing,
    draftText,
    textareaRef,
    recoveryDraft: recovery.draft,
    recoveryError: recovery.error,
    recoveryBusy: recovery.busy,
    recoverySave: recovery.saveState,
    actionBusy,
    actionError,
    candidate,
    beginEditing,
    cancelEditing,
    updateDraftText,
    locate,
    loadRecoveryDraft,
    discardRecoveryDraft: recovery.discard,
    stageSave,
    stageRename,
  }
}
