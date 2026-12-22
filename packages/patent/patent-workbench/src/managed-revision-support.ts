/** Pure identifiers, record lookups, and result/error mapping for managed figure revisions. */

import { brandString } from '@deepseek-ai/dsh-brand'
import { errorMessage } from '@deepseek-ai/dsh-value'
import {
  canonicalJson,
  sha256Hex,
  WORKBENCH_DTO_V1,
} from '@deepseek-ai/dsh-patent-core'
import type {
  AnnotationPatchRequest,
  AnnotationPatchResult,
  FigureId,
  WorkbenchError,
} from '@deepseek-ai/dsh-patent-core'
import type {
  CaseHostWriter,
  Digest,
  OperationContext,
  OperationId,
  PatentCaseProjection,
  RecordProducer,
  ResourceId,
  RevisionId,
} from '@deepseek-ai/dsh-patent-case'
import type { MatterId, ProjectId } from '@deepseek-ai/dsh-patent-core/workbench-types'
import { PatentCaseProtocolError } from '@deepseek-ai/dsh-patent-case/protocol'
import {
  ARTIFACT_RECORD_KIND,
  parseArtifactBody,
  type StoredArtifactBody,
} from '@deepseek-ai/dsh-patent-case-tools'
import { ArtifactError } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { WorkbenchReadError } from './errors.ts'
import type { ManagedWorkbenchRevisionState } from './managed-case-source.ts'
import { MANAGED_CASE_READ_OPTIONS } from './managed-case-options.ts'

/** Full case and project identity used by project-scoped revision operations. */
export interface ManagedRevisionScope {
  readonly matterId: MatterId
  readonly projectId: ProjectId
}

/** Managed drawing-artifact metadata found for one operation. */
export interface OperationArtifact {
  readonly recordId: Digest
  readonly body: StoredArtifactBody
  readonly createdAt: string
}

/** Candidate record registered for one deterministic figure operation. */
export interface OperationCandidate {
  readonly recordId: Digest
  readonly createdAt: string
  readonly operationId: OperationId
  readonly requestDigest: Digest
  readonly targets: readonly { readonly resourceId: ResourceId; readonly baseRevisionId: RevisionId | null }[]
  readonly domainRecordIds: readonly Digest[]
  readonly inputRefs: readonly string[]
}

/** Resource and restriction identities needed to replay one committed figure revision. */
export interface PreparedCommit {
  readonly geometry: { readonly resourceId: ResourceId; readonly revisionId: RevisionId }
  readonly svg: { readonly resourceId: ResourceId; readonly revisionId: RevisionId }
  readonly artifact: { readonly resourceId: ResourceId; readonly revisionId: RevisionId }
  readonly projection: { readonly resourceId: ResourceId; readonly revisionId: RevisionId }
  readonly restrictionGeneration: number
}

/** Commit record already published for one figure operation. */
export interface ExistingCommit {
  readonly recordId: Digest
  readonly restrictionGeneration: number
}

/**
 * Build an awaiting-approval result bound to the staged shadow artifact.
 * @param requestId - Caller request id returned unchanged.
 * @param ref - Shadow `drawing_artifact@` reference.
 * @param digest - Shadow artifact digest.
 * @param snapshot - Refreshed figure snapshot, when available.
 * @returns Structured awaiting-approval workbench result.
 */
export function awaitingResult(
  requestId: string,
  ref: string,
  digest: string,
  snapshot: AnnotationPatchResult['snapshot'],
): AnnotationPatchResult {
  return {
    version: WORKBENCH_DTO_V1,
    requestId,
    status: 'awaiting-approval',
    artifactRef: ref,
    artifactDigest: digest,
    ...(snapshot === undefined ? {} : { snapshot }),
    approvalRequired: true,
    invalidatesApproval: true,
  }
}

/**
 * Build an applied result bound to the approved artifact.
 * @param requestId - Caller request id returned unchanged.
 * @param ref - Approved `drawing_artifact@` reference.
 * @param digest - Approved artifact digest.
 * @param snapshot - Refreshed figure snapshot, when available.
 * @returns Structured applied workbench result.
 */
