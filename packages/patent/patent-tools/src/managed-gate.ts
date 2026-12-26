/**
 * Managed delivery-gate checks and evidence helpers shared by patent tools.
 * @module @deepseek-ai/dsh-patent-tools/managed-gate
 */

import type { Context } from '@deepseek-ai/cordis'
import {
  APPLICATION_CASE_CAPABILITIES,
  APPLICATION_DRAFT_DOMAIN_TYPES,
  FIGURE_RETURN_CAPABILITY,
  FIGURE_RETURN_RECORD_TYPE,
  FIGURE_WORKBENCH_PROJECTION_DOMAIN_TYPE,
  FigureHandoffError,
  filingTextsFromDraft,
  validateFigureWorkbenchReturn,
  type CaseResourceRevisionRef,
  type FigureWorkbenchReturn,
  type SpecDraft,
} from '@deepseek-ai/dsh-patent-core'
import {
  PatentCaseProtocolError,
  type Digest,
  type PatentCaseProjection,
} from '@deepseek-ai/dsh-patent-case/protocol'
import {
  checkGateValidations,
  MANAGED_LAW_VERIFY_VALIDATION,
  MANAGED_RULE_CHECK_VALIDATION,
  textGateInputRef,
  type CaseToolScope,
  type GateValidationRequirement,
} from '@deepseek-ai/dsh-patent-case-tools'
import type { DeliveryProfile, ManagedFilingInputCheckResult } from '@deepseek-ai/dsh-patent-filing'
import { filingJointValidationBlockers } from './application/filing-validation.ts'
import { MANAGED_FILING_RULE_CHECK_SCOPE } from './managed-rule-gate.ts'

/**
 * Build the required input-bound checks for one managed filing draft.
 * Both checks must have evaluated the exact filing-text projection the engine
 * will use, under the current restriction generation; the rule check must also
 * cover the filing-drafting rule scope.
 * @param draft - Validated managed filing draft.
 * @returns Required gate validations bound to the draft's full-text projection and rule scope.
 */
export function managedFilingInputRequirements(draft: SpecDraft): readonly GateValidationRequirement[] {
  const textRef = textGateInputRef('text', filingTextsFromDraft(draft).text)
  const scopeRef = textGateInputRef('scope', MANAGED_FILING_RULE_CHECK_SCOPE)
  return [
    { ...MANAGED_RULE_CHECK_VALIDATION, inputRefs: [textRef, scopeRef] },
    { ...MANAGED_LAW_VERIFY_VALIDATION, inputRefs: [textRef] },
  ]
}

/**
 * Assert that current input-bound rule and law checks exist for one managed filing draft.
 * @param scope - Current managed operation scope.
 * @param draft - Validated managed filing draft about to be composed.
 * @throws PatentCaseProtocolError with `DEPENDENCY_STALE` when evidence is missing or stale.
 */
export async function assertManagedFilingInputChecks(
  scope: Pick<CaseToolScope, 'restrictionGeneration' | 'readGateValidations'>,
  draft: SpecDraft,
): Promise<void> {
  const result = await checkGateValidations(scope, managedFilingInputRequirements(draft))
  if (result.ready) return
  const problems = result.results
    .filter(item => !item.satisfied)
    .map((item) => {
      const tool = item.requirement.capability === MANAGED_RULE_CHECK_VALIDATION.capability
        ? 'rule_check'
        : 'law_verify'
      if (item.failures.length === 0) {
        return `缺少 ${tool} 对当前草案文本的通过记录`
      }
      const details = item.failures.map(failure =>
        `${failure.validation.body.validationId}: ${failure.reasons.join('、')}`)
      return `${tool} 记录已失效（${details.join('；')}）`
    })
  throw new PatentCaseProtocolError(
    'DEPENDENCY_STALE',
    `受管成文缺少当前草案的有效检查记录：${problems.join('；')}。`
      + `请对当前草案全文以 scope=${MANAGED_FILING_RULE_CHECK_SCOPE}`
      + '（或 patent-full、领域 scope 等覆盖成文规则域的 scope）重新运行 rule_check，并重新运行 law_verify 后再成文。',
  )
}

const RETURN_READ_OPTIONS = {
  capabilities: [...APPLICATION_CASE_CAPABILITIES, FIGURE_RETURN_CAPABILITY],
}

type ReturnGateScope = Pick<
  CaseToolScope,
  'matterId' | 'projectId' | 'workspaceRoot' | 'restrictionGeneration' | 'baseRevisions'
>

type ResolvedProjectId = FigureWorkbenchReturn['projectId']

interface LatestReturnRecord {
  readonly id: Digest
  readonly record: FigureWorkbenchReturn
}

interface LatestReturnContext {
  readonly latest: LatestReturnRecord
  readonly projectId: ResolvedProjectId
}

