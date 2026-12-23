/**
 * draft 校验公共原语：对象/数组/字符串/块读取、未知键报告与 {@link DraftValidationError}。
 *
 * 供 claims-spec 与模板两类草案校验共用；业务规则分别留在 validate-spec.ts 与
 * validate-template.ts，本模块只做窄化与违规收集。
 */

import { HarnessError } from '@deepseek-ai/dsh-error'
import { asJsonRecord } from '../llm-json.ts'
import type { DraftBlock } from './types.ts'

/** 草案校验失败：聚合全部违规；继承 `HarnessError` 使错误码进入 `tool/result`。 */
export class DraftValidationError extends HarnessError {
  /** 逐条违规（路径 + 原因）。 */
  readonly violations: string[]

  constructor(violations: string[]) {
    super(`草案校验失败（${violations.length} 项）：\n- ${violations.join('\n- ')}`, 'draft_validation_failed')
    this.violations = violations
  }
}

/** 块类型可用项。 */
const BLOCK_KINDS = ['paragraph', 'list', 'table'] as const

/** paragraph 块可用键。 */
const PARAGRAPH_KEYS = ['kind', 'text'] as const

/** list 块可用键。 */
const LIST_KEYS = ['kind', 'items', 'ordered'] as const

/** table 块可用键。 */
const TABLE_KEYS = ['kind', 'name', 'header', 'rows'] as const

/** 表名禁止的行首形态：`表1`、`表 2`。 */
const TABLE_NUMBER_PREFIX = /^\s*表\s*\d/

/** 用顿号连接可用项列表。 */
export function available(parts: readonly string[]): string {
  return parts.join('、')
}

/** 记录未知键；返回是否有未知键。 */
export function reportUnknownKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
  violations: string[],
): boolean {
  let unknown = false
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) {
      violations.push(`${path}${path === '' ? '' : '.'}${key} 未知（可用项：${available(allowed)}）`)
      unknown = true
    }
  }
  return unknown
}

/** 非空字符串校验：非字符串或空（含纯空白）返回 undefined 并记违规。 */
export function requireNonEmptyString(value: unknown, path: string, violations: string[]): string | undefined {
  if (typeof value !== 'string') {
    violations.push(`${path} 必须是字符串`)
    return undefined
  }
  if (value.trim() === '') {
    violations.push(`${path} 为空`)
    return undefined
  }
  return value
}

/** 读取对象中一个必填非空字符串字段。 */
export function readRequiredString(record: Record<string, unknown>, key: string, path: string, violations: string[]): string | undefined {
  if (!Object.hasOwn(record, key)) {
    violations.push(`${path}.${key} 缺失`)
    return undefined
  }
  return requireNonEmptyString(record[key], `${path}.${key}`, violations)
}

/**
 * 非数组若包在 `item` 键下，告诉模型直接传数组。
 * 不拆这层包装：字符串和数组两种包法不能当成同一种成功。
 */
function itemWrapperHint(value: unknown): string {
  const record = asJsonRecord(value)
  if (record !== undefined && Object.hasOwn(record, 'item')) {
    return '；当前是带 item 的对象，请直接传 JSON 数组，不要包在 item 里'
  }
  return ''
}

/** 读取数组：缺失、非数组记违规；给出 emptyMessage 时空数组也记违规。 */
export function readArray(value: unknown, path: string, violations: string[], emptyMessage?: string): unknown[] | undefined {
  if (value === undefined) {
    violations.push(`${path} 缺失`)
    return undefined
  }
  if (!Array.isArray(value)) {
    violations.push(`${path} 必须是数组${itemWrapperHint(value)}`)
    return undefined
  }
  if (emptyMessage !== undefined && value.length === 0) {
    violations.push(`${path} ${emptyMessage}`)
    return undefined
  }
  return value as unknown[]
}

/** 读取字符串数组：缺失、非数组、非字符串项、空项均记违规；给出 emptyMessage 时空数组也记违规。 */
export function readStringList(
  value: unknown,
  path: string,
  violations: string[],
  emptyMessage: string | undefined = '至少一项',
): string[] | undefined {
  return readStringListWith(path, violations, readArray(value, path, violations, emptyMessage))
}

