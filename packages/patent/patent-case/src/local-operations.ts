import { randomBytes } from 'node:crypto'
import { link, mkdir, open, readFile, rm, type FileHandle } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import type { Branded } from '@deepseek-ai/dsh-brand'
import { isEEXIST, isENOENT } from '@deepseek-ai/dsh-value'
import { canonicalizeJson, parseCaseJson } from './canonical-json.ts'
import { PatentCaseProtocolError } from './error.ts'
import { resolveOperationIntent, validateOperationIntent, validateOperationStartRequest } from './operation-intent.ts'
import type {
  ActorId,
  DeviceId,
  Digest,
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

const resultRefSchema: z.ZodType<OperationResultRef> = z.object({
  kind: z.enum(['candidate', 'commit']),
  recordId: digestSchema,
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
  if (!parsed.success) throw new Error(schemaText(parsed.error))
  return parsed.data
}

function parseResultRecordText(text: string): OperationResultRecord {
  const parsed = resultRecordSchema.safeParse(parseCaseJson(text))
  if (!parsed.success) throw new Error(schemaText(parsed.error))
  return parsed.data
}

async function bestEffortDirectorySync(path: string): Promise<void> {
  try {
    const handle = await open(path, 'r')
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
  } catch (directorySyncError) {
    /* v8 ignore next -- Windows cannot open directory handles; the linked immutable file is already complete. */
    void directorySyncError // The immutable file is linked; Windows may refuse directory fsync.
  }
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
    if (await this.publishExclusive(path, canonicalizeJson(incoming))) {
      return { intent: incoming, status: 'started' }
    }
    const raced = await this.readRequiredIntent(path)
    const resolution = resolveOperationIntent(incoming, raced)
    return { intent: (resolution as Extract<typeof resolution, { status: 'replay' }>).intent, status: 'replayed' }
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
    const parsed = resultRefSchema.safeParse(result)
    if (!parsed.success) {
      throw new PatentCaseProtocolError('RECORD_INVALID', schemaText(parsed.error), { cause: parsed.error })
    }
    const record: OperationResultRecord = {
      schemaVersion: 1,
      operationId: intent.operationId,
      requestDigest: intent.requestDigest,
      kind: parsed.data.kind,
      recordId: parsed.data.recordId,
    }
    const path = this.resultPath(intent.operationId)
    if (await this.publishExclusive(path, canonicalizeJson(record))) {
      return { status: 'recorded', result: parsed.data }
    }
    const existing = await this.readRequiredResultRecord(intent.operationId)
    assertResultMatchesIntent(existing, intent)
    if (existing.kind !== parsed.data.kind || existing.recordId !== parsed.data.recordId) {
      throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', `操作 ${intent.operationId} 已绑定另一结果，拒绝改写`)
    }
    return { status: 'replayed', result: parsed.data }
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
    if (await this.publishExclusive(this.devicePath, canonicalizeJson(candidate))) return candidate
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

  private async publishExclusive(path: string, content: string): Promise<boolean> {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await mkdir(this.stagingDir, { recursive: true, mode: 0o700 })
    const temporary = join(this.stagingDir, `${process.pid}-${randomBytes(16).toString('hex')}.tmp`)
    try {
      const handle: FileHandle = await open(temporary, 'wx', 0o600)
      try {
        await handle.writeFile(content, 'utf8')
        await handle.sync()
      } finally {
        await handle.close()
      }
      try {
        await link(temporary, path)
      } catch (error) {
        /* v8 ignore next 2 -- non-EEXIST is an external filesystem failure that must propagate unchanged. */
        if (!isEEXIST(error)) throw error
        return false
      }
      await bestEffortDirectorySync(dirname(path))
      return true
    } finally {
      await rm(temporary, { force: true })
    }
  }
}
