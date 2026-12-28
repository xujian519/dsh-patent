/** Durable policy records and public host inputs for managed patent cases. */

import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { PolicyAgent, PolicyCallId } from './ports.ts'
import type {
  MatterId,
  OperationContext,
  OperationStartRequest,
  ResourceId,
  RestrictionRequest,
  RevisionId,
} from '@deepseek-ai/dsh-patent-case'

/** Deployment configuration for managed patent-case request and tool enforcement. */
export interface Config {
  /** Absolute workspace roots whose packages are governed; empty keeps legacy sessions unchanged. */
  workspaces?: string[]
  /** Provider route ids that reach a local model without external transfer; every other provider is remote. */
  localProviders?: string[]
}

/** Host-only request to bind one Agent Session to a managed matter. */
export interface BindSessionRequest {
  /** Configured authorized workspace root containing the matter. */
  readonly workspaceRoot: string
  /** Stable matter identity in that workspace. */
  readonly matterId: MatterId
}

/** Immutable case association recorded once in a Session log and inherited by forked history. */
export interface SessionCaseBinding {
  /** Version of the durable binding payload. */
  readonly schemaVersion: 1
  /** Canonical workspace root recorded when the binding was created. */
  readonly workspaceRoot: string
  /** Stable matter to which all model and tool use in this Session is attributed. */
  readonly matterId: MatterId
}

/** Resolved durable binding state for one Session. */
export type SessionCaseBindingState =
  | { readonly kind: 'unbound' }
  | { readonly kind: 'bound'; readonly binding: SessionCaseBinding }
  | { readonly kind: 'invalid'; readonly reason: string }

/**
 * Durable audit marker that a dispatched ordinary file tool may have changed a case
 * workspace file outside public commits. Successful results (including structured
 * partial apply_patch outcomes), post-dispatch cancellations (`ABORTED` or `FS_ABORTED`),
 * and those outcomes when a downstream tools/post-execute listener blocks or throws all
 * record it; calls refused before dispatch and tool-body failures that changed nothing
 * record none.
 */
export interface SessionExternalChange {
  /** Version of the durable marker payload. */
  readonly schemaVersion: 1
  /** Tool call that may have modified the file. */
  readonly callId: ToolCallId
  /** File tool name. */
  readonly tool: string
  /** Backend display paths of every target admitted by that call. */
  readonly paths: readonly string[]
}

/** Exact governed action an adapted patent tool asks the policy service to authorize. */
export interface OperationAdmissionRequest {
  /** Governed action evaluated against active case restrictions. */
  readonly action: string
  /** Purpose labels used by restriction selectors; omitted means the request lacks that attribute. */
  readonly purposes?: readonly string[]
  /** Recipient labels used by restriction selectors; omitted means the request lacks that attribute. */
  readonly recipients?: readonly string[]
  /** Exact resources carried by the operation; absent evaluates the whole case conservatively. */
  readonly resourceIds?: RestrictionRequest['resourceIds']
  /** Exact media types carried by the operation; absent evaluates every case revision media type. */
  readonly mediaTypes?: readonly string[]
}

/** Host-minted operation context plus the authorized workspace used to load the case. */
export interface OperationAdmissionInput {
  /** Context returned by `ctx.patentCase.beginOperation`. */
  readonly context: OperationContext
  /** Authorized workspace root containing the context's matter. */
  readonly workspaceRoot: string
  /** Exact governed action to evaluate. */
  readonly request: OperationAdmissionRequest
}

/** One explicit resource base supplied by an adapted tool call. */
export interface ManagedToolBaseRevision {
  /** Resource whose exact revision is used as a candidate base. */
  readonly resourceId: ResourceId
  /** Exact committed revision selected by the caller, or null for an initial resource revision. */
  readonly revisionId: RevisionId | null
}

/** One new resource type an adapted tool call will initialize. */
export interface ManagedToolNewResource {
  /** Domain type of the resource whose identity the host derives for this call. */
  readonly domainType: string
}

/** One resource identity derived by the policy for a new-resource tool call. */
export interface ManagedToolDerivedResource {
  /** Deterministic resource identity bound to this tool call and domain type. */
  readonly resourceId: ResourceId
  /** Domain type recorded by the resource creation record. */
  readonly domainType: string
}

/** One adapted tool call awaiting a trusted bound-session operation. */
export interface ManagedToolOperationRequest {
  /** Exact action recorded on the operation intent and restriction evaluation. */
  readonly action: string
  /** Lossless JSON request bound to replay; never used to select the case or workspace. */
  readonly request: unknown
  /** Optional case identity supplied by the tool; only used to bind or match the Session. */
  readonly caseId?: string
  /** Domain type of the single current resource whose committed head is the candidate base. */
  readonly targetDomainType?: string
  /** Explicit versions for one or more resources; alternatives to a current-head target. */
  readonly baseRevisions?: readonly ManagedToolBaseRevision[]
  /** True for a case-level operation that records checks or events without a resource base. */
  readonly caseLevel?: boolean
  /** New resource types initialized together with the operation's base resources. */
  readonly newResources?: readonly ManagedToolNewResource[]
  /** Distinguishes multiple bound operations performed by one tool call. */
  readonly operationKey?: string
}

