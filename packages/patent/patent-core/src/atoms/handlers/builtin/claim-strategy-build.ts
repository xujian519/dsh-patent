/**
 * claim-strategy 的锚点复核、从权树判定与策略表组装。
 *
 * 模型输出与调用方 `confirmed_features` 共用同一条组装路径：逐条特征必须能在
 * `source_text` 中命中摘录，从权编号在组内从 2 起连续、只引用在先权项且
 * `feature_id` 指向本组可选特征，最接近现有技术编号只接受已点名者；任一条不成立
 * 即返回原因，由执行器降级，不产出半张策略表。字段读取在 claim-strategy-parse.ts。
 *
 * @module @deepseek-ai/dsh-patent-core/atoms/handlers/builtin/claim-strategy-build
 */

import { locateQuote } from '../../../anchor/index.ts'
import { normalizeClaimSubject, resolveDomain } from '../../../claim-draft/index.ts'
import { readJsonString } from '../../../llm-json.ts'
import { isTechDomain } from './claim-json.ts'
import { resolvePriorArtReference } from './claim-strategy-prior-art.ts'
import {
  type ClaimStrategy,
  type ClaimStrategyFeature,
  type ClaimStrategyNode,
  type ClaimStrategySubjectGroup,
  type ModelFeature,
  readFeatureList,
  readTree,
} from './claim-strategy-parse.ts'
import { isRecord } from './state-keys.ts'

/**
 * 复核一条特征的原文锚点。
 * @param feature - 模型或调用方给出的特征。
 * @param source - 交底书原文。
 * @returns 带命中区间的策略特征，或未命中原因。
 */
function anchorFeature(
  feature: ModelFeature,
  optional: boolean,
  source: string,
): { ok: true; feature: ClaimStrategyFeature } | { ok: false; reason: string } {
  const anchor = locateQuote(feature.anchor, source)
  if (!anchor.matched) {
    return { ok: false, reason: `${optional ? '可选' : '必要'}特征 ${feature.id} 摘录未在交底书原文中命中` }
  }
  return {
    ok: true,
    feature: {
      ...feature,
      anchor_reason: anchor.reason,
      anchor_range: anchor.range,
    },
  }
}

/**
 * 复核一组特征的原文锚点，并登记它们占用的编号。
 * @param raw - 已解析的特征。
 * @param optional - 是否按可选特征复核。
 * @param source - 交底书原文。
 * @param seenIds - 已占用的特征编号。
 * @returns 带命中区间的特征，或首个失败原因。
 */
function anchorFeatureList(
  raw: readonly ModelFeature[],
  optional: boolean,
  source: string,
  seenIds: Set<string>,
): ClaimStrategyFeature[] | string {
  const features: ClaimStrategyFeature[] = []
  for (const feature of raw) {
    if (seenIds.has(feature.id)) return `特征编号重复：${feature.id}`
    seenIds.add(feature.id)
    const anchored = anchorFeature(feature, optional, source)
    if (!anchored.ok) return anchored.reason
    features.push(anchored.feature)
  }
  return features
}

/**
 * 生成从权节点：显式树优先，否则按可选特征顺序连成线性链。
 * @param tree - 显式从权树，可为空。
 * @param optional - 本组可选特征。
 * @returns 从权节点。
 */
function dependentNodes(tree: readonly ClaimStrategyNode[], optional: readonly ClaimStrategyFeature[]): ClaimStrategyNode[] {
  if (tree.length > 0) return [...tree]
  return optional.map((feature, index) => ({ number: index + 2, parent: index + 1, feature_id: feature.id }))
}

/**
 * 从权编号必须是 2..n 的连续整数。
 * @param nodes - 已通过重复与引用检查的从权节点。
 * @returns 不连续时的原因；连续或空树时返回 undefined。
 */
