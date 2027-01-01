/** Host wiring between managed patent tools, Session policy, and call-scoped artifacts. */

import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type PatentCase from '@deepseek-ai/dsh-patent-case'
import type { Digest, ProjectId, ResourceId, RevisionId } from '@deepseek-ai/dsh-patent-case'
import {
  APPLICATION_CASE_CAPABILITIES,
  APPLICATION_PROJECT_RECORD_TYPE,
  resolveApprovalSignerSettings,
  type ApprovalReceiptVerifier,
} from '@deepseek-ai/dsh-patent-core'
import { MANAGED_FILING_DRAFT_DOMAIN_TYPE } from '@deepseek-ai/dsh-patent-filing'
import { PatentCaseProtocolError } from '@deepseek-ai/dsh-patent-case/protocol'
import type {
  ManagedToolBaseRevision,
  ManagedToolExecution,
  ManagedToolNewResource,
  ResolvedManagedToolOperation,
} from '@deepseek-ai/dsh-patent-case-policy'
import {
  createCaseToolScope,
  type CaseToolProducer,
  type CaseToolScope,
} from '@deepseek-ai/dsh-patent-case-tools'
import {
  createScopedApprovalReceiptVerifier,
  type ScopedArtifactStore,
} from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { PatentToolError } from './error.ts'

/** Domain type of the current workbench projection used as the candidate base. */
export const MANAGED_FIGURE_PROJECTION_DOMAIN_TYPE = 'patent.figure.workbench'

/** Trusted host inputs for resolving one adapted tool call. */
export interface ResolveManagedToolScopeInput {
  /** Governed action and operation action. */
  readonly action: string
  /** Case identity supplied to the tool, used only for binding or matching after runtime checks. */
  readonly caseId?: string | undefined
  /** Domain type of the current projection resource that anchors one candidate base. */
  readonly targetDomainType?: string
  /** Explicit project scope validated against the matter's project resources or metadata. */
  readonly projectId?: string
  /** Explicit resource revisions supplied by the adapted tool call. */
  readonly baseRevisions?: readonly ManagedToolBaseRevision[]
  /** True for a case-level operation without resource bases. */
  readonly caseLevel?: boolean
  /** New resource types initialized by this operation. */
  readonly newResources?: readonly ManagedToolNewResource[]
  /** Distinguishes multiple bound operations performed by one tool call. */
  readonly operationKey?: string
  /** Exact parsed tool arguments bound to operation replay. */
  readonly request: unknown
  /** Host producer identity recorded on managed artifacts. */
  readonly producer: CaseToolProducer
}

/** Guarded scope plus the trusted policy admission used to recheck later host writes. */
export interface ResolvedManagedToolAccess {
  /** Live case service bound through this access. */
  readonly patentCase: PatentCase
  /** Guarded per-call case scope. */
  readonly scope: CaseToolScope
  /** Resolved policy operation including derived new resource identities. */
  readonly prepared: ResolvedManagedToolOperation
  /** Recheck Session binding, cancellation, service availability, and restriction admission. */
  ensureCurrent(): Promise<void>
}

/** Deployment authority used to verify receipts stored through a managed scope. */
export interface ManagedApprovalVerifierConfig {
  /** Configured receipt issuer. */
  readonly issuer?: string | undefined
  /** Configured deployment signing key. */
  readonly signingKey?: string | undefined
}

/**
 * Resolve a guarded managed access from the current Session and case service.
 * Each artifact, object, and candidate operation rechecks the Session binding,
 * service identity, cancellation, operation generation, and case restrictions.
 * @param ctx - Current tool plugin context carrying live policy and case services.
 * @param exec - Tool execution supplying the trusted Agent, call identity, and signal.
 * @param input - Action, parsed request, target resources, and host producer.
 * @returns Guarded access including the policy operation, or `undefined` when the call remains legacy.
 */
