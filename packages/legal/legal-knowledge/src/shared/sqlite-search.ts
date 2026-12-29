/**
 * SQLite 全文检索骨架（legal-knowledge 三个检索引擎共用）。
 *
 * 托管双后端中 SQLite 一侧的公共部分：只读打开 + FTS5 双条件探测、
 * FTS 优先 / LIKE 兜底的检索阶梯、粘性降级、按表计数与连接关闭。
 * 各引擎提供表名、过滤子句、行映射与可选的结果后过滤；内存后端仍由
 * 各引擎自己持有记录数组。
 * @module @deepseek-ai/dsh-legal-knowledge/shared/sqlite-search
 */

import { type DatabaseSync } from 'node:sqlite'
import { createFtsLadder, resolveResultLimit, type FtsSearchOps } from '@deepseek-ai/dsh-knowledge-core'
import { errorMessage } from '@deepseek-ai/dsh-value'
import { escapeFtsPhrase, joinFtsOrTerms, prepareSearchText, sqliteHasFts5 } from './fts.ts'
import { runFtsSearch } from './fts-search.ts'
import { extractSearchTerms } from './memory-store.ts'
import { LegalRowError } from './row-text.ts'
import {
  normalizeSearchText,
  normalizeSqlColumnValue,
  normalizedLikePattern,
} from './search-normalize.ts'

/** 没有更紧家族上限的引擎所用的最大结果条数。 */
const OPEN_RESULT_MAX = Number.MAX_SAFE_INTEGER

/** 后过滤形状的固定分页窗口：与调用方要求的结果条数解耦。 */
const POST_FILTER_PAGE_SIZE = 50

/** SQLite 侧注册的共享规范化函数名。 */
export const SQL_NORMALIZE_FUNCTION = '__dsh_legal_norm'

export { prepareSearchText }

/** 选择一个后端的构造选项。 */
export type SqliteSearchBackendOptions = {
  /** 已打开的只读数据库连接。 */
  db?: DatabaseSync
  /** 只读打开的数据库路径。 */
  dbPath?: string
  /** 降级告警出口。 */
  logger?: { warn: (message: string) => void }
}

/** 双后端引擎的共享构造选项。 */
export type SqliteSearchEngineOptions<TRecord> = SqliteSearchBackendOptions & {
  /** 内存后端的初始记录；缺省为空数组。 */
  records?: TRecord[]
}

/**
 * 解析双后端引擎构造参数；兼容直接传入记录数组。
 * @param input - 记录数组或构造选项。
 * @returns 规范化后的构造选项与内存记录数组。
 */
export function resolveSearchEngineOptions<TRecord>(
  input?: TRecord[] | SqliteSearchEngineOptions<TRecord>,
): { options: SqliteSearchEngineOptions<TRecord>; records: TRecord[] } {
  if (input === undefined) return { options: {}, records: [] }
  if (Array.isArray(input)) return { options: { records: input }, records: input }
  return { options: input, records: input.records ?? [] }
}

/** 一张表的检索形状。 */
export type SqliteSearchShape<TOptions, THit> = {
  /** 主表名。 */
  table: string
  /** 主表在 SQL 中的别名。 */
  alias: string
  /** FTS5 虚拟表名。 */
  ftsTable: string
  /** LIKE 兜底匹配的列名。 */
  likeColumns: readonly string[]
  /** 索引引擎在降级日志中的标签。 */
  label: string
  /** 同分排序使用的领域 id 列；缺省为 `id`。 */
  tieColumn?: string
  /** 行到命中的映射。 */
  toHit: (row: Record<string, unknown>, via: 'fts' | 'like') => THit
  /** 选项到额外 WHERE 子句的映射。 */
  filterClause: (options: TOptions, alias: string) => { sql: string; params: Array<string | number> }
  /**
   * 结果后过滤（如按时间效力）；缺省不过滤。
   *
   * 过滤会丢掉整页里的失效记录，所以带后过滤的形状按页取行，直到凑满
   * 结果条数或行耗尽，不靠固定超取倍数截断。
   */
  postFilter?: (hits: THit[], options: TOptions) => THit[]
}

/**
 * 把检索词转成 LIKE 模式，转义 `%`、`_` 与反斜杠。
 * @param keyword - 原始检索词。
 * @returns 可直接绑定到 `LIKE ... ESCAPE '\'` 的模式。
 */
