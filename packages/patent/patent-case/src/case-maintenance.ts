import { lstat, readdir, readFile, unlink } from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { brandString } from '@deepseek-ai/dsh-brand'
import { isENOENT } from '@deepseek-ai/dsh-value'
import { canonicalDigest, canonicalizeJson, contentDigest, parseCaseJson } from './canonical-json.ts'
import { PatentCaseProtocolError } from './error.ts'
import { publishImmutableFile } from './immutable-file.ts'
import type { CasePackageContent, CasePackageSnapshot, LocalCasePackage } from './local-case-store.ts'
import type { StoredOperationResult } from './local-operations.ts'
import type {
  CoreCaseRecord,
  Digest,
  MatterId,
  OperationIntent,
  OperationId,
  PatentCaseProjection,
} from './types.ts'
import { validateRecord } from './validate.ts'

const OBJECT_SHARD = /^[0-9a-f]{2}$/
const OBJECT_NAME = /^[0-9a-f]{62}$/
const OPERATION_ID = /^operation_[0-9a-f]{32}$/
const CLEARING_ID = /^clearing_[0-9a-f]{32}$/

/** Reason one stored case object is unavailable to automatic maintenance. */
export type CaseMaintenanceProtection = 'history' | 'active-operation' | 'content-mismatch'

/** One exact object observed in the active case package and its local maintenance state. */
export interface CaseMaintenanceObject {
  readonly digest: Digest
  readonly byteLength: number
  readonly state: 'referenced' | 'unreferenced' | 'cleared' | 'corrupt'
  readonly protectedBy: readonly CaseMaintenanceProtection[]
  readonly quarantined: boolean
}
/** Device-local exact-byte recovery copies retained outside the shared case package. */
export interface CaseMaintenanceRecovery {
  readonly objects: number
  readonly corrupt: number
  readonly digests: readonly Digest[]
}

/** Read-only maintenance view derived from one package snapshot and device-local state. */
export interface CaseMaintenancePreview {
  readonly matterId: MatterId
  readonly objects: readonly CaseMaintenanceObject[]
  readonly reservations: { readonly active: number; readonly released: number }
  readonly recovery: CaseMaintenanceRecovery
}

/** One locally quarantined exact object and whether this call created its recovery copy. */
export interface CaseQuarantineWriteResult {
  readonly digest: Digest
  readonly status: 'written' | 'existing'
}

/** Result of explicitly retaining unreferenced object bytes outside the shared package. */
export interface QuarantineCaseObjectsResult {
  readonly matterId: MatterId
  readonly quarantined: readonly CaseQuarantineWriteResult[]
}

/** Caller-supplied clearing identity, exact objects, reason, and stable effective time. */
export interface ClearCaseObjectsRequest {
  readonly clearingId: string
  readonly objectDigests: readonly Digest[]
  readonly reason: string
  readonly effectiveAt: string
}

/** Result of publishing immutable clearing history and removing exact package objects. */
export interface ClearCaseObjectsResult {
  readonly status: 'cleared' | 'replayed'
  readonly clearingId: string
  readonly recordId: Digest
  readonly quarantined: readonly CaseQuarantineWriteResult[]
  readonly removed: readonly Digest[]
}

interface ObjectReservation {
  readonly schemaVersion: 1
  readonly matterId: MatterId
  readonly operationId: OperationId
  readonly digest: Digest
}

interface QuarantineEntry {
  readonly digest: Digest
  readonly status: 'valid' | 'corrupt'
}

const digestSchema: z.ZodType<Digest> = z.string()
  .regex(/^sha256:[0-9a-f]{64}$/)
  .transform(value => value as Digest)
const matterIdSchema: z.ZodType<MatterId> = z.string()
  .regex(/^matter_[0-9a-f]{32}$/)
  .transform(value => value as MatterId)
const operationIdSchema: z.ZodType<OperationId> = z.string()
  .regex(OPERATION_ID)
  .transform(value => value as OperationId)

const reservationSchema: z.ZodType<ObjectReservation> = z.object({
  schemaVersion: z.literal(1),
  matterId: matterIdSchema,
  operationId: operationIdSchema,
  digest: digestSchema,
}).strict()

const digestSelectionSchema = z.array(digestSchema).min(1, '至少选择一个对象摘要')
const clearingRequestSchema: z.ZodType<ClearCaseObjectsRequest> = z.object({
  clearingId: z.string().regex(CLEARING_ID),
  objectDigests: digestSelectionSchema,
  reason: z.string().min(1).refine(value => value.trim().length > 0, '清除原因不能为空白'),
  effectiveAt: z.string().min(1),
}).strict()

