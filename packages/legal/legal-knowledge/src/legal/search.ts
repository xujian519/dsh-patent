/**
 * Legal regulation search engine for the legal domain (SQLite FTS5 + in-memory backends).
 *
 * Searches legal regulation records (法律法规) by keyword matching across
 * regulation name, article text, and level. Supports filtering by legal level
 * and point-in-time validity checking.
 *
 * Dual-backend architecture:
 * - SQLite mode (dbPath provided): FTS5 (BM25 ranking) → LIKE fallback → memory
 * - In-memory mode (no dbPath): keyword TF scoring (Phase 2 initial backend)
 *
 * FTS5 capability is probed at construction: the FTS table must exist AND the
 * runtime SQLite must have been compiled with FTS5 support.
 * @module @deepseek-ai/dsh-legal-knowledge/legal/search
 */

import { type DatabaseSync } from 'node:sqlite'
import { resolveResultLimit } from '@deepseek-ai/dsh-knowledge-core'
import { searchInMemory, filterRecords, toVisibleMemoryHits } from '../shared/memory-store.ts'
import {
  articleRowColumns,
  assignDatedColumns,
  columnText,
  isValidLegalLevel,
  LegalRowError,
  normalizeLegalLevel,
} from '../shared/row-text.ts'
import { normalizeFilterValue, normalizeSearchText } from '../shared/search-normalize.ts'
import { filterByValidity, isVisible, resolveAsOf, resolveValidity, withVisibility } from '../shared/validity.ts'
import { prepareSearchText, SqliteBackedEngine, type SqliteSearchShape } from '../shared/sqlite-search.ts'
import type { LegalRegulationHit, LegalRegulationRecord, LegalSearchOptions } from '../types.ts'

/** Extract all searchable text from a legal regulation record. */
function extractSearchableText(record: LegalRegulationRecord): string {
  return [record.regulationName, record.articleText].join(' ')
}

/** Map one SQLite row to a regulation hit. */
function rowToHit(row: Record<string, unknown>, via: LegalRegulationHit['via']): LegalRegulationHit {
  const base: LegalRegulationHit = {
    regulationId: columnText(row.regulation_id ?? row.regulationId),
    regulationName: columnText(row.regulation_name ?? row.regulationName),
    level: normalizeLegalLevel(row.level, 'legal_regulations'),
    validity: 'unverified' as const, // Will be resolved by filterByValidity.
    ...articleRowColumns(row, 'legal_regulations'),
    relevanceScore: typeof row.fts_rank === 'number' ? row.fts_rank : 0,
    via,
  }
  return assignDatedColumns(base, row, 'legal_regulations')
}

/** Map one SQLite row to a regulation record. */
function rowToRecord(row: Record<string, unknown>): LegalRegulationRecord {
  const base: LegalRegulationRecord = {
    // findRow matches this column, so a row handed to this mapper always carries it.
    regulationId: columnText(row.regulation_id),
    regulationName: columnText(row.regulation_name ?? row.regulationName),
    level: normalizeLegalLevel(row.level, 'legal_regulations'),
    validity: 'unverified' as const,
    ...articleRowColumns(row, 'legal_regulations'),
  }
  return assignDatedColumns(base, row, 'legal_regulations')
}

/** Build the regulation filter clause. */
function filterClause(
  options: LegalSearchOptions,
  alias: string,
): { sql: string; params: Array<string | number> } {
  const level = normalizeFilterValue(options.level)
  if (level === undefined) return { sql: '', params: [] }
  return { sql: ` AND ${alias}.level = ?`, params: [level] }
}

/**
 * The rows one name lookup reads per page.
 *
 * A name lookup pages until it has `limit` visible records, so a page of one
 * row would cost one query per row. The size is independent of the caller's
 * limit for that reason.
 */
const FIND_BY_NAME_PAGE_SIZE = 50

/** The regulation table's SQL shape. */
const REGULATION_TABLE: SqliteSearchShape<LegalSearchOptions, LegalRegulationHit> = {
  table: 'legal_regulations',
  alias: 'lr',
  ftsTable: 'legal_regulations_fts',
  likeColumns: ['regulation_name', 'article_text'],
  label: '法规',
  tieColumn: 'regulation_id',
  toHit: rowToHit,
  filterClause,
  postFilter: (hits, options) => filterByValidity(hits, options),
}

/**
 * Legal regulation search engine (SQLite FTS5 + in-memory dual backend).
 *
 * Provides keyword-based search over legal regulation records with filtering
 * by legal level and point-in-time validity checking. SQLite mode uses FTS5
 * BM25 ranking with LIKE fallback; in-memory mode uses term frequency scoring.
 */
export class LegalRegulationSearchEngine extends SqliteBackedEngine<LegalSearchOptions, LegalRegulationHit> {
  private readonly records: LegalRegulationRecord[]

  constructor(
    recordsOrOptions?: LegalRegulationRecord[] | {
      db?: DatabaseSync
      dbPath?: string
      records?: LegalRegulationRecord[]
      logger?: { warn: (message: string) => void }
    },
  ) {
    // Backward-compatible: accept either a records array or an options object.
    const options = Array.isArray(recordsOrOptions)
      ? { records: recordsOrOptions }
      : recordsOrOptions ?? {}
    super(options, REGULATION_TABLE)
    this.records = options.records ?? []
  }

