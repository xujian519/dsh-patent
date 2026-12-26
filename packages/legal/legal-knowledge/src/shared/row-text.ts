/**
 * SQLite 行值到文本的窄化。
 *
 * `node:sqlite` 返回的行是 `Record<string, unknown>`；模板插值或 `String()`
 * 直接作用于未知值会把对象渲染成 `[object Object]`。检索引擎只接受标量列，
 * 因此这里把非标量显式收敛为空串，避免把占位字符串当成检索结果。
 * @module @deepseek-ai/dsh-legal-knowledge/shared/row-text
 */

import type { CaseLawDocType, JudicialInterpretationRecord, LegalLevel } from '../types.ts'

/** 持久化数据库行列损坏：携带表名、列名与原始值，供调用方告警并跳过该行。 */
export class LegalRowError extends /* plain-error: row-corruption sentinel handled by callers; no machine code */ Error {
  /** 表名。 */
  readonly table: string
  /** 列名。 */
  readonly column: string
  /** 数据库中的原始值。 */
  readonly value: unknown

  /**
   * @param table - 表名。
   * @param column - 列名。
   * @param value - 原始列值。
   * @param detail - 损坏说明。
   */
  constructor(table: string, column: string, value: unknown, detail: string) {
    super(`${detail}（表 ${table} 列 ${column} 值 ${describeRowValue(value)}）`)
    this.name = 'LegalRowError'
    this.table = table
    this.column = column
    this.value = value
  }
}

/** 安全展示错误消息中的原始列值。 */
function describeRowValue(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number' && !Number.isFinite(value)) return String(value)
  if (typeof value === 'bigint') return `${value}n`
  if (value === null) return 'null'
  if (value === undefined) return 'undefined'
  if (typeof value === 'object') return Array.isArray(value) ? '[array]' : '[object]'
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'symbol') return String(value)
  return '[unknown]'
}

/**
 * 把一个未知列值渲染为文本。
 * @param value - 数据库行中的列值。
 * @returns 字符串原样返回；数字、bigint、布尔值转为字面量；其余为空串。
 */
export function columnText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') {
    return String(value)
  }
  return ''
}

/** 读取 snake_case 或 camelCase 列值，优先非空的一侧。 */
function pickRowValue(row: Record<string, unknown>, snake: string, camel: string): unknown {
  const snakeValue = row[snake]
  if (snakeValue !== undefined && snakeValue !== null) return snakeValue
  return row[camel]
}

/** 解析单个条号原始值；仅接受安全正整数的数值或严格十进制文本。 */
function parseArticleNumberValue(value: unknown, table: string, column: string): number {
  let parsed: number
  if (typeof value === 'number') {
    parsed = value
  } else if (typeof value === 'bigint') {
    if (value <= 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new LegalRowError(table, column, value, '条号必须是正安全整数')
    }
    parsed = Number(value)
  } else if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!/^[1-9]\d*$/.test(trimmed)) {
      throw new LegalRowError(table, column, value, '条号必须是正安全整数')
    }
    parsed = Number(trimmed)
  } else {
    throw new LegalRowError(table, column, value, '条号必须是正安全整数')
  }
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new LegalRowError(table, column, value, '条号必须是正安全整数')
  }
  return parsed
}

/** 解析条号列的 snake/camel 别名，两个别名都存在时必须一致。 */
function parseArticleNumber(row: Record<string, unknown>, table: string): number {
  const snake = row.article_number
  const camel = row.articleNumber
  const present: Array<{ column: string; value: unknown }> = []
  if (snake !== undefined && snake !== null) present.push({ column: 'article_number', value: snake })
  if (camel !== undefined && camel !== null) present.push({ column: 'articleNumber', value: camel })
  const [firstEntry] = present
  if (firstEntry === undefined) return 0
  const first = parseArticleNumberValue(firstEntry.value, table, firstEntry.column)
  for (const item of present.slice(1)) {
    const parsed = parseArticleNumberValue(item.value, table, item.column)
    if (parsed !== first) {
      throw new LegalRowError(table, 'article_number', present.map(entry => entry.value), '条号的 snake/camel 列值不一致')
    }
  }
  return first
}

