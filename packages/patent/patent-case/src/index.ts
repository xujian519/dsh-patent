/**
 * Patent-case protocol and device-local operation journal: canonical records,
 * exact digests, deterministic projection, and unforgeable host operation contexts.
 * Case packages, cloud transport, and process-level current cases remain separate.
 * @module @deepseek-ai/dsh-patent-case
 */

import { randomBytes } from 'node:crypto'
import { resolve } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { dshHomePath, expandHomePath } from '@deepseek-ai/dsh-home-paths'
import { deepFreeze } from '@deepseek-ai/dsh-value'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import z from '@deepseek-ai/schemastery'
import { canonicalDigest, canonicalizeJson, contentDigest, parseCaseJson } from './canonical-json.ts'
import { PatentCaseProtocolError } from './error.ts'
import { LocalOperationJournal } from './local-operations.ts'
import { resolveOperationIntent, validateOperationIntent } from './operation-intent.ts'
import { projectPatentCase } from './projection.ts'
import { evaluateRestrictions } from './restrictions.ts'
import type {
  CaseRecord,
  Digest,
  EntityIdByKind,
  PatentCaseEntityKind,
  PatentCaseProjection,
  PatentCaseProjectionInput,
  OperationIntent,
  OperationContext,
  OperationResolution,
  OperationResultRef,
  OperationStarted,
  RecordedOperationResult,
  RestrictionEvaluation,
  RestrictionRequest,
} from './types.ts'
import { validateRecord } from './validate.ts'

export * from './error.ts'
export { canonicalDigest, canonicalizeJson, contentDigest, parseCaseJson } from './canonical-json.ts'
export { resolveOperationIntent, validateOperationIntent } from './operation-intent.ts'
export { projectPatentCase } from './projection.ts'
export { evaluateRestrictions } from './restrictions.ts'
export type * from './types.ts'
export { validateRecord } from './validate.ts'

/** Deployment configuration for the device-local operation journal. */
export interface Config {
  /** Absolute or tilde-expanded application-private root shared by official hosts. */
  readonly deviceRoot?: string
}

/** Configuration with every deployment choice resolved. */
export interface ResolvedConfig {
  readonly deviceRoot: string
}

/** Validated plugin configuration. */
export const Config: z<Config> = z.object({
  deviceRoot: z.string().min(1),
})

/**
 * Resolve the shared device root once before constructing the service.
 * @param config - Validated plugin configuration.
 * @returns Absolute device root used for immutable operation files.
 */
export function resolvePatentCaseConfig(config: Config = {}): ResolvedConfig {
  if (config.deviceRoot !== undefined && config.deviceRoot.trim().length === 0) {
    throw new HarnessError('deviceRoot 不能为空或仅包含空白字符', 'INVALID_CONFIG')
  }
  return {
    deviceRoot: config.deviceRoot === undefined
      ? dshHomePath('patent-case', 'device')
      : resolve(expandHomePath(config.deviceRoot)),
  }
}

const ID_PREFIXES: { readonly [K in PatentCaseEntityKind]: string } = {
  matter: 'matter',
  project: 'project',
  resource: 'resource',
  revision: 'revision',
  candidate: 'candidate',
  decision: 'decision',
  requirement: 'requirement',
  operation: 'operation',
  device: 'device',
  actor: 'actor',
}

/**
 * Generate one fresh cryptographically random 128-bit entity identifier.
 * @param kind - Entity kind selecting the stable prefix and branded return type.
 * @returns A new identifier that does not depend on path, title, or content.
 */
export function newEntityId<K extends PatentCaseEntityKind>(kind: K): EntityIdByKind[K] {
  const value = `${ID_PREFIXES[kind]}_${randomBytes(16).toString('hex')}`
  return brandString<EntityIdByKind[K]>(value)
}

/**
 * Hash an already validated case record using the one protocol canonical writer.
 * @param record - Validated immutable record.
 * @returns Digest used by its record and content-addressed filename.
 */
export function recordDigest(record: CaseRecord): Digest {
  return canonicalDigest(record)
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    patentCase: PatentCase
  }
}

/**
 * Host service exposing the case protocol and device-local operation journal at
 * `ctx.patentCase`. Context keys live on this service instance; immutable intent
 * files live under the shared device root.
 */
export default class PatentCase extends Service {
  static Config: z<Config> = Config

  /** Resolved device-local configuration. */
  readonly config: ResolvedConfig