function digestHex(digest: Digest): string {
  return digest.slice('sha256:'.length)
}

function uniqueDigests(values: readonly Digest[]): readonly Digest[] {
  const sorted = [...values].sort((left, right) => left.localeCompare(right))
  if (new Set(sorted).size !== sorted.length) {
    throw new PatentCaseProtocolError('RECORD_INVALID', '对象摘要列表不能包含重复项')
  }
  return sorted
}

/**
 * Validate an explicit object-selection list before reading or changing device-local state.
 * @param input - Untrusted digest list.
 * @returns Sorted unique exact object digests.
 */
export function validateCaseObjectDigests(input: unknown): readonly Digest[] {
  const parsed = digestSelectionSchema.safeParse(input)
  if (!parsed.success) {
    throw new PatentCaseProtocolError('RECORD_INVALID', '对象列表必须包含至少一个有效的 SHA-256 摘要', {
      cause: parsed.error,
    })
  }
  return uniqueDigests(parsed.data)
}

/**
 * Validate one explicit clearing request without supplying trusted caller or operation identity.
 * @param input - Untrusted clearing identity, exact objects, reason, and effective time.
 * @returns Normalized request with sorted unique object digests.
 */
export function validateClearCaseObjectsRequest(input: unknown): ClearCaseObjectsRequest {
  const parsed = clearingRequestSchema.safeParse(input)
  if (!parsed.success) {
    throw new PatentCaseProtocolError('RECORD_INVALID', '清除请求必须包含有效标识、对象摘要、原因和生效时间', {
      cause: parsed.error,
    })
  }
  return { ...parsed.data, objectDigests: uniqueDigests(parsed.data.objectDigests) }
}

/** Device-local reservations prove which operation may still publish an exact object. */
export class LocalObjectReservationStore {
  private readonly root: string
  private readonly stagingDir: string

  /** @param deviceRoot - Resolved application-private root shared by official hosts. */
  constructor(deviceRoot: string) {
    this.root = join(deviceRoot, 'operations', 'object-reservations')
    this.stagingDir = join(deviceRoot, 'staging', 'patent-case')
  }

  /**
   * Persist one immutable reservation before the exact object can appear in the shared package.
   * @param matterId - Matter receiving the object.
   * @param operationId - Local operation that owns the pending object.
   * @param digest - Exact content digest being reserved.
   */
  async reserve(matterId: MatterId, operationId: OperationId, digest: Digest): Promise<void> {
    const reservation: ObjectReservation = { schemaVersion: 1, matterId, operationId, digest }
    const text = canonicalizeJson(reservation)
    const path = this.path(matterId, operationId, digest)
    if (await publishImmutableFile(path, text, this.stagingDir)) return
    let existing: string
    try {
      existing = await readFile(path, 'utf8')
    } catch (error) {
      /* v8 ignore next -- the just-observed reservation can only disappear through a concurrent OS failure. */
      throw new PatentCaseProtocolError('OPERATION_OUTCOME_UNKNOWN', '对象预留发布后无法回读', { cause: error })
    }
    if (existing !== text) {
      throw new PatentCaseProtocolError('OPERATION_OUTCOME_UNKNOWN', '对象预留与既有设备本地记录不一致')
    }
  }

  /**
   * Read every exact reservation for one matter, rejecting damaged local state.
   * @param matterId - Matter whose pending and historical reservations are requested.
   * @returns Parsed reservations; an absent directory means none were recorded yet.
   */
  async list(matterId: MatterId): Promise<readonly ObjectReservation[]> {
    const directory = join(this.root, matterId)
    let entries: Dirent[]
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch (error) {
      if (isENOENT(error)) return []
      throw new PatentCaseProtocolError('OPERATION_OUTCOME_UNKNOWN', '无法读取对象预留目录', { cause: error })
    }
    const reservations: ObjectReservation[] = []
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) {
        throw new PatentCaseProtocolError('OPERATION_OUTCOME_UNKNOWN', `对象预留目录包含无法识别的条目：${entry.name}`)
      }
      let parsed: ObjectReservation
      try {
        const result = reservationSchema.safeParse(parseCaseJson(await readFile(join(directory, entry.name), 'utf8')))
        if (!result.success) throw result.error
        parsed = result.data
      } catch (error) {
        throw new PatentCaseProtocolError('OPERATION_OUTCOME_UNKNOWN', `对象预留 ${entry.name} 已损坏`, { cause: error })
      }
      if (parsed.matterId !== matterId) {
        throw new PatentCaseProtocolError('OPERATION_OUTCOME_UNKNOWN', `对象预留 ${entry.name} 的 Matter 不匹配`)
      }
      reservations.push(parsed)
    }
    return reservations.sort((left, right) => canonicalizeJson(left).localeCompare(canonicalizeJson(right)))
  }

  private path(matterId: MatterId, operationId: OperationId, digest: Digest): string {
    return join(this.root, matterId, `${operationId}-${digestHex(digest)}.json`)
  }
}

