import type { CasePackageSnapshot } from './local-case-store.ts'
import type { Digest, MatterId, PatentCaseProjection } from './types.ts'

/** Record validity counts derived from the same package observation as the storage totals. */
export interface CaseStorageRecordCounts {
  readonly valid: number
  readonly unsupported: number
  readonly invalid: number
}

/** Recognized immutable file counts in one case package. */
export interface CaseStorageFileCounts {
  readonly total: number
  readonly bootstraps: number
  readonly records: number
  readonly commits: number
  readonly objects: number
  readonly unexpected: number
}

/** Byte totals for recognized immutable files in one case package. */
export interface CaseStorageByteCounts {
  readonly total: number
  readonly bootstraps: number
  readonly records: number
  readonly commits: number
  readonly objects: number
}

/** Content references and stored-object occupancy derived without deleting package files. */
export interface CaseStorageObjectCounts {
  readonly referenced: number
  readonly available: number
  readonly waiting: number
  readonly corrupt: number
  readonly cleared: number
  readonly storedReferenced: number
  readonly storedUnreferenced: number
  readonly storedUnreferencedBytes: number
  readonly storedCorruptBytes: number
  readonly storedClearedBytes: number
  readonly unreferencedDigests: readonly Digest[]
}

/** Read-only storage and content-reference report for one immutable case package. */
export interface CaseStorageStats {
  readonly matterId: MatterId
  readonly files: CaseStorageFileCounts
  readonly bytes: CaseStorageByteCounts
  readonly records: CaseStorageRecordCounts
  readonly objects: CaseStorageObjectCounts
}

function fileCategory(relativePath: string): keyof Omit<CaseStorageFileCounts, 'total' | 'unexpected'> {
  if (relativePath.startsWith('bootstrap/')) return 'bootstraps'
  if (relativePath.startsWith('records/')) return 'records'
  if (relativePath.startsWith('commits/')) return 'commits'
  return 'objects'
}

/**
 * Summarize immutable package occupancy and protocol-visible content references.
 * @param snapshot - Exact recognized files read from one anchored case package.
 * @param projection - Projection derived from the same snapshot and supported capabilities.
 * @returns File, byte, record-state, and content-reference counts without changing the package.
 * @remarks Objects that are stored but not referenced by a valid record are reported for inspection;
 *   they remain in the shared package and are never treated as safe for automatic deletion.
 */
export function summarizeCaseStorage(
  snapshot: CasePackageSnapshot,
  projection: PatentCaseProjection,
): CaseStorageStats {
  const files = {
    total: snapshot.files.length,
    bootstraps: 0,
    records: 0,
    commits: 0,
    objects: 0,
    unexpected: snapshot.unexpectedEntries.length,
  }
  const bytes = { total: 0, bootstraps: 0, records: 0, commits: 0, objects: 0 }
  for (const file of snapshot.files) {
    const category = fileCategory(file.relativePath)
    files[category] += 1
    bytes[category] += file.bytes.byteLength
    bytes.total += file.bytes.byteLength
  }

  const records = { valid: 0, unsupported: 0, invalid: 0 }
  for (const record of projection.records) records[record.status] += 1

  const objects = {
    referenced: projection.contents.length,
    available: 0,
    waiting: 0,
    corrupt: 0,
    cleared: 0,
    storedReferenced: 0,
    storedUnreferenced: 0,
    storedUnreferencedBytes: 0,
    storedCorruptBytes: 0,
    storedClearedBytes: 0,
    unreferencedDigests: [] as Digest[],
  }
  const contentStatus = new Map(projection.contents.map(item => [item.digest, item.status]))
  for (const content of projection.contents) objects[content.status] += 1
  for (const stored of snapshot.contents) {
    const status = contentStatus.get(stored.digest)
    if (status === undefined) {
      objects.storedUnreferenced += 1
      objects.storedUnreferencedBytes += stored.bytes.byteLength
      objects.unreferencedDigests.push(stored.digest)
      continue
    }
    objects.storedReferenced += 1
    if (status === 'corrupt') objects.storedCorruptBytes += stored.bytes.byteLength
    if (status === 'cleared') objects.storedClearedBytes += stored.bytes.byteLength
  }

  return { matterId: snapshot.matterId, files, bytes, records, objects }
}
