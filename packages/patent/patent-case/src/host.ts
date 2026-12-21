/**
 * Host-only controlled write capability for trusted professional adapters.
 * Remote clients and model-facing tools must not receive this subpath's writer.
 * @module @deepseek-ai/dsh-patent-case/host
 */

export { createCaseHostWriter } from './host-writer.ts'
export type { CaseCandidateDraft, CaseCandidateResult, CaseHostWriter } from './host-writer.ts'
export { CaseInitializationLock } from './case-lock.ts'
export { MacOsIcloudFileSystem } from './macos-icloud.ts'
export { observeCaseTransfer } from './case-transfer.ts'
export {
  classifyCaseFileConflicts,
  DEFAULT_REBUILDABLE_CASE_VIEWS,
  listCasePackageAnomalies,
  normalizeCaseFileConflictPath,
  quarantineCasePackageAnomalies,
  sameCaseFileConflictSource,
  validateCaptureCaseFileConflictRequest,
  validateCaseFileConflictObservation,
} from './case-conflicts.ts'
export type {
  CaptureCaseFileConflictRequest,
  CaseFileConflictFileSystem,
  CaseFileConflictDisposition,
  CaseFileConflictObservation,
  CaseFileConflictQuarantineResult,
  CaseFileConflictReconciliation,
  CaseFileConflictSource,
  CasePackageAnomaly,
  CasePackageAnomalyQuarantineResult,
  ClassifyCaseFileConflictsInput,
  QuarantineCaseFileConflictAnomaliesResult,
  QuarantineCasePackageAnomaliesResult,
} from './case-conflicts.ts'
export type {
  CaseDownloadRequestOutcome,
  CaseDownloadRequestResult,
  CasePackageFileSystem,
  CaseTransferDirectoryEntry,
  CaseTransferDownloadStatus,
  CaseTransferEntryKind,
  CaseTransferFacts,
  CaseTransferFileSystem,
  CaseTransferObservation,
  CaseTransferPathKind,
  CaseTransferState,
} from './case-transfer.ts'
