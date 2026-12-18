/**
 * draft-claims 的策略表解析与从权树映射。
 *
 * 读取 `claim_strategy` JSON：校验发明名称、特征表与从权节点，把多保护客体
 * 分组解析成逐组的特征表；再把策略节点的 feature_id 映射回特征文本，得到
 * {@link draftClaims} 引擎的输入节点。解析失败返回可读原因，由执行器降级。
 *
 * @module @deepseek-ai/dsh-patent-core/atoms/handlers/builtin/draft-strategy
 */

import {
  type ClaimSubject,
  type DependentClaimNode,
  type TechDomain,
} from '../../../claim-draft/index.ts'
import { tryParseJson } from '../../../llm-json.ts'
import { isTechDomain, readClaimNumber, readParent } from './claim-json.ts'
import { isRecord } from './state-keys.ts'

/** 策略表中的一条特征；渲染只需要编号与文本。 */
export type StrategyFeature = {
  id: string
  text: string
  kind?: string
}

/** 策略表中的从权节点。 */
export type StrategyNode = {
  number: number
  parent: number | number[]
  feature_id: string
}

/** 已解析的一组保护客体。 */
export type ParsedGroup = {
  subject: ClaimSubject
  claim_name: string
  essential: StrategyFeature[]
  optional: StrategyFeature[]
  nodes: StrategyNode[]
}

/** 已解析的策略表。 */
export type ParsedStrategy = {
  invention_name: string
  tech_domain: TechDomain
  essential: StrategyFeature[]
  optional: StrategyFeature[]
  nodes: StrategyNode[]
  prior_art_text: string
  /** 多保护客体分组；存在时按组渲染独立权利要求。 */
  groups?: ParsedGroup[]
}

/**
 * 读取策略表 JSON。
 * @param raw - `state.claim_strategy` 文本。
 * @returns 解析后的策略表，或失败原因。
 */
export function parseStrategy(raw: string): ParsedStrategy | string {
  const parsed = tryParseJson(raw)
  if (parsed === undefined) return 'state.claim_strategy 不是 JSON 对象'
  const name = parsed['invention_name']
  if (typeof name !== 'string' || name.trim().length === 0) return 'claim_strategy 缺少 invention_name'
  const domainRaw = parsed['tech_domain']
  const priorArtRaw = parsed['prior_art_text']
  const techDomain: TechDomain = isTechDomain(domainRaw) ? domainRaw : 'general'
  const priorArtText = typeof priorArtRaw === 'string' ? priorArtRaw : ''

  const groups = parseGroups(parsed['subject_groups'])
  if (typeof groups === 'string') return groups
  if (groups !== undefined) {
    const first = groups[0]
    /* v8 ignore next -- subject_groups 非空且逐项解析成功时 groups 与输入等长，首项必然存在。 */
    if (first === undefined) return 'claim_strategy.subject_groups 为空'
    return {
      invention_name: name.trim(),
      tech_domain: techDomain,
      essential: first.essential,
      optional: first.optional,
      nodes: first.nodes,
      prior_art_text: priorArtText,
      groups,
    }
  }

  const essential = readFeatures(parsed['essential_features'], false)
  if (typeof essential === 'string') return essential
  if (essential.length === 0) return 'claim_strategy.essential_features 为空'
  const optional = parsed['optional_features'] === undefined
    ? []
    : readFeatures(parsed['optional_features'], true)
  if (typeof optional === 'string') return optional
  const nodes = parsed['dependent_tree'] === undefined ? [] : readNodes(parsed['dependent_tree'])
  if (typeof nodes === 'string') return nodes
  return {
    invention_name: name.trim(),
    tech_domain: techDomain,
    essential,
    optional,
    nodes,
    prior_art_text: priorArtText,
  }
}

/**
 * 读取一组保护客体。
 * @param value - `subject_groups` 值。
 * @returns 已解析的分组；未给出时 undefined；非法时返回原因。
 */
function parseGroups(value: unknown): ParsedGroup[] | string | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length === 0) return 'claim_strategy.subject_groups 不是非空数组'
  const groups: ParsedGroup[] = []
  for (const [index, item] of value.entries()) {
    const group = parseGroup(item, index)
    if (typeof group === 'string') return group
    groups.push(group)
  }
  return groups
}