  private readonly journal: LocalOperationJournal
  private readonly contexts = new WeakMap<object, OperationIntent>()

  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'patentCase')
    this.config = resolvePatentCaseConfig(config)
    this.journal = new LocalOperationJournal(this.config.deviceRoot)
  }

  /**
   * Serialize one I-JSON value with RFC 8785 canonical encoding.
   * @param value - Value to encode.
   * @returns Canonical JSON text.
   */
  canonicalize(value: unknown): string {
    return canonicalizeJson(value)
  }

  /**
   * Parse one strict I-JSON record or intent text.
   * @param text - UTF-16 JSON text.
   * @returns Parsed JSON value with duplicate keys rejected.
   */
  parse(text: string): JsonValue {
    return parseCaseJson(text)
  }

  /**
   * Generate a fresh 128-bit entity identity.
   * @param kind - Entity kind.
   * @returns Branded identifier for that kind.
   */
  createId<K extends PatentCaseEntityKind>(kind: K): EntityIdByKind[K] {
    return newEntityId(kind)
  }

  /**
   * Hash exact bytes without canonicalizing them.
   * @param bytes - Stored object bytes.
   * @returns Exact content digest.
   */
  digestContent(bytes: Uint8Array): Digest {
    return contentDigest(bytes)
  }

  /**
   * Hash one record's canonical JSON.
   * @param record - Parsed JSON record value.
   * @returns Canonical record digest.
   */
  digestRecord(record: unknown): Digest {
    return canonicalDigest(record)
  }

  /**
   * Validate a parsed record against format version 1.
   * @param input - Untrusted record candidate.
   * @returns Validated immutable record.
   */
  validateRecord(input: unknown): CaseRecord {
    return validateRecord(input)
  }

  /**
   * Derive deterministic state from immutable observations.
   * @param input - Record files, content bytes, and supported capabilities.
   * @returns Records, content, commits, resources, candidates, decisions, and restriction state.
   */
  project(input: PatentCaseProjectionInput): PatentCaseProjection {
    return projectPatentCase(input)
  }

  /**
   * Validate a device-local operation intent.
   * @param input - Untrusted intent candidate.
   * @returns Validated intent.
   */
  validateOperationIntent(input: unknown): OperationIntent {
    return validateOperationIntent(input)
  }

  /**
   * Compare an operation retry with its previously persisted intent.
   * @param incoming - Current request.
   * @param existing - Previous durable intent, when one exists.
   * @returns `start` or `replay`, or throws for operation id reuse with another request.
   */
  resolveOperationIntent(incoming: unknown, existing?: unknown): OperationResolution {
    return resolveOperationIntent(incoming, existing)
  }

  /**
   * Evaluate one governed action against resolved restriction heads.
   * @param projection - Projection whose restrictions and security issues were derived from immutable records.
   * @param request - Exact governed action attributes.
   * @returns Allow, definite deny, or fail-closed block.
   */
  evaluateRestrictions(
    projection: Pick<PatentCaseProjection, 'restrictions' | 'securityIssues'>,
    request: RestrictionRequest,
  ): RestrictionEvaluation {
    return evaluateRestrictions(projection, request)
  }

  /**
   * Persist or replay one immutable operation intent and mint its host context.
   * @param request - Untrusted operation fields without a caller-supplied principal.
   * @returns Unforgeable context plus whether this call started or replayed the intent.
   */
  async beginOperation(request: unknown): Promise<OperationStarted> {
    const { intent, status } = await this.journal.begin(request)
    return { context: this.mintContext(intent), status }
  }

  /**
   * Read the persisted candidate or commit result for a host-minted context.
   * @param context - Context minted by this service instance.
   * @returns The stored result reference, or `undefined` while computation has not produced one.
   */
  async readOperationResult(context: unknown): Promise<OperationResultRef | undefined> {
    return this.journal.readResult(this.intentFor(context))
  }

  /**
   * Persist one operation result, or replay its identical immutable record reference.
   * @param context - Context minted by this service instance.
   * @param result - Candidate or commit record reference.
   * @returns Recorded or replayed status.
   */
  async recordOperationResult(context: unknown, result: unknown): Promise<RecordedOperationResult> {
    return this.journal.recordResult(this.intentFor(context), result)
  }

  private intentFor(context: unknown): OperationIntent {
    if (typeof context !== 'object' || context === null) {
      throw new PatentCaseProtocolError('AUTHORIZATION_DENIED', '受控操作需要宿主签发的 OperationContext')
    }
    const intent = this.contexts.get(context)
    if (intent === undefined) {
      throw new PatentCaseProtocolError('AUTHORIZATION_DENIED', 'OperationContext 不是由当前宿主实例签发的')
    }
    return intent
  }

  private mintContext(intent: OperationIntent): OperationContext {
    const frozen = deepFreeze(intent)
    const context: OperationContext = Object.freeze({
      kind: 'patent-case.operation',
      operationId: frozen.operationId,
      requestDigest: frozen.requestDigest,
      principal: frozen.principal,
      matterId: frozen.matterId,
      projectId: frozen.projectId,
      baseRevisions: frozen.baseRevisions,
      restrictionGeneration: frozen.restrictionGeneration,
      action: frozen.action,
    })
    this.contexts.set(context, frozen)
    return context
  }
}
