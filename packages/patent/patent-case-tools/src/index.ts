/**
 * Per-call adapters between patent professional code and the public case package
 * layer: scoped workflow artifacts, candidate registration, and controlled host writes.
 * @module @deepseek-ai/dsh-patent-case-tools
 */

export { ARTIFACT_RECORD_KIND } from './artifact-records.ts'
export type {
  ArtifactRegistration,
  EvidenceArtifactBody,
  StoredArtifactBody,
  WorkflowArtifactBody,
} from './artifact-records.ts'
export { ManagedScopedArtifactStore } from './managed-artifacts.ts'
export { createCaseToolScope } from './scope.ts'
export type {
  CandidateRegistration,
  CaseToolOperationSource,
  CaseToolProducer,
  CaseToolScope,
  CaseToolScopeOptions,
  RegisterCandidateOptions,
} from './types.ts'
