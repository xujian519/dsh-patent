/**
 * Client vocabulary for the managed writing workbench: API result
 * types, stable error mapping, and localized error keys.
 * @module @deepseek-ai/dsh-client-ui-patent-writing/client/writing-model
 */

import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  AdoptDocumentCandidateRequest,
  AdoptedDocumentResult,
  ClearRecoveryDraftResult,
  CreateDocumentCandidateRequest,
  CreateDocumentSnapshotRequest,
  CreatedDocumentSnapshotResult,
  DocumentAnalysisResult,
  DocumentCandidateResult,
  DocumentExportFormat,
  ExportDocumentRequest,
  ExportedDocumentResult,
  RecoveryDraftScope,
  RenameDocumentCandidateRequest,
  RestoreDocumentCandidateRequest,
  RestoreDocumentSnapshotRequest,
  SaveDocumentCandidateRequest,
  WriteRecoveryDraftRequest,
  WriteRecoveryDraftResult,
  WritingCaseDetail,
  WritingDocumentContent,
  WritingDocumentInfo,
  WritingDocumentSnapshotInfo,
  WritingDocumentVersion,
  WritingDocxContent,
  WritingErrorCode,
  WritingMaterialContent,
  WritingMaterialListResult,
  WritingRecoveryDraft,
} from '@deepseek-ai/dsh-patent-writing/types'
import type { PatentWritingKey } from './locales.ts'

/** Locale translate function for the `patentWriting` namespace. */
export type WritingTranslate = PropsLocale<'patentWriting'>['t']

/** Client error vocabulary: writing domain codes plus transport/client failures. */
export type WritingClientErrorCode = WritingErrorCode | 'TIMEOUT' | 'NETWORK' | 'UNKNOWN'

/** One client-side writing workbench failure. */
export interface WritingClientError {
  readonly code: WritingClientErrorCode
  readonly message: string
  readonly patentCaseCode?: string
}

/** Plain result returned by the injected writing API. */
export type WritingApiResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: WritingClientError }

/** Client input for staging a new document candidate. */
export type CreateDocumentCandidateInput = Omit<CreateDocumentCandidateRequest, 'operationId' | 'projectId'>
  & { readonly operationId: string; readonly projectId: string }

/** Client input for staging a new revision candidate. */
export type SaveDocumentCandidateInput = Omit<SaveDocumentCandidateRequest, 'operationId' | 'resourceId' | 'baseRevisionId'>
  & { readonly operationId: string; readonly resourceId: string; readonly baseRevisionId: string }

/** Client input for staging a path-rename candidate. */
export type RenameDocumentCandidateInput = Omit<RenameDocumentCandidateRequest, 'operationId' | 'resourceId' | 'baseRevisionId'>
  & { readonly operationId: string; readonly resourceId: string; readonly baseRevisionId: string }

/** Client input for staging a candidate restored from an older revision. */
export type RestoreDocumentCandidateInput = Omit<RestoreDocumentCandidateRequest, 'operationId' | 'resourceId' | 'baseRevisionId' | 'sourceRevisionId'>
  & { readonly operationId: string; readonly resourceId: string; readonly baseRevisionId: string; readonly sourceRevisionId: string }

/** Client input for adopting a staged candidate into a commit. */
export type AdoptDocumentCandidateInput = Omit<AdoptDocumentCandidateRequest, 'operationId' | 'candidateId'>
  & { readonly operationId: string; readonly candidateId: string }

/** Client scope isolating one local editor recovery draft. */
export type RecoveryDraftScopeInput = Omit<RecoveryDraftScope, 'resourceId' | 'baseRevisionId'>
  & { readonly resourceId: string; readonly baseRevisionId: string }

/** Client input for retaining one local recovery draft. */
export type WriteRecoveryDraftInput = Omit<WriteRecoveryDraftRequest, 'resourceId' | 'baseRevisionId'>
  & { readonly resourceId: string; readonly baseRevisionId: string }

/** Client input for creating one named document snapshot. */
export type CreateDocumentSnapshotInput = Omit<CreateDocumentSnapshotRequest, 'operationId' | 'resourceId' | 'revisionId'>
  & { readonly operationId: string; readonly resourceId: string; readonly revisionId: string | null }

/** Client input for staging a candidate restored from a named snapshot. */
export type RestoreDocumentSnapshotInput = Omit<RestoreDocumentSnapshotRequest, 'operationId' | 'resourceId' | 'baseRevisionId' | 'snapshotRecordId'>
  & { readonly operationId: string; readonly resourceId: string; readonly baseRevisionId: string; readonly snapshotRecordId: string }

/** Client input for exporting one committed document revision. */
export type ExportDocumentInput = Omit<ExportDocumentRequest, 'resourceId' | 'revisionId'>
  & { readonly resourceId: string; readonly revisionId: string | null }

