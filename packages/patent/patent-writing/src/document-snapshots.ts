/**
 * Immutable named writing snapshots recorded in the public patent-case package.
 * @module @deepseek-ai/dsh-patent-writing/document-snapshots
 */

import { z } from 'zod'
import { PatentCaseProtocolError } from '@deepseek-ai/dsh-patent-case'
import type PatentCase from '@deepseek-ai/dsh-patent-case'
import type {
  Digest,
  OperationContext,
  OperationId,
  ProjectId,
  RecordProjection,
  ResourceId,
} from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import {
  ManagedWritingSnapshot,
  operationIdSchema,
  resourceIdSchema,
  revisionIdSchema,
} from './case-model.ts'
import { writingError } from './errors.ts'
import type {
  CreateDocumentSnapshotRequest,
  CreatedDocumentSnapshotResult,
  WritingDocumentContent,
  WritingDocumentSnapshotInfo,
} from './types.ts'

/** Domain record kind identifying immutable named writing snapshots. */
export const SNAPSHOT_RECORD_KIND = 'patent.writing.snapshot'

const snapshotNameSchema = z.string().min(1).max(200).refine(value => value.trim() === value && value.length > 0, 'name 不能为空白')

const snapshotBodySchema = z.object({
  snapshotId: z.string().regex(/^snapshot_[0-9a-f]{32}$/u, 'snapshotId 无效'),
  name: snapshotNameSchema,
  resourceId: resourceIdSchema,
  projectId: z.string().regex(/^project_[0-9a-f]{32}$/u, 'projectId 无效'),
  revisionId: revisionIdSchema,
  contentDigest: z.string().regex(/^sha256:[0-9a-f]{64}$/u, 'contentDigest 无效'),
  byteLength: z.number().int().nonnegative(),
  mediaType: z.string().min(1),
  relativePath: z.string().min(1),
  operationId: operationIdSchema,
}).strict()

/** Trusted producer identity recorded on snapshot records and commits. */
export interface WritingSnapshotProducer {
  /** Stable host service identifier. */
  readonly id: string
  /** Installed service implementation version. */
  readonly version: string
  /** Human-readable actor name recorded with new records. */
  readonly actorName: string
}

/** Dependencies for one snapshot creation or listing call. */
export interface ManagedSnapshotStoreOptions {
  /** Public case service carrying the current host invocation. */
  readonly patentCase: PatentCase
  /** Authorized workspace root containing managed case packages. */
  readonly workspaceRoot: string
  /** Producer identity recorded on immutable records. */
  readonly producer: WritingSnapshotProducer
  /** Clock used for new snapshot record timestamps; defaults to the system clock. */
  readonly now?: () => Date
}

const encoder = new TextEncoder()

function snapshotInfo(recordId: Digest, body: z.infer<typeof snapshotBodySchema>, createdAt: string): WritingDocumentSnapshotInfo {
  return {
    recordId,
    snapshotId: body.snapshotId,
    name: body.name,
    resourceId: body.resourceId,
    projectId: body.projectId as ProjectId,
    revisionId: body.revisionId,
    contentDigest: body.contentDigest as Digest,
    byteLength: body.byteLength,
    mediaType: body.mediaType,
    relativePath: body.relativePath,
    createdAt,
  }
}

/**
 * Parse one valid snapshot record state into its public listing entry.
 * @param state - Valid record projection carrying a snapshot record body.
 * @returns Snapshot metadata with record identity and creation time.
 */
export function snapshotInfoFromState(state: RecordProjection): WritingDocumentSnapshotInfo {
  if (state.status !== 'valid' || state.record.kind !== SNAPSHOT_RECORD_KIND) {
    throw writingError('writing/document-unreadable', `快照记录 ${state.id} 不是有效记录`)
  }
  const parsed = snapshotBodySchema.safeParse(state.record.body)
  if (!parsed.success) {
    throw writingError('writing/document-unreadable', `快照记录 ${state.id} 字段无效`)
  }
  return snapshotInfo(state.id as Digest, parsed.data, state.record.createdAt)
}

/**
 * List immutable snapshots for one resource, or all resources when omitted, sorted by creation time.
 * @param snapshot - Case projection snapshot to inspect.
 * @param resourceId - Document resource whose snapshots are requested.
 * @returns Snapshot metadata sorted by creation time, name, and record identity.
 */
