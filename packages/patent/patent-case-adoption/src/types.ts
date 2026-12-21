import type { Branded } from '@deepseek-ai/dsh-brand'
import type { Digest, MatterId, OperationId } from '@deepseek-ai/dsh-patent-case'

/** Anonymous candidate identifier stable for the same scanned location and content. */
export type AdoptionPreviewId = Branded<'PatentCaseAdoptionPreviewId'>

/** Broad area hypothesis for one legacy candidate root; always requires user confirmation. */
export type AdoptionAreaKind =
  | 'generic'
  | 'authored-work'
  | 'office-action'
  | 'reexamination-or-invalidation'
  | 'figure-workbench'

/** Project grouping hypothesis inside one legacy candidate; never authoritative before adoption. */
export type AdoptionProjectKind =
  | 'application-drafting'
  | 'office-action-response'
  | 'reexamination-or-invalidation'
  | 'figure-workbench'
  | 'shared'

/** Content role hypothesis for one legacy file. */
export type AdoptionContentRole =
  | 'received-original'
  | 'draft'
  | 'analysis'
  | 'figure'
  | 'workflow-record'
  | 'unknown'

/** Category explaining why a directory or file was excluded from adoption. */
export type AdoptionExclusionReason =
  | 'hidden'
  | 'program-environment'
  | 'cache'
  | 'backup'
  | 'temporary'
  | 'active-case-package'
  | 'system-file'
  | 'symlink'
  | 'unreadable'

/** File count and raw byte count for one category. */
export interface AdoptionCountStats {
  readonly files: number
  readonly bytes: number
}

/** Raw counts by content role; values are hints and do not establish resource identity. */
export type AdoptionContentRoleCounts = Readonly<Record<AdoptionContentRole, AdoptionCountStats>>

/** Excluded directory, file, and byte counts for one reason. */
export interface AdoptionExclusionCounts {
  readonly directories: number
  readonly files: number
  readonly bytes: number
}

/** Excluded counts split by reason so callers can show default exclusions in a preview. */
export type AdoptionExclusionBreakdown = Readonly<Record<AdoptionExclusionReason, AdoptionExclusionCounts>>

/** Options for one read-only legacy adoption scan. */
export interface AdoptionScanOptions {
  /** Cancels the scan between filesystem reads. */
  readonly signal?: AbortSignal | undefined
}

/** Host service identity recorded on records created by one confirmed adoption. */
export interface AdoptionProducer {
  readonly id: string
  readonly version: string
  readonly actorName: string
}

/** Project kinds that can be assigned to files after user confirmation; `shared` is not a project. */
export type ConfirmedAdoptionProjectKind = Exclude<AdoptionProjectKind, 'shared'>

/** One user-confirmed project assignment for a project hint in the adopted candidate. */
export interface AdoptionProjectConfirmation {
  readonly previewId: AdoptionPreviewId
  readonly kind: ConfirmedAdoptionProjectKind
  readonly title?: string | undefined
}

/** Inputs for committing one confirmed legacy candidate into a new case package. */
export interface AdoptLegacyCandidateRequest {
  readonly matterId: MatterId
  readonly operationId: OperationId
  readonly roots: readonly string[]
  readonly previewId: AdoptionPreviewId
  readonly fingerprint: Digest
  readonly workspaceRoot: string
  readonly producer: AdoptionProducer
  /** Confirmed project hints; omitted or unconfirmed hints remain shared case resources. */
  readonly projects?: readonly AdoptionProjectConfirmation[] | undefined
}

/** Result of creating or replaying one confirmed legacy candidate commit. */
export interface AdoptLegacyCandidateResult {
  readonly status: 'adopted' | 'replayed'
  readonly matterId: MatterId
  readonly operationId: OperationId
  readonly commitId: Digest
}

/** One proposed project grouping inside a candidate root. */
export interface AdoptionProjectHint {
  /** Anonymous project identifier derived from the candidate and project path. */
  readonly previewId: AdoptionPreviewId
  /** Project type hint; the user confirms or changes it before adoption. */
  readonly kind: AdoptionProjectKind
  readonly files: number
  readonly bytes: number
  readonly contentRoles: AdoptionContentRoleCounts
  readonly requiresUserConfirmation: true
}

/** Reference counts resolved only against files included in the scan. */
export interface AdoptionReferenceStats {
  readonly total: number
  readonly found: number
  readonly missing: number
}

