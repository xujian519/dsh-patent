/**
 * Load and query the shipped case-anchor index.
 *
 * The asset is package-internal (generated, versioned alongside the package),
 * so a malformed file is an installation defect and fails loud instead of
 * degrading to an empty result — an empty anchor list would read as "no
 * precedent on this point", which is a different claim from "the index is
 * broken".
 * @module @deepseek-ai/dsh-patent-knowledge/case-anchors
 */

import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { CaseAnchor, CaseAnchorQuery, CaseAnchorsDocument } from './types.ts'

/** Result cap when the query omits `limit`. */
export const DEFAULT_CASE_ANCHOR_LIMIT = 8

/** Hard cap on returned anchors. */
export const MAX_CASE_ANCHOR_LIMIT = 30

/**
 * Asset locations for both launch modes: `lib/index.js` resolves one level
 * below the package root, a source launch two levels below it.
 */
const CANDIDATE_URLS: readonly URL[] = [
  new URL('../assets/case-anchors.json', import.meta.url),
  new URL('../../assets/case-anchors.json', import.meta.url),
]

/**
 * Resolve the shipped asset path.
 * @returns the first existing candidate, or undefined when none exists.
 */
export function resolveCaseAnchorAssetPath(): string | undefined {
  for (const url of CANDIDATE_URLS) {
    const path = fileURLToPath(url)
    if (existsSync(path)) return path
  }
  return undefined
}

/** Throw a malformed-asset error naming the file and field. */
function invalid(origin: string, field: string): never {
  throw new Error(`case-anchors 资产不合法：${origin} 的 ${field}`)
}

/** Read one string field, treating a missing key as invalid. */
function readString(record: Record<string, unknown>, key: string, origin: string): string {
  const value = record[key]
  if (typeof value !== 'string') return invalid(origin, key)
  return value
}

/** Read a string array field. */
function readStrings(record: Record<string, unknown>, key: string, origin: string): string[] {
  const value = record[key]
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    return invalid(origin, key)
  }
  return value as string[]
}

/**
 * Parse one anchor entry.
 * @param value - the raw entry.
 * @param origin - file path for error messages.
 * @param index - entry position for error messages.
 * @returns the validated anchor.
 */
function parseAnchor(value: unknown, origin: string, index: number): CaseAnchor {
  if (typeof value !== 'object' || value === null) return invalid(origin, `anchors[${index}]`)
  const record = value as Record<string, unknown>
  return {
    id: readString(record, 'id', origin),
    basis: readStrings(record, 'basis', origin),
    topic: readString(record, 'topic', origin),
    subtopic: readString(record, 'subtopic', origin),
    proposition: readString(record, 'proposition', origin),
    decisionNumber: readString(record, 'decisionNumber', origin),
    caseNumber: readString(record, 'caseNumber', origin),
    decisionType: readString(record, 'decisionType', origin),
    result: readString(record, 'result', origin),
    inventionName: readString(record, 'inventionName', origin),
    sourcePath: readString(record, 'sourcePath', origin),
  }
}

/**
 * Parse the asset file.
 * @param source - file text.
 * @param origin - file path for error messages.
 * @returns the validated document.
 */
export function parseCaseAnchorsDocument(source: string, origin: string): CaseAnchorsDocument {
  let parsed: unknown
  try {
    parsed = JSON.parse(source)
  } catch (error) {
    throw new Error(`case-anchors 资产不是合法 JSON：${origin}（${(error as Error).message}）`)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return invalid(origin, '根对象')
  const record = parsed as Record<string, unknown>
  if (record.version !== 1) return invalid(origin, 'version（仅支持 1）')
  if (!Array.isArray(record.anchors)) return invalid(origin, 'anchors')
  return {
    version: 1,
    source: record.source as CaseAnchorsDocument['source'],
    stats: record.stats as CaseAnchorsDocument['stats'],
    anchors: record.anchors.map((entry, index) => parseAnchor(entry, origin, index)),
  }
}

/**
 * In-memory view over the shipped anchors.
 *
 * Construction is explicit: the owning service decides when to read the file,
 * so a broken asset surfaces at the first query rather than at plugin load.
 */
export class CaseAnchorIndex {
  private readonly anchors: readonly CaseAnchor[]

  /** @param anchors - validated anchors, newest first within each topic. */
  constructor(anchors: readonly CaseAnchor[]) {
    this.anchors = anchors
  }

  /**
   * Load an index from a file.
   * @param path - asset path.
   * @returns the loaded index.
   */
  static fromFile(path: string): CaseAnchorIndex {
    return new CaseAnchorIndex(parseCaseAnchorsDocument(readFileSync(path, 'utf8'), path).anchors)
  }

  /**
   * Query the index.
   * @param query - optional topic/subtopic and statute filters plus a cap.
   * @returns matching anchors in stored order, capped.
   */
  search(query: CaseAnchorQuery = {}): CaseAnchor[] {
    const topic = query.topic?.trim()
    const basis = query.basis?.trim()
    const limit = resolveLimit(query.limit)
    const hits: CaseAnchor[] = []
    for (const anchor of this.anchors) {
      if (hits.length >= limit) break
      if (topic !== undefined && topic !== '' && anchor.topic !== topic && anchor.subtopic !== topic) continue
      if (basis !== undefined && basis !== '' && !anchor.basis.includes(basis)) continue
      hits.push(anchor)
    }
    return hits
  }

  /** Number of anchors the index holds.
   * @returns the number of anchors the index holds. */
  get size(): number {
    return this.anchors.length
  }
}

/**
 * Resolve the effective result cap.
 * @param value - caller value; non-finite or below 1 falls back to the default.
 * @returns an integer between 1 and {@link MAX_CASE_ANCHOR_LIMIT}.
 */
function resolveLimit(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_CASE_ANCHOR_LIMIT
  const truncated = Math.trunc(value)
  if (truncated < 1) return DEFAULT_CASE_ANCHOR_LIMIT
  return Math.min(truncated, MAX_CASE_ANCHOR_LIMIT)
}