/** Device-local exact-byte recovery copies are outside the shared package and never auto-cleaned. */
export class LocalCaseQuarantineStore {
  /** @param deviceRoot - Resolved application-private root shared by official hosts. */
  constructor(private readonly deviceRoot: string) {}

  /**
   * Retain one complete object copy without changing or removing the shared package entry.
   * @param matterId - Matter that owns the recovery copy.
   * @param digest - Exact content digest named by the object path.
   * @param bytes - Complete object bytes verified by the caller.
   * @returns Whether this call created the immutable local recovery copy.
   */
  async put(matterId: MatterId, digest: Digest, bytes: Uint8Array): Promise<CaseQuarantineWriteResult> {
    if (contentDigest(bytes) !== digest) {
      throw new PatentCaseProtocolError('CONTENT_CORRUPT', `隔离对象 ${digest} 的字节与摘要不符`)
    }
    const path = this.path(matterId, digest)
    const stagingDir = join(this.deviceRoot, 'staging', 'patent-case')
    if (await publishImmutableFile(path, bytes, stagingDir)) return { digest, status: 'written' }
    let existing: Uint8Array
    try {
      existing = await readFile(path)
    } catch (error) {
      /* v8 ignore next -- the just-observed recovery copy can only disappear through a concurrent OS failure. */
      throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', `无法回读隔离恢复副本 ${digest}`, { cause: error })
    }
    if (contentDigest(existing) !== digest) {
      throw new PatentCaseProtocolError('CONTENT_CORRUPT', `隔离恢复副本 ${digest} 已损坏`)
    }
    return { digest, status: 'existing' }
  }

  /**
   * Inspect local recovery copies without deleting or moving them.
   * @param matterId - Matter whose recovery copies are listed.
   * @returns Valid and corrupt entries sorted by exact digest.
   */
  async list(matterId: MatterId): Promise<readonly QuarantineEntry[]> {
    const entries: QuarantineEntry[] = []
    await this.collectDirectory(matterId, entries)
    return entries.sort((left, right) => left.digest.localeCompare(right.digest))
  }

  /**
   * Compute the stable local recovery path for one exact object digest.
   * @param matterId - Matter that owns the object.
   * @param digest - Exact content digest.
   * @returns Absolute device-local path outside the shared package.
   */
  path(matterId: MatterId, digest: Digest): string {
    const hex = digestHex(digest)
    return join(this.deviceRoot, 'quarantine', 'patent-case', matterId, 'objects', 'sha256', hex.slice(0, 2), hex.slice(2))
  }

  private async collectDirectory(matterId: MatterId, entries: QuarantineEntry[]): Promise<void> {
    const directory = join(this.deviceRoot, 'quarantine', 'patent-case', matterId, 'objects', 'sha256')
    let shards: Dirent[]
    try {
      shards = await readdir(directory, { withFileTypes: true })
    } catch (error) {
      if (isENOENT(error)) return
      throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', '无法读取隔离恢复目录', { cause: error })
    }
    for (const shard of shards) {
      if (!shard.isDirectory() || !OBJECT_SHARD.test(shard.name)) continue
      const shardDirectory = join(directory, shard.name)
      for (const object of await readdir(shardDirectory, { withFileTypes: true })) {
        if (!object.isFile() || !OBJECT_NAME.test(object.name)) continue
        const digest = brandString<Digest>(`sha256:${shard.name}${object.name}`)
        const bytes = await readFile(join(shardDirectory, object.name))
        entries.push({ digest, status: contentDigest(bytes) === digest ? 'valid' : 'corrupt' })
      }
    }
  }
}

