/**
 * Pure patent-case protocol service: canonical records, exact digests, and
 * deterministic projection. It owns no filesystem store, cloud transport, or
 * process-level current case; storage adapters and domain services remain separate.
 * @module @deepseek-ai/dsh-patent-case
 */

import { randomBytes } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { canonicalDigest, canonicalizeJson, contentDigest, parseCaseJson } from './canonical-json.ts'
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
  OperationResolution,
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
 * Host service exposing the pure case protocol at `ctx.patentCase`. Every method
 * derives its answer from explicit input and retains no mutable global state.
 */
export default class PatentCase extends Service {
  constructor(ctx: Context) {
    super(ctx, 'patentCase')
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
}