export async function resolveManagedToolAccess(
  ctx: Context,
  exec: ManagedToolExecution,
  input: ResolveManagedToolScopeInput,
): Promise<ResolvedManagedToolAccess | undefined> {
  const agent = exec.agent
  if (agent === undefined) return undefined
  const policy = ctx.get('patentCasePolicy')
  if (policy === undefined) return undefined
  const prepared = await policy.resolveManagedToolOperation(exec, {
    action: input.action,
    request: input.request,
    ...(input.caseId === undefined ? {} : { caseId: input.caseId }),
    ...(input.caseLevel === undefined ? {} : { caseLevel: input.caseLevel }),
    ...(input.targetDomainType === undefined ? {} : { targetDomainType: input.targetDomainType }),
    ...(input.baseRevisions === undefined ? {} : { baseRevisions: input.baseRevisions }),
    ...(input.newResources === undefined ? {} : { newResources: input.newResources }),
    ...(input.operationKey === undefined ? {} : { operationKey: input.operationKey }),
  })
  if (prepared === undefined) return undefined
  const patentCase = ctx.get('patentCase')
  if (patentCase === undefined) {
    throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', '未挂载 patentCase 服务，无法执行受管工具调用')
  }
  let resolvedProjectId: ProjectId | null = null
  if (input.projectId !== undefined) {
    if (!/^project_[0-9a-f]{32}$/u.test(input.projectId)) {
      throw new PatentCaseProtocolError('RECORD_INVALID', '受管调用的项目 ID 格式不合法')
    }
    const requested = brandString<ProjectId>(input.projectId)
    const projection = await patentCase.readCaseProjection(prepared.workspaceRoot, prepared.operation.matterId, {
      capabilities: [...APPLICATION_CASE_CAPABILITIES],
    })
    const known = projection.resources.some(resource =>
      resource.scope === 'project' && String(resource.projectId) === String(requested))
      || projection.records.some(state =>
        state.status === 'valid'
        && state.record.kind === APPLICATION_PROJECT_RECORD_TYPE
        && typeof state.record.body.projectId === 'string'
        && state.record.body.projectId === String(requested))
    if (!known) {
      throw new PatentCaseProtocolError('REFERENCE_MISSING', `受管案件不存在项目 ${String(requested)}`)
    }
    resolvedProjectId = requested
  }
  const scope = await createCaseToolScope(patentCase, {
    operation: prepared.operation,
    workspaceRoot: prepared.workspaceRoot,
    producer: input.producer,
    capabilities: APPLICATION_CASE_CAPABILITIES,
  })
  const ensureCurrent = async (): Promise<void> => {
    exec.signal.throwIfAborted()
    const currentPolicy = ctx.get('patentCasePolicy')
    if (currentPolicy === undefined) {
      throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', '受管案件策略服务已卸载，请重新发起工具调用')
    }
    const state = await currentPolicy.readSessionBinding(agent.session)
    if (state.kind !== 'bound') {
      throw new PatentCaseProtocolError('POLICY_DENIED', '会话的受管案件绑定已失效，请重新绑定后再继续')
    }
    await currentPolicy.assertOperationAllowed({
      context: scope.context,
      workspaceRoot: prepared.workspaceRoot,
      request: prepared.admission,
    })
  }
  await ensureCurrent()
  const effectiveProjectId = resolvedProjectId ?? scope.projectId
  const artifacts: ScopedArtifactStore = {
    async putArtifact(write) {
      await ensureCurrent()
      return scope.artifacts.putArtifact(write)
    },
    async putContentAddressed(name, text) {
      await ensureCurrent()
      return scope.artifacts.putContentAddressed(name, text)
    },
    async getArtifact(ref) {
      await ensureCurrent()
      return scope.artifacts.getArtifact(ref)
    },
    async listArtifacts() {
      await ensureCurrent()
      return scope.artifacts.listArtifacts()
    },
  }
  const guarded: CaseToolScope = {
    context: scope.context,
    matterId: scope.matterId,
    projectId: effectiveProjectId,
    workspaceRoot: scope.workspaceRoot,
    baseRevisions: scope.baseRevisions,
    restrictionGeneration: scope.restrictionGeneration,
    action: scope.action,
    artifacts,
    get artifactRefs() { return scope.artifactRefs },
    async readObject(digest: Digest) {
      await ensureCurrent()
      return scope.readObject(digest)
    },
    async readRevision(resourceId, revisionId) {
      await ensureCurrent()
      return scope.readRevision(resourceId, revisionId)
    },
    async readValidations() {
      await ensureCurrent()
      return scope.readValidations()
    },
    async readGateValidations() {
      await ensureCurrent()
      return scope.readGateValidations()
    },
    async putObject(content) {
      await ensureCurrent()
      return scope.putObject(content)
    },
    async putValidation(write) {
      await ensureCurrent()
      return scope.putValidation(write)
    },
    async putOperationEvidence(name, text) {
      await ensureCurrent()
      return scope.putOperationEvidence(name, text)
    },
    async registerCandidate(options) {
      await ensureCurrent()
      return scope.registerCandidate(options)
    },
  }
  return { patentCase, scope: guarded, prepared, ensureCurrent }
}