function completedOperationIds(
  results: readonly StoredOperationResult[],
  projection: PatentCaseProjection,
): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const result of results) {
    const state = projection.records.find(item => item.id === result.recordId)
    if (state?.status !== 'valid') continue
    if (result.kind === 'candidate' && state.record.kind === 'case.candidate') ids.add(result.operationId)
    if (result.kind === 'commit' && state.record.kind === 'case.commit') {
      const commit = projection.commits.find(item => item.recordId === result.recordId)
      /* v8 ignore next -- The host writer records only ready commits; an unready result must remain active. */
      if (commit?.status === 'ready') ids.add(result.operationId)
    }
  }
  return ids
}

function assertMaintenanceProjectionComplete(projection: PatentCaseProjection): void {
  for (const item of projection.records) {
    if (item.status === 'unsupported') {
      throw new PatentCaseProtocolError('FORMAT_UNSUPPORTED', `记录 ${item.id} 需要当前宿主不支持的能力，不能判断对象是否受保护`)
    }
    if (item.status === 'invalid') {
      throw new PatentCaseProtocolError(item.code, `记录 ${item.id} 无效，不能判断对象是否受保护：${item.message}`)
    }
  }
  const securityIssue = projection.securityIssues[0]
  if (securityIssue !== undefined) {
    throw new PatentCaseProtocolError(securityIssue.code, `案件投影存在安全问题，不能判断对象是否受保护：${securityIssue.message}`)
  }
}

/**
 * Partition reservations into operations that have not published a valid record and completed ones.
 * @param reservations - Device-local exact reservations for one matter.
 * @param projection - Authoritative projection from the same package snapshot.
 * @param results - Complete device-local operation result references.
 * @returns Active and released reservations without deleting either record.
 */
export function partitionCaseObjectReservations(
  reservations: readonly ObjectReservation[],
  projection: PatentCaseProjection,
  results: readonly StoredOperationResult[],
): { readonly active: readonly ObjectReservation[]; readonly released: readonly ObjectReservation[] } {
  const recorded = completedOperationIds(results, projection)
  return {
    active: reservations.filter(item => !recorded.has(item.operationId)),
    released: reservations.filter(item => recorded.has(item.operationId)),
  }
}

/**
 * Derive the read-only maintenance preview from one authoritative snapshot and device-local state.
 * @param snapshot - Exact package files read without consulting a derived index.
 * @param projection - Projection derived from that same snapshot.
 * @param reservations - Exact local operation reservations.
 * @param recovery - Exact-byte local recovery entries.
 * @param results - Complete device-local operation result references.
 * @returns Object classifications and protection reasons for UI review before explicit actions.
 */
export function summarizeCaseMaintenance(
  snapshot: CasePackageSnapshot,
  projection: PatentCaseProjection,
  reservations: readonly ObjectReservation[],
  recovery: readonly QuarantineEntry[],
  results: readonly StoredOperationResult[],
): CaseMaintenancePreview {
  assertMaintenanceProjectionComplete(projection)
  const partition = partitionCaseObjectReservations(reservations, projection, results)
  const active = new Set(partition.active.map(item => item.digest))
  const validRecovery = new Set(recovery.filter(item => item.status === 'valid').map(item => item.digest))
  const contentStatus = new Map(projection.contents.map(item => [item.digest, item.status]))
  const objects = snapshot.contents.map((stored): CaseMaintenanceObject => {
    const exact = contentDigest(stored.bytes) === stored.digest
    if (!exact) {
      return {
        digest: stored.digest,
        byteLength: stored.bytes.byteLength,
        state: 'corrupt',
        protectedBy: ['content-mismatch'],
        quarantined: validRecovery.has(stored.digest),
      }
    }
    const status = contentStatus.get(stored.digest)
    if (status === 'cleared') {
      return {
        digest: stored.digest,
        byteLength: stored.bytes.byteLength,
        state: 'cleared',
        protectedBy: ['history'],
        quarantined: validRecovery.has(stored.digest),
      }
    }
    if (status !== undefined) {
      return {
        digest: stored.digest,
        byteLength: stored.bytes.byteLength,
        state: 'referenced',
        protectedBy: ['history'],
        quarantined: validRecovery.has(stored.digest),
      }
    }
    return {
      digest: stored.digest,
      byteLength: stored.bytes.byteLength,
      state: 'unreferenced',
      protectedBy: active.has(stored.digest) ? ['active-operation'] : [],
      quarantined: validRecovery.has(stored.digest),
    }
  })
  const validRecoveryDigests = recovery.filter(item => item.status === 'valid').map(item => item.digest)
  return {
    matterId: snapshot.matterId,
    objects,
    reservations: { active: partition.active.length, released: partition.released.length },
    recovery: {
      objects: validRecoveryDigests.length,
      corrupt: recovery.filter(item => item.status === 'corrupt').length,
      digests: validRecoveryDigests.sort((left, right) => left.localeCompare(right)),
    },
  }
}

