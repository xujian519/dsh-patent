/**
 * Managed filing draft writer: stores canonical draft bytes as committed patent.filing.draft revisions.
 * @module @deepseek-ai/dsh-patent-tools/managed-filing-draft
 */

import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type PatentCase from '@deepseek-ai/dsh-patent-case'
import type {
  CaseRecord,
  Digest,
  OperationContext,
  PatentCaseProjection,
  RecordProducer,
  ResourceId,
  RevisionId,
} from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import { PatentCaseProtocolError } from '@deepseek-ai/dsh-patent-case/protocol'
import type {
  CandidateRegistration,
  CaseToolProducer,
} from '@deepseek-ai/dsh-patent-case-tools'
import {
  MANAGED_FILING_DRAFT_DOMAIN_TYPE,
  MANAGED_FILING_DRAFT_MEDIA_TYPE,
  serializeManagedFilingDraft,
} from '@deepseek-ai/dsh-patent-filing'
import type {
  ManagedFilingDraftSaveRequest,
  ManagedFilingDraftSaveResult,
} from '@deepseek-ai/dsh-patent-filing'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { resolveManagedToolAccess, type ResolvedManagedToolAccess } from './managed-scope.ts'

const encoder = new TextEncoder()

interface StagedDraft {
  readonly patentCase: PatentCase
  readonly workspaceRoot: string
  readonly matterId: OperationContext['matterId']
  readonly resourceId: ResourceId
  readonly baseRevisionId: RevisionId | null
  readonly creating: boolean
  readonly bytes: Uint8Array
  readonly contentDigest: Digest
  readonly registered: CandidateRegistration
}

function recordProducer(producer: CaseToolProducer, context: OperationContext): RecordProducer {
  return {
    kind: 'service',
    id: producer.id,
    version: producer.version,
    actorName: producer.actorName,
    actorId: context.principal.actorId,
    deviceId: context.principal.deviceId,
  }
}

function derivedRevisionId(
  patentCase: PatentCase,
  operationId: OperationContext['operationId'],
): RevisionId {
  const digest = patentCase.digestContent(encoder.encode(patentCase.canonicalize({
    kind: 'patent.filing.draft.revision',
    operationId,
  })))
  return brandString<RevisionId>(`revision_${digest.slice('sha256:'.length, 'sha256:'.length + 32)}`)
}

function commitHeadsExcluding(projection: PatentCaseProjection, operationId: OperationContext['operationId']): Digest[] {
  const ready = new Set(projection.commits.filter(commit => commit.status === 'ready').map(commit => commit.recordId))
  const heads = new Map<Digest, readonly Digest[]>()
  for (const state of projection.records) {
    if (state.status !== 'valid' || state.record.kind !== 'case.commit') continue
    /* v8 ignore next -- this function runs only when the operation has no existing commit record. */
    if (state.record.body.operationId === operationId) continue
    /* v8 ignore next -- published local commits are ready; a synchronized waiting commit cannot become a parent head. */
    if (!ready.has(state.id as Digest)) continue
    heads.set(state.id as Digest, state.record.body.parentCommitIds)
  }
  const parents = new Set([...heads.values()].flat())
  return [...heads.keys()].filter(id => !parents.has(id)).sort()
}

async function assertStageBaseCurrent(
  patentCase: PatentCase,
  workspaceRoot: string,
  matterId: OperationContext['matterId'],
  stageOperationId: OperationContext['operationId'],
  resourceId: ResourceId,
  baseRevisionId: RevisionId | null,
): Promise<void> {
  const projection = await patentCase.readCaseProjection(workspaceRoot, matterId)
  if (projection.candidates.some(candidate => candidate.operationId === stageOperationId)) return
  const resource = projection.resources.find(item => item.resourceId === resourceId)
  /* v8 ignore next 3 -- the policy resolved this committed base resource before the operation began. */
  if (resource === undefined) {
    throw new PatentCaseProtocolError('REFERENCE_MISSING', `受管案件不存在草案资源 ${resourceId}`)
  }
  const [head] = resource.heads
  if (baseRevisionId === null || resource.heads.length !== 1 || head?.revisionId !== baseRevisionId) {
    throw new PatentCaseProtocolError(
      'REVISION_STALE',
      `草案资源 ${resourceId} 的当前版本已变化，请基于最新版本重新保存`,
    )
  }
}