/** 解析三态 `expired` 列：仅接受整数 0/1 或可无歧义迁移的文本 "0"/"1"。 */
function parseExpired(value: unknown, table: string): number {
  if (typeof value === 'number') {
    if (Number.isInteger(value) && (value === 0 || value === 1)) return value
  } else if (typeof value === 'bigint') {
    if (value === 0n) return 0
    if (value === 1n) return 1
  } else if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed === '0') return 0
    if (trimmed === '1') return 1
  }
  throw new LegalRowError(table, 'expired', value, 'expired 必须是 0/1 的三态值，不能宽容解析')
}

const LEGAL_LEVELS: readonly LegalLevel[] = ['法律', '行政法规', '司法解释', '地方性法规', '部门规章', '其他']

/**
 * 校验并规范化法规层级；缺失或空白归入 `其他`，非空未知值按损坏行拒绝。
 * @param value - 原始 `level` 列值。
 * @param table - 表名，用于错误消息。
 * @param column - 列名，用于错误消息。
 * @returns 闭集内的法规层级。
 */
export function normalizeLegalLevel(value: unknown, table = 'legal_regulations', column = 'level'): LegalLevel {
  if (value === undefined || value === null) return '其他'
  if (typeof value !== 'string') {
    throw new LegalRowError(table, column, value, '法规层级不在允许闭集内')
  }
  if (value.trim() === '') return '其他'
  if ((LEGAL_LEVELS as readonly string[]).includes(value)) return value as LegalLevel
  throw new LegalRowError(table, column, value, '法规层级不在允许闭集内')
}

/**
 * 校验并规范化案例文书类型；缺失或空白使用既有默认 `judgment`，未知值按损坏行拒绝。
 * @param value - 原始 `doc_type` 列值。
 * @param table - 表名，用于错误消息。
 * @param column - 列名，用于错误消息。
 * @returns 闭集内的文书类型。
 */
export function normalizeCaseDocType(value: unknown, table = 'case_law', column = 'doc_type'): CaseLawDocType {
  if (value === undefined || value === null) return 'judgment'
  if (typeof value !== 'string') {
    throw new LegalRowError(table, column, value, '案例文书类型不在允许闭集内')
  }
  if (value.trim() === '') return 'judgment'
  if (value === 'judgment' || value === 'guiding') return value
  throw new LegalRowError(table, column, value, '案例文书类型不在允许闭集内')
}

/**
 * 校验并规范化司法解释类型；缺失或空白使用既有默认 `judicial-interpretation`，未知值按损坏行拒绝。
 * @param value - 原始 `interpretation_type` 列值。
 * @param table - 表名，用于错误消息。
 * @param column - 列名，用于错误消息。
 * @returns 闭集内的司法解释类型。
 */
export function normalizeInterpretationType(
  value: unknown,
  table = 'judicial_interpretations',
  column = 'interpretation_type',
): JudicialInterpretationRecord['interpretationType'] {
  if (value === undefined || value === null) return 'judicial-interpretation'
  if (typeof value !== 'string') {
    throw new LegalRowError(table, column, value, '司法解释类型不在允许闭集内')
  }
  if (value.trim() === '') return 'judicial-interpretation'
  if (value === 'judicial-interpretation' || value === 'guiding-case') return value
  throw new LegalRowError(table, column, value, '司法解释类型不在允许闭集内')
}

/**
 * 判断一个法规层级值能否通过规范化（供内存记录过滤使用）。
 * @param value - 记录中的层级。
 * @returns 合法时 true。
 */
export function isValidLegalLevel(value: unknown): boolean {
  try {
    normalizeLegalLevel(value)
    return true
  } catch (error) {
    /* v8 ignore next -- normalizeLegalLevel throws only LegalRowError */
    if (error instanceof LegalRowError) return false
    /* v8 ignore next -- normalizeLegalLevel throws only LegalRowError */
    throw error
  }
}