/**
 * Resolve a call-scoped managed handle from the current Session and case service.
 * Each artifact, object, and candidate operation rechecks the Session binding,
 * service identity, cancellation, operation generation, and case restrictions.
 * @param ctx - Current tool plugin context carrying live policy and case services.
 * @param exec - Tool execution supplying the trusted Agent, call identity, and signal.
 * @param input - Action, parsed request, target domain type, and host producer.
 * @returns A guarded per-call scope, or `undefined` when the call remains legacy.
 */
export async function resolveManagedToolScope(
  ctx: Context,
  exec: ManagedToolExecution,
  input: ResolveManagedToolScopeInput,
): Promise<CaseToolScope | undefined> {
  return (await resolveManagedToolAccess(ctx, exec, input))?.scope
}

/**
 * Resolve one filing-review tool call into its scoped operation, including the optional draft base revision.
 * @param ctx - Current patent-tools plugin context carrying live policy and case services.
 * @param exec - Tool execution carrying the trusted Agent, call identity, and signal.
 * @param request - Case id, optional draft resource/revision ids, and exact parsed tool arguments.
 * @param producer - Host producer identity recorded on candidates and artifacts.
 * @returns Guarded filing-review scope, or `undefined` when the case service is unavailable.
 */
export async function resolveManagedFilingReviewScope(
  ctx: Context,
  exec: ManagedToolExecution,
  request: {
    readonly caseId?: string | undefined
    readonly projectId?: string | undefined
    readonly draftResourceId?: string | undefined
    readonly draftRevisionId?: string | undefined
    readonly request: unknown
  },
  producer: CaseToolProducer,
): Promise<CaseToolScope | undefined> {
  const baseRevisions: readonly ManagedToolBaseRevision[] | undefined =
    request.draftResourceId !== undefined && request.draftRevisionId !== undefined
      ? [{
        resourceId: brandString<ResourceId>(request.draftResourceId),
        revisionId: brandString<RevisionId>(request.draftRevisionId),
      }]
      : undefined
  return resolveManagedToolScope(ctx, exec, {
    action: 'filing.review',
    targetDomainType: MANAGED_FILING_DRAFT_DOMAIN_TYPE,
    ...(request.caseId === undefined ? {} : { caseId: request.caseId }),
    ...(request.projectId === undefined ? {} : { projectId: request.projectId }),
    ...(baseRevisions === undefined ? {} : { baseRevisions }),
    request: request.request,
    producer,
  })
}

/**
 * Build a receipt verifier bound to one managed scope. Only a configured issuer
 * together with its signing key is trusted; an unsigned deployment trusts none.
 * @param scope - Guarded call scope whose artifact reads remeasure authorization.
 * @param config - Deployment issuer and optional signing key.
 * @returns A verifier that reads receipts exclusively through the managed port.
 */
export function createManagedApprovalVerifier(
  scope: Pick<CaseToolScope, 'artifacts'>,
  config: ManagedApprovalVerifierConfig,
): ApprovalReceiptVerifier {
  const resolved = resolveApprovalSignerSettings({ issuer: config.issuer, signingKey: config.signingKey })
  if (resolved.kind === 'invalid') {
    throw new PatentToolError(
      'setup_required',
      `受管审批校验配置无效（审批签发方 / 签名密钥）：${resolved.reason}`,
    )
  }
  const signer = resolved.kind === 'configured' ? resolved.signer : undefined
  return createScopedApprovalReceiptVerifier(scope.artifacts, {
    trustedIssuers: signer === undefined ? [] : [signer.issuer],
    ...(signer === undefined ? {} : { signatureKey: signer.signingKey }),
  })
}
