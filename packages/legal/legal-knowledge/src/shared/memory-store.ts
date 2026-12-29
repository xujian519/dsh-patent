/**
 * In-memory record store with keyword-based search (fallback backend).
 *
 * This module provides a simple in-memory store that supports keyword matching
 * for search. It serves as the fallback backend for legal-knowledge engines
 * when no SQLite database is configured or when useFts5 is false.
 *
 * Search scoring uses term frequency (TF) — the number of distinct query terms
 * that appear in the record's searchable fields — normalized by field count.
 * @module @deepseek-ai/dsh-legal-knowledge/shared/memory-store
 */

import type { LegalRegulationValidity } from '../types.ts'
import {
  extractNormalizedSearchTerms,
  normalizeFilterValue,
  normalizeSearchText,
} from './search-normalize.ts'
import { filterByValidity, type ValidityDated } from './validity.ts'

/** One in-memory search hit. */
export type MemoryHit<T> = {
  /** The matched record. */
  record: T
  /** Relevance score (higher is more relevant; count of matched query terms). */
  score: number
}

/** Extract the domain identifier used as the deterministic tie-break key. */
function defaultTieKey(record: unknown): string {
  if (typeof record !== 'object' || record === null) return ''
  const candidate = record as {
    id?: unknown
    caseId?: unknown
    regulationId?: unknown
    interpretationId?: unknown
  }
  for (const value of [candidate.id, candidate.caseId, candidate.regulationId, candidate.interpretationId]) {
    if (typeof value === 'string') return value
  }
  return ''
}

/**
 * Compare two tie-break strings in stable code-unit order, matching SQLite BINARY ordering.
 * @param left - first tie-break key.
 * @param right - second tie-break key.
 * @returns negative, zero, or positive when `left` orders before, equal to, or after `right`.
 */
export function compareTieKeys(left: string, right: string): number {
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

/**
 * Search records in memory by keyword matching across text extracted from each record.
 * @param records - the record array to search.
 * @param query - the search query (split into distinct normalized terms).
 * @param extractText - function to extract searchable text from a record.
 * @param limit - result cap.
 * @param tieKey - optional domain-identifier extractor used to order equal scores.
 * @returns matching records sorted by score descending then tie key ascending, capped at limit.
 */
export function searchInMemory<T>(
  records: T[],
  query: string,
  extractText: (record: T) => string,
  limit: number,
  tieKey?: (record: T) => string,
): MemoryHit<T>[] {
  const terms = extractSearchTerms(query)
  if (terms.length === 0) return []
  const keyOf = tieKey ?? defaultTieKey

  const hits: MemoryHit<T>[] = []
  for (const record of records) {
    const text = normalizeSearchText(extractText(record))
    let score = 0
    for (const term of terms) {
      if (text.includes(term)) score += 1
    }
    if (score > 0) hits.push({ record, score })
  }

  hits.sort((left, right) => right.score - left.score || compareTieKeys(keyOf(left.record), keyOf(right.record)))
  return hits.slice(0, limit)
}

/**
 * Extract distinct search terms from a query string (CJK-aware and Unicode-normalized).
 *
 * The in-memory backend and the SQLite `LIKE` rung share these terms so both
 * backends apply the same multi-term OR semantics to one query.
 * @param query - raw query string.
 * @returns unique lowercased normalized terms, including supported single-character terms.
 */
export function extractSearchTerms(query: string): string[] {
  return extractNormalizedSearchTerms(query)
}

/**
 * Filter records by a field value.
 *
 * `contains` mirrors the SQL `__dsh_legal_norm(col) LIKE '%值%'` the `court` filter
 * uses; `exact` mirrors the SQL `=` the enum-like filters (`docType`, `caseType`,
 * `level`, `interpretationType`) use, so the in-memory backend matches the same
 * records as the SQLite backend. Blank filter values mean no filter on both backends.
 * @param records - the record array.
 * @param extractField - function to extract the filterable text from a record.
 * @param value - the filter value; undefined or blank means no filtering.
 * @param match - `contains` for substring matching (default), `exact` for equality.
 * @returns filtered records.
 */
export function filterRecords<T>(
  records: T[],
  extractField: (record: T) => string | undefined,
  value: string | undefined,
  match: 'contains' | 'exact' = 'contains',
): T[] {
  const normalizedFilter = normalizeFilterValue(value)
  if (normalizedFilter === undefined) return records
  if (match === 'exact') return records.filter(record => extractField(record) === normalizedFilter)
  const needle = normalizeSearchText(normalizedFilter)
  return records.filter((record) => {
    const fieldVal = extractField(record)
    return fieldVal !== undefined && normalizeSearchText(fieldVal).includes(needle)
  })
}

/**
 * 把内存命中按时间效力过滤并转换成引擎命中。
 *
 * 内存后端与 SQLite 后端共享相同的可见性规则：失效与未生效记录不返回，
 * 未核验记录由调用方决定是否返回。
 * @param hits - 内存检索命中（按得分降序）。
 * @param options - as-of 日期、未核验可见性与结果上限。
 * @param limit - 结果上限。options.limit 缺省时用它。
 * @returns 带效力状态与得分的可见命中。
 */
export function toVisibleMemoryHits<T extends ValidityDated>(
  hits: readonly MemoryHit<T>[],
  options: { asOf?: string | undefined; includeUnverified?: boolean | undefined; limit?: number | undefined },
  limit: number,
): Array<T & { validity: LegalRegulationValidity; relevanceScore: number; via: 'memory' }> {
  return filterByValidity(toMemoryHits(hits), { ...options, limit: options.limit ?? limit })
}

/**
 * 把内存检索命中转换成带得分与来源标记的引擎命中。
 * @param hits - 内存检索命中（按得分降序）。
 * @returns 展开记录并附上 `relevanceScore` 与 `via: 'memory'` 的命中。
 */
export function toMemoryHits<T>(hits: readonly MemoryHit<T>[]): Array<T & { relevanceScore: number; via: 'memory' }> {
  return hits.map(hit => ({ ...hit.record, relevanceScore: hit.score, via: 'memory' as const }))
}
