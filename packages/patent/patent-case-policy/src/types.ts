/** Durable policy records and public host inputs for managed patent cases. */

import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { MatterId, OperationContext, RestrictionRequest } from '@deepseek-ai/dsh-patent-case'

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

/** Durable audit marker that an ordinary file tool changed a case workspace file outside public commits. */
export interface SessionExternalChange {
  /** Version of the durable marker payload. */
  readonly schemaVersion: 1
  /** Tool call that performed the modification. */
  readonly callId: ToolCallId
  /** File tool name. */
  readonly tool: string
  /** Backend display paths of every target admitted by that call. */
  readonly paths: readonly string[]
}

/** Exact governed action an adapted patent tool asks the policy service to authorize. */
export interface OperationAdmissionRequest {
  /** Model or network action evaluated against active case restrictions. */
  readonly action: 'model.call' | 'network.fetch'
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

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /** One immutable binding of this Session's model and tool activity to a managed matter. */
    'patent-case/session-binding': SessionCaseBinding
    /** One successful ordinary file-tool change that awaits explicit case adoption as a candidate. */
    'patent-case/external-change': SessionExternalChange
  }
}