function findExistingCommit(
  projection: PatentCaseProjection,
  operationId: OperationContext['operationId'],
): { readonly recordId: Digest; readonly record: Extract<CaseRecord, { readonly kind: 'case.commit' }> } | undefined {
  let found: { readonly recordId: Digest; readonly record: Extract<CaseRecord, { readonly kind: 'case.commit' }> } | undefined
  for (const state of projection.records) {
    if (state.status !== 'valid' || state.record.kind !== 'case.commit') continue
    if (state.record.body.operationId !== operationId) continue
    /* v8 ignore next 3 -- the case projection reports duplicate commit operation ids as an invalid commit. */
    if (found !== undefined) {
      throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', '同一操作编号已存在多个提交')
    }
    found = { recordId: state.id as Digest, record: state.record }
  }
  return found
}

async function ensureNewDraftResource(
  host: ReturnType<typeof createCaseHostWriter>,
  stage: ResolvedManagedToolAccess,
  projection: PatentCaseProjection,
  resourceId: ResourceId,
  producer: CaseToolProducer,
): Promise<void> {
  if (projection.resources.some(resource => resource.resourceId === resourceId)) return
  const context = stage.scope.context
  await stage.ensureCurrent()
  await host.putCaseRecord(context, stage.scope.workspaceRoot, {
    schemaVersion: 1,
    kind: 'case.resource',
    createdAt: new Date().toISOString(),
    producer: recordProducer(producer, context),
    body: {
      resourceId,
      scope: 'shared',
      domainType: MANAGED_FILING_DRAFT_DOMAIN_TYPE,
      operationId: context.operationId,
    },
  })
}

async function stageDraftRevision(
  ctx: Context,
  exec: ToolRunContext,
  producer: CaseToolProducer,
  request: ManagedFilingDraftSaveRequest,
  serialized: ReturnType<typeof serializeManagedFilingDraft>,
  creating: boolean,
  resourceIdFromRequest: ResourceId | undefined,
  baseRevisionId: RevisionId | null,
): Promise<StagedDraft | undefined> {
  const baseRevisions = resourceIdFromRequest === undefined || baseRevisionId === null
    ? undefined
    : [{ resourceId: resourceIdFromRequest, revisionId: baseRevisionId }]
  const stage = await resolveManagedToolAccess(ctx, exec, {
    action: 'filing.draft.save',
    operationKey: 'stage',
    ...(request.caseId === undefined ? {} : { caseId: request.caseId }),
    ...(baseRevisions === undefined
      ? { newResources: [{ domainType: MANAGED_FILING_DRAFT_DOMAIN_TYPE }] }
      : { targetDomainType: MANAGED_FILING_DRAFT_DOMAIN_TYPE, baseRevisions }),
    request: request.request,
    producer,
  })
  if (stage === undefined) return undefined
  const patentCase = stage.patentCase
  const workspaceRoot = stage.scope.workspaceRoot
  const matterId = stage.scope.matterId
  const resourceId = resourceIdFromRequest
    ?? stage.prepared.newResources.find(item => item.domainType === MANAGED_FILING_DRAFT_DOMAIN_TYPE)?.resourceId
  /* v8 ignore next 3 -- the policy derives one resource id for every declared new resource type. */
  if (resourceId === undefined) {
    throw new PatentCaseProtocolError('RECORD_INVALID', '受管策略未返回新草案资源身份')
  }
  const bytes = serialized.bytes
  const contentDigest = patentCase.digestContent(bytes)
  const projection = await patentCase.readCaseProjection(workspaceRoot, matterId)
  if (creating) {
    await ensureNewDraftResource(createCaseHostWriter(patentCase), stage, projection, resourceId, producer)
  } else {
    await assertStageBaseCurrent(
      patentCase,
      workspaceRoot,
      matterId,
      stage.scope.context.operationId,
      resourceId,
      baseRevisionId,
    )
  }
  const object = await stage.scope.putObject(bytes)
  const registered = await stage.scope.registerCandidate({
    artifactDigests: [object.digest],
    inputRefs: [
      creating ? 'filing-draft:new' : `filing-draft:${resourceId}@${String(baseRevisionId)}`,
      `filing-draft-digest:${contentDigest}`,
    ],
  })
  return {
    patentCase,
    workspaceRoot,
    matterId,
    resourceId,
    baseRevisionId,
    creating,
    bytes,
    contentDigest,
    registered,
  }
}

