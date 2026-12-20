import { randomBytes } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import type { Branded } from '@deepseek-ai/dsh-brand'
import { isENOENT } from '@deepseek-ai/dsh-value'
import { canonicalizeJson, parseCaseJson } from './canonical-json.ts'
import { PatentCaseProtocolError } from './error.ts'
import { publishImmutableFile } from './immutable-file.ts'
import {
  resolveOperationIntent,
  validateOperationIntent,
  validateOperationResultRef,
  validateOperationStartRequest,
} from './operation-intent.ts'
import type {
  ActorId,
  DeviceId,
  Digest,
  OperationId,
  OperationIntent,
  OperationResultRef,
  RecordedOperationResult,
} from './types.ts'

interface DeviceRecord {
  readonly schemaVersion: 1
  readonly deviceId: DeviceId
  readonly actorId: ActorId
  readonly actorName: string
}

interface OperationResultRecord {
  readonly schemaVersion: 1
  readonly operationId: OperationIntent['operationId']
  readonly requestDigest: Digest
  readonly kind: OperationResultRef['kind']
  readonly recordId: Digest
}

/** One device-local operation result reference read from the immutable result journal. */
export interface StoredOperationResult {
  readonly operationId: OperationId
  readonly kind: OperationResultRef['kind']
  readonly recordId: Digest
}

function brandedId<T extends Branded<string>>(prefix: string): z.ZodType<T> {
  return z.string().regex(new RegExp(`^${prefix}_[0-9a-f]{32}$`)).transform(value => value as T)
}

const digestSchema: z.ZodType<Digest> = z.string()
  .regex(/^sha256:[0-9a-f]{64}$/)
  .transform(value => value as Digest)

const deviceRecordSchema: z.ZodType<DeviceRecord> = z.object({
  schemaVersion: z.literal(1),
  deviceId: brandedId<DeviceId>('device'),
  actorId: brandedId<ActorId>('actor'),
  actorName: z.string().min(1),
}).strict()

const resultRecordSchema: z.ZodType<OperationResultRecord> = z.object({
  schemaVersion: z.literal(1),
  operationId: brandedId<OperationIntent['operationId']>('operation'),
  requestDigest: digestSchema,
  kind: z.enum(['candidate', 'commit']),
  recordId: digestSchema,
}).strict()

function unknownState(message: string, options?: ErrorOptions): PatentCaseProtocolError {
  return new PatentCaseProtocolError('OPERATION_OUTCOME_UNKNOWN', message, options)
}

function assertResultMatchesIntent(record: OperationResultRecord, intent: OperationIntent): void {
  if (record.operationId !== intent.operationId || record.requestDigest !== intent.requestDigest) {
    throw unknownState('操作结果与持久意图不匹配')
  }
}

function randomTextId(prefix: string): string {
  return `${prefix}_${randomBytes(16).toString('hex')}`
}

function schemaText(error: z.ZodError): string {
  return error.issues.map(issue => `${issue.path.length === 0 ? '<root>' : issue.path.join('.')}: ${issue.message}`).join('; ')
}

function parseDeviceText(text: string): DeviceRecord {
  const parsed = deviceRecordSchema.safeParse(parseCaseJson(text))
  if (!parsed.success) throw unknownState(schemaText(parsed.error), { cause: parsed.error })
  return parsed.data
}

function parseResultRecordText(text: string): OperationResultRecord {
  const parsed = resultRecordSchema.safeParse(parseCaseJson(text))
  if (!parsed.success) throw unknownState(schemaText(parsed.error), { cause: parsed.error })
  return parsed.data
}

/**
 * Device-local immutable operation journal shared by official hosts using the same data root.
 * @remarks This class owns only operation intents and their single result reference; it does not
 * persist case packages, indexes, or locks.
 */
export class LocalOperationJournal {
  private readonly devicePath: string
  private readonly intentDir: string
  private readonly resultDir: string
  private readonly stagingDir: string

