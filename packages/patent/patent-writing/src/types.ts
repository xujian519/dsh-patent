/**
 * Public vocabulary of the managed patent-writing host service.
 * @module @deepseek-ai/dsh-patent-writing/types
 */

import type { DocxProblem } from '@deepseek-ai/dsh-docx-kit'
import type {
  CandidateId,
  CaseIndexSnapshot,
  Digest,
  MatterId,
  OperationId,
  PatentCaseProtocolErrorCode,
  ProjectId,
  ResourceId,
  RevisionId,
} from '@deepseek-ai/dsh-patent-case/types'

/** Stable writing-domain Remote failure codes. */
export type WritingErrorCode =
  | 'writing/invalid-input'
  | 'writing/project-not-found'
  | 'writing/document-not-found'
  | 'writing/document-conflict'
  | 'writing/document-unreadable'
  | 'writing/document-too-large'
  | 'writing/revision-stale'
  | 'writing/material-not-found'
  | 'writing/material-too-large'
  | 'writing/material-unreadable'
  | 'writing/service-unavailable'
  | 'writing/operation-not-allowed'
  | 'writing/case-not-adopted'
  | 'writing/restriction-changed'
  | 'writing/content-waiting'
  | 'writing/case-unreadable'
  | 'writing/operation-outcome-unknown'

/** Structured details carried by writing Remote failures. */
export interface WritingErrorDetails {
  /** Underlying patent-case protocol category when mapped from a case operation. */
  readonly patentCaseCode?: PatentCaseProtocolErrorCode
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** Request identifiers, paths, or document content failed validation. */
    'writing/invalid-input': WritingErrorDetails
    /** The requested project does not exist in the committed case state. */
    'writing/project-not-found': WritingErrorDetails
    /** No committed writing document carries the requested resource identity. */
    'writing/document-not-found': WritingErrorDetails
    /** A staged path, operation binding, or case concurrent write conflicts. */
    'writing/document-conflict': WritingErrorDetails
    /** Committed document state, metadata, or text cannot be read safely. */
    'writing/document-unreadable': WritingErrorDetails
    /** A document revision exceeds the configured read byte limit. */
    'writing/document-too-large': WritingErrorDetails
    /** The requested base revision is no longer the committed document head. */
    'writing/revision-stale': WritingErrorDetails
    /** No committed PDF material carries the requested resource identity. */
    'writing/material-not-found': WritingErrorDetails
    /** A material revision exceeds the configured read byte limit. */
    'writing/material-too-large': WritingErrorDetails
    /** Committed material metadata or bytes cannot be read safely. */
    'writing/material-unreadable': WritingErrorDetails
    /** The managed case service required by writing is unavailable. */
    'writing/service-unavailable': WritingErrorDetails
    /** The caller is not authorized for the requested case operation. */
    'writing/operation-not-allowed': WritingErrorDetails
    /** The case directory has not been adopted into the public case protocol. */
    'writing/case-not-adopted': WritingErrorDetails
    /** The case restriction generation changed before the staged write completed. */
    'writing/restriction-changed': WritingErrorDetails
    /** Required committed content has not arrived or is not ready. */
    'writing/content-waiting': WritingErrorDetails
    /** Committed case state cannot be interpreted by the current host. */
    'writing/case-unreadable': WritingErrorDetails
    /** The durable operation outcome cannot be determined safely. */
    'writing/operation-outcome-unknown': WritingErrorDetails
  }
}

/** Recognized document category stored in a document revision's metadata record. */
export type DocumentType = 'claims' | 'spec' | 'response' | 'other'

/** Recognized top-level or subsection kind in a plain-text document. */
export type DocumentSectionKind = 'claims' | 'description' | 'abstract' | 'drawings' | 'other'

/** One contiguous document span bounded by recognized headings; spans partition the source. */
export interface DocumentSection {
  /** Recognized heading category. */
  kind: DocumentSectionKind
  /** Normalized heading text when the section starts at a recognized heading. */
  heading?: string
  /** Heading nesting level for recognized headings. */
  level?: number
  /** Inclusive UTF-16 source offset where the section begins. */
  start: number
  /** Exclusive UTF-16 source offset where the section ends. */
  end: number
  /** Exact source text of the section. */
  text: string
}

