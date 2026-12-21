/**
 * Public vocabulary of the managed patent-writing host service.
 * @module @deepseek-ai/dsh-patent-writing/types
 */

import type {
  CandidateId,
  Digest,
  MatterId,
  OperationId,
  ProjectId,
  ResourceId,
  RevisionId,
} from '@deepseek-ai/dsh-patent-case'

/** Stable writing-domain failure codes. */
export type WritingErrorCode =
  | 'WRITING_INVALID_INPUT'
  | 'WRITING_PROJECT_NOT_FOUND'
  | 'WRITING_DOCUMENT_NOT_FOUND'
  | 'WRITING_DOCUMENT_CONFLICT'
  | 'WRITING_DOCUMENT_UNREADABLE'
  | 'WRITING_DOCUMENT_TOO_LARGE'
  | 'WRITING_REVISION_STALE'
  | 'WRITING_MATERIAL_NOT_FOUND'
  | 'WRITING_MATERIAL_TOO_LARGE'
  | 'WRITING_MATERIAL_UNREADABLE'
  | 'WRITING_SERVICE_UNAVAILABLE'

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
  /** Whether the claim has no referenced claim numbers. */
  type: 'independent' | 'dependent'
  /** Referenced claim numbers sorted ascending. */
  references: number[]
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