/**
 * 判断一个案例文书类型值能否通过规范化（供内存记录过滤使用）。
 * @param value - 记录中的文书类型。
 * @returns 合法时 true。
 */
export function isValidCaseDocType(value: unknown): boolean {
  try {
    normalizeCaseDocType(value)
    return true
  } catch (error) {
    /* v8 ignore next -- normalizeCaseDocType throws only LegalRowError */
    if (error instanceof LegalRowError) return false
    /* v8 ignore next -- normalizeCaseDocType throws only LegalRowError */
    throw error
  }
}

/**
 * 判断一个司法解释类型值能否通过规范化（供内存记录过滤使用）。
 * @param value - 记录中的司法解释类型。
 * @returns 合法时 true。
 */
export function isValidInterpretationType(value: unknown): boolean {
  try {
    normalizeInterpretationType(value)
    return true
  } catch (error) {
    /* v8 ignore next -- normalizeInterpretationType throws only LegalRowError */
    if (error instanceof LegalRowError) return false
    /* v8 ignore next -- normalizeInterpretationType throws only LegalRowError */
    throw error
  }
}

/** 带时间效力列的检索记录。 */
type DatedRowRecord = {
  /** 公布日（YYYY-MM-DD）。 */
  publishDate?: string | undefined
  /** 失效日（YYYY-MM-DD）。 */
  expiryDate?: string | undefined
  /** 废止标记：0=未废止，1=已废止；缺失表示未核验。 */
  expired?: number | undefined
  /** 来源文件路径。 */
  sourcePath?: string | undefined
}

/** 条号与条文列，法规、司法解释与指导性案例均有。 */
type ArticleRowColumns = {
  /** 施行日（YYYY-MM-DD）。 */
  effectiveDate: string
  /** 条号。 */
  articleNumber: number
  /** 条文内容。 */
  articleText: string
}

/**
 * 读取行里的施行日、条号与条文列。
 * @param row - 原始数据库行。
 * @param table - 表名，用于损坏行错误消息。
 * @returns 三列的值；缺失列按空串或 0 处理。
 * @throws LegalRowError 条号不是安全正整数或别名冲突时。
 */
export function articleRowColumns(row: Record<string, unknown>, table = 'legal_regulations'): ArticleRowColumns {
  return {
    effectiveDate: columnText(pickRowValue(row, 'effective_date', 'effectiveDate')),
    articleNumber: parseArticleNumber(row, table),
    articleText: columnText(pickRowValue(row, 'article_text', 'articleText')),
  }
}

/**
 * 把行里的可选时间效力与来源列写入记录。
 *
 * 四列在数据库中均可缺失；只有实际出现时才写入对象属性，
 * 以保留 `exactOptionalPropertyTypes` 下「缺失」与「显式 null」的区别。
 * `expired` 只接受 0/1 或严格文本形式，非法值抛出 {@link LegalRowError} 使调用方跳过该行。
 * @param record - 已构建的记录。
 * @param row - 原始数据库行。
 * @param table - 表名，用于损坏行错误消息。
 * @returns 同一记录对象。
 * @throws LegalRowError `expired` 列无法无歧义解析时。
 */
export function assignDatedColumns<T extends DatedRowRecord>(
  record: T,
  row: Record<string, unknown>,
  table = 'dated_row',
): T {
  const publishDateVal = pickRowValue(row, 'publish_date', 'publishDate')
  if (publishDateVal != null) record.publishDate = columnText(publishDateVal)
  const expiryDateVal = pickRowValue(row, 'expiry_date', 'expiryDate')
  if (expiryDateVal != null) record.expiryDate = columnText(expiryDateVal)
  const expiredVal = row.expired
  if (expiredVal !== undefined && expiredVal !== null) record.expired = parseExpired(expiredVal, table)
  const sourcePathVal = pickRowValue(row, 'source_path', 'sourcePath')
  if (sourcePathVal != null) record.sourcePath = columnText(sourcePathVal)
  return record
}