function replayExistingCommit(
  existingCommit: ReturnType<typeof findExistingCommit>,
  staged: StagedDraft,
  revisionId: RevisionId,
  restrictionGeneration: number,
): ManagedFilingDraftSaveResult | undefined {
  if (existingCommit === undefined) return undefined
  const pair = existingCommit.record.body.revisions.find(item =>
    item.resourceId === staged.resourceId && item.revisionId === revisionId)
  /* v8 ignore next 3 -- the commit was found by this call's operation id and derived revision id. */
  if (pair === undefined || existingCommit.record.body.restrictionGeneration !== restrictionGeneration) {
    throw new PatentCaseProtocolError('RECORD_INVALID', '已提交的受管草案与当前调用不一致')
  }
  return {
    status: 'replayed',
    candidateId: staged.registered.candidateId,
    candidateRecordId: staged.registered.candidateRecordId,
    commitId: existingCommit.recordId,
    resourceId: staged.resourceId,
    revisionId,
    draftDigest: staged.contentDigest,
    byteLength: staged.bytes.byteLength,
  }
}

function assertCandidateMatchesStaged(
  projection: PatentCaseProjection,
  staged: StagedDraft,
  restrictionGeneration: number,
): string {
  const candidateState = projection.records.find(state => state.id === staged.registered.candidateRecordId)
  /* v8 ignore next 3 -- registerCaseCandidate returned this immutable record within the preceding operation. */
  if (candidateState?.status !== 'valid' || candidateState.record.kind !== 'case.candidate') {
    throw new PatentCaseProtocolError('RECORD_INVALID', '受管草案候选记录无法从案件包核验')
  }
  const candidateBody = candidateState.record.body
  if (candidateBody.restrictionGeneration !== restrictionGeneration) {
    throw new PatentCaseProtocolError('RESTRICTION_CHANGED', '案件限制已变化，草案候选已失效，请重新保存')
  }
  return candidateState.record.createdAt
}

function assertDraftHeadAvailable(projection: PatentCaseProjection, staged: StagedDraft): void {
  const resource = projection.resources.find(item => item.resourceId === staged.resourceId)
  /* v8 ignore next 3 -- the staged candidate references this resource, so its projection entry exists. */
  if (resource === undefined) {
    throw new PatentCaseProtocolError('REFERENCE_MISSING', `受管案件不存在草案资源 ${staged.resourceId}`)
  }
  const [head] = resource.heads
  if (staged.creating) {
    if (resource.heads.length > 0) {
      throw new PatentCaseProtocolError('REVISION_STALE', '新草案资源已存在提交版本，请基于当前版本更新')
    }
  } else if (resource.heads.length !== 1 || head?.revisionId !== staged.baseRevisionId) {
    throw new PatentCaseProtocolError(
      'REVISION_STALE',
      `草案资源 ${staged.resourceId} 的当前版本已变化，请基于最新版本重新保存`,
    )
  }
}