export function listSnapshotsForResource(
  snapshot: ManagedWritingSnapshot,
  resourceId: ResourceId,
): WritingDocumentSnapshotInfo[] {
  if (snapshot.documentResource(resourceId) === undefined) {
    throw writingError('writing/document-not-found', `案件 ${snapshot.matterId} 不存在文稿 ${resourceId}`)
  }
  return snapshot.projection.records
    .filter(state => state.status === 'valid' && state.record.kind === SNAPSHOT_RECORD_KIND)
    .map(snapshotInfoFromState)
    .filter(info => info.resourceId === resourceId)
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt)
      || left.name.localeCompare(right.name)
      || left.recordId.localeCompare(right.recordId))
}

/**
 * Resolve one snapshot record by digest.
 * @param snapshot - Case projection snapshot to inspect.
 * @param recordId - Snapshot record digest.
 * @returns Snapshot metadata when the record exists and is valid.
 */
export function resolveSnapshotRecord(
  snapshot: ManagedWritingSnapshot,
  recordId: Digest,
): WritingDocumentSnapshotInfo {
  const state = snapshot.projection.records.find(item => item.id === recordId)
  if (state === undefined) {
    throw writingError('writing/document-not-found', `案件 ${snapshot.matterId} 不存在快照 ${recordId}`)
  }
  return snapshotInfoFromState(state)
}

/**
 * Create or replay one immutable named snapshot commit for an exact committed document revision.
 * @param options - Case service, workspace, producer, and clock dependencies.
 * @param snapshot - Initial case snapshot containing the captured document.
 * @param document - Already-read exact committed revision content.
 * @param request - Idempotent snapshot operation identity, document, revision, and name.
 * @param signal - Cancellation checked before every durable write.
 * @returns Snapshot metadata and commit identity.
 */