  /**
   * @param root - Resolved absolute application-private device root.
   */
  constructor(root: string) {
    this.devicePath = join(root, 'device.json')
    this.intentDir = join(root, 'operations', 'intents')
    this.resultDir = join(root, 'operations', 'results')
    this.stagingDir = join(root, 'operations', 'staging')
  }

  /**
   * Create or replay one immutable device-local operation intent.
   * @param request - Untrusted operation fields without a caller-supplied principal.
   * @returns The stored intent and whether this call created or replayed it.
   */
  async begin(request: unknown): Promise<{ readonly intent: OperationIntent; readonly status: 'started' | 'replayed' }> {
    const start = validateOperationStartRequest(request)
    const device = await this.device()
    const incoming = validateOperationIntent({
      schemaVersion: 1,
      operationId: start.operationId,
      requestDigest: start.requestDigest,
      principal: { actorId: device.actorId, deviceId: device.deviceId },
      matterId: start.matterId,
      projectId: start.projectId,
      baseRevisions: start.baseRevisions,
      restrictionGeneration: start.restrictionGeneration,
      action: start.action,
    })
    const path = this.intentPath(incoming.operationId)
    const existing = await this.readIntent(path)
    if (existing !== undefined) {
      const resolution = resolveOperationIntent(incoming, existing)
      return { intent: (resolution as Extract<typeof resolution, { status: 'replay' }>).intent, status: 'replayed' }
    }
    if (await publishImmutableFile(path, canonicalizeJson(incoming), this.stagingDir)) {
      return { intent: incoming, status: 'started' }
    }
    const raced = await this.readRequiredIntent(path)
    const resolution = resolveOperationIntent(incoming, raced)
    return { intent: (resolution as Extract<typeof resolution, { status: 'replay' }>).intent, status: 'replayed' }
  }

  /**
   * Read or initialize the local display identity used for official immutable records.
   * @returns The operating-system account name stored in this device's identity file.
   */
  async actorName(): Promise<string> {
    return (await this.device()).actorName
  }

  /**
   * Read the immutable result reference for one authenticated operation intent.
   * @param intent - Intent bound to a host-minted context.
   * @returns The stored candidate or commit reference, or `undefined` before a result is recorded.
   */
  async readResult(intent: OperationIntent): Promise<OperationResultRef | undefined> {
    const record = await this.readResultRecord(intent.operationId)
    if (record === undefined) return undefined
    assertResultMatchesIntent(record, intent)
    return { kind: record.kind, recordId: record.recordId }
  }

  /**
   * Publish one immutable result reference, or replay the identical previously published reference.
   * @param intent - Intent bound to a host-minted context.
   * @param result - Untrusted candidate or commit reference to publish.
   * @returns Recorded or replayed status with the stored reference.
   */
  async recordResult(intent: OperationIntent, result: unknown): Promise<RecordedOperationResult> {
    const parsed = validateOperationResultRef(result)
    const record: OperationResultRecord = {
      schemaVersion: 1,
      operationId: intent.operationId,
      requestDigest: intent.requestDigest,
      kind: parsed.kind,
      recordId: parsed.recordId,
    }
    const path = this.resultPath(intent.operationId)
    if (await publishImmutableFile(path, canonicalizeJson(record), this.stagingDir)) {
      return { status: 'recorded', result: parsed }
    }
    const existing = await this.readRequiredResultRecord(intent.operationId)
    assertResultMatchesIntent(existing, intent)
    if (existing.kind !== parsed.kind || existing.recordId !== parsed.recordId) {
      throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', `操作 ${intent.operationId} 已绑定另一结果，拒绝改写`)
    }
    return { status: 'replayed', result: parsed }
  }

