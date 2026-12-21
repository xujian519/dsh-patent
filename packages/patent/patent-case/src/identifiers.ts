import { randomBytes } from 'node:crypto'
import { brandString } from '@deepseek-ai/dsh-brand'
import { canonicalDigest } from './canonical-json.ts'
import type { CaseRecord, Digest, EntityIdByKind, PatentCaseEntityKind } from './types.ts'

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
 * Hash an already validated case record using the protocol canonical writer.
 * @param record - Validated immutable record.
 * @returns Digest used by its record and content-addressed filename.
 */
export function recordDigest(record: CaseRecord): Digest {
  return canonicalDigest(record)
}
