/**
 * 带目标 PFIE 节点 id 的特征和效果，供可选的严格配对模式使用。
 * @module @deepseek-ai/dsh-patent-core/pfie/targeted-facts
 */

import { asRecord } from '@deepseek-ai/dsh-value'
import { readStringArray, readText, pfeTextItems, type PfeParseResult } from './model.ts'
import type { PFETriple } from './types.ts'

/** extract 支持的目标事实输出模式。 */
export const TARGETED_FEATURES_MODE = 'targeted_features'
export const TARGETED_EFFECTS_MODE = 'targeted_effects'
export type TargetedFactsMode = typeof TARGETED_FEATURES_MODE | typeof TARGETED_EFFECTS_MODE

/** 一条已绑定目标节点的存储值。 */
export type TargetedFact = { readonly targetId: string; readonly value: string }

/** 目标事实集合；特征与效果分别替换同类位置配对。 */
export type TargetedFactsInput = {
  readonly features?: readonly TargetedFact[]
  readonly effects?: readonly TargetedFact[]
}

/** 目标事实应用结果。 */
export type TargetedFactsApplyResult =
  | { readonly ok: true; readonly triples: readonly PFETriple[] }
  | { readonly ok: false; readonly reason: string }

/** 模型或状态中的目标事实解析结果。 */
export type TargetedFactsParseResult =
  | { readonly ok: true; readonly values: readonly TargetedFact[] }
  | { readonly ok: false; readonly reason: string }

/** 读取 extract 的目标事实模式。 */
export function readTargetedFactsMode(value: unknown): PfeParseResult<TargetedFactsMode | undefined> {
  if (value === undefined) return { ok: true, value: undefined }
  if (typeof value !== 'string') return { ok: false, reason: 'output_mode 不是字符串' }
  if (value === TARGETED_FEATURES_MODE || value === TARGETED_EFFECTS_MODE) {
    return { ok: true, value }
  }
  if (value === 'problem_insight') return { ok: true, value: undefined }
  return { ok: false, reason: `未知的 output_mode：${value}` }
}

/** 读取目标节点 id 数组；模式启用时不允许空列表和重复 id。 */
export function parseTargetUnitIds(value: unknown): PfeParseResult<readonly string[]> {
  const raw = readStringArray(value, 'target_unit_ids')
  if (typeof raw === 'string') return { ok: false, reason: raw }
  const ids = raw.map(item => item.trim())
  if (ids.length === 0) return { ok: false, reason: 'target_unit_ids 不能为空' }
  if (ids.some(item => item.length === 0)) return { ok: false, reason: 'target_unit_ids 含有空 id' }
  if (new Set(ids).size !== ids.length) return { ok: false, reason: 'target_unit_ids 含有重复 id' }
  return { ok: true, value: ids }
}

function parseFacts(
  value: unknown,
  targetIds: readonly string[],
  label: string,
  targetField: 'target_id' | 'targetId',
): TargetedFactsParseResult {
  if (!Array.isArray(value)) return { ok: false, reason: `${label} 不是数组` }
  const allowed = new Set(targetIds)
  const values: TargetedFact[] = []
  for (const [index, raw] of value.entries()) {
    const item = asRecord(raw)
    if (item === null) return { ok: false, reason: `${label} 第 ${index + 1} 项不是对象` }
    const targetId = readText(item[targetField], targetField)
    const text = readText(item['value'], 'value')
    if (targetId === undefined || text === undefined) {
      return { ok: false, reason: `${label} 第 ${index + 1} 项缺少非空 ${targetField} 或 value` }
    }
    if (!allowed.has(targetId)) {
      return { ok: false, reason: `${label} 第 ${index + 1} 项引用了未知目标节点 ${targetId}` }
    }
    values.push({ targetId, value: text })
  }
  return { ok: true, values }
}

/**
 * 解析模型返回的带目标 id 事实。
 * @param value - 模型 JSON 中的数组。
 * @param targetIds - 允许的目标节点 id。
 * @param label - 输出键，参与错误说明。
 * @returns 已校验的 camelCase 存储值。
 */
export function parseTargetedFacts(
  value: unknown,
  targetIds: readonly string[],
  label: TargetedFactsMode,
): TargetedFactsParseResult {
  return parseFacts(value, targetIds, label, 'target_id')
}

/** 校验 merge 状态中已存储的目标事实。 */
export function parseStoredTargetedFacts(
  value: unknown,
  targetIds: readonly string[],
  label: string,
): TargetedFactsParseResult {
  return parseFacts(value, targetIds, label, 'targetId')
}

/**
 * 把目标事实追加到对应 PFIE 条目，不修改输入。
 * @param triples - 已构造的 PFIE 条目。
 * @param facts - 按目标节点分类的特征与效果。
 * @returns 新 PFIE 数组；未知目标或空值失败。
 */
export function applyTargetedFacts(
  triples: readonly PFETriple[],
  facts: TargetedFactsInput,
): TargetedFactsApplyResult {
  const allowed = new Set(triples.map(item => item.id))
  for (const [label, values] of [['features', facts.features], ['effects', facts.effects]] as const) {
    for (const fact of values ?? []) {
      if (!allowed.has(fact.targetId)) return { ok: false, reason: `${label} 引用了未知目标节点 ${fact.targetId}` }
      if (fact.value.trim().length === 0) return { ok: false, reason: `${label} 含有空值` }
    }
  }
  return {
    ok: true,
    triples: triples.map(triple => ({
      ...triple,
      features: [
        ...pfeTextItems(triple.features),
        ...(facts.features ?? []).filter(item => item.targetId === triple.id).map(item => item.value.trim()),
      ],
      effects: [
        ...pfeTextItems(triple.effects),
        ...(facts.effects ?? []).filter(item => item.targetId === triple.id).map(item => item.value.trim()),
      ],
    })),
  }
}