function storedContent(snapshot: CasePackageSnapshot, digest: Digest): CasePackageContent {
  const content = snapshot.contents.find(item => item.digest === digest)
  if (content === undefined) {
    throw new PatentCaseProtocolError('REFERENCE_MISSING', `案件包中不存在对象 ${digest}`)
  }
  if (contentDigest(content.bytes) !== digest) {
    throw new PatentCaseProtocolError('CONTENT_CORRUPT', `案件对象 ${digest} 的字节与摘要不符`)
  }
  return content
}

/**
 * Copy explicit unreferenced objects to local recovery storage without touching the package.
 * @param snapshot - Exact package snapshot read under the matter write lock.
 * @param projection - Projection from that same snapshot.
 * @param reservations - Device-local exact reservations.
 * @param quarantine - Device-local recovery store.
 * @param digests - Explicitly selected sorted unique object digests.
 * @param results - Complete device-local operation result references.
 * @returns New or already existing recovery entries.
 */
export async function quarantineUnreferencedObjects(
  snapshot: CasePackageSnapshot,
  projection: PatentCaseProjection,
  reservations: readonly ObjectReservation[],
  quarantine: LocalCaseQuarantineStore,
  digests: readonly Digest[],
  results: readonly StoredOperationResult[],
): Promise<QuarantineCaseObjectsResult> {
  assertMaintenanceProjectionComplete(projection)
  const contents = new Map(projection.contents.map(item => [item.digest, item.status]))
  const active = new Set(partitionCaseObjectReservations(reservations, projection, results).active.map(item => item.digest))
  const selected = digests.map((digest): CasePackageContent => {
    const content = storedContent(snapshot, digest)
    const status = contents.get(digest)
    if (status === 'cleared') {
      throw new PatentCaseProtocolError('CONTENT_CLEARED', `对象 ${digest} 已由清除记录标记，不能再次隔离为待处理对象`)
    }
    if (status !== undefined) {
      throw new PatentCaseProtocolError('RECORD_INVALID', `对象 ${digest} 仍被案件记录引用，不能作为未引用对象隔离`)
    }
    if (active.has(digest)) {
      throw new PatentCaseProtocolError('CONCURRENT_WRITE', `对象 ${digest} 仍由本机活动操作预留`)
    }
    return content
  })
  const quarantined: CaseQuarantineWriteResult[] = []
  for (const content of selected) {
    quarantined.push(await quarantine.put(snapshot.matterId, content.digest, content.bytes))
  }
  return { matterId: snapshot.matterId, quarantined }
}

type ClearingRecord = Extract<CoreCaseRecord, { kind: 'case.clearing' }>

function clearingRecord(intent: OperationIntent, request: ClearCaseObjectsRequest): ClearingRecord {
  const candidate: unknown = {
    schemaVersion: 1,
    kind: 'case.clearing',
    createdAt: request.effectiveAt,
    producer: {
      kind: 'human',
      id: 'patent-case-maintenance',
      actorName: intent.principal.actorId,
      actorId: intent.principal.actorId,
      deviceId: intent.principal.deviceId,
    },
    body: {
      clearingId: request.clearingId,
      operationId: intent.operationId,
      objectDigests: request.objectDigests,
      reason: request.reason,
      effectiveAt: request.effectiveAt,
      authorizedBy: intent.principal.actorId,
    },
  }
  const record = validateRecord(candidate)
  return record as ClearingRecord
}

function existingClearing(projection: PatentCaseProjection, record: ClearingRecord): {
  readonly matching?: Digest
  readonly conflicting?: Digest
} {
  const expected = canonicalDigest(record)
  for (const item of projection.records) {
    if (item.status !== 'valid' || item.record.kind !== 'case.clearing') continue
    const sameOperation = item.record.body.operationId === record.body.operationId
    const sameClearing = item.record.body.clearingId === record.body.clearingId
    if (!sameOperation && !sameClearing) continue
    const id = brandString<Digest>(item.id)
    if (id === expected) return { matching: id }
    return { conflicting: id }
  }
  return {}
}