/** 逐项校验字符串数组并保持数组长度一致。 */
export function readStringListWith(path: string, violations: string[], array: unknown[] | undefined): string[] | undefined {
  if (array === undefined) return undefined
  const items: string[] = []
  array.forEach((item, index) => {
    const text = requireNonEmptyString(item, `${path}[${index}]`, violations)
    if (text !== undefined) {
      items.push(text)
    }
  })
  return items.length === array.length ? items : undefined
}

/**
 * 校验块数组；返回窄化后的块数组。
 * @param value - 待校验的块数组（unknown）。
 * @param path - 违规消息中的位置前缀。
 * @param violations - 违规收集器。
 * @returns 窄化后的块数组；存在违规返回 undefined。
 */
export function validateBlocks(value: unknown, path: string, violations: string[], allowEmpty = false): DraftBlock[] | undefined {
  const array = readArray(value, path, violations, allowEmpty ? undefined : '至少一个块')
  if (array === undefined) return undefined
  const blocks: DraftBlock[] = []
  array.forEach((item, index) => {
    const block = validateBlock(item, `${path}[${index}]`, violations)
    if (block !== undefined) {
      blocks.push(block)
    }
  })
  return blocks.length === array.length ? blocks : undefined
}

/**
 * 校验单个块；返回窄化后的块。
 * @param value - 待校验的块（unknown）。
 * @param path - 违规消息中的位置前缀。
 * @param violations - 违规收集器。
 * @returns 窄化后的块；存在违规返回 undefined。
 */
function validateBlock(value: unknown, path: string, violations: string[]): DraftBlock | undefined {
  const record = asJsonRecord(value)
  if (record === undefined) {
    violations.push(`${path} 必须是对象`)
    return undefined
  }
  const kind = record.kind
  if (kind !== 'paragraph' && kind !== 'list' && kind !== 'table') {
    violations.push(`${path} 未知块类型 ${JSON.stringify(kind)}（可用项：${available(BLOCK_KINDS)}）`)
    return undefined
  }
  const hasUnknownKeys = reportUnknownKeys(record, kind === 'paragraph' ? PARAGRAPH_KEYS : kind === 'list' ? LIST_KEYS : TABLE_KEYS, path, violations)
  if (kind === 'paragraph') {
    const text = readRequiredString(record, 'text', path, violations)
    if (text === undefined) return undefined
    return hasUnknownKeys ? undefined : { kind, text }
  }
  if (kind === 'list') {
    const items = readStringList(record.items, `${path}.items`, violations)
    if (items === undefined) return undefined
    const ordered = record.ordered
    if (ordered !== undefined && typeof ordered !== 'boolean') {
      violations.push(`${path}.ordered 必须是布尔值`)
      return undefined
    }
    if (hasUnknownKeys) return undefined
    return ordered === undefined ? { kind, items } : { kind, items, ordered }
  }
  return validateTable(record, path, violations, hasUnknownKeys)
}

/**
 * 校验 table 块（kind 已确认）。
 * @param record - 块的 JSON 对象。
 * @param path - 违规消息中的位置前缀。
 * @param violations - 违规收集器。
 * @param unknownKeys - 是否已记录未知键违规。
 * @returns 窄化后的块；存在违规返回 undefined。
 */
function validateTable(record: Record<string, unknown>, path: string, violations: string[], unknownKeys: boolean): DraftBlock | undefined {
  const name = readRequiredString(record, 'name', path, violations)
  const header = readStringList(record.header, `${path}.header`, violations, '至少一列')
  const rowsArray = readArray(record.rows, `${path}.rows`, violations, '至少一行')
  let valid = !unknownKeys
  if (name !== undefined && TABLE_NUMBER_PREFIX.test(name)) {
    violations.push(`${path}.name 不得以「表+数字」开头（编号由渲染器自动生成）：${JSON.stringify(name)}`)
    valid = false
  }
  const rows: string[][] = []
  if (rowsArray !== undefined && header !== undefined) {
    rowsArray.forEach((rowValue, rowIndex) => {
      const row = readStringList(rowValue, `${path}.rows[${rowIndex}]`, violations)
      if (row === undefined) {
        valid = false
        return
      }
      if (row.length !== header.length) {
        violations.push(`${path}.rows[${rowIndex}] 行宽 ${row.length} 与表头 ${header.length} 列不一致`)
        valid = false
        return
      }
      rows.push(row)
    })
  } else if (rowsArray === undefined) {
    valid = false
  }
  if (name === undefined || header === undefined || !valid) return undefined
  return { kind: 'table', name, header, rows }
}
