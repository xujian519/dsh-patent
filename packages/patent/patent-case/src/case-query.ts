import { PatentCaseProtocolError } from './error.ts'
import type {
  ContentProjection,
  Digest,
  MatterId,
  PatentCaseProjection,
  ResourceId,
  RevisionId,
} from './types.ts'

/** Exact committed revision metadata and bytes readable from a case package. */
export interface CaseRevisionContent {
  readonly matterId: MatterId
  readonly recordId: Digest
  readonly resourceId: ResourceId
  readonly revisionId: RevisionId
  readonly parentRevisionIds: readonly RevisionId[]
  readonly domainRecordIds: readonly Digest[]
  readonly snapshotDigest: Digest
  readonly mediaType: string
  readonly byteLength: number
  readonly bytes: Uint8Array
}

/** One valid revision recorded for a resource, with commit and content status. */
export interface CaseRevisionSummary {
  readonly recordId: Digest
  readonly resourceId: ResourceId
  readonly revisionId: RevisionId
  readonly parentRevisionIds: readonly RevisionId[]
  readonly domainRecordIds: readonly Digest[]
  readonly snapshotDigest: Digest
  readonly mediaType: string
  readonly byteLength: number
  readonly createdAt: string
  readonly committed: boolean
  readonly contentStatus: ContentProjection['status']
}

/** Exact immutable object bytes verified against their content digest. */
export interface CaseObjectContent {
  readonly matterId: MatterId
  readonly digest: Digest
  readonly byteLength: number
  readonly bytes: Uint8Array
}

/**
 * Summarize valid revisions of one resource without choosing a current version.
 * @param projection - Deterministic case projection derived from immutable files.
 * @param resourceId - Resource whose revisions are requested.
 * @returns Valid revisions sorted by stable revision identity.
 */
export function listRevisionSummaries(
  projection: PatentCaseProjection,
  resourceId: ResourceId,
): readonly CaseRevisionSummary[] {
  const resourceKnown = projection.resources.some(item => item.resourceId === resourceId)
  if (!resourceKnown) {
    const resourceStates = projection.records.filter(item => item.status !== 'invalid'
      && item.record.kind === 'case.resource'
      && item.record.body.resourceId === resourceId)
    if (resourceStates.some(item => item.status === 'unsupported')) {
      throw new PatentCaseProtocolError('FORMAT_UNSUPPORTED', `资源 ${resourceId} 需要宿主不支持的能力`)
    }
    if (resourceStates.length > 1) {
      throw new PatentCaseProtocolError('RECORD_INVALID', `资源编号 ${resourceId} 不唯一`)
    }
    throw new PatentCaseProtocolError('REFERENCE_MISSING', `案件包中不存在资源 ${resourceId}`)
  }
  const readyCommitIds = new Set(projection.commits
    .filter(item => item.status === 'ready')
    .map(item => item.recordId))
  const committedRevisions = new Set<string>()
  const revisionCounts = new Map<string, number>()
  for (const item of projection.records) {
    if (item.status !== 'valid' || item.record.kind !== 'case.revision') continue
    const revisionId = item.record.body.revisionId
    revisionCounts.set(revisionId, (revisionCounts.get(revisionId) ?? 0) + 1)
  }
  for (const item of projection.records) {
    if (item.status !== 'valid' || item.record.kind !== 'case.commit' || !readyCommitIds.has(item.id as Digest)) continue
    for (const ref of item.record.body.revisions) {
      committedRevisions.add(`${ref.resourceId}\u0000${ref.revisionId}`)
    }
  }
  const contentStatuses = new Map(projection.contents.map(item => [item.digest, item.status]))
  const summaries: CaseRevisionSummary[] = []
  for (const item of projection.records) {
    if (item.status !== 'valid' || item.record.kind !== 'case.revision' || item.record.body.resourceId !== resourceId) continue
    const body = item.record.body
    if (revisionCounts.get(body.revisionId) !== 1) {
      throw new PatentCaseProtocolError('RECORD_INVALID', `资源版本编号 ${body.revisionId} 不唯一`)
    }
    const contentStatus = contentStatuses.get(body.snapshotDigest)
    /* v8 ignore next 3 -- projection records a content status for every valid revision digest. */
    if (contentStatus === undefined) {
      throw new PatentCaseProtocolError('REFERENCE_MISSING', `资源版本 ${body.revisionId} 缺少内容状态`)
    }
    summaries.push({
      recordId: item.id as Digest,
      resourceId: body.resourceId,
      revisionId: body.revisionId,
      parentRevisionIds: body.parentRevisionIds,
      domainRecordIds: body.domainRecordIds,
      snapshotDigest: body.snapshotDigest,
      mediaType: body.mediaType,
      byteLength: body.byteLength,
      createdAt: item.record.createdAt,
      committed: committedRevisions.has(`${resourceId}\u0000${body.revisionId}`),
      contentStatus,
    })
  }
  return summaries.sort((left, right) => left.revisionId.localeCompare(right.revisionId))
}