function likePattern(keyword: string): string {
  return normalizedLikePattern(keyword)
}

/** 一个表的 SQLite 检索器。 */
export class SqliteFtsTable<TOptions, THit> {
  private readonly db: DatabaseSync | null
  private readonly hasFts: boolean
  private readonly logger?: { warn: (message: string) => void }
  private readonly shape: SqliteSearchShape<TOptions, THit>
  /** FTS5 查询曾抛异常（模块缺失等）后置 true，后续查询直接走 LIKE。 */
  private ftsDegraded = false
  /** 绑定当前实例的三条查询路径，供检索阶梯复用。 */
  private readonly ops: FtsSearchOps<TOptions, THit> = {
    searchFts: (keyword, options, limit) => this.searchFts(keyword, options, limit),
    searchFtsKeywords: (keywords, options, limit) => this.searchFtsKeywords(keywords, options, limit),
    searchLike: (keyword, options, limit) => this.searchLike(keyword, options, limit),
    degrade: (reason) => { this.degradeFts(reason) },
  }

  /**
   * 打开（或接管）数据库连接并探测 FTS5。
   * @param options - 已打开的连接、数据库路径与告警出口。
   * @param shape - 表名、别名、FTS 表、LIKE 列、行映射与过滤。
   */
  constructor(options: SqliteSearchBackendOptions, shape: SqliteSearchShape<TOptions, THit>) {
    this.shape = shape
    if (options.logger) {
      this.logger = options.logger
    }
    let db: DatabaseSync | null = null
    let openedHere = false
    try {
      if (options.db) {
        db = options.db
      } else if (options.dbPath) {
        const { DatabaseSync: DB } = process.getBuiltinModule('node:sqlite')
        db = new DB(options.dbPath, { readOnly: true })
        openedHere = true
      }
      // 双重条件才启用 FTS：FTS 表存在 + 运行时 SQLite 编译了 FTS5。
      if (db) {
        db.function(SQL_NORMALIZE_FUNCTION, (value: unknown) => normalizeSqlColumnValue(value))
        const row = db
          .prepare("SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name=? LIMIT 1")
          .get(shape.ftsTable) as { present: number } | undefined
        this.hasFts = row !== undefined && sqliteHasFts5(db)
      } else {
        this.hasFts = false
      }
    } catch (error) {
      // The connection this constructor opened must not outlive the failed construction.
      if (openedHere) db?.close()
      throw error
    }
    this.db = db
  }

  /** SQLite 后端是否已连接。 */
  get connected(): boolean {
    return this.db !== null
  }

  /** FTS5 是否实际可用（表存在 + 运行时支持 + 未被降级）。 */
  get ftsAvailable(): boolean {
    return this.hasFts && !this.ftsDegraded
  }

  /**
   * 按关键词执行一次 FTS 优先、LIKE 兜底的检索。
   * @param keyword - 已 trim 的非空检索词。
   * @param options - 引擎的检索选项。
   * @param limit - 结果上限。
   * @returns 命中列表；未连接数据库时为空。
   */
  search(keyword: string, options: TOptions, limit: number): THit[] {
    if (!this.db) return []
    const normalizedKeyword = normalizeSearchText(keyword).trim()
    if (normalizedKeyword === '') return []
    return runFtsSearch(createFtsLadder(
      { keyword: normalizedKeyword, hasFts: this.hasFts, ftsDegraded: this.ftsDegraded },
      options,
      limit,
      this.ops,
    ))
  }

  /**
   * 读取一行。
   * @param column - 查询列名。
   * @param value - 列值。
   * @param table - 表名；缺省为本形状的主表。
   * @returns 原始行，未找到或查询失败时为 undefined。
   */
  findRow(column: string, value: string, table: string = this.shape.table): Record<string, unknown> | undefined {
    if (!this.db) return undefined
    try {
      return this.db
        .prepare(`SELECT * FROM ${table} WHERE ${column} = ? LIMIT 1`)
        .get(value)
    } catch (error) {
      this.warnQueryFailure('findRow', error)
      return undefined
    }
  }

