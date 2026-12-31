/**
 * PFIE 外部输入的边界解析与节点选择。
 * @module @deepseek-ai/dsh-patent-core/pfie/model
 */

import { asRecord } from '@deepseek-ai/dsh-value'
import type { PFETriple } from './types.ts'

/** 解析结果。 */
export type PfeParseResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: string }

/** 读取字符串数组；任一项不是字符串即返回失败原因。 */
export function readStringArray(value: unknown, label: string): string[] | string {
  if (!Array.isArray(value)) return `${label} 不是数组`
  const result: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') return `${label} 含有非字符串项`
    result.push(item)
  }
  return result
}

/**
 * 将 PFIE 文本列表中的合法项 trim 后返回，用于统一判定与展示。
 * @param values - 待归一的文本列表。
 * @returns 去除首尾空白后仍非空的项。
 */
export function pfeTextItems(values: readonly string[] | undefined): string[] {
  return (values ?? []).map(value => value.trim()).filter(value => value.length > 0)
}

/**
 * PFIE 文本列表是否至少有一项非空内容。
 * @param values - 待判定的文本列表。
 * @returns 至少一项 trim 后非空时为 true。
 */
export function hasPfeText(values: readonly string[] | undefined): boolean {
  return pfeTextItems(values).length > 0
}

/**
 * 读取 PFIE 特征/效果文本列表：拒绝非字符串与仅含空白的项，合法项统一 trim。
 * @param value - 外部 JSON 值。
 * @param label - 错误文本中的字段路径。
 * @returns 归一化后的文本数组，或错误原因。
 */
export function readPfeTextArray(value: unknown, label: string): string[] | string {
  const raw = readStringArray(value, label)
  if (typeof raw === 'string') return raw
  const result = raw.map(item => item.trim())
  return result.some(item => item.length === 0) ? `${label} 含有空项` : result
}

/** 读取非空字符串。 */
export function readText(value: unknown, _label: string): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

/**
 * 校验并规范化外部传入的 PFIE 数组。
 * @param value - `pfe_triples` 的未知 JSON 值。
 * @returns 已去除空字段的 PFIE 条目，或具体错误。
 */
export function parsePfeTriples(value: unknown): PfeParseResult<PFETriple[]> {
  if (!Array.isArray(value)) return { ok: false, reason: 'pfe_triples 不是数组' }
  const triples: PFETriple[] = []
  const ids = new Set<string>()
  for (const [index, raw] of value.entries()) {
    const record = asRecord(raw)
    if (record === null) return { ok: false, reason: `pfe_triples 第 ${index + 1} 项不是对象` }
    const id = readText(record['id'], 'id')
    const problem = readText(record['problem'], 'problem')
    if (id === undefined) return { ok: false, reason: `pfe_triples 第 ${index + 1} 项缺少非空 id` }
    if (problem === undefined) return { ok: false, reason: `pfe_triples ${id} 缺少非空 problem` }
    if (ids.has(id)) return { ok: false, reason: `pfe_triples 的 id 重复：${id}` }
    ids.add(id)
    const features = readPfeTextArray(record['features'], `pfe_triples ${id} 的 features`)
    if (typeof features === 'string') return { ok: false, reason: features }
    const effects = readPfeTextArray(record['effects'], `pfe_triples ${id} 的 effects`)
    if (typeof effects === 'string') return { ok: false, reason: effects }
    const insight = record['insight'] === undefined ? undefined : readText(record['insight'], 'insight')
    if (record['insight'] !== undefined && insight === undefined) {
      return { ok: false, reason: `pfe_triples ${id} 的 insight 不是非空字符串` }
    }
    const parentId = record['parentId'] === undefined ? undefined : readText(record['parentId'], 'parentId')
    if (record['parentId'] !== undefined && parentId === undefined) {
      return { ok: false, reason: `pfe_triples ${id} 的 parentId 不是非空字符串` }
    }
    triples.push({
      id,
      problem,
      ...(insight === undefined ? {} : { insight }),
      ...(parentId === undefined ? {} : { parentId }),
      features,
      effects,
    })
  }
  for (const triple of triples) {
    if (triple.parentId !== undefined && !ids.has(triple.parentId)) {
      return { ok: false, reason: `pfe_triples ${triple.id} 引用了不存在的 parentId ${triple.parentId}` }
    }
  }
  const byId = new Map(triples.map(triple => [triple.id, triple]))
  for (const triple of triples) {
    const visited = new Set<string>()
    let cursor: PFETriple | undefined = triple
    while (cursor !== undefined) {
      if (visited.has(cursor.id)) return { ok: false, reason: `pfe_triples 的父子引用成环：${cursor.id}` }
      visited.add(cursor.id)
      cursor = cursor.parentId === undefined ? undefined : byId.get(cursor.parentId)
    }
  }
  return { ok: true, value: triples }
}

/** 节点选择结果。 */
export type PfeUnitSelection = {
  readonly selected: readonly PFETriple[]
  readonly requestedIds: readonly string[]
}

/**
 * 从显式节点列表或调用上限中确定本次审查范围。
 * @param triples - 全部 PFIE 条目。
 * @param unitIds - 可选显式节点列表。
 * @param maxUnits - 未显式列节点时允许审查的最大条目数。
 * @returns 按输入顺序选择的节点，非法选择明确失败。
 */
export function selectPfeUnits(
  triples: readonly PFETriple[],
  unitIds: readonly string[] | undefined,
  maxUnits: number | undefined,
): PfeParseResult<PfeUnitSelection> {
  if (maxUnits !== undefined && (!Number.isInteger(maxUnits) || maxUnits <= 0)) {
    return { ok: false, reason: 'max_units 必须是正整数' }
  }
  if (unitIds !== undefined) {
    if (unitIds.length === 0) return { ok: false, reason: 'unit_ids 不能为空数组' }
    if (maxUnits !== undefined && unitIds.length > maxUnits) {
      return { ok: false, reason: 'unit_ids 的数量超过 max_units' }
    }
    const unique = new Set(unitIds)
    if (unique.size !== unitIds.length) return { ok: false, reason: 'unit_ids 含有重复项' }
    const known = new Map(triples.map(item => [item.id, item]))
    const selected: PFETriple[] = []
    for (const id of unitIds) {
      const found = known.get(id)
      if (found === undefined) return { ok: false, reason: `unit_ids 引用了不存在的节点 ${id}` }
      selected.push(found)
    }
    return { ok: true, value: { selected, requestedIds: [...unitIds] } }
  }
  const selected = triples.slice(0, maxUnits ?? triples.length)
  if (selected.length === 0) return { ok: false, reason: 'pfe_triples 为空，无法选择审查节点' }
  return { ok: true, value: { selected, requestedIds: selected.map(item => item.id) } }
}
