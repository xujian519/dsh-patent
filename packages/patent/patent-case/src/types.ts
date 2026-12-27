import type { Branded } from '@deepseek-ai/dsh-brand'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { TypertResource } from '@deepseek-ai/dsh-typert-protocol'
import type { PatentCaseProtocolErrorCode } from './error.ts'

export type { PatentCaseProtocolErrorCode } from './error.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertResourceMap {
    /** One patent matter; Remote calls name the matter they read or stage. */
    'patent-matter': TypertResource<MatterId>
  }
}

/** SHA-256 digest of canonical record JSON or exact content bytes. */
export type Digest = Branded<'PatentCaseDigest'>
/** Domain-owned record kind with at least three dot-separated segments. */
export type DomainRecordKind = `${string}.${string}.${string}`
/** Stable random identity of one patent matter. */
export type MatterId = Branded<'PatentCaseMatterId'>
/** Stable random identity of one project inside a matter. */
export type ProjectId = Branded<'PatentCaseProjectId'>
/** Stable random identity of one managed resource. */
export type ResourceId = Branded<'PatentCaseResourceId'>
/** Stable random identity of one revision of a resource. */
export type RevisionId = Branded<'PatentCaseRevisionId'>
/** Stable random identity of one candidate group. */
export type CandidateId = Branded<'PatentCaseCandidateId'>
/** Stable random identity of one user or policy decision. */
export type DecisionId = Branded<'PatentCaseDecisionId'>
/** Stable random identity of one immutable case requirement. */
export type RequirementId = Branded<'PatentCaseRequirementId'>
/** Stable random identity of one operation intent. */
export type OperationId = Branded<'PatentCaseOperationId'>
/** Stable random identity of one device data root. */
export type DeviceId = Branded<'PatentCaseDeviceId'>
/** Stable random identity of one local actor profile. */
export type ActorId = Branded<'PatentCaseActorId'>

/** Random entity kinds accepted by {@link EntityIdByKind}. */
export type PatentCaseEntityKind =
  | 'matter'
  | 'project'
  | 'resource'
  | 'revision'
  | 'candidate'
  | 'decision'
  | 'requirement'
  | 'operation'
  | 'device'
  | 'actor'

/** Branded identifier returned for each generated entity kind. */
export interface EntityIdByKind {
  matter: MatterId
  project: ProjectId
  resource: ResourceId
  revision: RevisionId
  candidate: CandidateId
  decision: DecisionId
  requirement: RequirementId
  operation: OperationId
  device: DeviceId
  actor: ActorId
}

/** JSON object carried by an opaque domain record. */
export type JsonObject = { readonly [key: string]: JsonValue }

/** Immutable origin of a record or commit. */
export interface RecordProducerBase {
  readonly id: string
  readonly version?: string | undefined
  readonly actorName: string
  readonly actorId: ActorId
  readonly deviceId: DeviceId
}

/** Record created by an official service at an exact version. */
export interface ServiceProducer extends RecordProducerBase {
  readonly kind: 'service'
  readonly version: string
}

/** Record created by a person. */
export interface HumanProducer extends RecordProducerBase {
  readonly kind: 'human'
}

/** Record created outside an official writer. */
export interface ExternalProducer extends RecordProducerBase {
  readonly kind: 'external'
}

/** Portable record origin. */
export type RecordProducer = ServiceProducer | HumanProducer | ExternalProducer

/** Common immutable envelope for every case record. */
export interface RecordEnvelope<K extends string, B> {
  readonly schemaVersion: 1
  readonly kind: K
  readonly createdAt: string
  readonly producer: RecordProducer
  readonly requires?: readonly string[] | undefined
  readonly body: B
}

/** Matter creation or adoption origin. */
export interface BootstrapBody {
  readonly matterId: MatterId
  readonly source: {
    readonly kind: 'new' | 'adopted' | 'imported'
    readonly sourceMatterId?: MatterId | undefined
    readonly evidenceDigests?: readonly Digest[] | undefined
  }
  readonly operationId: OperationId
}

/** Shared or project ownership of a resource. */
export type ResourceBody =
  | { readonly resourceId: ResourceId; readonly scope: 'shared'; readonly domainType: string; readonly operationId: OperationId }
  | {
    readonly resourceId: ResourceId
    readonly scope: 'project'
    readonly projectId: ProjectId
    readonly domainType: string
    readonly operationId: OperationId
  }

