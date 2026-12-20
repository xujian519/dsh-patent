/**
 * Read-only discovery, classification, and confirmed adoption commit for legacy patent
 * case directories. Scans never create, rename, or delete source entries. A confirmed
 * adoption reads the exact matched files into a new immutable case package and never
 * follows symlinks inside a scanned root.
 * @module @deepseek-ai/dsh-patent-case-adoption
 */

export { parseLegacyArtifactIndex } from './artifact-index.ts'
export { adoptLegacyCandidate } from './adopt.ts'
export {
  ADOPTION_EXCLUSION_REASONS,
  ADOPTION_SCANNER_VERSION,
  DEFAULT_EXCLUDED_DIRECTORY_NAMES,
  DEFAULT_EXCLUDED_FILE_NAMES,
  DEFAULT_TOP_LEVEL_EXCLUDED_DIRECTORY_NAMES,
} from './constants.ts'
export { AdoptionScanError, type AdoptionScanErrorCode } from './errors.ts'
export { parseMatterLog } from './log.ts'
export { scanLegacyWorkspace, scanLegacyWorkspaces } from './scan.ts'
export type {
  AdoptLegacyCandidateRequest,
  AdoptLegacyCandidateResult,
  AdoptionAreaKind,
  AdoptionCandidatePreview,
  AdoptionContentRole,
  AdoptionContentRoleCounts,
  AdoptionCountStats,
  AdoptionExclusionBreakdown,
  AdoptionExclusionCounts,
  AdoptionExclusionReason,
  AdoptionExclusionSummary,
  AdoptionLegacyIndexSummary,
  AdoptionMatterLogSummary,
  AdoptionPreviewId,
  AdoptionProducer,
  AdoptionProjectConfirmation,
  AdoptionProjectHint,
  AdoptionProjectKind,
  AdoptionReferenceStats,
  AdoptionScanOptions,
  AdoptionScanResult,
  AdoptionScanValidation,
  AdoptionSpaceSummary,
  AdoptionUnassignedPreview,
  ConfirmedAdoptionProjectKind,
  LegacyArtifactIndexEntry,
  LegacyArtifactIndexParse,
  MatterLogAnalysis,
  ParsedMatterLogEntry,
} from './types.ts'
export { validateAdoptionScanResult } from './validation.ts'
