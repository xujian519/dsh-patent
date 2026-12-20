/**
 * Read-only discovery, classification, and adoption preview for legacy patent
 * case directories. The package never creates, renames, or deletes source entries,
 * never follows symlinks inside a scanned root, and returns path-free candidate
 * identifiers and counts for user confirmation before any adoption record exists.
 * @module @deepseek-ai/dsh-patent-case-adoption
 */

export { parseLegacyArtifactIndex } from './artifact-index.ts'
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
  AdoptionProjectHint,
  AdoptionProjectKind,
  AdoptionReferenceStats,
  AdoptionScanOptions,
  AdoptionScanResult,
  AdoptionScanValidation,
  AdoptionSpaceSummary,
  AdoptionUnassignedPreview,
  LegacyArtifactIndexEntry,
  LegacyArtifactIndexParse,
  MatterLogAnalysis,
  ParsedMatterLogEntry,
} from './types.ts'
export { validateAdoptionScanResult } from './validation.ts'