/** One immutable revision of a resource. */
export interface RevisionBody {
  readonly revisionId: RevisionId
  readonly resourceId: ResourceId
  readonly parentRevisionIds: readonly RevisionId[]
  readonly snapshotDigest: Digest
  readonly mediaType: string
  readonly byteLength: number
  readonly domainRecordIds: readonly Digest[]
}

/** Resource revision against which a candidate was produced. */
export interface CandidateTarget {
  readonly resourceId: ResourceId
  readonly baseRevisionId: RevisionId | null
}

/** Atomic group of proposed changes from one operation. */
export interface CandidateBody {
  readonly candidateId: CandidateId
  readonly operationId: OperationId
  readonly targets: readonly CandidateTarget[]
  readonly artifactDigests: readonly Digest[]
  readonly domainRecordIds: readonly Digest[]
  readonly inputRefs: readonly string[]
  readonly restrictionGeneration: number
  readonly requestDigest: Digest
}

/** Decision retained as its own immutable history branch. */
export interface DecisionBody {
  readonly decisionId: DecisionId
  readonly operationId: OperationId
  readonly decision: 'accept' | 'reject' | 'select' | 'merge' | 'integrate' | 'clear'
  readonly candidateIds: readonly CandidateId[]
  readonly baseDecisionIds: readonly DecisionId[]
  readonly selectedRevisionIds: readonly RevisionId[]
  readonly rejectedRevisionIds?: readonly RevisionId[] | undefined
}

/** Exact resource revision and snapshot digest validated by a professional service. */
export interface ValidationRevisionRef {
  readonly resourceId: ResourceId
  readonly revisionId: RevisionId
  readonly snapshotDigest: Digest
}

/** Professional evidence for a cross-resource combination. */
export interface IntegrationValidation {
  readonly mode: 'independent' | 'joint'
  readonly revisionRefs: readonly ValidationRevisionRef[]
}

/** Professional validation result bound to exact inputs and rules. */
export interface ValidationBody {
  readonly validationId: string
  readonly capability: string
  readonly implementationVersion: string
  readonly ruleVersion: string
  readonly inputRefs: readonly string[]
  readonly outputDigests: readonly Digest[]
  readonly outcome: 'passed' | 'failed' | 'not_assessed'
  readonly conditions: readonly string[]
  readonly restrictionGeneration: number
  readonly integration?: IntegrationValidation | undefined
}

/** Case-level professional capability requirement for integration. */
export interface RequirementBody {
  readonly requirementId: RequirementId
  readonly purpose: 'integration'
  readonly capability: string
  readonly implementationVersion: string
  readonly ruleVersion: string
  readonly domainTypes: readonly string[]
  readonly operationId: OperationId
}

/** Exact machine-checked request dimensions used by a deny rule. */
export interface RestrictionSelectors {
  readonly resourceIds?: readonly ResourceId[] | undefined
  readonly mediaTypes?: readonly string[] | undefined
  readonly purposes?: readonly string[] | undefined
  readonly recipients?: readonly string[] | undefined
}

/** One deny rule in a restriction record. */
export interface RestrictionRule {
  readonly ruleId: string
  readonly effect: 'deny'
  readonly action: string
  readonly selectors?: RestrictionSelectors | undefined
}

/** Versioned restriction set. */
export interface RestrictionBody {
  readonly restrictionId: string
  readonly generation: number
  readonly parentRestrictionIds: readonly Digest[]
  readonly mode: 'restrict' | 'relax'
  readonly rules: readonly RestrictionRule[]
  readonly replacedRuleIds?: readonly string[] | undefined
  readonly authorizationRef?: string | undefined
  readonly operationId: OperationId
}

/** Operation identity, target, and restriction fields shared by intents and contexts. */
export interface OperationRequestFields {
  readonly operationId: OperationId
  readonly requestDigest: Digest
  readonly matterId: MatterId
  readonly projectId: ProjectId | null
  readonly baseRevisions: readonly { readonly resourceId: ResourceId; readonly revisionId: RevisionId | null }[]
  readonly restrictionGeneration: number
  readonly action: string
}

/** Device-local intent written before governed work and never copied into a case package. */
export interface OperationIntent extends OperationRequestFields {
  readonly schemaVersion: 1
  readonly principal: { readonly actorId: ActorId; readonly deviceId: DeviceId }
}

/** Caller-supplied fields used to mint a host-owned operation context. */
export interface OperationStartRequest {
  readonly operationId: OperationId
  readonly requestDigest: Digest
  readonly matterId: MatterId
  readonly projectId: ProjectId | null
  readonly baseRevisions: readonly { readonly resourceId: ResourceId; readonly revisionId: RevisionId | null }[]
  readonly restrictionGeneration: number
  readonly action: string
}