/** Parsed hints and readability of all `_matter-log.md` files owned by one candidate. */
export interface AdoptionMatterLogSummary {
  readonly logs: number
  readonly bytes: number
  readonly structuredEntries: number
  readonly legacyEntries: number
  readonly unparsedLines: number
  readonly unreadable: boolean
}

/** Summary of old `artifacts/index.json` files, which are discovery clues only. */
export interface AdoptionLegacyIndexSummary {
  readonly files: number
  readonly entries: number
  /** Count of unreadable or malformed indexes; they never supply authoritative state. */
  readonly malformed: number
}

/** One candidate legacy case root with path-free counts and hypotheses. */
export interface AdoptionCandidatePreview {
  readonly previewId: AdoptionPreviewId
  /** SHA-256 over the candidate's included file paths, digests, and sizes. */
  readonly fingerprint: Digest
  /** Always null in discovery; confirmed adoption assigns a new random MatterId. */
  readonly matterId: MatterId | null
  readonly areaKind: AdoptionAreaKind
  readonly files: number
  readonly bytes: number
  readonly uniqueFiles: number
  readonly uniqueBytes: number
  readonly duplicateFiles: number
  readonly duplicateBytes: number
  readonly contentRoles: AdoptionContentRoleCounts
  readonly projectHints: readonly AdoptionProjectHint[]
  /** Direct child candidate roots; their files are not counted in this candidate. */
  readonly childCandidateIds: readonly AdoptionPreviewId[]
  readonly matterLog: AdoptionMatterLogSummary
  readonly artifactRefs: AdoptionReferenceStats
  readonly supersedeRefs: AdoptionReferenceStats
  readonly hasWorkbenchManifest: boolean
  readonly workflowRunFiles: number
  readonly legacyArtifactIndex: AdoptionLegacyIndexSummary
  readonly requiresUserConfirmation: true
}

/** Files outside every candidate root; they require an explicit user ownership decision. */
export interface AdoptionUnassignedPreview {
  readonly files: number
  readonly bytes: number
  readonly uniqueFiles: number
  readonly uniqueBytes: number
  readonly duplicateFiles: number
  readonly duplicateBytes: number
  readonly contentRoles: AdoptionContentRoleCounts
  readonly requiresUserConfirmation: true
}

/** Complete default-exclusion totals and reason breakdown. */
export interface AdoptionExclusionSummary {
  readonly directories: number
  readonly files: number
  readonly bytes: number
  readonly reasons: AdoptionExclusionBreakdown
}

/** File and estimated object space totals; per-case objects are never shared across cases. */
export interface AdoptionSpaceSummary {
  readonly includedFiles: number
  readonly includedBytes: number
  readonly estimatedObjectFiles: number
  readonly estimatedObjectBytes: number
  readonly workspaceUniqueBytes: number
  readonly crossCaseDuplicateBytes: number
  readonly duplicateFiles: number
  readonly duplicateBytes: number
}

/** Reconciled arithmetic checks for one preview report. */
export interface AdoptionScanValidation {
  readonly passed: boolean
  readonly failures: readonly string[]
}

/** Read-only adoption discovery result without raw paths, names, or case numbers. */
export interface AdoptionScanResult {
  readonly scannerVersion: 1
  readonly scannedRoots: number
  readonly candidateCount: number
  readonly preview: readonly AdoptionCandidatePreview[]
  readonly unassigned: AdoptionUnassignedPreview
  readonly space: AdoptionSpaceSummary
  readonly exclusions: AdoptionExclusionSummary
  readonly validation: AdoptionScanValidation
}

/** One structured or legacy entry extracted from a `_matter-log.md` clue. */
export interface ParsedMatterLogEntry {
  readonly format: 'structured' | 'legacy'
  readonly action: string | null
  readonly artifacts: readonly string[]
  readonly supersedes: readonly string[]
}

/** Parsed counts and entries from one matter log. */
export interface MatterLogAnalysis {
  readonly entries: readonly ParsedMatterLogEntry[]
  readonly structuredEntries: number
  readonly legacyEntries: number
  readonly unparsedLines: number
}

/** One artifact clue parsed from an old `artifacts/index.json` file. */
export interface LegacyArtifactIndexEntry {
  readonly ref: string
  readonly digest: string | null
}

/** Result of parsing an old artifact index; malformed content is reported, never applied. */
export interface LegacyArtifactIndexParse {
  readonly entries: readonly LegacyArtifactIndexEntry[]
  readonly malformed: boolean
}