  /**
   * 按一列的包含匹配读取一页行。
   *
   * 分页让调用方在过滤之后仍能凑满结果条数：效力过滤会丢掉整页里的
   * 失效记录，只取一次固定行数会让现行版本落在窗口之外。行按主键排序，
   * 否则翻页的行序未定义，翻页结果可能漏行或重行。
   * @param column - 匹配列名。
   * @param value - 包含匹配的文本。
   * @param limit - 本页行数上限。
   * @param offset - 跳过的行数。
   * @returns 原始行列表；未连接或查询失败时为空。
   */
  findRowsLikePage(column: string, value: string, limit: number, offset: number): Array<Record<string, unknown>> {
    if (!this.db) return []
    if (normalizeSearchText(value) === '') return []
    try {
      return this.db
        .prepare(`SELECT * FROM ${this.shape.table} WHERE ${SQL_NORMALIZE_FUNCTION}(${column}) LIKE ? ESCAPE '\\' ORDER BY id LIMIT ? OFFSET ?`)
        .all(likePattern(value), limit, offset)
    } catch (error) {
      this.warnQueryFailure('findRowsLike', error)
      return []
    }
  }

  /**
   * 按多列中任一列的包含匹配读取多行。
   *
   * 查询按共享分词器拆成归一化词项并逐词 OR；每词在任一列命中即返回，
   * 与内存后端的多词 OR 口径一致。结果按稳定的排序键升序，翻页与限条
   * 不依赖 SQLite 的输入顺序。
   * @param columns - 参与匹配的列名。
   * @param value - 包含匹配的查询文本。
   * @param limit - 返回行数上限。
   * @param table - 表名；缺省为本形状的主表。
   * @param orderBy - 同分排序的领域 id 列名；缺省为 `id`。
   * @returns 原始行列表；未连接或查询失败时为空。
   */
  findRowsLikeAny(
    columns: readonly string[],
    value: string,
    limit: number,
    table: string = this.shape.table,
    orderBy: string = 'id',
  ): Array<Record<string, unknown>> {
    if (!this.db) return []
    const terms = extractSearchTerms(value)
    if (terms.length === 0) return []
    const columnClause = columns
      .map(column => `${SQL_NORMALIZE_FUNCTION}(${column}) LIKE ? ESCAPE '\\'`)
      .join(' OR ')
    const where = terms.map(() => `(${columnClause})`).join(' OR ')
    const order = orderBy === 'id' ? 'id' : `${orderBy}, id`
    try {
      return this.db
        .prepare(`SELECT * FROM ${table} WHERE ${where} ORDER BY ${order} LIMIT ?`)
        .all(...terms.flatMap(term => columns.map(() => likePattern(term))), limit)
    } catch (error) {
      this.warnQueryFailure('findRowsLikeAny', error)
      return []
    }
  }

