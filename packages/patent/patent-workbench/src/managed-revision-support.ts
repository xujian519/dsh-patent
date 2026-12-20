/** Pure identifiers, record lookups, and result/error mapping for managed figure revisions. */

import { brandString } from '@deepseek-ai/dsh-brand'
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
  Digest,
  OperationId,
  PatentCaseProjection,
  ResourceId,
  RevisionId,
} from '@deepseek-ai/dsh-patent-case'
import { PatentCaseProtocolError } from '@deepseek-ai/dsh-patent-case/protocol'
import {
  ARTIFACT_RECORD_KIND,
  parseArtifactBody,
  type StoredArtifactBody,
} from '@deepseek-ai/dsh-patent-case-tools'
import { ArtifactError } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { WorkbenchReadError } from './errors.ts'
import type { ManagedWorkbenchRevisionState } from './managed-case-source.ts'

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
 * @returns Stable branded operation id.
 */
export function operationIdFor(kind: string, requestId: string): OperationId {
  return brandString<OperationId>(`operation_${sha256Hex(canonicalJson({ kind, requestId })).slice(0, 32)}`)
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
 * @returns Canonical commit request digest.
 */
export function commitRequestDigest(input: {
  readonly candidate: OperationCandidate
  readonly baseRevisions: readonly { readonly resourceId: ResourceId; readonly revisionId: RevisionId | null }[]
  readonly artifactRef: string
  readonly deliveryEligible: boolean
}): Digest {
  return operationDigest({
    kind: 'figure.commit',
    candidateRecordId: input.candidate.recordId,
    baseRevisions: input.baseRevisions,
    artifactRef: input.artifactRef,
    deliveryEligible: input.deliveryEligible,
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
 * @returns Artifact record summary, or `undefined` when absent or malformed.
 */
export function findOperationArtifact(
  projection: PatentCaseProjection,
  operationId: OperationId,
  name: StoredArtifactBody['artifactName'],
): OperationArtifact | undefined {
  for (const record of projection.records) {
    if (record.status !== 'valid' || record.record.kind !== ARTIFACT_RECORD_KIND) continue
    const body = parseArtifactBody(record.record.body)
    if (body.operationId === operationId && body.artifactName === name) {
      return { recordId: record.id as Digest, body, createdAt: record.record.createdAt }
    }
  }
  return undefined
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
  return { code: 'ARTIFACT_UNREADABLE', message: messageOf(error) }
}

/**
 * Extract a display message from an unknown failure.
 * @param error - Caught failure value.
 * @returns Error message or string conversion.
 */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
