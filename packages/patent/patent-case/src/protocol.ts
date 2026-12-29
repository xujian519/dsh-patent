/**
 * Patent-case protocol, canonical encoding, validation, projection,
 * restriction evaluation, configuration, and workspace-identity helpers. This
 * library subpath does not mount the Cordis service; import the package root
 * for `ctx.patentCase`. `resolveWorkspaceRoot` reads the filesystem to resolve
 * an existing ancestor, so this subpath is not side-effect-free with respect to
 * it.
 * @module @deepseek-ai/dsh-patent-case/protocol
 */

export * from './error.ts'
export { canonicalDigest, canonicalizeJson, contentDigest, parseCaseJson } from './canonical-json.ts'
export { Config, resolvePatentCaseConfig, type ResolvedConfig } from './config.ts'
export { newEntityId, recordDigest } from './identifiers.ts'
export { resolveOperationIntent, validateOperationIntent } from './operation-intent.ts'
export { projectPatentCase } from './projection.ts'
export { evaluateRestrictions } from './restrictions.ts'
export type * from './types.ts'
export { validateRecord } from './validate.ts'
export { resolveWorkspaceRoot, workspaceIdentityKey } from './workspace-identity.ts'
export {
  isLegacyWorkspaceMode,
  isManagedLocalWorkspaceMode,
  LEGACY_WORKSPACE_MODE,
  MANAGED_LOCAL_WORKSPACE_MODE,
} from './workspace-mode-vocabulary.ts'
export type { CaseWorkspaceMode } from './workspace-mode-vocabulary.ts'
export { CaseProjectionIndex, indexCaseProjection } from './case-query.ts'
export type { CaseAccessAuthorizer, CaseAccessCapability, CaseAccessRequest } from './access.ts'
export type {
  CaseObjectContent,
  CaseRecordOfKind,
  CaseRevisionContent,
  CaseRevisionRecord,
  CaseRevisionSummary,
  ProjectionRecordOfKind,
  ValidRecordOfKind,
} from './case-query.ts'
export type { CaseCandidateDraft, CaseCandidateResult, CaseHostWriter } from './host-writer.ts'
export type { CasePackageReadOptions, CasePackageWriteResult } from './local-case-store.ts'
export type {
  CaseMaintenanceObject,
  CaseMaintenancePreview,
  CaseMaintenanceProtection,
  CaseMaintenanceRecovery,
  CaseQuarantineWriteResult,
  ClearCaseObjectsRequest,
  ClearCaseObjectsResult,
  QuarantineCaseObjectsResult,
} from './case-maintenance.ts'
export type { CaseIndexResource, CaseIndexSnapshot } from './local-case-catalog.ts'
export type {
  CaseBackupExportResult,
  CaseBackupFile,
  CaseBackupManifest,
  CaseBackupRestoreResult,
} from './case-backup.ts'
export type {
  CaseExchangeIndependentOrigin,
  CaseExchangeInspection,
  CaseExchangeQuarantinedResult,
  CaseExchangeReceivedResult,
  CreateIndependentCaseFromExchangeResult,
  ReceiveCaseExchangeResult,
} from './case-exchange.ts'
export type {
  CaptureCaseExternalChangeRequest,
  CaptureCaseExternalChangeResult,
  CaseMaterializationReconciliation,
  CaseMaterializationView,
  MaterializationContinuation,
  MaterializationContinuationSource,
  MaterializationFileIdentity,
  MaterializationBinding,
  MaterializationBindingState,
  MaterializationBindingView,
  MaterializationExternalChange,
  MaterializationHeadView,
  MaterializationPendingConfirmation,
  MaterializationPendingReason,
  MaterializeCaseRevisionRequest,
  MaterializeCaseRevisionResult,
} from './materialization.ts'