async function removeExactObject(pkg: LocalCasePackage, digest: Digest): Promise<boolean> {
  const hex = digestHex(digest)
  const segments = ['objects', 'sha256', hex.slice(0, 2), hex.slice(2)]
  let current = pkg.root
  for (const [index, segment] of segments.entries()) {
    current = join(current, segment)
    let metadata
    try {
      metadata = await lstat(current)
    } catch (error) {
      /* v8 ignore next 3 -- Absence is idempotent; other lstat failures cannot be induced without an inaccessible package. */
      if (isENOENT(error)) return false
      /* v8 ignore next -- other lstat failures cannot be induced without an inaccessible package. */
      throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', `无法检查案件对象路径 ${digest}`, { cause: error })
    }
    if (index < segments.length - 1 && !metadata.isDirectory()) {
      throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', `案件对象目录 ${current} 不是真实目录`)
    }
    if (index === segments.length - 1 && !metadata.isFile()) {
      throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', `案件对象 ${digest} 不是普通文件`)
    }
  }
  try {
    await unlink(current)
    return true
  } catch (error) {
    /* v8 ignore next -- unlink can only lose a race after the preceding regular-file check. */
    if (isENOENT(error)) return false
    /* v8 ignore next -- unlink errors other than disappearance cannot be induced without an inaccessible package. */
    throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', `无法移除案件对象 ${digest}`, { cause: error })
  }
}

/**
 * Publish immutable clearing history and remove only exact validated package objects under lock.
 * @param pkg - Anchored writable matter package handle.
 * @param snapshot - Exact package snapshot read under the matter write lock.
 * @param projection - Projection from that same snapshot.
 * @param reservations - Device-local exact reservations.
 * @param quarantine - Device-local recovery store that retains copies before removal.
 * @param intent - Host-minted operation intent supplying trusted operation and actor identity.
 * @param request - Validated explicit clearing request.
 * @param results - Complete device-local operation result references.
 * @returns Published or replayed clearing identity and exact removals from this call.
 */
export async function clearExactCaseObjects(
  pkg: LocalCasePackage,
  snapshot: CasePackageSnapshot,
  projection: PatentCaseProjection,
  reservations: readonly ObjectReservation[],
  quarantine: LocalCaseQuarantineStore,
  intent: OperationIntent,
  request: ClearCaseObjectsRequest,
  results: readonly StoredOperationResult[],
): Promise<ClearCaseObjectsResult> {
  assertMaintenanceProjectionComplete(projection)
  const record = clearingRecord(intent, request)
  const recordId = canonicalDigest(record)
  const existing = existingClearing(projection, record)
  if (existing.conflicting !== undefined) {
    throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', '清除操作编号或清除记录编号已绑定另一份不可变记录')
  }
  const replay = existing.matching !== undefined
  const active = new Set(partitionCaseObjectReservations(reservations, projection, results).active.map(item => item.digest))
  const contents = new Map(projection.contents.map(item => [item.digest, item.status]))
  const recovery = new Map((await quarantine.list(snapshot.matterId)).map(item => [item.digest, item.status]))

  if (!replay) {
    for (const digest of request.objectDigests) {
      storedContent(snapshot, digest)
      if (contents.get(digest) === 'cleared') {
        throw new PatentCaseProtocolError('CONTENT_CLEARED', `对象 ${digest} 已存在清除记录`)
      }
      if (active.has(digest)) {
        throw new PatentCaseProtocolError('CONCURRENT_WRITE', `对象 ${digest} 仍由本机活动操作预留`)
      }
    }
  }

  const quarantined: CaseQuarantineWriteResult[] = []
  for (const digest of request.objectDigests) {
    const stored = snapshot.contents.find(item => item.digest === digest)
    if (stored !== undefined) {
      if (active.has(digest)) {
        throw new PatentCaseProtocolError('CONCURRENT_WRITE', `对象 ${digest} 仍由本机活动操作预留`)
      }
      const exact = contentDigest(stored.bytes) === digest
      if (!exact && recovery.get(digest) !== 'valid') {
        throw new PatentCaseProtocolError('CONTENT_CORRUPT', `对象 ${digest} 已损坏且没有可核验的隔离恢复副本`)
      }
      if (exact) quarantined.push(await quarantine.put(snapshot.matterId, digest, stored.bytes))
    }
  }

  if (!replay) await pkg.putRecord(record)
  const removed: Digest[] = []
  for (const digest of request.objectDigests) {
    if (await removeExactObject(pkg, digest)) removed.push(digest)
  }
  return {
    status: replay ? 'replayed' : 'cleared',
    clearingId: request.clearingId,
    recordId,
    quarantined,
    removed,
  }
}