/** One recognized claim with its source span and referenced claim numbers. */
export interface DocumentClaim {
  /** Claim number parsed from the claim lead-in. */
  number: number
  /** Inclusive UTF-16 source offset of the claim. */
  start: number
  /** Exclusive UTF-16 source offset of the claim. */
  end: number
  /** Trimmed exact source text of the claim. */
  text: string
  /** Whether the claim declares a dependent reference (or has resolved referenced claim numbers). */
  type: 'independent' | 'dependent'
  /** Referenced claim numbers sorted ascending. */
  references: number[]
}

/** One claim-reference fragment that could not be fully resolved. */
export interface DocumentReferenceIssue {
  /** Classification of the reference problem. */
  kind: 'reversed-range' | 'range-too-wide' | 'unresolved-reference'
  /** Claim number that contains the reference. */
  claimNumber: number
  /** UTF-16 source offset of the reference fragment. */
  offset: number
  /** Original source text of the reference fragment. */
  raw: string
  /** Claim numbers still parsed from the fragment, sorted ascending. */
  references: number[]
  /** Human-readable diagnostic message. */
  message: string
}

/** One numbering finding for claims or bracketed paragraphs. */
export interface DocumentNumberIssue {
  /** Classification of the numbering problem. */
  kind: 'duplicate' | 'out-of-order' | 'gap' | 'malformed'
  /** Whether the issue belongs to claims or bracketed paragraphs. */
  target: 'claim' | 'paragraph'
  /** Original numbering text that triggered the issue. */
  value: string
  /** UTF-16 source offset of the numbering marker. */
  offset: number
  /** Human-readable diagnostic message. */
  message: string
}

/** Deterministic plain-text analysis result. */
export interface DocumentAnalysis {
  /** Sections that partition the complete source. */
  sections: DocumentSection[]
  /** Recognized claims with source offsets and references. */
  claims: DocumentClaim[]
  /** Claim and paragraph numbering issues sorted by source offset. */
  numberingIssues: DocumentNumberIssue[]
  /** Claim-reference parsing and resolution issues sorted by source offset. */
  referenceIssues: DocumentReferenceIssue[]
}

/** Analysis bound to one exact committed document revision. */
export interface DocumentAnalysisResult extends DocumentAnalysis {
  /** Case identity. */
  matterId: MatterId
  /** Project identity from the document metadata record. */
  projectId: ProjectId
  /** Document resource identity. */
  resourceId: ResourceId
  /** Exact analyzed revision. */
  revisionId: RevisionId
  /** Content digest verified for the revision. */
  contentDigest: Digest
  /** Project-relative document path from the revision metadata. */
  relativePath: string
  /** Document category from the revision metadata. */
  documentType: DocumentType
}

/** Committed document metadata and its single current revision head. */
export interface WritingDocumentInfo {
  /** Case identity. */
  matterId: MatterId
  /** Project that owns the document resource. */
  projectId: ProjectId
  /** Stable document resource identity. */
  resourceId: ResourceId
  /** Project-relative POSIX path stored in the document metadata record. */
  relativePath: string
  /** Document category stored in the revision metadata record. */
  documentType: DocumentType
  /** Single committed head revision. */
  currentRevision: RevisionId
  /** Creation timestamp of the metadata record that introduced the document. */
  createdAt: string
}

/** One writing project and its committed documents. */
export interface WritingProjectInfo {
  /** Stable project identity. */
  projectId: ProjectId
  /** Optional project title from a case project record. */
  title?: string
  /** Committed documents sorted by relative path and resource identity. */
  documents: WritingDocumentInfo[]
}

/** Case detail exposed to writing clients from committed public case state. */
export interface WritingCaseDetail {
  /** Stable case identity. */
  matterId: MatterId
  /** Projects visible in the committed case state, sorted by title or identity. */
  projects: WritingProjectInfo[]
}

