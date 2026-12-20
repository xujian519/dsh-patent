/**
 * Host-only controlled write capability for trusted professional adapters.
 * Remote clients and model-facing tools must not receive this subpath's writer.
 * @module @deepseek-ai/dsh-patent-case/host
 */

export { createCaseHostWriter } from './host-writer.ts'
export type { CaseHostWriter } from './host-writer.ts'
export { CaseInitializationLock } from './case-lock.ts'
export { MacOsIcloudFileSystem } from './macos-icloud.ts'
export { observeCaseTransfer } from './case-transfer.ts'
export {
  classifyCaseFileConflicts,
  DEFAULT_REBUILDABLE_CASE_VIEWS,
  listCasePackageAnomalies,
  quarantineCasePackageAnomalies,
} from './case-conflicts.ts'
export type {
  CaseFileConflictDisposition,
  CaseFileConflictObservation,
  CasePackageAnomaly,
  CasePackageAnomalyQuarantineResult,
  ClassifyCaseFileConflictsInput,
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