export async function createDocumentSnapshot(
  options: ManagedSnapshotStoreOptions,
  snapshot: ManagedWritingSnapshot,
  document: WritingDocumentContent,
  request: CreateDocumentSnapshotRequest,
  signal: AbortSignal,
): Promise<CreatedDocumentSnapshotResult> {
  const parsedName = snapshotNameSchema.safeParse(request.name)
  if (!parsedName.success) {
    throw writingError('writing/invalid-input', `快照名称无效：${parsedName.error.issues.map(issue => issue.message).join('；')}`)
  }
  const name = parsedName.data
  const snapshotId = `snapshot_${options.patentCase.digestContent(encoder.encode(options.patentCase.canonicalize({
    kind: 'writing.document.snapshot',
    operationId: request.operationId,
  }))).slice('sha256:'.length, 'sha256:'.length + 32)}`
  const requestDigest = options.patentCase.digestContent(encoder.encode(options.patentCase.canonicalize({
    kind: 'writing.document.snapshot.create',
    matterId: snapshot.matterId,
    resourceId: request.resourceId,
    revisionId: document.revisionId,
    name,
    contentDigest: document.contentDigest,
  })))
  signal.throwIfAborted()
  const started = await options.patentCase.beginOperation({
    operationId: request.operationId,
    requestDigest,
    matterId: snapshot.matterId,
    projectId: document.projectId,
    baseRevisions: [],
    restrictionGeneration: snapshot.restrictionGeneration,
    action: 'writing.document.snapshot.create',
  })
  const context = started.context
  const fresh = await ManagedWritingSnapshot.load(options.patentCase, options.workspaceRoot, snapshot.matterId)
  if (fresh.restrictionGeneration !== context.restrictionGeneration) {
    throw new PatentCaseProtocolError('RESTRICTION_CHANGED', '案件限制已变化，不能继续创建旧代次的命名快照')
  }
  const existingCommit = fresh.projection.records.find(state =>
    state.status === 'valid'
    && state.record.kind === 'case.commit'
    && state.record.body.operationId === context.operationId)
  const existingResult = await options.patentCase.readOperationResult(context)
  if (existingResult !== undefined && existingResult.kind !== 'commit') {
    throw writingError('writing/document-conflict', `操作 ${context.operationId} 已登记非提交结果`)
  }
  if (existingCommit !== undefined) {
    if (existingResult !== undefined && existingResult.recordId !== existingCommit.id) {
      throw writingError('writing/operation-outcome-unknown', `操作 ${context.operationId} 的提交结果与案件包不一致`)
    }
    const existingSnapshot = existingStateSnapshot(fresh, context.operationId)
    return {
      status: 'replayed',
      snapshot: existingSnapshot,
      commitId: existingCommit.id as Digest,
    }
  }
  if (existingResult !== undefined) {
    throw writingError('writing/operation-outcome-unknown', `操作 ${context.operationId} 的结果未出现在案件包中`)
  }
  const parents = fresh.commitHeadsExcluding(context.operationId)
  if (parents.length > 1) {
    throw writingError('writing/document-conflict', '当前案件存在多个提交头部，需先解决分支后再创建快照')
  }
  const existingSnapshot = existingStateSnapshotOrUndefined(fresh, context.operationId)
  const createdAt = existingSnapshot?.createdAt ?? (options.now?.() ?? new Date()).toISOString()
  const producer = producerRecord(context, options.producer)
  const host = createCaseHostWriter(options.patentCase)
  signal.throwIfAborted()
  const written = await host.putCaseRecord(context, options.workspaceRoot, {
    schemaVersion: 1,
    kind: SNAPSHOT_RECORD_KIND,
    createdAt,
    producer,
    body: {
      snapshotId,
      name,
      resourceId: document.resourceId,
      projectId: document.projectId,
      revisionId: document.revisionId,
      contentDigest: document.contentDigest,
      byteLength: Buffer.byteLength(document.content, 'utf8'),
      mediaType: 'text/markdown',
      relativePath: document.relativePath,
      operationId: request.operationId,
    },
  })
  signal.throwIfAborted()
  const published = await host.publishCaseCommit(context, options.workspaceRoot, {
    schemaVersion: 1,
    kind: 'case.commit',
    createdAt,
    producer,
    body: {
      operationId: context.operationId,
      parentCommitIds: parents,
      revisions: [],
      recordRefs: [written.digest],
      restrictionGeneration: fresh.restrictionGeneration,
    },
  })
  return {
    status: started.status === 'replayed' ? 'replayed' : 'recorded',
    snapshot: snapshotInfo(written.digest, {
      snapshotId,
      name,
      resourceId: document.resourceId,
      projectId: document.projectId,
      revisionId: document.revisionId,
      contentDigest: document.contentDigest,
      byteLength: Buffer.byteLength(document.content, 'utf8'),
      mediaType: 'text/markdown',
      relativePath: document.relativePath,
      operationId: request.operationId,
    }, createdAt),
    commitId: published.digest,
  }
}

function producerRecord(context: OperationContext, producer: WritingSnapshotProducer) {
  return {
    kind: 'service' as const,
    id: producer.id,
    version: producer.version,
    actorName: producer.actorName,
    actorId: context.principal.actorId,
    deviceId: context.principal.deviceId,
  }
}

function existingStateSnapshotOrUndefined(
  snapshot: ManagedWritingSnapshot,
  operationId: OperationId,
): WritingDocumentSnapshotInfo | undefined {
  const matches: Array<{ readonly state: RecordProjection; readonly info: WritingDocumentSnapshotInfo }> = []
  for (const state of snapshot.projection.records) {
    if (state.status !== 'valid' || state.record.kind !== SNAPSHOT_RECORD_KIND) continue
    const parsed = snapshotBodySchema.safeParse(state.record.body)
    if (!parsed.success || parsed.data.operationId !== operationId) continue
    matches.push({ state, info: snapshotInfoFromState(state) })
  }
  if (matches.length > 1) {
    throw writingError('writing/document-unreadable', `操作 ${operationId} 写入了多份命名快照`)
  }
  return matches[0]?.info
}

function existingStateSnapshot(snapshot: ManagedWritingSnapshot, operationId: OperationId): WritingDocumentSnapshotInfo {
  const info = existingStateSnapshotOrUndefined(snapshot, operationId)
  /* v8 ignore next 3 -- A committed snapshot operation always references its one snapshot record. */
  if (info === undefined) {
    throw writingError('writing/document-unreadable', `操作 ${operationId} 的提交缺少快照记录`)
  }
  return info
}