/** One exact committed document revision, its metadata, and its UTF-8 text. */
export interface WritingDocumentContent {
  /** Case identity. */
  matterId: MatterId
  /** Project that owns the document resource. */
  projectId: ProjectId
  /** Stable document resource identity. */
  resourceId: ResourceId
  /** Project-relative POSIX path from the revision metadata. */
  relativePath: string
  /** Document category stored in the revision metadata. */
  documentType: DocumentType
  /** Exact committed revision. */
  revisionId: RevisionId
  /** Parent revisions declared by the revision record. */
  parentRevisionIds: RevisionId[]
  /** Content digest verified for the revision. */
  contentDigest: Digest
  /** Decoded document text. */
  content: string
  /** Creation timestamp of the metadata record for this revision. */
  createdAt: string
}

/** Metadata for one committed read-only PDF material resource. */
export interface WritingMaterialInfo {
  /** Case identity. */
  matterId: MatterId
  /** Material resource identity. */
  resourceId: ResourceId
  /** Exact revision providing the material bytes. */
  revisionId: RevisionId
  /** Case-relative POSIX path from the committed file metadata. */
  relativePath: string
  /** Final path segment shown to the user. */
  fileName: string
  /** Media type declared by the committed file metadata. */
  mediaType: string
  /** Declared byte length of the committed revision. */
  byteLength: number
  /** Content digest verified for the revision. */
  contentDigest: Digest
}

/** Bounded committed material listing with an explicit truncation signal. */
export interface WritingMaterialListResult {
  /** Materials included in this page, sorted by path and resource identity. */
  materials: WritingMaterialInfo[]
  /** Total number of matching materials before the configured limit. */
  total: number
  /** Whether the configured listing limit omitted matching materials. */
  truncated: boolean
}

/** Complete committed PDF bytes and identity for one material read. */
export interface WritingMaterialContent extends WritingMaterialInfo {
  /** Base64-encoded PDF bytes. */
  dataBase64: string
}

/** Input for staging a new document candidate without publishing a commit. */
export interface CreateDocumentCandidateRequest {
  /** Unique idempotent operation identity. */
  operationId: OperationId
  /** Existing project that will own the new document resource. */
  projectId: ProjectId
  /** Unique project-relative POSIX path for the document. */
  relativePath: string
  /** Document category recorded in the new revision metadata. */
  documentType: DocumentType
  /** Complete UTF-8 document text to stage. */
  content: string
}

/** Input for staging a new revision candidate for an existing document. */
export interface SaveDocumentCandidateRequest {
  /** Unique idempotent operation identity. */
  operationId: OperationId
  /** Document resource being revised. */
  resourceId: ResourceId
  /** Current committed head revision the caller edited. */
  baseRevisionId: RevisionId
  /** Complete UTF-8 document text to stage. */
  content: string
}

/** Result of registering or replaying one immutable document candidate. */
export interface DocumentCandidateResult {
  /** Whether this call created the candidate or replayed the recorded result. */
  status: 'recorded' | 'replayed'
  /** Stable candidate identity. */
  candidateId: CandidateId
  /** Digest of the immutable candidate record. */
  candidateRecordId: Digest
  /** Operation identity bound to the candidate. */
  operationId: OperationId
  /** Document resource targeted by the candidate. */
  resourceId: ResourceId
  /** Base revision, or `null` for a new document resource. */
  baseRevisionId: RevisionId | null
  /** Digest of the staged content bytes. */
  contentDigest: Digest
  /** Digest of the document metadata record associated with the candidate. */
  metadataRecordId: Digest
}

/** One committed text revision of a managed writing document. */
export interface WritingDocumentVersion {
  /** Exact committed revision. */
  revisionId: RevisionId
  /** Parent revisions declared by the revision record. */
  parentRevisionIds: RevisionId[]
  /** Digest of the committed text bytes. */
  contentDigest: Digest
  /** Media type declared by the revision record. */
  mediaType: string
  /** Declared byte length of the committed content. */
  byteLength: number
  /** Creation timestamp of the revision record. */
  createdAt: string
  /** Whether this revision is the document's unique committed head. */
  isCurrent: boolean
}

/** Input for staging a new revision candidate restored from an older exact revision. */
export interface RestoreDocumentCandidateRequest {
  /** Unique idempotent operation identity. */
  operationId: OperationId
  /** Existing document resource being revised. */
  resourceId: ResourceId
  /** Current committed head revision that will be the new candidate's base. */
  baseRevisionId: RevisionId
  /** Earlier exact revision whose text is restored into the new candidate. */
  sourceRevisionId: RevisionId
}