export function appliedResult(
  requestId: string,
  ref: string,
  digest: string,
  snapshot: AnnotationPatchResult['snapshot'],
): AnnotationPatchResult {
  return {
    version: WORKBENCH_DTO_V1,
    requestId,
    status: 'applied',
    artifactRef: ref,
    artifactDigest: digest,
    ...(snapshot === undefined ? {} : { snapshot }),
    approvalRequired: false,
    invalidatesApproval: false,
  }
}

/**
 * Derive the deterministic operation id for a figure command.
 * @param kind - Command namespace included in the hash.
 * @param requestId - Caller request id included in the hash.
 * @param scope - Explicit matter and project scope; omitted only for the shared compatibility path.
 * @returns Stable branded operation id.
 */
export function operationIdFor(kind: string, requestId: string, scope?: ManagedRevisionScope): OperationId {
  const identity = scope === undefined ? { kind, requestId } : { kind, requestId, ...scope }
  return brandString<OperationId>(`operation_${sha256Hex(canonicalJson(identity)).slice(0, 32)}`)
}

/**
 * Build the in-process serialization key for one figure revision queue.
 * @param caseId - Case identity included in the key.
 * @param figureId - Figure identity included in the key.
 * @param projectId - Explicit project identity, or `undefined` for the shared compatibility projection.
 * @returns Queue key isolated by figure and, when present, project.
 */
export function revisionQueueKey(caseId: string, figureId: string, projectId?: ProjectId): string {
  return projectId === undefined
    ? `managed\u0000${caseId}\u0000${figureId}`
    : `managed\u0000project\u0000${projectId}\u0000${caseId}\u0000${figureId}`
}

/**
 * Compute the canonical SHA-256 digest used for operation comparisons.
 * @param value - JSON-serializable operation input.
 * @returns `sha256:` digest over canonical JSON.
 */
export function operationDigest(value: unknown): Digest {
  return brandString<Digest>(`sha256:${sha256Hex(canonicalJson(value))}`)
}

/**
 * Compute the idempotency digest for one figure commit request.
 * @param input - Candidate, base revisions, artifact ref, and delivery eligibility.
 * @param input.scope - Explicit matter and project scope; omitted only for the shared compatibility path.
 * @returns Canonical commit request digest.
 */
export function commitRequestDigest(input: {
  readonly candidate: OperationCandidate
  readonly baseRevisions: readonly { readonly resourceId: ResourceId; readonly revisionId: RevisionId | null }[]
  readonly artifactRef: string
  readonly deliveryEligible: boolean
  readonly scope?: ManagedRevisionScope
}): Digest {
  return operationDigest({
    kind: 'figure.commit',
    candidateRecordId: input.candidate.recordId,
    baseRevisions: input.baseRevisions,
    artifactRef: input.artifactRef,
    deliveryEligible: input.deliveryEligible,
    ...(input.scope === undefined ? {} : { scope: input.scope }),
  })
}

/**
 * Find the valid candidate record registered by one operation.
 * @param projection - Current case projection.
 * @param operationId - Operation whose candidate is requested.
 * @returns Candidate summary, or `undefined` when absent.
 */
export function findCandidate(projection: PatentCaseProjection, operationId: OperationId): OperationCandidate | undefined {
  for (const record of projection.records) {
    if (record.status !== 'valid' || record.record.kind !== 'case.candidate'
      || record.record.body.operationId !== operationId) continue
    return {
      recordId: record.id as Digest,
      createdAt: record.record.createdAt,
      operationId,
      requestDigest: record.record.body.requestDigest,
      targets: record.record.body.targets,
      domainRecordIds: record.record.body.domainRecordIds,
      inputRefs: record.record.body.inputRefs,
    }
  }
  return undefined
}

/**
 * Find the valid commit record published by one operation.
 * @param projection - Current case projection.
 * @param operationId - Operation whose commit is requested.
 * @returns Commit summary, or `undefined` when absent.
 */
