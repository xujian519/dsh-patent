/** Managed workflow host resolution for filing-review runs. */

import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ResourceId, RevisionId } from '@deepseek-ai/dsh-patent-case'
import type { ManagedToolExecution } from '@deepseek-ai/dsh-patent-case-policy'
import type { CaseToolProducer, CaseToolScope } from '@deepseek-ai/dsh-patent-case-tools'
import { FILING_REVIEW_MANIFEST_ID } from '@deepseek-ai/dsh-patent-core'
import { MANAGED_FILING_DRAFT_DOMAIN_TYPE } from '@deepseek-ai/dsh-patent-filing'
import { resolveManagedToolScope } from './managed-scope.ts'

/** Input fields needed to classify one workflow tool call for a managed case. */
export interface ManagedWorkflowScopeRequest {
  /** Manifest id named by the call, when present. */
  readonly manifestId?: string | undefined
  /** Graph name named by the call, when present. */
  readonly graph?: string | undefined
  /** Case id supplied by the call for binding checks. */
  readonly caseId?: string | undefined
  /** Explicit draft resource id paired with the revision id. */
  readonly draftResourceId?: string | undefined
  /** Explicit committed draft revision id paired with the resource id. */
  readonly draftRevisionId?: string | undefined
  /** Exact parsed tool arguments bound to operation replay identity. */
  readonly request: unknown
}

/** Resolution of one workflow call against the managed case boundary. */
export type ManagedWorkflowScopeResolution =
  | { readonly kind: 'supported'; readonly scope: CaseToolScope }
  | { readonly kind: 'unsupported' }

/**
 * Resolve a workflow tool call into a managed filing-review scope, or reject it
 * as an unadapted managed call without writing any legacy case paths.
 * @param ctx - Current patent-tools plugin context carrying live policy and case services.
 * @param exec - Tool execution carrying the trusted Agent, call identity, and signal.
 * @param request - Manifest, optional draft revision, case id, and parsed arguments.
 * @param producer - Host producer identity recorded on candidates and artifacts.
 * @returns A filing-review scope, an unsupported marker for other managed workflow calls, or `undefined` for legacy calls.
 */
export async function resolveManagedWorkflowScope(
  ctx: Context,
  exec: ManagedToolExecution,
  request: ManagedWorkflowScopeRequest,
  producer: CaseToolProducer,
): Promise<ManagedWorkflowScopeResolution | undefined> {
  const manifestId = request.graph === undefined
    ? request.manifestId ?? 'patent_disclosure_v1'
    : undefined
  if (manifestId !== FILING_REVIEW_MANIFEST_ID) {
    const policy = ctx.get('patentCasePolicy')
    if (policy === undefined) return undefined
    const binding = await policy.resolveManagedToolBinding(exec, request.caseId)
    return binding === undefined ? undefined : { kind: 'unsupported' }
  }
  const baseRevisions = request.draftResourceId === undefined || request.draftRevisionId === undefined
    ? undefined
    : [{
      resourceId: brandString<ResourceId>(request.draftResourceId),
      revisionId: brandString<RevisionId>(request.draftRevisionId),
    }]
  const scope = await resolveManagedToolScope(ctx, exec, {
    action: 'filing.review',
    targetDomainType: MANAGED_FILING_DRAFT_DOMAIN_TYPE,
    ...(request.caseId === undefined ? {} : { caseId: request.caseId }),
    ...(baseRevisions === undefined ? {} : { baseRevisions }),
    request: request.request,
    producer,
  })
  return scope === undefined ? undefined : { kind: 'supported', scope }
}
