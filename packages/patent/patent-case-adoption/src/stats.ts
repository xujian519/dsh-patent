import type { AdoptionContentRole, AdoptionContentRoleCounts } from './types.ts'

interface MutableCounts {
  files: number
  bytes: number
}

type MutableRoleCounts = { [K in AdoptionContentRole]: MutableCounts }

/** Per-file or per-content-role deduplication totals. */
export interface DedupStats {
  /** Number of distinct content digests retained once. */
  readonly uniqueFiles: number
  /** Bytes retained once, using the largest copy of each digest. */
  readonly uniqueBytes: number
  /** Extra copies collapsed within the bucket. */
  readonly duplicateFiles: number
  /** Extra bytes collapsed within the bucket. */
  readonly duplicateBytes: number
}

/**
 * Compare two names by deterministic UTF-8 byte order.
 * @param left - First text value.
 * @param right - Second text value.
 * @returns Negative, zero, or positive byte-order comparison result.
 */
export function compareText(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left), Buffer.from(right))
}

/**
 * Create zeroed raw counts for every adoption content role.
 * @returns Fresh mutable counters for all six roles.
 */
export function emptyRoleCounts(): MutableRoleCounts {
  return {
    'received-original': { files: 0, bytes: 0 },
    draft: { files: 0, bytes: 0 },
    analysis: { files: 0, bytes: 0 },
    figure: { files: 0, bytes: 0 },
    'workflow-record': { files: 0, bytes: 0 },
    unknown: { files: 0, bytes: 0 },
  }
}

/**
 * Count files and bytes by content role.
 * @param files - Included files with their assigned roles.
 * @returns Fresh counts for every role.
 */
export function roleCountsOf(
  files: readonly { readonly role: AdoptionContentRole; readonly bytes: number }[],
): AdoptionContentRoleCounts {
  const counts = emptyRoleCounts()
  for (const file of files) {
    const entry = counts[file.role]
    entry.files += 1
    entry.bytes += file.bytes
  }
  return counts
}

/**
 * Sum the raw byte sizes of a file list.
 * @param files - Items carrying byte sizes.
 * @returns Total byte count.
 */
export function sumBytes(files: readonly { readonly bytes: number }[]): number {
  let total = 0
  for (const file of files) total += file.bytes
  return total
}

/**
 * Compute within-bucket content deduplication by digest, keeping the largest copy of each digest.
 * @param items - Included items with content digest and byte length.
 * @returns Unique and duplicate file and byte totals for that bucket.
 */
export function dedupStats(items: readonly { readonly digest: string; readonly bytes: number }[]): DedupStats {
  const groups = new Map<string, number[]>()
  for (const item of items) {
    const sizes = groups.get(item.digest)
    if (sizes === undefined) groups.set(item.digest, [item.bytes])
    else sizes.push(item.bytes)
  }
  let uniqueFiles = 0
  let uniqueBytes = 0
  let duplicateFiles = 0
  let duplicateBytes = 0
  for (const sizes of groups.values()) {
    let total = 0
    let largest = 0
    for (const size of sizes) {
      total += size
      if (size > largest) largest = size
    }
    uniqueFiles += 1
    uniqueBytes += largest
    duplicateFiles += sizes.length - 1
    duplicateBytes += total - largest
  }
  return { uniqueFiles, uniqueBytes, duplicateFiles, duplicateBytes }
}