/** Input for staging a path change candidate that keeps the document identity. */
export interface RenameDocumentCandidateRequest {
  /** Unique idempotent operation identity. */
  operationId: OperationId
  /** Existing document resource being renamed. */
  resourceId: ResourceId
  /** Current committed head revision that will be the new candidate's base. */
  baseRevisionId: RevisionId
  /** New unique project-relative POSIX path. */
  relativePath: string
}

/** Input for adopting one staged document candidate into an immutable commit. */
export interface AdoptDocumentCandidateRequest {
  /** Unique idempotent operation identity for the commit. */
  operationId: OperationId
  /** Candidate identity returned by create, save, rename, or restore staging. */
  candidateId: CandidateId
  /** Workspace-relative readable path receiving the committed revision; defaults to a deterministic path. */
  materializeRelativePath?: string
}

/** Result of adopting a staged candidate into a committed document revision. */
export interface AdoptedDocumentResult {
  /** Whether this call created the commit or replayed the recorded commit. */
  status: 'committed' | 'replayed'
  /** Adopted candidate identity. */
  candidateId: CandidateId
  /** Digest of the published commit record. */
  commitId: Digest
  /** Document resource identity. */
  resourceId: ResourceId
  /** Committed revision identity created from the candidate. */
  revisionId: RevisionId
  /** Digest of the committed text bytes. */
  contentDigest: Digest
  /** Project-relative document path carried by the committed metadata. */
  relativePath: string
  /** Workspace-relative readable path bound for the committed revision. */
  materializedRelativePath: string
  /** Whether the readable file was newly written or already bound to this revision. */
  materializationStatus: 'written' | 'existing'
}

/** Summary of the rebuildable case catalog owned by `ctx.patentCase`. */
export interface WritingLocalIndex {
  /** Workspace root passed to the case service. */
  workspaceRoot: string
  /** Case identity indexed. */
  matterId: MatterId
  /** Digest over every package file observed for this snapshot. */
  sourceDigest: Digest
  /** Timestamp when the cached snapshot was refreshed. */
  refreshedAt: string
  /** Capabilities used to derive the indexed projection. */
  capabilities: string[]
  /** Counts of records and derived entities in the indexed snapshot. */
  counts: CaseIndexSnapshot['counts']
  /** Indexed resources with their derived heads. */
  resources: CaseIndexSnapshot['resources']
}


/** Supported exact-version plain text export formats. */
export type DocumentExportFormat = 'txt' | 'markdown'

/** Input for exporting one committed document revision to an exclusive workspace file. */
export interface ExportDocumentRequest {
  /** Document resource identity. */
  resourceId: ResourceId
  /** Exact revision, or `null` for the unique committed head. */
  revisionId: RevisionId | null
  /** Export format label recorded in the result; both formats write the exact UTF-8 text. */
  format: DocumentExportFormat
  /** Workspace-relative destination path created exclusively. */
  relativePath: string
}

/** Result of one exact-version document export. */
export interface ExportedDocumentResult {
  /** Document resource identity. */
  resourceId: ResourceId
  /** Exported revision identity. */
  revisionId: RevisionId
  /** Digest of the exported exact text bytes. */
  contentDigest: Digest
  /** Requested export format. */
  format: DocumentExportFormat
  /** Workspace-relative destination path written. */
  relativePath: string
  /** Number of UTF-8 bytes written. */
  byteLength: number
}

/** One projected DOCX text line with a JSON-safe heading level. */
export interface WritingDocxSection {
  /** Line text, heading marker included. */
  text: string
  /** Projected heading level, or `null` for a body line. */
  headingLevel: number | null
}

/** Text projection and recoverable structural problems for one committed DOCX resource. */
export interface WritingDocxContent {
  /** Case identity. */
  matterId: MatterId
  /** Resource that provided the DOCX bytes. */
  resourceId: ResourceId
  /** Exact revision projected. */
  revisionId: RevisionId
  /** Resource-relative POSIX path from the metadata record. */
  relativePath: string
  /** Committed media type. */
  mediaType: string
  /** Digest verified for the committed revision. */
  contentDigest: Digest
  /** Declared byte length of the committed DOCX. */
  byteLength: number
  /** Projected text with paragraphs separated by blank lines. */
  text: string
  /** Projected sections in document order. */
  sections: WritingDocxSection[]
  /** Recoverable archive, XML, or empty-text problems. */
  problems: DocxProblem[]
}