/** Managed writing API injected into the view; every operation reaches the Host through Remote. */
export interface WritingApi {
  listAuthorizedMatters(signal?: AbortSignal): Promise<WritingApiResult<readonly string[]>>
  openCase(matterId: string, signal?: AbortSignal): Promise<WritingApiResult<WritingCaseDetail>>
  listDocuments(
    matterId: string,
    projectId: string,
    signal?: AbortSignal,
  ): Promise<WritingApiResult<readonly WritingDocumentInfo[]>>
  readDocument(
    matterId: string,
    resourceId: string,
    revisionId: string | null,
    signal?: AbortSignal,
  ): Promise<WritingApiResult<WritingDocumentContent>>
  analyzeDocument(
    matterId: string,
    resourceId: string,
    revisionId: string | null,
    signal?: AbortSignal,
  ): Promise<WritingApiResult<DocumentAnalysisResult>>
  listMaterials(matterId: string, signal?: AbortSignal): Promise<WritingApiResult<WritingMaterialListResult>>
  openMaterial(
    matterId: string,
    resourceId: string,
    revisionId: string | null,
    signal?: AbortSignal,
  ): Promise<WritingApiResult<WritingMaterialContent>>
  createDocumentCandidate(
    matterId: string,
    request: CreateDocumentCandidateInput,
    signal?: AbortSignal,
  ): Promise<WritingApiResult<DocumentCandidateResult>>
  saveDocumentCandidate(
    matterId: string,
    request: SaveDocumentCandidateInput,
    signal?: AbortSignal,
  ): Promise<WritingApiResult<DocumentCandidateResult>>
  renameDocumentCandidate(
    matterId: string,
    request: RenameDocumentCandidateInput,
    signal?: AbortSignal,
  ): Promise<WritingApiResult<DocumentCandidateResult>>
  restoreDocumentCandidate(
    matterId: string,
    request: RestoreDocumentCandidateInput,
    signal?: AbortSignal,
  ): Promise<WritingApiResult<DocumentCandidateResult>>
  adoptDocumentCandidate(
    matterId: string,
    request: AdoptDocumentCandidateInput,
    signal?: AbortSignal,
  ): Promise<WritingApiResult<AdoptedDocumentResult>>
  readRecoveryDraft(
    matterId: string,
    scope: RecoveryDraftScopeInput,
    signal?: AbortSignal,
  ): Promise<WritingApiResult<WritingRecoveryDraft | null>>
  writeRecoveryDraft(
    matterId: string,
    request: WriteRecoveryDraftInput,
    signal?: AbortSignal,
  ): Promise<WritingApiResult<WriteRecoveryDraftResult>>
  clearRecoveryDraft(
    matterId: string,
    scope: RecoveryDraftScopeInput,
    signal?: AbortSignal,
  ): Promise<WritingApiResult<ClearRecoveryDraftResult>>
  listDocumentVersions(
    matterId: string,
    resourceId: string,
    signal?: AbortSignal,
  ): Promise<WritingApiResult<readonly WritingDocumentVersion[]>>
  listDocumentSnapshots(
    matterId: string,
    resourceId: string,
    signal?: AbortSignal,
  ): Promise<WritingApiResult<readonly WritingDocumentSnapshotInfo[]>>
  createDocumentSnapshot(
    matterId: string,
    request: CreateDocumentSnapshotInput,
    signal?: AbortSignal,
  ): Promise<WritingApiResult<CreatedDocumentSnapshotResult>>
  restoreDocumentSnapshotCandidate(
    matterId: string,
    request: RestoreDocumentSnapshotInput,
    signal?: AbortSignal,
  ): Promise<WritingApiResult<DocumentCandidateResult>>
  exportDocument(
    matterId: string,
    request: ExportDocumentInput,
    signal?: AbortSignal,
  ): Promise<WritingApiResult<ExportedDocumentResult>>
  extractDocxDocument(
    matterId: string,
    resourceId: string,
    revisionId: string | null,
    signal?: AbortSignal,
  ): Promise<WritingApiResult<WritingDocxContent>>
}

/** Generate one 32-hex-character random identifier body. */
function randomHex(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('')
}

/**
 * Generate one idempotent operation identity for a client write attempt.
 * @returns Opaque `operation_` identity with 32 lowercase hex characters.
 */
export function createOperationId(): string {
  return `operation_${randomHex()}`
}

const EDITOR_INSTANCE_STORAGE_KEY = 'dsh-patent-writing-editor-instance'

/**
 * Return the persisted editor instance identity for one document revision.
 * The identity survives window and application restarts so recovery drafts stay discoverable.
 * @param documentScope - Stable matter, document, and base revision identity.
 * @returns Stable editor instance identifier for that document revision.
 */
export function getEditorInstanceId(documentScope: string): string {
  const scopedKey = `${EDITOR_INSTANCE_STORAGE_KEY}:${documentScope}`
  const existing = localStorage.getItem(scopedKey)
  if (existing !== null) return existing
  const id = `editor_${randomHex()}`
  localStorage.setItem(scopedKey, id)
  return id
}

/**
 * Search literal text case-insensitively for find controls.
 * @param text - Editor content to search.
 * @param query - Non-empty search query.
 * @returns Inclusive start and exclusive end offsets in source order.
 */