function returnTimestamp(record: FigureWorkbenchReturn, id: Digest): number {
  const parsed = Date.parse(record.returnedAt)
  if (!Number.isFinite(parsed)) {
    throw new PatentCaseProtocolError(
      'RECORD_INVALID',
      `图面返回记录 ${String(id)} 的 returnedAt 不是可解析的时间戳`,
    )
  }
  return parsed
}

function latestReturnContext(
  projection: PatentCaseProjection,
  scope: ReturnGateScope,
): LatestReturnContext | undefined {
  const entries: LatestReturnRecord[] = []
  for (const state of projection.records) {
    if (state.status !== 'valid' || state.record.kind !== FIGURE_RETURN_RECORD_TYPE) continue
    let record: FigureWorkbenchReturn
    try {
      record = validateFigureWorkbenchReturn(state.record.body)
    } catch (error: unknown) {
      throw new PatentCaseProtocolError(
        'RECORD_INVALID',
        `图面返回记录 ${state.id} 无效：${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      )
    }
    if (String(record.matterId) !== String(scope.matterId)) continue
    if (scope.projectId !== null && String(record.projectId) !== String(scope.projectId)) continue
    entries.push({ id: state.id as Digest, record })
  }
  if (entries.length === 0) return undefined
  const projectIds = new Set(entries.map(entry => String(entry.record.projectId)))
  if (scope.projectId === null && projectIds.size > 1) {
    throw new PatentCaseProtocolError(
      'DEPENDENCY_STALE',
      `案件存在多个项目的图面返回记录（${[...projectIds].sort().join('、')}），受管成文无法确定应校验的项目`,
    )
  }
  entries.sort((left, right) =>
    returnTimestamp(left.record, left.id) - returnTimestamp(right.record, right.id)
    || String(left.id).localeCompare(String(right.id)))
  const latest = entries[entries.length - 1] as LatestReturnRecord
  return {
    latest,
    projectId: scope.projectId ?? latest.record.projectId,
  }
}

function baseRevisionProblem(
  projection: PatentCaseProjection,
  scope: ReturnGateScope,
): string | undefined {
  if (scope.baseRevisions.length !== 1) {
    return `受管成文基准必须且只能包含一个草案资源版本（实际 ${String(scope.baseRevisions.length)} 个），无法验证图面返回联合校验`
  }
  const base = scope.baseRevisions[0] as (typeof scope.baseRevisions)[number]
  if (base.revisionId === null) {
    return '受管成文基准尚未提交，无法验证图面返回联合校验'
  }
  const resource = projection.resources.find(item => String(item.resourceId) === String(base.resourceId))
  if (resource === undefined) {
    return `受管成文基准资源 ${String(base.resourceId)} 不在当前案件投影中，无法验证图面返回联合校验`
  }
  if (resource.heads.length !== 1) {
    return `受管成文基准资源存在 ${String(resource.heads.length)} 个当前版本，无法验证图面返回联合校验`
  }
  const head = resource.heads[0] as (typeof resource.heads)[number]
  if (String(head.revisionId) !== String(base.revisionId)) {
    return '受管成文锁定的草案版本不是当前头部版本，不能沿用图面返回联合校验'
  }
  return undefined
}

function draftRefOf(
  projection: PatentCaseProjection,
  projectId: ResolvedProjectId,
  role: keyof typeof APPLICATION_DRAFT_DOMAIN_TYPES,
): CaseResourceRevisionRef {
  const domainType = APPLICATION_DRAFT_DOMAIN_TYPES[role]
  const resources = projection.resources.filter(resource =>
    resource.scope === 'project'
    && String(resource.projectId) === String(projectId)
    && resource.domainType === domainType)
  if (resources.length !== 1) {
    throw new PatentCaseProtocolError(
      'DEPENDENCY_STALE',
      `无法确定当前申请稿 ${role} 的唯一资源（找到 ${String(resources.length)} 个），不能验证图面返回要求的文稿复核`,
    )
  }
  const resource = resources[0] as (typeof resources)[number]
  if (resource.heads.length !== 1) {
    throw new PatentCaseProtocolError(
      'DEPENDENCY_STALE',
      `申请稿 ${role} 资源存在 ${String(resource.heads.length)} 个当前版本，不能验证图面返回要求的文稿复核`,
    )
  }
  const head = resource.heads[0] as (typeof resource.heads)[number]
  if (head.status !== 'available') {
    throw new PatentCaseProtocolError(
      'DEPENDENCY_STALE',
      `申请稿 ${role} 当前版本内容状态为 ${head.status}，不能验证图面返回要求的文稿复核`,
    )
  }
  return {
    resourceId: resource.resourceId,
    revisionId: head.revisionId,
    snapshotDigest: head.snapshotDigest,
  }
}

function workbenchProjectionRefOf(
  projection: PatentCaseProjection,
  projectId: ResolvedProjectId,
): CaseResourceRevisionRef | null {
  const resources = projection.resources.filter(resource =>
    resource.scope === 'project'
    && String(resource.projectId) === String(projectId)
    && resource.domainType === FIGURE_WORKBENCH_PROJECTION_DOMAIN_TYPE)
  if (resources.length === 0) return null
  if (resources.length > 1) {
    throw new PatentCaseProtocolError(
      'DEPENDENCY_STALE',
      `项目存在 ${String(resources.length)} 个图面工作台投影资源，无法验证图面返回联合校验`,
    )
  }
  const resource = resources[0] as (typeof resources)[number]
  if (resource.heads.length !== 1) {
    throw new PatentCaseProtocolError(
      'DEPENDENCY_STALE',
      `图面工作台投影存在 ${String(resource.heads.length)} 个当前版本，无法验证图面返回联合校验`,
    )
  }
  const head = resource.heads[0] as (typeof resource.heads)[number]
  return {
    resourceId: resource.resourceId,
    revisionId: head.revisionId,
    snapshotDigest: head.snapshotDigest,
  }
}

/**
 * Evaluate the authoritative figure-return joint validation for one managed filing call.
 * Formal composition rejects any blocker; review composition still runs and carries warning text.
 * @param ctx - Current patent-tools plugin context carrying the live case service.
 * @param scope - Guarded managed operation scope for the filing call.
 * @param profile - Requested delivery profile.
 * @returns Extra review warnings and validation input refs binding the latest return/projection.
 * @throws FigureHandoffError when formal composition has return/draft blockers.
 * @throws PatentCaseProtocolError when the case projection cannot prove current application drafts.
 */
export async function checkManagedFilingReturnGate(
  ctx: Context,
  scope: ReturnGateScope,
  profile: DeliveryProfile,
): Promise<ManagedFilingInputCheckResult> {
  const service = ctx.get('patentCase')
  if (service === undefined) {
    throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', '未挂载 patentCase 服务，无法验证图面返回联合校验')
  }
  const projection = await service.readCaseProjection(scope.workspaceRoot, scope.matterId, RETURN_READ_OPTIONS)
  if (projection.restrictionGeneration !== scope.restrictionGeneration) {
    throw new PatentCaseProtocolError('RESTRICTION_CHANGED', '案件限制已变化，当前受管成文不能继续')
  }
  const context = latestReturnContext(projection, scope)
  if (context === undefined) return { warnings: [], inputRefs: [] }
  const { latest, projectId } = context
  const baseProblem = baseRevisionProblem(projection, scope)
  const projectionRef = workbenchProjectionRefOf(projection, projectId)
  const drafts = {
    claimsDraft: draftRefOf(projection, projectId, 'claims'),
    specificationDraft: draftRefOf(projection, projectId, 'specification'),
    abstractDraft: draftRefOf(projection, projectId, 'abstract'),
  }
  const blockers = baseProblem === undefined
    ? filingJointValidationBlockers({
      schemaVersion: 1,
      matterId: scope.matterId,
      projectId,
      deliveryProfile: profile,
      drafts,
      projection: projectionRef,
      figures: [],
      latestReturn: { recordId: latest.id, returnRecord: latest.record },
      ruleVersion: 'managed-filing-return-gate',
      implementationVersion: '1.0.0',
      restrictionGeneration: scope.restrictionGeneration,
      outputDigests: [],
    })
    : []
  const inputRefs = [
    `patent.figure.return:${String(latest.record.returnId)}:${String(latest.id)}`,
    ...(projectionRef === null
      ? []
      : [`patent.figure.projection:${String(projectionRef.resourceId)}:${String(projectionRef.revisionId)}:${String(projectionRef.snapshotDigest)}`]),
  ]
  const warningDetails: string[] = []
  if (baseProblem !== undefined) warningDetails.push(baseProblem)
  if (blockers.length > 0) {
    warningDetails.push(blockers.map(blocker => `${blocker.code}(${blocker.reason})：${blocker.message}`).join('；'))
  }
  if (warningDetails.length === 0) return { warnings: [], inputRefs }
  const detail = warningDetails.join('；')
  if (profile === 'formal') {
    const blocker = blockers[0]
    if (blocker !== undefined) {
      throw new FigureHandoffError(blocker.code, `图面返回联合校验阻断正式成文：${detail}`)
    }
    throw new FigureHandoffError('REVISION_STALE', `图面返回联合校验阻断正式成文：${detail}`)
  }
  return {
    warnings: [`图面返回联合校验警告（待确认稿仍生成）：${detail}`],
    inputRefs,
  }
}
