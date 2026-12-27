/**
 * Host bridge seam for resolving operation-scoped managed filing calls.
 * @module @deepseek-ai/dsh-patent-filing/managed-host
 */

import type { FigureCapabilityProviders, SpecDraft } from '@deepseek-ai/dsh-patent-core'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { DeliveryProfile } from './types.ts'
import type { ManagedFilingInputCheckResult, ManagedFilingScope } from './filing/managed-review.ts'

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
  /** Explicit target project for a matter that contains more than one project. */
  readonly projectId?: string
  /** Exact parsed tool arguments bound to operation replay identity. */
  readonly request: unknown
}

/** Trusted inputs for saving one managed filing draft as a committed resource revision. */
export interface ManagedFilingDraftSaveRequest {
  /** Case identifier named by the call, when present. */
  readonly caseId?: string
  /** Existing draft resource for an update; omitted together with the revision id creates a new resource. */
  readonly draftResourceId?: string
  /** Exact committed base revision selected for an update. */
  readonly draftRevisionId?: string
  /** Untrusted draft value validated by the host before any write. */
  readonly draft: unknown
  /** Exact parsed tool arguments bound to operation replay identity. */
  readonly request: unknown
}

/** Committed or replayed managed filing draft revision returned to the tool. */
export interface ManagedFilingDraftSaveResult {
  /** Whether this call published the commit or replayed an existing operation result. */
  readonly status: 'committed' | 'replayed'
  /** Registered immutable candidate identifier. */
  readonly candidateId: string
  /** Immutable candidate record digest referenced by the commit. */
  readonly candidateRecordId: string
  /** Published commit record digest. */
  readonly commitId: string
  /** Draft resource that owns the committed revision. */
  readonly resourceId: string
  /** New or replayed committed revision identifier. */
  readonly revisionId: string
  /** Digest of the committed canonical draft snapshot bytes. */
  readonly snapshotDigest: string
  /** Exact byte length of the committed draft snapshot. */
  readonly byteLength: number
}

/** Scope and figure providers bound to one managed filing call. */
export interface ManagedFilingScopeResolution {
  /** Guarded per-call case operation scope. */
  readonly scope: ManagedFilingScope
  /** Figure capability providers reading only through the same scope. */
  readonly figureCapabilities: FigureCapabilityProviders
  /** Assert current input-bound validations before the engine composes the draft. */
  readonly inputChecks: (input: {
    readonly draft: SpecDraft
    readonly profile: DeliveryProfile
  }) => Promise<ManagedFilingInputCheckResult | void>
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

  /**
   * Save one controlled filing draft as a committed managed resource revision.
   * @param exec - Tool execution carrying the trusted Agent, call identity, and signal.
   * @param request - Case id, optional exact base revision, draft, and parsed arguments.
   * @returns The committed or replayed revision summary, or `undefined` for a legacy call.
   */
  saveManagedFilingDraft(
    exec: ToolRunContext,
    request: ManagedFilingDraftSaveRequest,
  ): Promise<ManagedFilingDraftSaveResult | undefined>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Managed filing host bridge provided by the patent-tools composition. */
    patentFilingManaged?: PatentFilingManagedHost
  }
}