export function findTextMatches(text: string, query: string): readonly { readonly start: number; readonly end: number }[] {
  if (query.length === 0) return []
  const haystack = text.toLowerCase()
  const needle = query.toLowerCase()
  const matches: { start: number; end: number }[] = []
  let offset = 0
  while (offset <= haystack.length) {
    const found = haystack.indexOf(needle, offset)
    if (found === -1) break
    matches.push({ start: found, end: found + needle.length })
    offset = found + needle.length
  }
  return matches
}

/** Candidate kinds displayed in the pending-candidate panel. */
export type CandidateKind = 'create' | 'save' | 'rename' | 'restore' | 'snapshot'

/**
 * Map a pending candidate kind to its localized label key.
 * @param kind - Pending candidate origin.
 * @returns Locale key naming that candidate operation.
 */
export function candidateKindKey(kind: CandidateKind): PatentWritingKey {
  switch (kind) {
    case 'create': return 'candidate.kind.create'
    case 'save': return 'candidate.kind.save'
    case 'rename': return 'candidate.kind.rename'
    case 'restore': return 'candidate.kind.restore'
    case 'snapshot': return 'candidate.kind.snapshot'
  }
}

/**
 * Map a document section kind to its localized label key.
 * @param kind - Analysis section kind.
 * @returns Locale key naming the section kind.
 */
export function documentSectionKindKey(kind: DocumentAnalysisResult['sections'][number]['kind']): PatentWritingKey {
  switch (kind) {
    case 'claims': return 'analysis.section.claims'
    case 'description': return 'analysis.section.description'
    case 'abstract': return 'analysis.section.abstract'
    case 'drawings': return 'analysis.section.drawings'
    case 'other': return 'analysis.section.other'
  }
}

/** Document export format options shown to the user. */
export const EXPORT_FORMATS: readonly DocumentExportFormat[] = ['txt', 'markdown']

/**
 * Map a document export format to its localized label key.
 * @param format - Export format.
 * @returns Locale key naming the export format.
 */
export function exportFormatKey(format: DocumentExportFormat): PatentWritingKey {
  return format === 'txt' ? 'export.formatText' : 'export.formatMarkdown'
}

const WRITING_ERROR_CODES: readonly WritingErrorCode[] = [
  'writing/invalid-input',
  'writing/project-not-found',
  'writing/document-not-found',
  'writing/document-conflict',
  'writing/document-unreadable',
  'writing/document-too-large',
  'writing/revision-stale',
  'writing/material-not-found',
  'writing/material-too-large',
  'writing/material-unreadable',
  'writing/service-unavailable',
  'writing/operation-not-allowed',
  'writing/case-not-adopted',
  'writing/restriction-changed',
  'writing/content-waiting',
  'writing/case-unreadable',
  'writing/operation-outcome-unknown',
]

/**
 * Test whether a Remote error code belongs to the writing domain vocabulary.
 * @param code - Remote failure code.
 * @returns True when the code is a declared `writing/*` failure code.
 */
export function isWritingErrorCode(code: string): code is WritingErrorCode {
  return (WRITING_ERROR_CODES as readonly string[]).includes(code)
}

/**
 * Map one client error to its localized copy key.
 * @param error - Normalized client error.
 * @returns Locale key describing the failure and recovery step.
 */
export function errorCopyKey(error: WritingClientError): PatentWritingKey {
  switch (error.code) {
    case 'TIMEOUT': return 'error.timeout'
    case 'NETWORK': return 'error.network'
    case 'writing/invalid-input': return 'error.invalidInput'
    case 'writing/project-not-found': return 'error.projectNotFound'
    case 'writing/document-not-found': return 'error.documentNotFound'
    case 'writing/document-conflict': return 'error.documentConflict'
    case 'writing/document-unreadable': return 'error.documentUnreadable'
    case 'writing/document-too-large': return 'error.documentTooLarge'
    case 'writing/revision-stale': return 'error.revisionStale'
    case 'writing/material-not-found': return 'error.materialNotFound'
    case 'writing/material-too-large': return 'error.materialTooLarge'
    case 'writing/material-unreadable': return 'error.materialUnreadable'
    case 'writing/service-unavailable': return 'error.serviceUnavailable'
    case 'writing/operation-not-allowed': return 'error.operationNotAllowed'
    case 'writing/case-not-adopted': return 'error.caseNotAdopted'
    case 'writing/restriction-changed': return 'error.restrictionChanged'
    case 'writing/content-waiting': return 'error.contentWaiting'
    case 'writing/case-unreadable': return 'error.caseUnreadable'
    case 'writing/operation-outcome-unknown': return 'error.operationOutcomeUnknown'
    case 'UNKNOWN': return 'error.generic'
  }
}

/**
 * Map a committed document category to its localized label key.
 * @param type - Document category from the Host.
 * @returns Locale key naming the document category.
 */
export function documentTypeKey(type: WritingDocumentInfo['documentType']): PatentWritingKey {
  switch (type) {
    case 'claims': return 'documentType.claims'
    case 'spec': return 'documentType.spec'
    case 'response': return 'documentType.response'
    case 'other': return 'documentType.other'
  }
}