  /**
   * 表内记录数；查询失败时为 0。
   * @param table - 表名。
   * @returns 记录数。
   */
  count(table: string = this.shape.table): number {
    if (!this.db) return 0
    try {
      const row = this.db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }
      return row.c
    } catch (error) {
      this.warnQueryFailure('count', error)
      return 0
    }
  }

  /** 关闭底层数据库连接（未连接时无操作）。 */
  close(): void {
    this.db?.close()
  }

  /**
   * 记录一行损坏数据并让调用方跳过该行。
   * @param error - 行校验失败错误。
   */
  reportRowValidation(error: LegalRowError): void {
    this.logger?.warn(`[legal-knowledge] ${this.shape.label} 跳过损坏行: ${error.message}`)
  }

  /** 同分排序键：领域 id 列升序，再以主键兜底。 */
  private orderByColumns(alias: string): string {
    const tieColumn = this.shape.tieColumn ?? 'id'
    return tieColumn === 'id' ? `${alias}.id` : `${alias}.${tieColumn}, ${alias}.id`
  }

  private degradeFts(reason: string): void {
    this.ftsDegraded = true
    this.logger?.warn(`[legal-knowledge] ${this.shape.label} FTS5 不可用，已降级 LIKE: ${reason}`)
  }

  /** Report a failed query instead of letting it look like an empty result. */
  private warnQueryFailure(operation: string, error: unknown): void {
    this.logger?.warn(`[legal-knowledge] ${this.shape.label} ${operation} 查询失败: ${errorMessage(error)}`)
  }

  private searchFts(keyword: string, options: TOptions, limit: number): THit[] {
    return this.searchFtsWithQuery(escapeFtsPhrase(keyword), options, limit)
  }

  private searchFtsKeywords(keywords: string[], options: TOptions, limit: number): THit[] {
    return this.searchFtsWithQuery(joinFtsOrTerms(keywords), options, limit)
  }

  /**
   * Read pages until a post-filter has enough hits, or one page when there is none.
   * @param limit - the number of hits the caller asked for.
   * @param options - the engine's search options, passed to the post-filter.
   * @param via - which rung produced the rows.
   * @param readPage - one page of raw rows for a page size and offset.
   * @returns the hits after the post-filter, or the raw hits when none is declared.
   */
  private collectPaged(
    limit: number,
    options: TOptions,
    via: 'fts' | 'like',
    readPage: (pageSize: number, offset: number) => Array<Record<string, unknown>>,
  ): THit[] {
    const hasPostFilter = this.shape.postFilter !== undefined
    const pageSize = hasPostFilter ? POST_FILTER_PAGE_SIZE : Math.max(limit, 1)
    const visible: THit[] = []
    let offset = 0
    for (;;) {
      const rows = readPage(pageSize, offset)
      if (rows.length === 0) break
      const pageHits: THit[] = []
      for (const row of rows) {
        try {
          pageHits.push(this.shape.toHit(row, via))
        } catch (error) {
          if (error instanceof LegalRowError) {
            this.reportRowValidation(error)
            continue
          }
          throw error
        }
      }
      const filtered = this.shape.postFilter === undefined ? pageHits : this.shape.postFilter(pageHits, options)
      const remaining = limit - visible.length
      if (filtered.length > 0 && remaining > 0) visible.push(...filtered.slice(0, remaining))
      if (visible.length >= limit) return visible
      if (rows.length < pageSize) break
      offset += rows.length
    }
    return visible
  }

  private searchFtsWithQuery(matchQuery: string, options: TOptions, limit: number): THit[] {
    /* v8 ignore next -- the ladder reaches this method only after search() saw a connection */
    if (this.db === null) return []
    const db = this.db
    return this.collectPaged(limit, options, 'fts', (pageSize, offset) => {
      const { sql, params } = this.buildFtsQuery(options, pageSize, offset)
      // A failed MATCH propagates to runFtsSearch, which degrades sticky and
      // retries LIKE with the original query instead of an FTS expression.
      return db.prepare(sql).all(matchQuery, ...params)
    })
  }

  private buildFtsQuery(options: TOptions, limit: number, offset: number): { sql: string; params: Array<string | number> } {
    const { alias, ftsTable } = this.shape
    const { sql: filterSql, params: filterParams } = this.shape.filterClause(options, alias)
    const params: Array<string | number> = [...filterParams, limit, offset]
    return {
      sql: `
      SELECT ${alias}.*, bm25(${ftsTable}) AS fts_rank
      FROM ${ftsTable}
      JOIN ${this.shape.table} ${alias} ON ${alias}.id = ${ftsTable}.rowid
      WHERE ${ftsTable} MATCH ?
      ${filterSql}
      ORDER BY bm25(${ftsTable}), ${this.orderByColumns(alias)} LIMIT ? OFFSET ?
    `,
      params,
    }
  }

  /**
   * Match any query term against any LIKE column.
   *
   * The in-memory backend ranks records by how many terms they contain, so the
   * `LIKE` rung must apply the same multi-term OR instead of requiring the whole
   * query to appear as one substring; otherwise the same query returns records
   * on one backend and nothing on the other.
   */
  private searchLike(keyword: string, options: TOptions, limit: number): THit[] {
    const terms = extractSearchTerms(keyword)
    if (terms.length === 0) return []
    const { alias, table } = this.shape
    const { sql: filterSql, params: filterParams } = this.shape.filterClause(options, alias)
    const columnClause = this.shape.likeColumns
      .map(column => `${SQL_NORMALIZE_FUNCTION}(${alias}.${column}) LIKE ? ESCAPE '\\'`)
      .join(' OR ')
    const sql = `
      SELECT ${alias}.*
      FROM ${table} ${alias}
      WHERE ${terms.map(() => `(${columnClause})`).join(' OR ')}
      ${filterSql}
      ORDER BY ${this.orderByColumns(alias)}
      LIMIT ? OFFSET ?
    `
    try {
      /* v8 ignore next -- search() and the FTS catch reach this method only with a connection */
      if (this.db === null) return []
      const db = this.db
      return this.collectPaged(limit, options, 'like', (pageSize, offset) => {
        const params: Array<string | number> = [
          ...terms.flatMap(term => this.shape.likeColumns.map(() => likePattern(term))),
          ...filterParams,
          pageSize,
          offset,
        ]
        return db.prepare(sql).all(...params)
      })
    } catch (error) {
      this.warnQueryFailure('searchLike', error)
      return []
    }
  }
}

