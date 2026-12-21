/**
 * Host bridge seam for resolving operation-scoped managed filing calls.
 * @module @deepseek-ai/dsh-patent-filing/managed-host
 */

import type { FigureCapabilityProviders } from '@deepseek-ai/dsh-patent-core'
import type { CaseToolScope } from '@deepseek-ai/dsh-patent-case-tools'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'

/** Exact draft revision selected for a managed filing tool call. */
export interface ManagedFilingDraftRevision {
  /** Draft resource identifier supplied by the tool call. */
  readonly resourceId: string
  /** Committed revision identifier supplied by the tool call. */
  readonly revisionId: string
}

/** Trusted inputs for resolving one managed filing operation scope. */
export interface ManagedFilingScopeRequest {
  /** Case identifier named by the call, when present. */
  readonly caseId?: string
  /** Explicit committed draft revision; omitted selects the unique current draft head. */
  readonly draftRevision?: ManagedFilingDraftRevision
  /** Exact parsed tool arguments bound to operation replay identity. */
  readonly request: unknown
}

/** Scope and figure providers bound to one managed filing call. */
export interface ManagedFilingScopeResolution {
  /** Guarded per-call case operation scope. */
  readonly scope: CaseToolScope
  /** Figure capability providers reading only through the same scope. */
  readonly figureCapabilities: FigureCapabilityProviders
}

/** Host bridge resolving managed filing scopes and scoped figure providers. */
export interface PatentFilingManagedHost {
  /**
   * Resolve the bound Session's managed operation for one filing call.
   * @param exec - Tool execution carrying the trusted Agent, call identity, and signal.
   * @param request - Case id, optional exact draft revision, and parsed arguments.
   * @returns The guarded scope and figure providers, or `undefined` for a legacy call.
   */
  resolveManagedFilingScope(
    exec: ToolRunContext,
    request: ManagedFilingScopeRequest,
  ): Promise<ManagedFilingScopeResolution | undefined>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Managed filing host bridge provided by the patent-tools composition. */
    patentFilingManaged?: PatentFilingManagedHost
  }
}