  /**
   * Search legal regulation records by keyword.
   * NUL is removed before matching. An empty remainder returns no hits.
   * An omitted or non-finite cap uses 10. Any other cap is an integer of at least 1.
   * @param query - the search text.
   * @param options - result cap, level filter, and validity options.
   * @returns matching hits sorted by relevance (descending).
   */
  override search(query: string, options: LegalSearchOptions = {}): LegalRegulationHit[] {
    return super.search(query, options)
  }

  /**
   * Find regulations by name (fuzzy match).
   * @param name - the regulation name (or substring). NUL is removed first; an empty remainder returns no records.
   * @param limit - result cap. It defaults to 10, and a supplied cap is an integer of at least 1; a non-finite cap uses 10.
   * @param options - validity options.
   * @returns matching records.
   */
  findByName(name: string, limit = 10, options: LegalSearchOptions = {}): LegalRegulationRecord[] {
    const trimmed = prepareSearchText(name)
    if (!trimmed) return []
    const normalizedName = normalizeSearchText(trimmed)
    if (normalizedName === '') return []
    const capped = resolveResultLimit(limit, 10, Number.MAX_SAFE_INTEGER)
    const asOf = resolveAsOf(options.asOf)
    const includeUnverified = options.includeUnverified ?? true
    if (this.sqlite.connected) {
      return this.findByNameFromSqlite(trimmed, capped, asOf, includeUnverified)
    }
    const matches = this.records
      .filter(record => isValidLegalLevel(record.level))
      .filter(r => normalizeSearchText(r.regulationName).includes(normalizedName))
      .filter((r) => {
        const validity = resolveValidity(
          { effectiveDate: r.effectiveDate, expiryDate: r.expiryDate, expired: r.expired },
          asOf,
        )
        return isVisible(validity, includeUnverified)
      })
      .slice(0, capped)
    return matches.map(r => ({
      ...r,
      validity: resolveValidity(
        { effectiveDate: r.effectiveDate, expiryDate: r.expiryDate, expired: r.expired },
        asOf,
      ),
    }))
  }

  /**
   * Get a regulation record by its ID.
   * @param regulationId - the regulation identifier.
   * @param options - validity options.
   * @returns the record, or undefined when not found or not visible.
   */
  getById(regulationId: string, options: LegalSearchOptions = {}): LegalRegulationRecord | undefined {
    const record = this.readRecord(
      'regulation_id',
      regulationId,
      rowToRecord,
      () => this.records.find(r => r.regulationId === regulationId),
    )
    return withVisibility(record, options)
  }

  /**
   * Total number of regulation records.
   * @returns the total number of regulation records.
   */
  count(): number {
    if (this.sqlite.connected) return this.sqlite.count()
    return this.records.length
  }

  /**
   * Add records to the in-memory store (for bootstrap / incremental loading).
   * Only effective when the engine is in memory mode (no DB).
   * @param newRecords - records to add.
   */
  addRecords(newRecords: LegalRegulationRecord[]): void {
    this.records.push(...newRecords)
  }

  /**
   * 按名称包含匹配读取记录，并在 SQLite 侧完成时间效力过滤。
   *
   * 效力过滤在前、分页在后：失效版本可能占满整页，只取固定行数会让现行
   * 版本落在窗口之外，调用方读到的就是一次假的空结果。逐页取到凑满
   * `limit` 条可见记录或行耗尽为止，与内存路径「先过滤、后截断」同口径。
   */
  private findByNameFromSqlite(name: string, limit: number, asOf: string, includeUnverified: boolean): LegalRegulationRecord[] {
    const results: LegalRegulationRecord[] = []
    // The page size is independent of the result limit: a page of one row would
    // cost one query per row, and a library may hold many versions of one name.
    const pageSize = Math.max(limit, FIND_BY_NAME_PAGE_SIZE)
    for (let offset = 0; ; offset += pageSize) {
      const rows = this.sqlite.findRowsLikePage('regulation_name', name, pageSize, offset)
      if (rows.length === 0) break
      for (const row of rows) {
        try {
          const record = rowToRecord(row)
          const validity = resolveValidity(record, asOf)
          if (!isVisible(validity, includeUnverified)) continue
          results.push({ ...record, validity })
          if (results.length >= limit) return results
        } catch (error) {
          /* v8 ignore next -- rowToRecord throws only LegalRowError for malformed rows */
          if (error instanceof LegalRowError) {
            this.sqlite.reportRowValidation(error)
            continue
          }
          /* v8 ignore next -- rowToRecord throws only LegalRowError for malformed rows */
          throw error
        }
      }
      if (rows.length < pageSize) break
    }
    return results
  }

  // --- Private: In-memory search path ---

  protected override searchInMemory(query: string, options: LegalSearchOptions, limit: number): LegalRegulationHit[] {
    const validRecords = this.records.filter(record => isValidLegalLevel(record.level))
    const filtered = filterRecords(validRecords, r => r.level, options.level, 'exact')
    // 效力过滤在前、截断在后：取满命中记录再过滤，失效记录占满整页时
    // 现行版本才会被丢掉，与 SQLite 后端的分页口径一致。
    const hits = searchInMemory(filtered, query, extractSearchableText, filtered.length, record => record.regulationId)
    return toVisibleMemoryHits(hits, options, limit)
  }
}