/**
 * 双后端检索引擎的公共骨构。
 *
 * 子类提供内存检索与表形状；`search`、`close` 与 `ftsAvailable` 在两种
 * 后端下行为一致，由这里统一实现。
 */
export abstract class SqliteBackedEngine<
  TOptions extends { limit?: number | undefined },
  THit,
> {
  protected readonly sqlite: SqliteFtsTable<TOptions, THit>

  /**
   * 创建引擎并连接 SQLite 后端（可无连接，此时只用内存记录）。
   * @param options - 已打开的连接、数据库路径与告警出口。
   * @param shape - 表名、别名、FTS 表、LIKE 列、行映射与过滤。
   */
  protected constructor(options: SqliteSearchBackendOptions, shape: SqliteSearchShape<TOptions, THit>) {
    this.sqlite = new SqliteFtsTable(options, shape)
  }

  /**
   * 按关键词检索；有数据库连接时走 SQLite，否则回退内存记录。
   * @param query - 检索文本。NUL 先去掉，去掉后为空则没有命中。
   * @param options - 引擎的检索选项。`limit` 缺省或非有限时用 10，其余取整后夹在 `[1, 最大安全整数]`。
   * @returns 命中列表。
   */
  search(query: string, options: TOptions): THit[] {
    const limit = resolveResultLimit(options.limit, 10, OPEN_RESULT_MAX)
    const trimmed = prepareSearchText(query)
    if (!trimmed) return []
    // 效力过滤读的是 options.limit，这里必须已经是取整后的上限。
    const capped = { ...options, limit }
    if (this.sqlite.connected) return this.sqlite.search(trimmed, capped, limit)
    return this.searchInMemory(trimmed, capped, limit)
  }

  /** 内存后端检索；只在没有数据库连接时调用。 */
  protected abstract searchInMemory(query: string, options: TOptions, limit: number): THit[]

  /**
   * 按主键或领域 id 读取一条记录，跳过校验失败的 SQLite 行。
   * @param column - 查询列名。
   * @param value - 列值。
   * @param mapRow - SQLite 行到记录的映射。
   * @param fromMemory - 无数据库连接时的内存查找。
   * @param table - 查询表名；缺省为引擎主表。
   * @returns 记录，缺失、损坏或不可见时为 undefined。
   */
  protected readRecord<TRecord>(
    column: string,
    value: string,
    mapRow: (row: Record<string, unknown>) => TRecord,
    fromMemory: () => TRecord | undefined,
    table?: string,
  ): TRecord | undefined {
    const row = table === undefined
      ? this.sqlite.findRow(column, value)
      : this.sqlite.findRow(column, value, table)
    if (row !== undefined) {
      try {
        return mapRow(row)
      } catch (error) {
        if (error instanceof LegalRowError) {
          this.sqlite.reportRowValidation(error)
          return undefined
        }
        throw error
      }
    }
    return this.sqlite.connected ? undefined : fromMemory()
  }

  /** 关闭底层数据库连接（内存模式无操作）。 */
  close(): void {
    this.sqlite.close()
  }

  /** FTS5 是否实际可用（表存在 + 运行时支持 + 未被降级）。 */
  get ftsAvailable(): boolean {
    return this.sqlite.ftsAvailable
  }
}

/**
 * 带内存记录数组的双后端检索引擎；`count` 与 `addRecords` 在 SQLite 与内存模式下一致。
 */
export abstract class RecordBackedSearchEngine<
  TOptions extends { limit?: number | undefined },
  THit,
  TRecord,
> extends SqliteBackedEngine<TOptions, THit> {
  /** 无数据库连接时使用的内存记录数组。 */
  protected records: TRecord[] = []

  /**
   * 记录总数；数据库连接可用时按表计数，否则数内存记录。
   * @returns 总记录数。
   */
  count(): number {
    if (this.sqlite.connected) return this.sqlite.count()
    return this.records.length
  }

  /**
   * 向内存记录补充记录，供初始化与增量加载使用。
   * @param newRecords - 追加的记录。
   */
  addRecords(newRecords: readonly TRecord[]): void {
    this.records.push(...newRecords)
  }
}
