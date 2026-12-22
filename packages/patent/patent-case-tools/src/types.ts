import type {
  CaseObjectContent,
  CandidateId,
  CandidateTarget,
  Digest,
  MatterId,
  OperationContext,
  OperationStartRequest,
  ProjectId,
} from '@deepseek-ai/dsh-patent-case'
import type { ArtifactName, ScopedArtifactStore } from '@deepseek-ai/dsh-patent-workflow/artifacts'

/** Trusted host identity recorded on records written by a professional adapter. */
export interface CaseToolProducer {
  readonly id: string
  readonly version: string
  readonly actorName: string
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
  /** Store exact immutable bytes; the object becomes visible only when a commit references it. */
  putObject(content: string | Uint8Array): Promise<CaseObjectWrite>
  /** Store evidence whose metadata is owned by this operation even when another operation stored the same bytes. */
  putOperationEvidence(name: ArtifactName, text: string): Promise<{ readonly ref: string; readonly digest: string }>
  /** Register all artifacts written in this scope as one immutable candidate. */
  registerCandidate(options?: RegisterCandidateOptions): Promise<CandidateRegistration>
}