function contiguousDependentNumbers(nodes: readonly ClaimStrategyNode[]): string | undefined {
  const ordered = [...nodes].sort((left, right) => left.number - right.number)
  for (const [index, node] of ordered.entries()) {
    const expected = index + 2
    if (node.number !== expected) {
      return `从权编号必须从 2 起连续，第 ${String(expected)} 项实为权${String(node.number)}`
    }
  }
  return undefined
}

/**
 * 解析并复核策略表；模型输出与调用方 `confirmed_features` 共用同一条路径。
 * @param raw - 待解析的策略对象。
 * @param source - 交底书原文。
 * @param novelty - 新颖性结论。
 * @param priorArt - 已过滤文献数组。
 * @param name - 发明名称。
 * @param domainHint - `state.tech_domain`。
 * @returns 完整策略表，或首个失败原因。
 */
export function buildStrategy(
  raw: Record<string, unknown>,
  source: string,
  novelty: string,
  priorArt: unknown[],
  name: string,
  domainHint: string,
): { ok: true; strategy: ClaimStrategy } | { ok: false; reason: string } {
  const groupsRaw = raw['subject_groups']
  let essential: ClaimStrategyFeature[]
  let optional: ClaimStrategyFeature[]
  let nodes: ClaimStrategyNode[]
  let subjectGroups: ClaimStrategySubjectGroup[] | undefined = undefined
  let domainFeatures: string[]
  if (Array.isArray(groupsRaw) && groupsRaw.length > 0) {
    const seenIds = new Set<string>()
    const groups: ClaimStrategySubjectGroup[] = []
    for (const [index, item] of groupsRaw.entries()) {
      const parsed = parseSubjectGroup(item, index, source, seenIds)
      if (typeof parsed === 'string') return { ok: false, reason: parsed }
      groups.push(parsed)
    }
    const first = groups[0]
    /* v8 ignore next -- subject_groups 非空且逐项解析成功时 groups 与输入等长，首项必然存在。 */
    if (first === undefined) return { ok: false, reason: 'subject_groups 为空：无法生成独立权利要求' }
    essential = first.essential_features
    optional = first.optional_features
    nodes = first.dependent_tree
    subjectGroups = groups
    domainFeatures = groups.flatMap(group => group.essential_features.map(feature => feature.text))
  } else {
    const essentialRaw = readFeatureList(raw['essential_features'], false)
    if (typeof essentialRaw === 'string') return { ok: false, reason: essentialRaw }
    if (essentialRaw.length === 0) return { ok: false, reason: 'essential_features 为空：独立权利要求没有必要特征' }
    const optionalRaw = raw['optional_features'] === undefined
      ? []
      : readFeatureList(raw['optional_features'], true)
    if (typeof optionalRaw === 'string') return { ok: false, reason: optionalRaw }
    const treeRaw = raw['dependent_tree']
    const tree = treeRaw === undefined ? [] : readTree(treeRaw)
    if (typeof tree === 'string') return { ok: false, reason: tree }

    const seenIds = new Set<string>()
    const anchoredEssential = anchorFeatureList(essentialRaw, false, source, seenIds)
    if (typeof anchoredEssential === 'string') return { ok: false, reason: anchoredEssential }
    const anchoredOptional = anchorFeatureList(optionalRaw, true, source, seenIds)
    if (typeof anchoredOptional === 'string') return { ok: false, reason: anchoredOptional }

    essential = anchoredEssential
    optional = anchoredOptional
    nodes = dependentNodes(tree, optional)
    const treeProblem = validateTreeNodes(nodes, new Set(optional.map(feature => feature.id)))
    if (treeProblem !== undefined) return { ok: false, reason: treeProblem }
    domainFeatures = essential.map(feature => feature.text)
  }

  const prior = resolvePriorArtReference(raw, novelty, priorArt)
  if (!prior.ok) return { ok: false, reason: prior.reason }

  return {
    ok: true,
    strategy: {
      invention_name: name,
      tech_domain: resolveDomain(isTechDomain(domainHint) ? domainHint : undefined, name, domainFeatures),
      essential_features: essential,
      optional_features: optional,
      dependent_tree: nodes,
      prior_art_ref: prior.ref,
      prior_art_text: prior.text,
      ...(prior.normalizedFrom === undefined ? {} : { prior_art_normalized: prior.normalizedFrom }),
      ...(subjectGroups === undefined ? {} : { subject_groups: subjectGroups }),
    },
  }
}