async function commitStagedDraft(
  ctx: Context,
  exec: ToolRunContext,
  producer: CaseToolProducer,
  request: ManagedFilingDraftSaveRequest,
  staged: StagedDraft,
): Promise<ManagedFilingDraftSaveResult> {
  const commitAccess = await resolveManagedToolAccess(ctx, exec, {
    action: 'filing.draft.commit',
    operationKey: 'commit',
    ...(request.caseId === undefined ? {} : { caseId: request.caseId }),
    targetDomainType: MANAGED_FILING_DRAFT_DOMAIN_TYPE,
    baseRevisions: [{ resourceId: staged.resourceId, revisionId: staged.baseRevisionId }],
    request: request.request,
    producer,
  })
  if (commitAccess === undefined) {
    throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', '受管草案提交需要已绑定的会话和策略服务')
  }
  const commitContext = commitAccess.scope.context
  const revisionId = derivedRevisionId(staged.patentCase, commitContext.operationId)
  const projection = await staged.patentCase.readCaseProjection(staged.workspaceRoot, staged.matterId)
  const replayed = replayExistingCommit(
    findExistingCommit(projection, commitContext.operationId),
    staged,
    revisionId,
    commitAccess.scope.restrictionGeneration,
  )
  if (replayed !== undefined) return replayed
  const createdAt = assertCandidateMatchesStaged(projection, staged, commitAccess.scope.restrictionGeneration)
  assertDraftHeadAvailable(projection, staged)
  const parents = commitHeadsExcluding(projection, commitContext.operationId)
  if (parents.length > 1) {
    throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', '当前案件存在多个提交头部，需先解决分支后再提交草案')
  }
  const producerRecord = recordProducer(producer, commitContext)
  const host = createCaseHostWriter(staged.patentCase)
  await commitAccess.ensureCurrent()
  await host.putCaseRecord(commitContext, staged.workspaceRoot, {
    schemaVersion: 1,
    kind: 'case.revision',
    createdAt,
    producer: producerRecord,
    body: {
      revisionId,
      resourceId: staged.resourceId,
      parentRevisionIds: staged.baseRevisionId === null ? [] : [staged.baseRevisionId],
      snapshotDigest: staged.contentDigest,
      mediaType: MANAGED_FILING_DRAFT_MEDIA_TYPE,
      byteLength: staged.bytes.byteLength,
      domainRecordIds: [],
    },
  })
  await commitAccess.ensureCurrent()
  const published = await host.publishCaseCommit(commitContext, staged.workspaceRoot, {
    schemaVersion: 1,
    kind: 'case.commit',
    createdAt,
    producer: producerRecord,
    body: {
      operationId: commitContext.operationId,
      parentCommitIds: parents,
      revisions: [{ resourceId: staged.resourceId, revisionId }],
      recordRefs: [staged.registered.candidateRecordId],
      restrictionGeneration: commitAccess.scope.restrictionGeneration,
    },
  })
  return {
    status: 'committed',
    candidateId: staged.registered.candidateId,
    candidateRecordId: staged.registered.candidateRecordId,
    commitId: published.digest,
    resourceId: staged.resourceId,
    revisionId,
    draftDigest: staged.contentDigest,
    byteLength: staged.bytes.byteLength,
  }
}

/**
 * Save or update a managed filing draft revision under the bound Session policy.
 * The candidate is staged and registered in one bound operation, then committed
 * in a second deterministic operation; both replay idempotently for one tool call.
 * @param ctx - Current patent-tools plugin context carrying live policy and case services.
 * @param exec - Tool execution carrying the trusted Agent, call identity, and signal.
 * @param producer - Host producer identity recorded on candidates and commit records.
 * @param request - Case id, optional base revision, draft value, and parsed arguments.
 * @returns Committed or replayed revision summary, or `undefined` for a legacy call.
 */
export async function saveManagedFilingDraft(
  ctx: Context,
  exec: ToolRunContext,
  producer: CaseToolProducer,
  request: ManagedFilingDraftSaveRequest,
): Promise<ManagedFilingDraftSaveResult | undefined> {
  const serialized = serializeManagedFilingDraft(request.draft)
  if ((request.draftResourceId === undefined) !== (request.draftRevisionId === undefined)) {
    throw new PatentCaseProtocolError(
      'RECORD_INVALID',
      'draftResourceId 与 draftRevisionId 必须同时给出，或同时省略以创建新草案',
    )
  }
  const creating = request.draftResourceId === undefined
  const baseRevisionId = request.draftRevisionId === undefined
    ? null
    : brandString<RevisionId>(request.draftRevisionId)
  const resourceId = request.draftResourceId === undefined
    ? undefined
    : brandString<ResourceId>(request.draftResourceId)
  const staged = await stageDraftRevision(
    ctx,
    exec,
    producer,
    request,
    serialized,
    creating,
    resourceId,
    baseRevisionId,
  )
  if (staged === undefined) return undefined
  return commitStagedDraft(ctx, exec, producer, request, staged)
}