/** Admission category declared by the plugin that owns one registered tool. */
export type ManagedToolCategory =
  | 'pure-compute'
  | 'read-only'
  | 'managed-write'
  | 'coordination'
  | 'explicit-deny'

/** What a declared tool may do with managed case content. */
export type ManagedToolCaseAccess = 'none' | 'read' | 'write'

/** How a declared managed-write tool selects the base revisions of its operation. */
export type ManagedToolBaseRevisionMode = 'none' | 'current-head' | 'explicit' | 'case-level'

/** Parsed admission request produced by a declaration's argument parser. */
export type ManagedToolParsedRequest =
  | {
    /** The parser selected a managed case operation. */
    readonly kind: 'managed-operation'
    /** Non-empty governed action recorded on the operation. */
    readonly action: string
    /** Optional case identity supplied by the call for binding checks. */
    readonly caseId?: string
    /** Resource domain anchoring a current-head base revision. */
    readonly targetDomainType?: string
    /** Explicit base revisions named by the call. */
    readonly baseRevisions?: readonly ManagedToolBaseRevision[]
    /** True for a case-level operation without resource bases. */
    readonly caseLevel?: boolean
    /** New resource types initialized by the operation. */
    readonly newResources?: readonly ManagedToolNewResource[]
    /** Key distinguishing multiple operations performed by one tool call. */
    readonly operationKey?: string
  }
  | {
    /** The parser selected a restriction-checked read-only action. */
    readonly kind: 'case-restriction'
    /** Non-empty action evaluated against active case restrictions. */
    readonly action: string
    /** Purpose labels matched by restriction selectors. */
    readonly purposes?: readonly string[]
    /** Recipient labels matched by restriction selectors. */
    readonly recipients?: readonly string[]
  }

/** Owner-declared managed-case admission record for one registered tool. */
export interface ManagedToolDeclaration {
  /** Exact registered tool name; declarations never match by wildcard. */
  readonly name: string
  /** Owning package or plugin id recorded in the managed-tool matrix. */
  readonly owner: string
  /** Unique admission category for this tool. */
  readonly category: ManagedToolCategory
  /** Whether the tool reads or writes managed case content. */
  readonly caseAccess: ManagedToolCaseAccess
  /** Resource domain for a managed-write declaration, when one applies. */
  readonly resourceDomain?: string
  /** How the tool selects base revisions for a managed operation. */
  readonly baseRevisionMode: ManagedToolBaseRevisionMode
  /** Parses one model-supplied argument value into an admission request. */
  readonly parseRequest?: (args: unknown) => ManagedToolParsedRequest | undefined
  /** Why a tool is explicitly denied in managed Sessions; required for explicit-deny. */
  readonly denyReason?: string
}

/** Owner-supplied declaration fields before the installer binds the owner id. */
export type ManagedToolDeclarationInput = Omit<ManagedToolDeclaration, 'owner'>

/** Serializable view of one live managed-tool declaration. */
export interface ManagedToolDeclarationView {
  /** Exact registered tool name. */
  readonly name: string
  /** Owning package or plugin id. */
  readonly owner: string
  /** Unique admission category. */
  readonly category: ManagedToolCategory
  /** Whether the tool reads or writes managed case content. */
  readonly caseAccess: ManagedToolCaseAccess
  /** Resource domain for a managed-write declaration, when present. */
  readonly resourceDomain?: string
  /** How the tool selects base revisions for a managed operation. */
  readonly baseRevisionMode: ManagedToolBaseRevisionMode
  /** Whether the declaration binds an argument parser. */
  readonly requestParser: boolean
  /** Explicit denial reason for an explicit-deny declaration. */
  readonly denyReason?: string
}

/** Host-built operation start input and exact restriction dimensions for one adapted tool call. */
export interface ResolvedManagedToolOperation {
  /** Configured workspace containing the bound matter. */
  readonly workspaceRoot: string
  /** Deterministic operation request suitable for `createCaseToolScope`. */
  readonly operation: OperationStartRequest
  /** Exact governed action to recheck before reads and writes. */
  readonly admission: OperationAdmissionRequest
  /** Resource identities derived for this operation's new resources. */
  readonly newResources: readonly ManagedToolDerivedResource[]
}

/** Trusted execution subset needed to resolve one managed tool operation. */
export interface ManagedToolExecution {
  /** Agent whose durable Session owns the case binding. */
  readonly agent?: PolicyAgent | undefined
  /** Registered tool name bound into the operation identity. */
  readonly name: string
  /** Unique tool call identity bound into the operation identity. */
  readonly callId: PolicyCallId
  /** Caller cancellation checked before and after state reads. */
  readonly signal: AbortSignal
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /** One immutable binding of this Session's model and tool activity to a managed matter. */
    'patent-case/session-binding': SessionCaseBinding
    /** One dispatched ordinary file-tool change that may have modified workspace files and awaits explicit case adoption as a candidate. */
    'patent-case/external-change': SessionExternalChange
  }
}