/** Input for creating one immutable named snapshot from an exact committed revision. */
export interface CreateDocumentSnapshotRequest {
  /** Unique idempotent operation identity. */
  operationId: OperationId
  /** Document resource identity. */
  resourceId: ResourceId
  /** Exact committed revision to capture, or `null` for the unique committed head. */
  revisionId: RevisionId | null
  /** Non-empty display name for the snapshot. */
  name: string
}

/** Immutable named snapshot bound to one exact document revision and content digest. */
export interface WritingDocumentSnapshotInfo {
  /** Digest of the immutable snapshot record. */
  recordId: Digest
  /** Derived stable snapshot identity. */
  snapshotId: string
  /** Display name supplied when the snapshot was created. */
  name: string
  /** Document resource identity captured by the snapshot. */
  resourceId: ResourceId
  /** Project that owns the document. */
  projectId: ProjectId
  /** Exact captured revision. */
  revisionId: RevisionId
  /** Digest of the captured content bytes. */
  contentDigest: Digest
  /** Declared byte length of the captured content. */
  byteLength: number
  /** Media type declared by the captured revision. */
  mediaType: string
  /** Project-relative document path at capture time. */
  relativePath: string
  /** Creation timestamp of the snapshot record. */
  createdAt: string
}

/** Result of creating or replaying one named snapshot commit. */
export interface CreatedDocumentSnapshotResult {
  /** Whether this call published a new commit or replayed an existing one. */
  status: 'recorded' | 'replayed'
  /** Snapshot identity and captured revision metadata. */
  snapshot: WritingDocumentSnapshotInfo
  /** Digest of the commit record that made the snapshot visible. */
  commitId: Digest
}

/** Input for staging a new revision candidate from a named snapshot. */
export interface RestoreDocumentSnapshotRequest {
  /** Unique idempotent operation identity. */
  operationId: OperationId
  /** Existing document resource being revised. */
  resourceId: ResourceId
  /** Current committed head revision that will be the new candidate's base. */
  baseRevisionId: RevisionId
  /** Snapshot record digest to restore. */
  snapshotRecordId: Digest
}


/** Addressing fields isolating one local editing recovery draft. */
export interface RecoveryDraftScope {
  /** Document resource being edited. */
  resourceId: ResourceId
  /** Base committed revision the editor opened. */
  baseRevisionId: RevisionId
  /** Editor instance identity isolating independent open editors. */
  editorInstanceId: string
  /** Optional profile identity isolating local profiles; defaults to `default`. */
  profileId?: string
}

/** Input for writing or replacing one local recovery draft. */
export interface WriteRecoveryDraftRequest extends RecoveryDraftScope {
  /** Strictly increasing local edit sequence; older or equal sequences are ignored. */
  editSequence: number
  /** Current editor text to retain as the local recovery draft. */
  content: string
}

/** One device-local recovery draft retained outside the authoritative case package. */
export interface WritingRecoveryDraft {
  /** Case identity the draft belongs to. */
  matterId: MatterId
  /** Project that owns the document. */
  projectId: ProjectId
  /** Document resource identity. */
  resourceId: ResourceId
  /** Base committed revision the draft started from. */
  baseRevisionId: RevisionId
  /** Profile identity isolating local profiles. */
  profileId: string
  /** Editor instance identity isolating independent open editors. */
  editorInstanceId: string
  /** Applied edit sequence stored in the draft. */
  editSequence: number
  /** Retained UTF-8 draft text. */
  content: string
  /** Digest of the retained draft text bytes. */
  contentDigest: Digest
  /** Timestamp when the draft was last applied. */
  updatedAt: string
}

/** Result of one recovery draft write attempt. */
export interface WriteRecoveryDraftResult {
  /** Whether the new sequence was applied or an existing newer draft was kept. */
  status: 'applied' | 'ignored'
  /** Draft retained after the call. */
  draft: WritingRecoveryDraft
}

/** Result of clearing one recovery draft. */
export interface ClearRecoveryDraftResult {
  /** Whether a stored draft was removed. */
  cleared: boolean
}