/** Unforgeable host-minted grant required by governed operation methods. */
export interface OperationContext extends OperationRequestFields {
  readonly kind: 'patent-case.operation'
  readonly principal: { readonly actorId: ActorId; readonly deviceId: DeviceId }
}

/** Result of starting or replaying one durable operation intent. */
export interface OperationStarted {
  readonly context: OperationContext
  readonly status: 'started' | 'replayed'
}

/** Immutable candidate or commit record selected as an operation result. */
export interface OperationResultRef {
  readonly kind: 'candidate' | 'commit'
  readonly recordId: Digest
}

/** Result of first recording or replaying one immutable operation result. */
export interface RecordedOperationResult {
  readonly status: 'recorded' | 'replayed'
  readonly result: OperationResultRef
}

/** Result of comparing one operation request with the existing durable intent. */
export type OperationResolution =
  | { readonly status: 'start'; readonly operationId: OperationId; readonly requestDigest: Digest }
  | { readonly status: 'replay'; readonly operationId: OperationId; readonly requestDigest: Digest; readonly intent: OperationIntent }

/** Explicit irrevocable clearing of exact content digests. */
export interface ClearingBody {
  readonly clearingId: string
  readonly operationId: OperationId
  readonly objectDigests: readonly Digest[]
  readonly reason: string
  readonly effectiveAt: string
  readonly authorizedBy: string
}

/** Exact resource revision named by a commit. */
export interface ResourceRevisionRef {
  readonly resourceId: ResourceId
  readonly revisionId: RevisionId
}

/** Last immutable publication record of a case operation. */
export interface CommitBody {
  readonly operationId: OperationId
  readonly parentCommitIds: readonly Digest[]
  readonly revisions: readonly ResourceRevisionRef[]
  readonly recordRefs: readonly Digest[]
  readonly restrictionGeneration: number
}

/** One of the record kinds understood by format version 1. */
export type CoreCaseRecord =
  | RecordEnvelope<'case.bootstrap', BootstrapBody>
  | RecordEnvelope<'case.resource', ResourceBody>
  | RecordEnvelope<'case.revision', RevisionBody>
  | RecordEnvelope<'case.candidate', CandidateBody>
  | RecordEnvelope<'case.decision', DecisionBody>
  | RecordEnvelope<'case.validation', ValidationBody>
  | RecordEnvelope<'case.requirement', RequirementBody>
  | RecordEnvelope<'case.restriction', RestrictionBody>
  | RecordEnvelope<'case.clearing', ClearingBody>
  | RecordEnvelope<'case.commit', CommitBody>

/** Record owned by a professional domain; its body remains opaque. */
export interface DomainCaseRecord extends RecordEnvelope<DomainRecordKind, JsonObject> {}

/** Any immutable file admitted by format version 1. */
export type CaseRecord = CoreCaseRecord | DomainCaseRecord

/** Record file presented to the pure projection without filesystem access. */
export interface ProjectionRecordInput {
  readonly id: string
  readonly text: string
}

/** Exact bytes observed for one content digest. */
export interface ProjectionContentInput {
  readonly digest: string
  readonly bytes: Uint8Array
}

/** Complete in-memory observation used to derive case state. */
export interface PatentCaseProjectionInput {
  readonly records: readonly ProjectionRecordInput[]
  readonly contents?: readonly ProjectionContentInput[]
  readonly capabilities?: readonly string[]
}

/** One reason a record, content item, or commit is unavailable. */
export interface ProjectionIssue {
  readonly code: PatentCaseProtocolErrorCode
  readonly message: string
  readonly ref: string
}

/** Result of parsing, hashing, validating, and capability-checking one record file. */
export type RecordProjection =
  | { readonly id: string; readonly kind: string | null; readonly status: 'valid'; readonly record: CaseRecord }
  | {
    readonly id: string
    readonly kind: string | null
    readonly status: 'unsupported'
    readonly record: CaseRecord
    readonly code: 'FORMAT_UNSUPPORTED'
    readonly message: string
    readonly missingCapabilities: readonly string[]
  }
  | {
    readonly id: string
    readonly kind: string | null
    readonly status: 'invalid'
    readonly code: PatentCaseProtocolErrorCode
    readonly message: string
  }

/** Independently derived status of one referenced content digest. */
export interface ContentProjection {
  readonly digest: Digest
  readonly status: 'available' | 'waiting' | 'corrupt' | 'cleared'
}

/** Commit usability after checking every immutable dependency. */
export interface CommitProjection {
  readonly recordId: Digest
  readonly status: 'ready' | 'waiting' | 'blocked' | 'invalid' | 'unsupported'
  readonly issues: readonly ProjectionIssue[]
}