export function findCommit(projection: PatentCaseProjection, operationId: OperationId): ExistingCommit | undefined {
  for (const record of projection.records) {
    if (record.status !== 'valid' || record.record.kind !== 'case.commit'
      || record.record.body.operationId !== operationId) continue
    return { recordId: record.id as Digest, restrictionGeneration: record.record.body.restrictionGeneration }
  }
  return undefined
}

/**
 * Find the managed artifact metadata record written by one operation.
 * @param projection - Current case projection.
 * @param operationId - Producing operation id.
 * @param name - Whitelisted artifact name.
 * @param candidateDomainRecordIds - Optional candidate record ids limiting the match.
 * @returns Artifact record summary, or `undefined` when absent or malformed.
 */
export function findOperationArtifact(
  projection: PatentCaseProjection,
  operationId: OperationId,
  name: StoredArtifactBody['artifactName'],
  candidateDomainRecordIds?: readonly Digest[],
): OperationArtifact | undefined {
  const matches: OperationArtifact[] = []
  for (const record of projection.records) {
    if (record.status !== 'valid' || record.record.kind !== ARTIFACT_RECORD_KIND) continue
    if (candidateDomainRecordIds !== undefined && !candidateDomainRecordIds.includes(record.id as Digest)) continue
    const body = parseArtifactBody(record.record.body)
    if (body.operationId === operationId && body.artifactName === name) {
      matches.push({ recordId: record.id as Digest, body, createdAt: record.record.createdAt })
    }
  }
  if (matches.length > 1) {
    throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `操作 ${String(operationId)} 存在多个 ${name} 制品记录`)
  }
  return matches[0]
}

/**
 * Project candidate targets into operation base revisions.
 * @param candidate - Candidate whose targets were registered.
 * @returns Base revisions in the operation vocabulary.
 */
export function baseRevisionsOf(
  candidate: OperationCandidate,
): { readonly resourceId: ResourceId; readonly revisionId: RevisionId | null }[] {
  return candidate.targets.map(target => ({ resourceId: target.resourceId, revisionId: target.baseRevisionId }))
}

/**
 * Check whether a candidate targets an exact current resource revision.
 * @param candidate - Candidate under validation.
 * @param resourceId - Current projection resource id.
 * @param revisionId - Current projection revision id.
 * @returns `true` when the candidate still binds that exact revision.
 */
export function targetsRevision(candidate: OperationCandidate, resourceId: ResourceId, revisionId: RevisionId): boolean {
  return candidate.targets.some(target => target.resourceId === resourceId && target.baseRevisionId === revisionId)
}

/**
 * Verify a staged revision may commit against the case state read under the write lock.
 * @param candidate - Candidate staged for the current figure operation.
 * @param current - Current project projection, restriction generation, and linear commit head.
 * @param expectedRestrictionGeneration - Restriction generation captured when the operation began.
 */
export function assertRevisionCommitCurrent(
  candidate: OperationCandidate,
  current: Pick<ManagedWorkbenchRevisionState,
    'projectionResourceId' | 'projectionRevisionId' | 'restrictionGeneration' | 'commitHeads'>,
  expectedRestrictionGeneration: number,
): void {
  if (current.restrictionGeneration !== expectedRestrictionGeneration) {
    throw new WorkbenchReadError('STALE_VERSION', '案件限制已变化；请刷新后用新请求重新提交修订')
  }
  if (!targetsRevision(candidate, current.projectionResourceId, current.projectionRevisionId)) {
    throw new WorkbenchReadError('STALE_VERSION', '修订候选已落后于当前项目投影；请刷新后重试')
  }
  if (current.commitHeads.length !== 1 || current.commitHeads[0] === undefined) {
    throw new WorkbenchReadError('CONFLICT', '当前案件存在多个提交头部，需先解决分支后再提交')
  }
}

/**
 * Reject a request whose artifact bindings no longer match the current pointer.
 * @param current - Verified current revision context.
 * @param request - Request carrying the caller's artifact ref and digest.
 */