/**
 * 读取一组保护客体。
 * @param item - 单组对象。
 * @param index - 组下标，用于错误文案。
 * @returns 已解析的分组，或失败原因。
 */
function parseGroup(item: unknown, index: number): ParsedGroup | string {
  const label = `claim_strategy.subject_groups 第 ${index + 1} 项`
  if (!isRecord(item)) return `${label}不是对象`
  const subject = item['subject']
  if (subject !== 'product' && subject !== 'method' && subject !== 'system' && subject !== 'use') {
    return `${label}的 subject 非法`
  }
  const claimName = item['claim_name']
  if (typeof claimName !== 'string' || claimName.trim() === '') return `${label}缺少 claim_name`
  const essential = readFeatures(item['essential_features'], false)
  if (typeof essential === 'string') return `${label}：${essential}`
  if (essential.length === 0) return `${label} essential_features 为空`
  const optional = item['optional_features'] === undefined
    ? []
    : readFeatures(item['optional_features'], true)
  if (typeof optional === 'string') return `${label}：${optional}`
  const nodes = item['dependent_tree'] === undefined ? [] : readNodes(item['dependent_tree'])
  if (typeof nodes === 'string') return `${label}：${nodes}`
  return { subject, claim_name: claimName.trim(), essential, optional, nodes }
}

/**
 * 读取特征数组。
 * @param value - 待解析的数组。
 * @param optional - 是否按可选特征读取 kind。
 * @returns 已解析的特征，或失败原因。
 */
function readFeatures(value: unknown, optional: boolean): StrategyFeature[] | string {
  const label = optional ? 'claim_strategy.optional_features' : 'claim_strategy.essential_features'
  if (!Array.isArray(value)) return `${label} 不是数组`
  const features: StrategyFeature[] = []
  for (const item of value) {
    if (!isRecord(item)) return `${label} 含非对象项`
    const id = item['id']
    const text = item['text']
    if (typeof id !== 'string' || typeof text !== 'string' || id.trim() === '' || text.trim() === '') {
      return `${label} 的 id/text 非法`
    }
    const kind = optional ? item['kind'] : undefined
    features.push({ id, text, ...(typeof kind === 'string' ? { kind } : {}) })
  }
  return features
}

/**
 * 读取从权节点数组。
 * @param value - 待解析的数组。
 * @returns 已解析的节点，或失败原因。
 */
function readNodes(value: unknown): StrategyNode[] | string {
  if (!Array.isArray(value)) return 'claim_strategy.dependent_tree 不是数组'
  const nodes: StrategyNode[] = []
  for (const item of value) {
    if (!isRecord(item)) return 'claim_strategy.dependent_tree 含非对象项'
    const number = readClaimNumber(item['number'])
    const parent = readParent(item['parent'])
    const featureId = item['feature_id']
    if (number === undefined || parent === undefined
      || typeof featureId !== 'string' || featureId.trim() === '') {
      return 'claim_strategy.dependent_tree 的 number/parent/feature_id 非法'
    }
    nodes.push({ number, parent, feature_id: featureId })
  }
  return nodes
}

/**
 * 把策略节点映射成带特征文本的从权树。
 * @param nodes - 策略节点。
 * @param optional - 该组（或单组）的可选特征表，用于把 feature_id 映射回文本。
 * @returns 引擎输入节点，或首个缺失特征的原因。
 */
export function buildTreeFrom(
  nodes: readonly StrategyNode[],
  optional: readonly StrategyFeature[],
): DependentClaimNode[] | string {
  const byId = new Map(optional.map(feature => [feature.id, feature.text]))
  const mapped: DependentClaimNode[] = []
  for (const node of nodes) {
    const text = byId.get(node.feature_id)
    if (text === undefined) return `从权 ${String(node.number)} 的 feature_id ${node.feature_id} 不在策略表中`
    mapped.push({ number: node.number, parent: node.parent, text, feature_id: node.feature_id })
  }
  return mapped
}