/** One current head of a resource revision graph. */
export interface ResourceHead {
  readonly revisionId: RevisionId
  readonly snapshotDigest: Digest
  readonly status: ContentProjection['status']
}

/** Revisions and branches derived only from ready commits. */
export interface ResourceProjection {
  readonly resourceId: ResourceId
  readonly domainType: string
  readonly scope: 'shared' | 'project'
  readonly projectId?: ProjectId
  readonly heads: readonly ResourceHead[]
  readonly requiresResolution: boolean
}

/** One immutable decision retained without selecting a last arrival. */
export interface DecisionProjection {
  readonly recordId: Digest
  readonly decisionId: DecisionId
  readonly decision: DecisionBody['decision']
  readonly status: 'ready' | 'stale' | 'waiting' | 'blocked' | 'invalid' | 'unsupported'
  readonly candidateIds: readonly CandidateId[]
  readonly baseDecisionIds: readonly DecisionId[]
  readonly selectedRevisionIds: readonly RevisionId[]
  readonly rejectedRevisionIds: readonly RevisionId[]
  readonly issues: readonly ProjectionIssue[]
}

/** Whether immutable candidate evidence can still be accepted on its declared bases. */
export interface CandidateProjection {
  readonly recordId: Digest
  readonly candidateId: CandidateId
  readonly operationId: OperationId
  readonly requestDigest: Digest
  readonly availability: 'ready' | 'stale' | 'waiting' | 'blocked' | 'invalid' | 'unsupported'
  readonly acceptance: 'undecided' | 'accepted' | 'rejected' | 'conflict'
  readonly issues: readonly ProjectionIssue[]
}

/** One resource entry returned by the derived SQLite catalog. */
export interface CaseIndexResource {
  readonly resourceId: ResourceId
  readonly domainType: string
  readonly scope: 'shared' | 'project'
  readonly projectId: ProjectId | null
  readonly requiresResolution: boolean
  readonly heads: readonly ResourceHead[]
}

/** Rebuildable, query-oriented projection cached in `catalog.sqlite`. */
export interface CaseIndexSnapshot {
  readonly workspaceRoot: string
  readonly matterId: MatterId
  readonly sourceDigest: Digest
  readonly refreshedAt: string
  readonly capabilities: readonly string[]
  readonly counts: {
    readonly records: number
    readonly contents: number
    readonly commits: number
    readonly resources: number
    readonly candidates: number
    readonly decisions: number
  }
  readonly resources: readonly CaseIndexResource[]
  readonly commits: readonly Pick<CommitProjection, 'recordId' | 'status'>[]
  readonly candidates: readonly Pick<CandidateProjection,
    'recordId' | 'candidateId' | 'operationId' | 'availability' | 'acceptance'>[]
  readonly contents: readonly ContentProjection[]
}

/** One restriction record and its role in the deterministic policy graph. */
export interface RestrictionProjection {
  readonly recordId: Digest
  readonly restrictionId: string
  readonly generation: number
  readonly mode: 'restrict' | 'relax'
  readonly status: 'valid' | 'waiting' | 'invalid' | 'unsupported'
  readonly active: boolean
  readonly effectiveRules: readonly RestrictionRule[]
  readonly issues: readonly ProjectionIssue[]
}

/** Exact request data evaluated against restriction selectors. */
export interface RestrictionRequest {
  readonly action: string
  readonly resourceIds?: readonly ResourceId[] | undefined
  readonly mediaTypes?: readonly string[] | undefined
  readonly purposes?: readonly string[] | undefined
  readonly recipients?: readonly string[] | undefined
}

/** Deterministic result of checking all active restrictions for one governed action. */
export interface RestrictionEvaluation {
  readonly status: 'allowed' | 'denied' | 'blocked'
  readonly matchedRuleIds: readonly string[]
  readonly issues: readonly ProjectionIssue[]
}

/** Deterministic case state computed solely from immutable observations. */
export interface PatentCaseProjection {
  readonly records: readonly RecordProjection[]
  readonly contents: readonly ContentProjection[]
  readonly commits: readonly CommitProjection[]
  readonly resources: readonly ResourceProjection[]
  readonly candidates: readonly CandidateProjection[]
  readonly decisions: readonly DecisionProjection[]
  readonly decisionHeads: readonly DecisionId[]
  readonly restrictions: readonly RestrictionProjection[]
  readonly restrictionGeneration: number
  readonly securityIssues: readonly ProjectionIssue[]
}