export function requireCurrentBinding(
  current: ManagedWorkbenchRevisionState['current'],
  request: Pick<AnnotationPatchRequest, 'artifactRef' | 'artifactDigest'>,
): void {
  if (current.pointer.artifactRef !== request.artifactRef
    || current.pointer.artifactDigest !== request.artifactDigest
    || current.artifact.digests.artifactDigest !== request.artifactDigest) {
    throw new WorkbenchReadError('STALE_VERSION', '请求绑定的版本已过期；请刷新当前版本后重试')
  }
}

/**
 * Derive one deterministic resource id for a commit role.
 * @param operationId - Commit operation id.
 * @param role - Resource role such as `geometry` or `projection`.
 * @returns Stable branded resource id.
 */
export function derivedResourceId(operationId: OperationId, role: string): ResourceId {
  return brandString<ResourceId>(`resource_${sha256Hex(canonicalJson({ operationId, role, kind: 'resource' })).slice(0, 32)}`)
}

/**
 * Derive one deterministic revision id for a commit role.
 * @param operationId - Commit operation id.
 * @param role - Revision role such as `artifact` or `projection`.
 * @returns Stable branded revision id.
 */
export function derivedRevisionId(operationId: OperationId, role: string): RevisionId {
  return brandString<RevisionId>(`revision_${sha256Hex(canonicalJson({ operationId, role, kind: 'revision' })).slice(0, 32)}`)
}

/**
 * Apply one committed figure revision to the workbench compatibility projection.
 * @param projection - Current compatibility projection.
 * @param update - New figure, artifact, and source bindings.
 * @returns Updated projection without mutating the input.
 */
export function updateProjection(
  projection: ManagedWorkbenchRevisionState['projection'],
  update: {
    readonly figureId: FigureId
    readonly artifactRef: string
    readonly artifactDigest: string
    readonly geometry: {
      readonly ref: string
      readonly sha256: string
      readonly resourceId: ResourceId
      readonly revisionId: RevisionId
    }
    readonly svg: {
      readonly ref: string
      readonly sha256: string
      readonly resourceId: ResourceId
      readonly revisionId: RevisionId
    }
    readonly artifact: { readonly ref: string; readonly resourceId: ResourceId; readonly revisionId: RevisionId }
    readonly deliveryEligible: boolean
  },
): ManagedWorkbenchRevisionState['projection'] {
  return {
    ...projection,
    figures: projection.figures.map(figure => figure.figureId === update.figureId
      ? {
        ...figure,
        artifactRef: update.artifactRef,
        artifactDigest: update.artifactDigest,
        deliveryEligible: update.deliveryEligible,
        sources: {
          ...figure.sources,
          geometry: { ref: update.geometry.ref, sha256: update.geometry.sha256 },
          svg: { ref: update.svg.ref, sha256: update.svg.sha256 },
        },
      }
      : figure),
    artifacts: [
      ...projection.artifacts.filter(artifact => artifact.ref !== update.artifact.ref),
      update.artifact,
    ],
    sources: [
      ...projection.sources.filter(source => source.ref !== update.geometry.ref && source.ref !== update.svg.ref),
      update.geometry,
      update.svg,
    ],
  }
}

/** One immutable resource definition and revision written for a figure command. */
export interface ManagedFigureResourceWrite {
  readonly createdAt: string
  readonly resourceId: ResourceId
  readonly revisionId: RevisionId
  readonly domainType: string | undefined
  readonly mediaType: string
  readonly bytes: Uint8Array
  readonly parentRevisionIds: readonly RevisionId[]
}

/**
 * Write one figure resource definition, object, and revision in the caller's operation scope.
 * @param input - Host writer, operation context, scope, producer, and exact revision bytes.
 * @returns Resolves after the immutable records are published.
 */
