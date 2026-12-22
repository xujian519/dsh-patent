/**
 * Per-call adapters between patent professional code and the public case package
 * layer: scoped workflow artifacts, candidate registration, and controlled host writes.
 * @module @deepseek-ai/dsh-patent-case-tools
 */

export { ARTIFACT_RECORD_KIND } from './artifact-records.ts'
export { parseArtifactBody } from './artifact-records.ts'
export type {
  ArtifactRegistration,
  EvidenceArtifactBody,
  StoredArtifactBody,
  WorkflowArtifactBody,
} from './artifact-records.ts'
export { ManagedScopedArtifactStore } from './managed-artifacts.ts'
export { createCaseToolScope } from './scope.ts'
export {
  createJointValidationBody,
  createJointValidationWrite,
  jointValidationStaleReasons,
  putJointValidation,
  queryJointValidations,
} from './joint-validation.ts'
export type {
  JointValidationBinding,
  JointValidationDecision,
  JointValidationQueryResult,
  JointValidationStaleReason,
  JointValidationStaleRecord,
} from './joint-validation.ts'
export type {
  CandidateRegistration,
  CandidateValidationRequirement,
  CaseObjectWrite,
  CaseToolOperationSource,
  CaseToolProducer,
  CaseToolScope,
  CaseToolScopeOptions,
  CaseValidationRecord,
  CaseValidationView,
  CaseValidationWrite,
  RegisterCandidateOptions,
} from './types.ts'
