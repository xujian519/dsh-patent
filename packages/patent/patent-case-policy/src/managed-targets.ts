/**
 * Resolve the exact resource base revisions for one adapted managed tool call.
 * @module @deepseek-ai/dsh-patent-case-policy/managed-targets
 */

import type PatentCase from '@deepseek-ai/dsh-patent-case'
import type { MatterId, OperationStartRequest, PatentCaseProjection } from '@deepseek-ai/dsh-patent-case'
import { PatentCaseProtocolError } from '@deepseek-ai/dsh-patent-case/protocol'
import type {
  ManagedToolBaseRevision,
  ManagedToolOperationRequest,
  OperationAdmissionRequest,
} from './types.ts'

/**
 * Resolve explicit resource revisions or one unique current domain head among resources with an effective head.
 * A null explicit revision declares an initial revision for an existing or new resource.
 * @param options - Case service, bound matter, projection, and requested target mode.
 * @returns Exact base revisions for the operation and restriction evaluation.
 */
export async function resolveManagedBaseRevisions(options: {
  readonly patentCase: Pick<PatentCase, 'listCaseRevisions'>
  readonly workspaceRoot: string
  readonly matterId: MatterId
  readonly projection: PatentCaseProjection
  readonly targetDomainType?: string
  readonly baseRevisions?: readonly ManagedToolBaseRevision[]
}): Promise<ManagedToolBaseRevision[]> {
  const { patentCase, workspaceRoot, matterId, projection } = options
  if (options.baseRevisions !== undefined) {
    if (options.baseRevisions.length === 0) {
      throw new PatentCaseProtocolError('RECORD_INVALID', '受管工具请求必须指定至少一个资源基准版本')
    }
    const seen = new Set<string>()
    const resolved: ManagedToolBaseRevision[] = []
    for (const ref of options.baseRevisions) {
      if (seen.has(ref.resourceId)) {
        throw new PatentCaseProtocolError('RECORD_INVALID', `受管工具请求对资源 ${ref.resourceId} 指定了多个基准版本`)
      }
      seen.add(ref.resourceId)
      const resource = projection.resources.find(item => item.resourceId === ref.resourceId)
      if (resource !== undefined && options.targetDomainType !== undefined && resource.domainType !== options.targetDomainType) {
        throw new PatentCaseProtocolError('RECORD_INVALID', `资源 ${ref.resourceId} 的类型 ${resource.domainType} 与工具要求的 ${options.targetDomainType} 不一致`)
      }
      if (ref.revisionId === null) {
        resolved.push({ resourceId: ref.resourceId, revisionId: null })
        continue
      }
      if (resource === undefined) {
        throw new PatentCaseProtocolError('REFERENCE_MISSING', `受管案件不存在资源 ${ref.resourceId}`)
      }
      const revisions = await patentCase.listCaseRevisions(workspaceRoot, matterId, ref.resourceId)
      const revision = revisions.find(item => item.revisionId === ref.revisionId)
      if (revision === undefined) {
        throw new PatentCaseProtocolError('REFERENCE_MISSING', `资源 ${ref.resourceId} 不存在版本 ${ref.revisionId}`)
      }
      if (!revision.committed) {
        throw new PatentCaseProtocolError('REFERENCE_MISSING', `资源 ${ref.resourceId} 的版本 ${ref.revisionId} 尚未包含在已提交版本中`)
      }
      if (revision.contentStatus === 'waiting') {
        throw new PatentCaseProtocolError('CONTENT_WAITING', `资源版本 ${ref.revisionId} 的内容尚未到齐`)
      }
      if (revision.contentStatus === 'corrupt') {
        throw new PatentCaseProtocolError('CONTENT_CORRUPT', `资源版本 ${ref.revisionId} 的内容已损坏`)
      }
      if (revision.contentStatus === 'cleared') {
        throw new PatentCaseProtocolError('CONTENT_CLEARED', `资源版本 ${ref.revisionId} 的内容已清除`)
      }
      resolved.push({ resourceId: ref.resourceId, revisionId: ref.revisionId })
    }
    return resolved
  }
  if (options.targetDomainType === undefined) {
    throw new PatentCaseProtocolError('RECORD_INVALID', '受管工具请求必须指定目标资源域类型或显式资源基准版本')
  }
  const matching = projection.resources.filter(resource =>
    resource.domainType === options.targetDomainType && resource.heads.length > 0)
  const targets = matching.filter(resource => resource.scope === 'shared')
  if (targets.length === 0) {
    throw new PatentCaseProtocolError(
      'REFERENCE_MISSING',
      matching.length > 0
        ? '受管案件只有项目级图面投影，请使用显式项目的工作台操作'
        : '受管案件中没有工具所需的当前生效资源，请先完成受管提交',
    )
  }
  if (targets.length !== 1) {
    throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', '受管案件存在多个同类型当前资源，需先解决分支或归属')
  }
  const target = targets[0] as (typeof targets)[number]
  const [head] = target.heads
  if (head === undefined || target.heads.length !== 1) {
    throw new PatentCaseProtocolError('REVISION_STALE', '受管案件的当前资源存在多个生效版本，需先确认基准版本')
  }
  return [{ resourceId: target.resourceId, revisionId: head.revisionId }]
}


/**
 * Build the replay digest and restriction admission for one resolved managed tool operation.
 * @param patentCase - Case service providing canonical digests.
 * @param request - Adapted tool action, replay request, and optional operation key.
 * @param baseRevisions - Exact base revisions resolved for the operation.
 * @param restrictionGeneration - Projection generation the operation is bound to.
 * @returns The operation request digest and restriction admission dimensions.
 */
export function buildManagedToolAdmission(
  patentCase: Pick<PatentCase, 'digestRecord'>,
  request: Pick<ManagedToolOperationRequest, 'action' | 'request' | 'operationKey'>,
  baseRevisions: OperationStartRequest['baseRevisions'],
  restrictionGeneration: number,
): { readonly requestDigest: OperationStartRequest['requestDigest']; readonly admission: OperationAdmissionRequest } {
  const requestDigest = patentCase.digestRecord({
    schemaVersion: 1,
    kind: 'patent-case.managed-tool',
    action: request.action,
    request: request.request,
    baseRevisions,
    restrictionGeneration,
    ...(request.operationKey === undefined ? {} : { operationKey: request.operationKey }),
  })
  const resourceIds = baseRevisions.map(ref => ref.resourceId)
  const admission: OperationAdmissionRequest = {
    action: request.action,
    ...(resourceIds.length === 0 ? {} : { resourceIds }),
  }
  return { requestDigest, admission }
}