export async function writeManagedFigureResource(input: {
  readonly host: CaseHostWriter
  readonly context: OperationContext
  readonly workspaceRoot: string
  readonly producer: RecordProducer
  readonly projectId: ProjectId | undefined
  readonly write: ManagedFigureResourceWrite
}): Promise<void> {
  const { host, context, workspaceRoot, producer, projectId, write } = input
  if (write.domainType !== undefined) {
    await host.putCaseRecord(context, workspaceRoot, {
      schemaVersion: 1,
      kind: 'case.resource',
      createdAt: write.createdAt,
      producer,
      body: {
        resourceId: write.resourceId,
        ...(projectId === undefined
          ? { scope: 'shared' as const }
          : { scope: 'project' as const, projectId }),
        domainType: write.domainType,
        operationId: context.operationId,
      },
    }, MANAGED_CASE_READ_OPTIONS)
  }
  const object = await host.putCaseObject(context, workspaceRoot, write.bytes)
  await host.putCaseRecord(context, workspaceRoot, {
    schemaVersion: 1,
    kind: 'case.revision',
    createdAt: write.createdAt,
    producer,
    body: {
      revisionId: write.revisionId,
      resourceId: write.resourceId,
      parentRevisionIds: [...write.parentRevisionIds],
      snapshotDigest: object.digest,
      mediaType: write.mediaType,
      byteLength: write.bytes.byteLength,
      domainRecordIds: [],
    },
  }, MANAGED_CASE_READ_OPTIONS)
}

/**
 * Rebuild the deterministic resource and revision identities for one replayed managed commit.
 * @param commitOperationId - Deterministic commit operation identity.
 * @param state - Current managed revision state supplying the projection resource.
 * @param commit - Existing commit record already published for the operation.
 * @returns Prepared identifiers used to materialize and report the committed revision.
 */
export function replayPreparedCommit(
  commitOperationId: OperationId,
  state: Pick<ManagedWorkbenchRevisionState, 'projectionResourceId'>,
  commit: ExistingCommit,
): PreparedCommit {
  return {
    geometry: {
      resourceId: derivedResourceId(commitOperationId, 'geometry'),
      revisionId: derivedRevisionId(commitOperationId, 'geometry'),
    },
    svg: {
      resourceId: derivedResourceId(commitOperationId, 'svg'),
      revisionId: derivedRevisionId(commitOperationId, 'svg'),
    },
    artifact: {
      resourceId: derivedResourceId(commitOperationId, 'artifact'),
      revisionId: derivedRevisionId(commitOperationId, 'artifact'),
    },
    projection: {
      resourceId: state.projectionResourceId,
      revisionId: derivedRevisionId(commitOperationId, 'projection'),
    },
    restrictionGeneration: commit.restrictionGeneration,
  }
}

/**
 * Map protocol, artifact, and workbench failures onto the stable workbench error vocabulary.
 * @param error - Failure raised by a managed operation.
 * @returns Typed workbench error.
 */
export function managedWorkbenchError(error: unknown): WorkbenchError {
  if (error instanceof WorkbenchReadError) return error.workbenchError
  if (error instanceof PatentCaseProtocolError) {
    if (error.code === 'RESTRICTION_CHANGED' || error.code === 'REVISION_STALE' || error.code === 'DEPENDENCY_STALE') {
      return { code: 'STALE_VERSION', message: error.message }
    }
    if (error.code === 'OPERATION_ID_CONFLICT' || error.code === 'CONCURRENT_WRITE') {
      return { code: 'CONFLICT', message: error.message }
    }
    if (error.code === 'AUTHORIZATION_DENIED' || error.code === 'AUTHENTICATION_REQUIRED'
      || error.code === 'POLICY_DENIED' || error.code === 'CASE_READ_ONLY' || error.code === 'TOOL_NOT_ADAPTED') {
      return { code: 'OPERATION_NOT_ALLOWED', message: error.message }
    }
    return { code: 'ARTIFACT_UNREADABLE', message: error.message }
  }
  if (error instanceof ArtifactError) return { code: 'ARTIFACT_UNREADABLE', message: error.message }
  return { code: 'ARTIFACT_UNREADABLE', message: errorMessage(error) }
}