  /**
   * List every complete operation result reference without treating missing directories as corruption.
   * @returns Parsed operation results sorted by operation id; a corrupt entry fails closed.
   */
  async listResults(): Promise<readonly StoredOperationResult[]> {
    let entries: Dirent[]
    try {
      entries = await readdir(this.resultDir, { withFileTypes: true })
    } catch (error) {
      if (isENOENT(error)) return []
      throw unknownState('无法读取设备本地操作结果目录', { cause: error })
    }
    const results: StoredOperationResult[] = []
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) {
        throw unknownState(`设备本地操作结果目录包含无法识别的条目：${entry.name}`)
      }
      let record: OperationResultRecord
      try {
        record = parseResultRecordText(await readFile(join(this.resultDir, entry.name), 'utf8'))
      } catch (error) {
        throw unknownState(`操作结果 ${entry.name} 已损坏`, { cause: error })
      }
      if (entry.name !== `${record.operationId}.json`) {
        throw unknownState(`操作结果 ${entry.name} 的文件名与操作编号不一致`)
      }
      results.push({ operationId: record.operationId, kind: record.kind, recordId: record.recordId })
    }
    return results.sort((left, right) => left.operationId.localeCompare(right.operationId))
  }

  private intentPath(operationId: OperationIntent['operationId']): string {
    return join(this.intentDir, `${operationId}.json`)
  }

  private resultPath(operationId: OperationIntent['operationId']): string {
    return join(this.resultDir, `${operationId}.json`)
  }

  private async readOptional(path: string): Promise<string | undefined> {
    try {
      return await readFile(path, 'utf8')
    } catch (error) {
      if (isENOENT(error)) return undefined
      throw unknownState('无法读取设备本地操作文件', { cause: error })
    }
  }

  private async device(): Promise<DeviceRecord> {
    const existing = await this.readDevice()
    if (existing !== undefined) return existing
    const candidate: DeviceRecord = {
      schemaVersion: 1,
      deviceId: randomTextId('device') as DeviceId,
      actorId: randomTextId('actor') as ActorId,
      actorName: userInfo().username,
    }
    if (await publishImmutableFile(this.devicePath, canonicalizeJson(candidate), this.stagingDir)) return candidate
    return this.readRequired(this.devicePath, parseDeviceText, '设备标识发布后无法回读')
  }

  private async readDevice(): Promise<DeviceRecord | undefined> {
    const text = await this.readOptional(this.devicePath)
    if (text === undefined) return undefined
    try {
      return parseDeviceText(text)
    } catch (error) {
      throw unknownState('设备标识文件损坏，无法确定受信任设备身份', { cause: error })
    }
  }

  private async readIntent(path: string): Promise<OperationIntent | undefined> {
    const text = await this.readOptional(path)
    if (text === undefined) return undefined
    try {
      return validateOperationIntent(parseCaseJson(text))
    } catch (error) {
      throw unknownState('操作意图文件损坏，操作结果无法确定', { cause: error })
    }
  }

  private async readRequiredIntent(path: string): Promise<OperationIntent> {
    return this.readRequired(
      path,
      text => validateOperationIntent(parseCaseJson(text)),
      '操作意图发布后无法回读',
    )
  }

  private async readResultRecord(operationId: OperationIntent['operationId']): Promise<OperationResultRecord | undefined> {
    const text = await this.readOptional(this.resultPath(operationId))
    if (text === undefined) return undefined
    try {
      return parseResultRecordText(text)
    } catch (error) {
      throw unknownState('操作结果文件损坏，操作结果无法确定', { cause: error })
    }
  }

  private async readRequiredResultRecord(operationId: OperationIntent['operationId']): Promise<OperationResultRecord> {
    return this.readRequired(
      this.resultPath(operationId),
      parseResultRecordText,
      '操作结果发布后无法回读',
    )
  }

  private async readRequired<T>(path: string, parse: (text: string) => T, message: string): Promise<T> {
    try {
      return parse(await readFile(path, 'utf8'))
    } catch (error) {
      throw unknownState(message, { cause: error })
    }
  }
}