/**
 * 解析并复核一组保护客体的策略。
 * @param item - 模型或调用方给出的一组。
 * @param index - 组下标，用于错误文案。
 * @param source - 交底书原文。
 * @param seenIds - 跨组共用的特征编号集合。
 * @returns 已复核的分组，或首个失败原因。
 */
function parseSubjectGroup(
  item: unknown,
  index: number,
  source: string,
  seenIds: Set<string>,
): ClaimStrategySubjectGroup | string {
  const label = `subject_groups 第 ${index + 1} 项`
  if (!isRecord(item)) return `${label}不是对象`
  const rawSubject = item['subject']
  const subject = typeof rawSubject === 'string' ? normalizeClaimSubject(rawSubject) : undefined
  if (subject === undefined) {
    return `${label}的 subject ${JSON.stringify(rawSubject)} 不是 product/method/system/use 或其常见别名`
  }
  const claimName = readJsonString(item['claim_name'])
  if (claimName === undefined) return `${label}缺少非空 claim_name`
  const essentialRaw = readFeatureList(item['essential_features'], false)
  if (typeof essentialRaw === 'string') return `${label}：${essentialRaw}`
  if (essentialRaw.length === 0) return `${label}（${claimName}）essential_features 为空`
  const optionalRaw = item['optional_features'] === undefined
    ? []
    : readFeatureList(item['optional_features'], true)
  if (typeof optionalRaw === 'string') return `${label}：${optionalRaw}`
  const treeRaw = item['dependent_tree']
  const tree = treeRaw === undefined ? [] : readTree(treeRaw)
  if (typeof tree === 'string') return `${label}：${tree}`

  const essential = anchorFeatureList(essentialRaw, false, source, seenIds)
  if (typeof essential === 'string') return essential
  const optional = anchorFeatureList(optionalRaw, true, source, seenIds)
  if (typeof optional === 'string') return optional
  const nodes = dependentNodes(tree, optional)
  const treeProblem = validateTreeNodes(nodes, new Set(optional.map(feature => feature.id)))
  if (treeProblem !== undefined) return `${label}：${treeProblem}`
  return { subject, claim_name: claimName, essential_features: essential, optional_features: optional, dependent_tree: nodes }
}

/**
 * 校验从权树的编号连续性、引用的可选特征与父项方向。
 * @param nodes - 从权节点。
 * @param optionalIds - 本组可选特征编号。
 * @returns 合法时返回 undefined，否则返回原因。
 */
function validateTreeNodes(nodes: readonly ClaimStrategyNode[], optionalIds: ReadonlySet<string>): string | undefined {
  const nodeNumbers = new Set<number>()
  for (const node of nodes) {
    if (node.number < 2) return `从权编号 ${String(node.number)} 小于 2`
    if (nodeNumbers.has(node.number)) return `从权编号重复：${String(node.number)}`
    nodeNumbers.add(node.number)
    if (!optionalIds.has(node.feature_id)) {
      return `从权 ${String(node.number)} 的 feature_id ${node.feature_id} 不在 optional_features 中`
    }
  }
  for (const node of nodes) {
    const parents = typeof node.parent === 'number' ? [node.parent] : node.parent
    for (const parent of parents) {
      if (parent === node.number) return `从权 ${String(node.number)} 引用了自身`
      if (parent > node.number) return `从权 ${String(node.number)} 引用了在后的权 ${String(parent)}`
      if (parent !== 1 && !nodeNumbers.has(parent)) {
        return `从权 ${String(node.number)} 引用了不存在的权 ${String(parent)}`
      }
    }
  }
  return contiguousDependentNumbers(nodes)
}
