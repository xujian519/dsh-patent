/**
 * evidence-check 字段读取：证据条目字段候选、字符串/布尔/日期读取与形式识别。
 *
 * 只做原始记录的解析与归一化，不做违规判定；供 evidence-check-entry.ts 与
 * evidence-check.ts 的逐条核对和报告渲染共用。
 */

import { readPresentDateText } from '../../../evidence/date.ts'

/**
 * 证据形式属性：同一份证据可以同时是现有技术、外文证据与域外证据，
 * 每项适用检查都须运行，不能按单一分类短路。
 */
export type EvidenceForms = {
  priorArt: boolean
  foreignLanguage: boolean
  overseas: boolean
  witness: boolean
  electronic: boolean
}

/** 证据名称的候选字段。 */
const NAME_FIELDS = ['title', 'name', 'publicationNumber', 'patentNumber', 'id', 'evidenceId', 'label'] as const

/** 证据来源的候选字段。 */
const SOURCE_FIELDS = ['sourceUri', 'source', 'url', 'location', 'document', 'fileName'] as const

/** 提交日的候选字段。 */
export const SUBMITTED_FIELDS = ['submittedAt', 'submitted_at', 'submissionDate', 'submitDate'] as const

/** 公开日的候选字段。 */
export const PUBLICATION_FIELDS = ['publicationDate', 'publication_date', 'publishDate', 'date'] as const

/** 关联理由的候选字段。 */
export const GROUND_FIELDS = ['grounds', 'relatedGrounds', 'ground', 'legalBasis', 'basis'] as const

/** 关联权项的候选字段。 */
export const CLAIM_FIELDS = ['claimRefs', 'claims', 'relatedClaims'] as const

/** 逾期理由的候选字段。 */
export const JUSTIFICATION_FIELDS = ['lateJustification', 'justification', 'lateReason', 'reason'] as const

type DateResolution =
  | { date: Date; text: string }
  | { missing: true }
  | { error: string }

/**
 * 读取候选字段中的第一个非空字符串。
 * @param record - 证据条目。
 * @param fields - 候选字段。
 * @returns 非空字符串，全部缺失时返回 undefined。
 */
export function firstText(record: Record<string, unknown>, fields: readonly string[]): string | undefined {
  for (const field of fields) {
    const raw = record[field]
    if (typeof raw === 'string' && raw.trim().length > 0) return raw.trim()
  }
  return undefined
}

/**
 * 读取候选字段中的第一个非空字符串，**保留原文不 trim**。
 *
 * 仅用于完整性哈希重算：存储的 contentHash 覆盖原始摘录文本，若先 trim 再重算，
 * 首尾带空白的合法摘录会被误判为哈希不一致（S-PAT-011）。判空仍按 trim 后长度。
 * @param record - 证据条目。
 * @param fields - 候选字段。
 * @returns 原始字符串，全部缺失或仅含空白时返回 undefined。
 */
export function firstTextRaw(record: Record<string, unknown>, fields: readonly string[]): string | undefined {
  for (const field of fields) {
    const raw = record[field]
    if (typeof raw === 'string' && raw.trim().length > 0) return raw
  }
  return undefined
}

/**
 * 读取布尔字段；非布尔值视为录入错误。
 * @param record - 证据条目。
 * @param field - 字段名。
 * @returns 布尔值、缺失标记或错误原因。
 */
export function readBoolean(
  record: Record<string, unknown>,
  field: string,
): { value?: boolean; missing?: true; error?: string } {
  const raw = record[field]
  if (raw === undefined || raw === null) return { missing: true }
  if (typeof raw !== 'boolean') return { error: `${field} 必须是布尔值` }
  return { value: raw }
}

/**
 * 读取日期字段。缺失与格式错误分开：缺失进入待核，格式错误直接降级。
 * @param record - 证据条目。
 * @param fields - 候选字段。
 * @param allowMonthOnly - 是否允许仅到年月的日期（按月末推定）。
 * @returns 解析出的日期、缺失标记或错误原因。
 */
export function readDate(
  record: Record<string, unknown>,
  fields: readonly [string, ...string[]],
  allowMonthOnly: boolean,
): DateResolution {
  const field = fields[0]
  const text = firstText(record, fields)
  if (text === undefined) return { missing: true }
  const reading = readPresentDateText(text)
  switch (reading.status) {
    case 'month-only':
      if (!allowMonthOnly) return { error: `${field} 仅精确到月，判定需要具体日期：${reading.text}` }
      return { date: reading.date, text: reading.text }
    case 'unparsable':
      return { error: `${field} 不是可识别的日期：${reading.text}` }
    case 'resolved':
      return { date: reading.date, text: reading.text }
  }
}

/**
 * 识别证据的全部适用形式。中英文标签均可，各项独立命中；未知类型不命中任何项。
 * @param raw - 原始类型字段。
 * @returns 证据形式属性集合。
 */
export function classifyForms(raw: string | undefined): EvidenceForms {
  if (raw === undefined) {
    return {
      priorArt: false,
      foreignLanguage: false,
      overseas: false,
      witness: false,
      electronic: false,
    }
  }
  const text = raw.trim().toLowerCase()
  return {
    priorArt: /(prior[-_ ]?art|现有技术|对比文件|公开出版物|专利文献)/u.test(text),
    foreignLanguage: /(foreign|外文|译文|translation)/u.test(text),
    overseas: /(overseas|域外|境外证据)/u.test(text),
    witness: /(witness|证人|证言)/u.test(text),
    electronic: /(electronic|电子数据|电子证据)/u.test(text),
  }
}

/**
 * 证据显示名：标题 > 文献号 > 证人 > id > 序号。
 * @param record - 证据条目。
 * @param index - 数组下标。
 * @returns 报告用的显示名。
 */
export function displayName(record: Record<string, unknown>, index: number): string {
  return firstText(record, NAME_FIELDS) ?? firstText(record, ['witness']) ?? `#${index + 1}`
}

/**
 * 证据是否有可识别的来源/身份信息。
 * @param record - 证据条目。
 * @returns 是否存在来源或身份字段。
 */
export function hasIdentity(record: Record<string, unknown>): boolean {
  return firstText(record, [...SOURCE_FIELDS, ...NAME_FIELDS, 'witness']) !== undefined
}

/**
 * 读取字符串或字符串数组字段为去重后的非空字符串列表。
 * @param record - 证据条目。
 * @param fields - 候选字段。
 * @returns 去重后的非空字符串列表。
 */
export function readRefs(record: Record<string, unknown>, fields: readonly string[]): string[] {
  const values: string[] = []
  for (const field of fields) {
    const raw = record[field]
    if (typeof raw === 'string' && raw.trim().length > 0) values.push(raw.trim())
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (typeof item === 'string' && item.trim().length > 0) values.push(item.trim())
      }
    }
  }
  return [...new Set(values)]
}
