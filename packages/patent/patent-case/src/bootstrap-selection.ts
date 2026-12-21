import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { isENOENT } from '@deepseek-ai/dsh-value'
import { canonicalizeJson, parseCaseJson } from './canonical-json.ts'
import { PatentCaseProtocolError } from './error.ts'
import { publishImmutableFile } from './immutable-file.ts'
import type {
  BootstrapBody,
  Digest,
  MatterId,
  OperationId,
  PatentCaseProjection,
  RecordProducer,
} from './types.ts'

const MATTER_ID = /^matter_[0-9a-f]{32}$/
const DIGEST = /^sha256:[0-9a-f]{64}$/

/** Summary of one immutable initialization record in a case package. */
export interface CaseBootstrapSummary {
  readonly recordId: Digest
  readonly createdAt: string
  readonly operationId: OperationId
  readonly source: BootstrapBody['source']
  readonly producer: RecordProducer
  readonly primary: boolean
}

/** Device-local primary initialization selection alongside every bootstrap record. */
export interface CaseBootstrapListing {
  readonly matterId: MatterId
  readonly bootstraps: readonly CaseBootstrapSummary[]
  readonly primaryBootstrapId: Digest | null
  readonly requiresPrimarySelection: boolean
}

/** Result of recording the local primary initialization choice. */
export interface SelectPrimaryBootstrapResult {
  readonly matterId: MatterId
  readonly bootstrapId: Digest
  readonly status: 'selected' | 'existing'
}

interface PrimaryBootstrapBinding {
  readonly schemaVersion: 1
  readonly matterId: MatterId
  readonly bootstrapId: Digest
}

const bindingSchema: z.ZodType<PrimaryBootstrapBinding> = z.object({
  schemaVersion: z.literal(1),
  matterId: z.string().regex(MATTER_ID).transform(value => value as MatterId),
  bootstrapId: z.string().regex(DIGEST).transform(value => value as Digest),
}).strict()

function unknownState(message: string, cause?: unknown): PatentCaseProtocolError {
  return new PatentCaseProtocolError(
    'OPERATION_OUTCOME_UNKNOWN',
    message,
    cause === undefined ? undefined : { cause },
  )
}

function parseBinding(text: string): PrimaryBootstrapBinding {
  let value: unknown
  try {
    value = parseCaseJson(text)
  } catch (error) {
    throw unknownState('主初始化记录绑定不是有效 JSON', error)
  }
  const parsed = bindingSchema.safeParse(value)
  if (!parsed.success) throw unknownState('主初始化记录绑定格式无效', parsed.error)
  return parsed.data
}

/**
 * Read and create the device-local selection of one primary initialization record.
 * The selection lives under `bindings/bootstraps` and never enters the portable package.
 */
export class LocalPrimaryBootstrapStore {
  private readonly bindingDir: string
  private readonly stagingDir: string

  /** @param deviceRoot - Shared application-private device root. */
  constructor(deviceRoot: string) {
    this.bindingDir = join(resolve(deviceRoot), 'bindings', 'bootstraps')
    this.stagingDir = join(resolve(deviceRoot), 'staging', 'patent-case')
  }

  /**
   * Read this device's selected primary bootstrap record.
   * @param matterId - Validated matter identity.
   * @returns Selected bootstrap digest, or `undefined` when no selection exists.
   */
  async read(matterId: MatterId): Promise<Digest | undefined> {
    let text: string
    try {
      text = await readFile(this.bindingPath(matterId), 'utf8')
    } catch (error) {
      if (isENOENT(error)) return undefined
      throw unknownState(`案件 ${matterId} 的主初始化记录绑定无法读取`, error)
    }
    const binding = parseBinding(text)
    if (binding.matterId !== matterId) {
      throw unknownState(`主初始化记录绑定属于另一 Matter ${binding.matterId}`)
    }
    return binding.bootstrapId
  }

  /**
   * Persist the first selected primary bootstrap for a matter without modifying the package.
   * @param matterId - Validated matter identity.
   * @param bootstrapId - Validated bootstrap record digest.
   * @returns Whether this call created or found the same selection.
   */
  async select(matterId: MatterId, bootstrapId: Digest): Promise<'selected' | 'existing'> {
    if (!MATTER_ID.test(matterId) || !DIGEST.test(bootstrapId)) {
      throw new PatentCaseProtocolError('RECORD_INVALID', '主初始化记录绑定需要有效的 MatterId 与 bootstrap 摘要')
    }
    const binding: PrimaryBootstrapBinding = { schemaVersion: 1, matterId, bootstrapId }
    if (await publishImmutableFile(this.bindingPath(matterId), canonicalizeJson(binding), this.stagingDir)) {
      return 'selected'
    }
    const existing = await this.read(matterId)
    if (existing === bootstrapId) return 'existing'
    throw new PatentCaseProtocolError(
      'WORKSPACE_CONFLICT',
      `案件 ${matterId} 已在本机选择另一主初始化记录，不能自动替换`,
    )
  }

  private bindingPath(matterId: MatterId): string {
    return join(this.bindingDir, `${matterId}.json`)
  }
}

/**
 * Build the public bootstrap listing from one validated projection and local selection.
 * @param matterId - Matter whose package was projected.
 * @param projection - Projection of the complete immutable package.
 * @param primaryBootstrapId - Device-local selected bootstrap digest, if any.
 * @returns Every valid bootstrap in stable record-id order with the selection state.
 */
export function listValidBootstraps(
  matterId: MatterId,
  projection: PatentCaseProjection,
  primaryBootstrapId: Digest | undefined,
): CaseBootstrapListing {
  const valid = projection.records.flatMap((item) => {
    if (item.status !== 'valid' || item.record.kind !== 'case.bootstrap') return []
    if (item.record.body.matterId !== matterId) return []
    return [{
      recordId: item.id as Digest,
      createdAt: item.record.createdAt,
      operationId: item.record.body.operationId,
      source: item.record.body.source,
      producer: item.record.producer,
      primary: item.id === primaryBootstrapId,
    }]
  })
  const selectedIsValid = primaryBootstrapId !== undefined
    && valid.some(item => item.recordId === primaryBootstrapId)
  return {
    matterId,
    bootstraps: valid,
    primaryBootstrapId: primaryBootstrapId ?? null,
    requiresPrimarySelection: valid.length > 1 && !selectedIsValid,
  }
}
