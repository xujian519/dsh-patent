import type {
  CaseObjectContent,
  CaseRevisionContent,
  CandidateId,
  CandidateTarget,
  Digest,
  IntegrationValidation,
  MatterId,
  OperationContext,
  OperationStartRequest,
  ProjectId,
  ResourceId,
  RevisionId,
  ValidationBody,
} from '@deepseek-ai/dsh-patent-case'
import type { ArtifactName, ScopedArtifactStore } from '@deepseek-ai/dsh-patent-workflow/artifacts'

/** Trusted host identity recorded on records written by a professional adapter. */
export interface CaseToolProducer {
  readonly id: string
  readonly version: string
  readonly actorName: string
}

/** Professional validation to record against one scope's exact inputs and restriction generation. */
export interface CaseValidationWrite {
  /** Stable validation id; omitted derives one from the operation and validation content. */
  readonly validationId?: string
  /** Professional capability that produced the result. */
  readonly capability: string
  /** Implementation version of the validation capability. */
  readonly implementationVersion: string
  /** Rule version applied by the validation capability. */
  readonly ruleVersion: string
  /** Input references bound to this validation result. */
  readonly inputRefs: readonly string[]
  /** Candidate output digests covered by this validation result. */
  readonly outputDigests: readonly Digest[]
  /** Professional conclusion. */
  readonly outcome: ValidationBody['outcome']
  /** Conditions that remain unsatisfied. */
  readonly conditions: readonly string[]
  /** Cross-resource validation binding; revision refs must match this operation's base revisions. */
  readonly integration?: IntegrationValidation
}

/** Recorded immutable validation result bound to one scope. */
export interface CaseValidationRecord {
  readonly recordId: Digest
  readonly validationId: string
  readonly restrictionGeneration: number
}

/** Valid `case.validation` record owned by a ready candidate in the current matter projection. */
export interface CaseValidationView {
  readonly recordId: Digest
  readonly createdAt: string
  readonly body: ValidationBody
}

/** Professional validation required before a candidate may be recorded. */
export interface CandidateValidationRequirement {
  readonly capability: string
  readonly implementationVersion: string
  readonly ruleVersion: string
}

/** Options for turning artifacts written in one call into one immutable candidate. */
export interface RegisterCandidateOptions {
  /** Stable candidate id; omitted uses one id generated for this scope. */
  readonly candidateId?: CandidateId
  /** Explicit candidate targets; omitted uses every base revision declared by the operation. */
  readonly targets?: readonly CandidateTarget[]
  /** Additional content digests to reference from the candidate. */
  readonly artifactDigests?: readonly Digest[]
  /** Additional domain record digests to reference from the candidate. */
  readonly domainRecordIds?: readonly Digest[]
  /** Input references recorded on the candidate. */
  readonly inputRefs?: readonly string[]
  /** Passed, unconditional validations that the recorded or replayed candidate must contain. */
  readonly requiredValidations?: readonly CandidateValidationRequirement[]
}

/** Result of recording or replaying the candidate for one scope. */
export interface CandidateRegistration {
  readonly status: 'recorded' | 'replayed'
  readonly candidateId: CandidateId
  readonly candidateRecordId: Digest
  readonly artifactRefs: readonly string[]
}

/** Content-addressed immutable bytes written through one managed scope. */
export interface CaseObjectWrite {
  readonly digest: Digest
  readonly byteLength: number
}

/** Operation source used to create one per-call managed scope. */
export type CaseToolOperationSource =
  | { readonly operation: OperationStartRequest }
  | { readonly context: OperationContext }

/** Inputs needed to bind one professional call to a managed patent case. */
export type CaseToolScopeOptions = CaseToolOperationSource & {
  /** Workspace root already authorized by the host; never supplied by a model. */
  readonly workspaceRoot: string
  /** Host service identity written into artifact records. */
  readonly producer: CaseToolProducer
  /** Capabilities understood by this host when reading case records. */
  readonly capabilities?: readonly string[]
}

/** Per-call managed handle; no current case is stored in process-global state. */
export interface CaseToolScope {
  readonly context: OperationContext
  readonly matterId: MatterId
  readonly projectId: ProjectId | null
  readonly workspaceRoot: string
  readonly baseRevisions: OperationContext['baseRevisions']
  readonly restrictionGeneration: number
  readonly action: string
  /** Scoped artifact port used by professional workflow code. */
  readonly artifacts: ScopedArtifactStore
  /** Artifact refs written in this scope, in write order. */
  readonly artifactRefs: readonly string[]
  /** Read exact immutable case content by digest. */
  readObject(digest: Digest): Promise<CaseObjectContent>
  /** Read exact bytes for a revision declared in this operation's base revisions. */
  readRevision(resourceId: ResourceId, revisionId: RevisionId): Promise<CaseRevisionContent>
  /** Read valid professional validations owned by ready candidates in this matter. */
  readValidations(): Promise<readonly CaseValidationView[]>
  /** Read every valid `case.validation` record in the current projection for input-bound gate checks. */
  readGateValidations(): Promise<readonly CaseValidationView[]>
  /** Store exact immutable bytes; the object becomes visible only when a commit references it. */
  putObject(content: string | Uint8Array): Promise<CaseObjectWrite>
  /** Record one immutable professional validation bound to this scope's inputs and restriction generation. */
  putValidation(write: CaseValidationWrite): Promise<CaseValidationRecord>
  /** Store evidence whose metadata is owned by this operation even when another operation stored the same bytes. */
  putOperationEvidence(name: ArtifactName, text: string): Promise<{ readonly ref: string; readonly digest: string }>
  /** Register all artifacts written in this scope as one immutable candidate. */
  registerCandidate(options?: RegisterCandidateOptions): Promise<CandidateRegistration>
}
