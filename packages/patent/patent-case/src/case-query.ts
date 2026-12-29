import { PatentCaseProtocolError } from './error.ts'
import type {
  CaseRecord,
  ContentProjection,
  CoreCaseRecord,
  DomainCaseRecord,
  Digest,
  MatterId,
  PatentCaseProjection,
  RecordProjection,
  ResourceId,
  ResourceProjection,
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

/** Valid `case.revision` record body shape stored in a projection. */
export type CaseRevisionRecord = Extract<CaseRecord, { readonly kind: 'case.revision' }>

/** Record payload narrowed to a core case kind or kept as an opaque domain record. */
export type CaseRecordOfKind<K extends string> =
  K extends CoreCaseRecord['kind'] ? Extract<CaseRecord, { readonly kind: K }> : DomainCaseRecord

/** Projected record state narrowed to one record kind, valid or unsupported. */
export type ProjectionRecordOfKind<K extends string> =
  Extract<RecordProjection, { readonly record: unknown }> & {
    readonly record: CaseRecordOfKind<K>
  }

/** Valid projected record state narrowed to one record kind. */
export type ValidRecordOfKind<K extends string> =
  ProjectionRecordOfKind<K> & { readonly status: 'valid' }

/**
 * Indexed read-only queries over one deterministic case projection.
 * Builds the record, revision, and resource lookup maps once per snapshot so
 * consumers do not repeat raw projection scans or maintain parallel indexes.
 */
export class CaseProjectionIndex {
  private readonly recordsById: ReadonlyMap<string, RecordProjection>
  private readonly revisionsById: ReadonlyMap<string, readonly CaseRevisionRecord[]>
  private readonly recordsByKind: ReadonlyMap<string, readonly ProjectionRecordOfKind<string>[]>
  private readonly resourcesByDomainType: ReadonlyMap<string, readonly ResourceProjection[]>

  /**
   * Index one already-derived case projection.
   * @param projection - Deterministic public case projection.
   */
  constructor(readonly projection: PatentCaseProjection) {
    this.recordsById = new Map(projection.records.map(state => [state.id, state]))
    const revisions = new Map<string, CaseRevisionRecord[]>()
    const recordsByKind = new Map<string, ProjectionRecordOfKind<string>[]>()
    for (const state of projection.records) {
      if (state.status !== 'invalid') {
        const kind = state.record.kind
        const group = recordsByKind.get(kind) ?? []
        group.push(state as ProjectionRecordOfKind<string>)
        recordsByKind.set(kind, group)
      }
      if (state.status !== 'valid' || state.record.kind !== 'case.revision') continue
      const revisionId = state.record.body.revisionId
      const entries = revisions.get(revisionId) ?? []
      entries.push(state.record)
      revisions.set(revisionId, entries)
    }
    this.revisionsById = revisions
    this.recordsByKind = recordsByKind
    const resources = new Map<string, ResourceProjection[]>()
    for (const resource of projection.resources) {
      const group = resources.get(resource.domainType) ?? []
      group.push(resource)
      resources.set(resource.domainType, group)
    }
    this.resourcesByDomainType = resources
  }

  /**
   * Look up one projected record by digest.
   * @param recordId - Record identity from a projection reference.
   * @returns Projected record state, or undefined when absent.
   */
  record(recordId: string): RecordProjection | undefined {
    return this.recordsById.get(recordId)
  }

  /**
   * Read all valid revision records carrying one stable revision identity.
   * @param revisionId - Stable revision identity.
   * @returns Matching valid revision records.
   */
  revisionRecords(revisionId: string): readonly CaseRevisionRecord[] {
    return this.revisionsById.get(revisionId) ?? []
  }

  /**
   * Read every projected record of one kind regardless of valid or unsupported status.
   * @param kind - Record kind.
   * @returns Records of that kind.
   */
  recordsOfType<K extends string>(kind: K): readonly ProjectionRecordOfKind<K>[] {
    return this.recordsByKind.get(kind) ?? []
  }

  /**
   * Read valid projected records of one kind.
   * @param kind - Record kind.
   * @returns Valid records of that kind.
   */
  validRecordsOfType<K extends string>(kind: K): readonly ValidRecordOfKind<K>[] {
    return this.recordsOfType(kind).filter((state): state is ValidRecordOfKind<K> => state.status === 'valid')
  }

  /**
   * Read projected resources of one domain type.
   * @param domainType - Resource domain type.
   * @returns Resources with that domain type.
   */
  resourcesOfType(domainType: string): readonly ResourceProjection[] {
    return this.resourcesByDomainType.get(domainType) ?? []
  }
}

/**
 * Build indexed read-only queries for one derived case projection.
 * @param projection - Deterministic public case projection.
 * @returns Projection index shared by case consumers.
 */
export function indexCaseProjection(projection: PatentCaseProjection): CaseProjectionIndex {
  return new CaseProjectionIndex(projection)
}
