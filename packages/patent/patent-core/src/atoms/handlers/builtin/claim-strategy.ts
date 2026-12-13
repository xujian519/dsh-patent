/**
 * 撰写域原子：claim-strategy（权利要求策略表，成文前的特征归属决策）。
 *
 * 模型只决定「哪些特征进独权、哪些进从权、怎么分层」，文本随后由
 * {@link draftClaims} 确定性渲染。本原子把决策固化成一张带原文锚点的表：
 *
 * - 每条特征必须给出来自 `source_text` 的逐字摘录，经 {@link locateQuote} 复核；
 *   任一特征没有命中原文即阶段失败，不降级成空表继续写；
 * - `prior_art_ref` 只接受 `novelty_conclusion` 或已过滤文献中出现过的编号，
 *   否则失败；文献未点名最接近现有技术时写 `null`；
 * - 从权树由模型给出；本阶段校验编号从 2 起连续、引用方向与 feature_id，
 *   `draftClaims` 再做形式校验；
 * - PFIE 条目带 `parentId` 时按层级分层：必要特征覆盖顶层条目，下位条目的特征作为
 *   可选特征进入从权；报告里的顶层组数与最长链取自 `pfe-consistency` 的产出，
 *   本阶段不重复走父子链；
 * - 调用方注入 `confirmed_features` 时按同一校验读取该表，不再调用模型改写归属。
 *
 * 输出 `claim_strategy` 为 JSON（不进交付正文），`claim_strategy_report` 供
 * `review_gate` 人工复核。
 */

import { escapeRegExp } from '@deepseek-ai/dsh-value'

import { type AnchorRange, type AnchorReason, locateQuote } from '../../../anchor/index.ts'
import { normalizeClaimSubject } from '../../../claim-draft/index.ts'
import { resolveInventionTitle } from '../../../disclosure-text.ts'
import type { ClaimSubject, TechDomain } from '../../../claim-draft/index.ts'
import { PARENT_SCHEMA, resolveDomain } from '../../../claim-draft/index.ts'
import { readJsonString, tryParseJson } from '../../../llm-json.ts'
import { type Atom } from '../../atom.ts'
import {
  type PipelineState,
  type StageExecuteInput,
  type StageHandler,
  getStateArray,
  getStateString,
} from '../../handler.ts'
import { dataBlock, withStageWritingSkills } from '../../../prompt-hygiene.ts'
import { readAtomTunables } from '../../tunables.ts'
import { callLlm, degraded, requireLlm } from './llm.ts'
import { isTechDomain, readClaimNumber, readParent } from './claim-json.ts'
import { isRecord, readStateText } from './state-keys.ts'

/** 可选特征在从权中的用途；`fallback` 为未写用途时的缺省。 */
export type ClaimFeatureKind = 'fallback' | 'preferred' | 'range'

/** 一条已复核原文锚点的策略特征。 */
export type ClaimStrategyFeature = {
  /** 特征编号，全表唯一（如 `F1`）。 */
  id: string
  /** 特征文本。 */
  text: string
  /** 用于复核的原文摘录。 */
  anchor: string
  /** PFIE 特征编号，用于把策略特征回映射到提取结果。 */
  source_feature_id?: string
  /** 可选特征的用途；必要特征不出现。 */
  kind?: ClaimFeatureKind
  /** 锚点判定来源。 */
  anchor_reason: AnchorReason
  /** 摘录在 `source_text` 中的命中区间（`end` 为开区间）。 */
  anchor_range: AnchorRange | undefined
}

/** 从权树节点：编号、父项与附加特征编号。 */
export type ClaimStrategyNode = {
  /** 从属权利要求编号（2 起）。 */
  number: number
  /** 引用的在先权利要求编号；数组表示择一引用。 */
  parent: number | number[]
  /** 本节点增加的附加特征编号，必须指向可选特征。 */
  feature_id: string
}

/** 一组保护客体的策略：该客体的独立权利要求与从权。 */
export type ClaimStrategySubjectGroup = {
  /** 保护客体类别。 */
  subject: ClaimSubject
  /** 该客体的权利要求主题名称。 */
  claim_name: string
  /** 该客体的必要特征。 */
  essential_features: ClaimStrategyFeature[]
  /** 该客体的可选特征。 */
  optional_features: ClaimStrategyFeature[]
  /** 该客体的从权树，编号在组内从 2 起。 */
  dependent_tree: ClaimStrategyNode[]
}

/** 策略表：成文前的特征归属与从权分层。 */
export type ClaimStrategy = {
  /** 发明名称，取自状态而非模型自由发挥。 */
  invention_name: string
  /** 技术领域。 */
  tech_domain: TechDomain
  /** 必要特征（进入独立权利要求）。 */
  essential_features: ClaimStrategyFeature[]
  /** 可选特征（进入从属权利要求或作为备选）。 */
  optional_features: ClaimStrategyFeature[]
  /** 从权树；为空时按可选特征顺序生成线性链。 */
  dependent_tree: ClaimStrategyNode[]
  /** 最接近现有技术编号；文献未点名时为 null。 */
  prior_art_ref: string | null
  /** 该编号对应的文献标题/描述；无匹配时与编号相同或为空。 */
  prior_art_text: string
  /**
   * 模型用自然语言表示"没有单篇覆盖"时的原话；已按 `prior_art_ref = null` 处理，
   * 报告据此说明归一化，不把它写进权利要求前序。
   */
  prior_art_normalized?: string
  /**
   * 多保护客体分组。存在时顶层的 essential/optional/tree 镜像第一组，
   * 供只读单组的消费者继续工作；撰写按组生成独立权利要求。
   */
  subject_groups?: ClaimStrategySubjectGroup[]
}

/** 调用方确认过的特征表；字段与模型输出同构，但不再由模型改写归属。 */
export type ConfirmedClaimStrategy = {
  /** 必要特征。 */
  essential_features: ConfirmedFeature[]
  /** 可选特征；缺省为空。 */
  optional_features?: ConfirmedFeature[]
  /** 从权树；缺省时按可选特征顺序生成线性链。 */
  dependent_tree?: ClaimStrategyNode[]
  /** 最接近现有技术编号；缺省为 null。 */
  prior_art_ref?: string | null
}

/** 调用方确认的单条特征。 */
export type ConfirmedFeature = {
  /** 特征编号，全表唯一。 */
  id: string
  /** 特征文本。 */
  text: string
  /** 来自 `source_text` 的逐字摘录。 */
  anchor: string
  /** PFIE 特征编号。 */
  source_feature_id?: string
  /** 可选特征的用途。 */
  kind?: ClaimFeatureKind
}

/** claim-strategy 原子：带原文锚点的特征归属与从权分层。 */
export const claimStrategyAtom: Atom = {
  name: 'claim-strategy',
  description:
    '权利要求策略：逐条给出必要/可选特征与原文锚点、从权树与最接近现有技术编号，锚点未命中或文献编号编造即阶段失败',
  category: 'extract',
  inputSchema: [
    'pfe_triples',
    'merge_result',
    'features',
    'pfe_consistency_report',
    'novelty_conclusion',
    'prior_art',
    'source_text',
    'tech_domain',
    'title',
    'invention_title',
    'confirmed_features',
  ],
  outputSchema: ['claim_strategy', 'claim_strategy_report', 'resolved_tech_domain'],
  usesModel: true,
}

/** 模型输出的单条特征。 */
type ModelFeature = {
  id: string
  text: string
  anchor: string
  source_feature_id?: string
  kind?: ClaimFeatureKind
}

/** 可选特征用途的合法取值。 */
const FEATURE_KINDS: readonly ClaimFeatureKind[] = ['fallback', 'preferred', 'range']

/**
 * 类型守卫：判断是否为合法的可选特征用途。
 * @param value - 待判断的值。
 * @returns 是否为 {@link ClaimFeatureKind}。
 */
function isFeatureKind(value: unknown): value is ClaimFeatureKind {
  return typeof value === 'string' && FEATURE_KINDS.includes(value as ClaimFeatureKind)
}

/** D 类文献编号（如 `D1`）；其余文献号按普通子串比对。 */
const D_REFERENCE = /^D\d+$/i

/** 单条特征的 JSON Schema；可选特征的 kind 由解析阶段校验。 */
const FEATURE_ITEM_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', description: '特征编号，全表唯一，如 F1' },
    text: { type: 'string', description: '特征文本' },
    anchor: { type: 'string', description: '技术交底书原文摘录，逐字引用' },
    source_feature_id: { type: 'string', description: 'PFIE 特征编号（可选）' },
    kind: { type: 'string', enum: [...FEATURE_KINDS], description: '可选特征用途：备用/优选/数值范围' },
  },
  required: ['id', 'text', 'anchor'],
} as const

/** 一条从权节点的 JSON Schema；编号在所属组内从 2 起。 */
const DEPENDENT_TREE_ITEM_SCHEMA = {
  type: 'object',
  properties: {
    number: { type: 'integer', description: '从属权利要求编号（组内从 2 起）' },
    parent: {
      ...PARENT_SCHEMA,
      description: '引用的在先权利要求编号；数组表示择一引用',
    },
    feature_id: { type: 'string', description: '附加特征编号，必须指向本组 optional_features' },
  },
  required: ['number', 'parent', 'feature_id'],
} as const

/** 一组保护客体的 JSON Schema。 */
const SUBJECT_GROUP_SCHEMA = {
  type: 'object',
  properties: {
    subject: {
      type: 'string',
      enum: ['product', 'method', 'system', 'use'],
      description: '保护客体类别',
    },
    claim_name: {
      type: 'string',
      description: '该客体的权利要求主题名称，不含「一种」前缀，如「牙种植体」或「牙种植体的制备方法」',
    },
    essential_features: { type: 'array', required: true, items: FEATURE_ITEM_SCHEMA },
    optional_features: { type: 'array', required: true, items: FEATURE_ITEM_SCHEMA },
    dependent_tree: { type: 'array', required: true, items: DEPENDENT_TREE_ITEM_SCHEMA },
  },
  required: ['subject', 'claim_name', 'essential_features', 'optional_features', 'dependent_tree'],
} as const

/** 策略表 JSON Schema。 */
const CLAIM_STRATEGY_SCHEMA = {
  type: 'object',
  properties: {
    essential_features: { type: 'array', items: FEATURE_ITEM_SCHEMA },
    optional_features: { type: 'array', items: FEATURE_ITEM_SCHEMA },
    dependent_tree: { type: 'array', items: DEPENDENT_TREE_ITEM_SCHEMA },
    subject_groups: {
      type: 'array',
      items: SUBJECT_GROUP_SCHEMA,
      description: '多保护客体分组：交底书支持产品与方法（或系统、用途）并存时填写，每组各生成一条独立权利要求；只有一个客体时留空并使用顶层字段',
    },
    prior_art_ref: {
      type: ['string', 'null'],
      description: '最接近现有技术编号（如 D1）；交底书/检索结果未点名时写 null',
    },
    notes: { type: 'string', description: '策略说明（可选，不进入交付正文）' },
  },
  required: ['prior_art_ref'],
} as const

/**
 * 判断编号是否在文本中被点名；D 类编号要求词边界，避免 `D1` 命中 `D10`。
 * @param text - 检索文本。
 * @param reference - 待查编号。
 * @returns 是否出现。
 */
function mentionsReference(text: string, reference: string): boolean {
  const needle = reference.trim()
  if (D_REFERENCE.test(needle)) {
    return new RegExp(`(^|[^A-Za-z0-9])${escapeRegExp(needle)}(?![0-9])`, 'i').test(text)
  }
  return text.toLowerCase().includes(needle.toLowerCase())
}

/**
 * 读取发明名称：显式标题优先，其次原文首行。
 * @param state - 阶段执行态。
 * @param source - 交底书原文。
 * @returns 发明名称；两处都为空时用「技术方案」。
 */
function resolveInventionName(state: PipelineState, source: string): string {
  const explicit = getStateString(state, 'title').trim() || getStateString(state, 'invention_title').trim()
  return resolveInventionTitle(source, explicit, 25)
}

/**
 * 读取一条特征；字段缺失或类型不符时返回可展示的原因。
 * @param record - 模型或调用方给出的对象项。
 * @param index - 数组下标，用于错误文案。
 * @param optional - 是否读取可选特征（多一个 `kind` 字段）。
 * @returns 解析后的特征，或失败原因。
 */
function readFeature(record: Record<string, unknown>, index: number, optional: boolean): ModelFeature | string {
  const label = optional ? 'optional_features' : 'essential_features'
  const id = readJsonString(record['id'])
  if (id === undefined) return `${label} 第 ${index + 1} 项缺少非空 id`
  const text = readJsonString(record['text'])
  if (text === undefined) return `${label} 第 ${index + 1} 项（${id}）缺少非空 text`
  const anchor = readJsonString(record['anchor'])
  if (anchor === undefined) return `${label} 第 ${index + 1} 项（${id}）缺少非空 anchor`
  const sourceFeatureId = readJsonString(record['source_feature_id'])
  if (optional) {
    const kind = record['kind']
    if (kind !== undefined && !isFeatureKind(kind)) {
      return `${label} 第 ${index + 1} 项（${id}）的 kind 不是 ${FEATURE_KINDS.join('/')}`
    }
    return {
      id,
      text,
      anchor,
      ...(sourceFeatureId !== undefined ? { source_feature_id: sourceFeatureId } : {}),
      ...(kind !== undefined ? { kind } : {}),
    }
  }
  return { id, text, anchor, ...(sourceFeatureId !== undefined ? { source_feature_id: sourceFeatureId } : {}) }
}

/**
 * 读取特征数组。
 * @param value - 待解析的数组。
 * @param optional - 是否按可选特征解析。
 * @returns 解析后的数组，或首个失败原因。
 */
function readFeatureList(value: unknown, optional: boolean): ModelFeature[] | string {
  const label = optional ? 'optional_features' : 'essential_features'
  if (!Array.isArray(value)) return `${label} 不是数组`
  const features: ModelFeature[] = []
  for (const [index, item] of value.entries()) {
    if (!isRecord(item)) return `${label} 第 ${index + 1} 项不是对象`
    const read = readFeature(item, index, optional)
    if (typeof read === 'string') return read
    features.push(read)
  }
  return features
}

/**
 * 读取从权树节点。
 * @param value - 待解析的数组。
 * @returns 解析后的节点，或首个失败原因。
 */
function readTree(value: unknown): ClaimStrategyNode[] | string {
  if (!Array.isArray(value)) return 'dependent_tree 不是数组'
  const nodes: ClaimStrategyNode[] = []
  for (const [index, item] of value.entries()) {
    if (!isRecord(item)) return `dependent_tree 第 ${index + 1} 项不是对象`
    const number = readClaimNumber(item['number'])
    if (number === undefined) {
      return `dependent_tree 第 ${index + 1} 项的 number 不是整数：${JSON.stringify(item)}`
    }
    const parent = readParent(item['parent'])
    if (parent === undefined) return `dependent_tree 第 ${index + 1} 项（权${String(number)}）的 parent 非法`
    const featureId = readJsonString(item['feature_id'])
    if (featureId === undefined) return `dependent_tree 第 ${index + 1} 项（权${String(number)}）缺少 feature_id`
    nodes.push({ number, parent, feature_id: featureId })
  }
  return nodes
}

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
function buildStrategy(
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

/**
 * 解析并复核最接近现有技术编号。
 * @param raw - 策略对象。
 * @param novelty - 新颖性结论。
 * @param priorArt - 已过滤文献。
 * @returns 编号与描述，或失败原因。
 */
/** 表示「没有单篇文献覆盖」的常见措辞；它们的语义是 null，不是文献编号。 */
const NO_REFERENCE_PHRASES: ReadonlySet<string> = new Set([
  '无',
  '无单篇覆盖',
  '未发现',
  '未发现单篇覆盖',
  '未检索到',
  '没有',
  'none',
  'null',
  'n/a',
  'not found',
])

function resolvePriorArtReference(
  raw: Record<string, unknown>,
  novelty: string,
  priorArt: unknown[],
): { ok: true; ref: string | null; text: string; normalizedFrom?: string } | { ok: false; reason: string } {
  const priorArtValue = raw['prior_art_ref']
  if (priorArtValue !== null && priorArtValue !== undefined && typeof priorArtValue !== 'string') {
    return { ok: false, reason: 'prior_art_ref 既不是字符串也不是 null' }
  }
  const priorArtRef = typeof priorArtValue === 'string' ? priorArtValue.trim() : ''
  if (priorArtRef.length === 0) return { ok: true, ref: null, text: '' }
  if (NO_REFERENCE_PHRASES.has(priorArtRef.toLowerCase())) {
    // 语义就是「没有单篇覆盖」；按未点名处理，既不编造编号，也不让一个短语毁掉整条链。
    return { ok: true, ref: null, text: '', normalizedFrom: priorArtRef }
  }
  const priorArtText = JSON.stringify(priorArt)
  if (!mentionsReference(novelty, priorArtRef) && !mentionsReference(priorArtText, priorArtRef)) {
    return {
      ok: false,
      reason: `prior_art_ref ${priorArtRef} 不在 novelty_conclusion 或已过滤文献中：不得编造文献编号`,
    }
  }
  return { ok: true, ref: priorArtRef, text: resolvePriorArtText(priorArtRef, priorArt) }
}

/**
 * 找到编号对应的文献描述，供独立权利要求前序部分引用。
 * @param reference - 文献编号。
 * @param priorArt - 已过滤文献数组。
 * @returns 命中条目的标题；未命中时返回编号本身。
 */
function resolvePriorArtText(reference: string, priorArt: unknown[]): string {
  for (const entry of priorArt) {
    if (!isRecord(entry)) continue
    const title = readJsonString(entry['title'])
    if (title !== undefined && mentionsReference(title, reference)) return title
  }
  return reference
}

/**
 * 读取调用方注入的 `confirmed_features`。
 * @param value - 状态值；对象或 JSON 字符串。
 * @returns 解析后的对象，或失败原因；未注入时返回 undefined。
 */
function readConfirmed(value: unknown): Record<string, unknown> | string | undefined {
  if (value === undefined) return undefined
  if (isRecord(value)) return value
  if (typeof value !== 'string') return 'confirmed_features 既不是对象也不是 JSON 字符串'
  const parsed = tryParseJson(value)
  return isRecord(parsed) ? parsed : 'confirmed_features 不是 JSON 对象'
}

/**
 * 读取 `pfe-consistency` 已给出的 PFIE 层级读数，避免重复走一遍父子链。
 * @param state - 阶段执行态。
 * @returns 顶层组数与最长链层数；未跑 consistency 阶段或产出不符约定时缺省。
 */
function readHierarchyReading(state: PipelineState): { roots: number; maxDepth: number } | undefined {
  const text = getStateString(state, 'pfe_consistency_report')
  if (text.trim() === '') return undefined
  const parsed = tryParseJson(text)
  if (!isRecord(parsed)) return undefined
  const roots = parsed['roots']
  const maxDepth = parsed['maxDepth']
  if (typeof roots !== 'number' || typeof maxDepth !== 'number') return undefined
  if (!Number.isInteger(roots) || !Number.isInteger(maxDepth) || roots < 1 || maxDepth < 1) return undefined
  return { roots, maxDepth }
}

/**
 * 渲染策略表报告：特征归属、原文锚点、从权树与现有技术编号。
 * @param strategy - 已复核的策略表。
 * @param hierarchy - `pfe-consistency` 给出的 PFIE 层级读数；未跑该阶段时缺省。
 * @returns 供人工复核的中文报告。
 */
export function renderClaimStrategyReport(
  strategy: ClaimStrategy,
  hierarchy?: { roots: number; maxDepth: number },
): string {
  const groups = strategy.subject_groups ?? []
  const lines = groups.length > 1
    ? [`权利要求策略表：保护客体 ${String(groups.length)} 组`, ...groups.map(group => `- ${group.subject}「${group.claim_name}」必要 ${String(group.essential_features.length)} 项，可选 ${String(group.optional_features.length)} 项，从权 ${String(group.dependent_tree.length)} 项`)]
    : [`权利要求策略表：必要特征 ${String(strategy.essential_features.length)} 项，可选特征 ${String(strategy.optional_features.length)} 项，从权 ${String(strategy.dependent_tree.length)} 项`]
  lines.push('必要特征：')
  for (const feature of strategy.essential_features) {
    lines.push(`- ${feature.id}「${feature.text}」锚点 ${feature.anchor_reason}`)
  }
  if (strategy.optional_features.length > 0) {
    lines.push('可选特征：')
    for (const feature of strategy.optional_features) {
      const kind = feature.kind === undefined ? '' : `（${feature.kind}）`
      lines.push(`- ${feature.id}${kind}「${feature.text}」锚点 ${feature.anchor_reason}`)
    }
  }
  if (strategy.dependent_tree.length > 0) {
    lines.push('从权树：')
    for (const node of strategy.dependent_tree) {
      const parents = typeof node.parent === 'number' ? String(node.parent) : node.parent.join(' 或 ')
      lines.push(`- 权利要求${String(node.number)} → 引用${parents}（${node.feature_id}）`)
    }
  }
  if (strategy.prior_art_normalized !== undefined) {
    lines.push(`现有技术编号：模型输出「${strategy.prior_art_normalized}」，按未点名处理（null）。`)
  }
  lines.push(strategy.prior_art_ref === null
    ? '最接近现有技术：未点名（prior_art_ref = null）'
    : `最接近现有技术：${strategy.prior_art_ref}`)
  if (hierarchy !== undefined && hierarchy.maxDepth > 1) {
    lines.push(`PFIE 层级：顶层构思 ${hierarchy.roots} 组，最长链 ${hierarchy.maxDepth} 层`)
    if (hierarchy.roots > 1) {
      lines.push('单一性提示：顶层构思多于一组，需确认它们是否共享同一特定技术特征（第31条第1款）；不共享的构思应分案或另起独立权利要求。')
    }
  }
  return lines.join('\n')
}

/** claim-strategy 执行器：调用模型（或读取确认表）并复核锚点与文献编号。 */
export class ClaimStrategyHandler implements StageHandler {
  readonly name = 'claim-strategy'
  readonly category = 'extract' as const

  /**
   * 执行权利要求策略阶段。
   * @param input - 阶段执行输入（state 携带交底书、PFIE、新颖性结论与已过滤文献）。
   * @returns `claim_strategy` / `claim_strategy_report`，或降级片段。
   */
  async execute(input: StageExecuteInput): Promise<PipelineState> {
    const { state, provider, signal } = input
    const tuned = readAtomTunables(state, { temperature: 0.1, promptLimit: 12000 })
    if (!tuned.ok) return degraded('claim-strategy', tuned.reason)
    const { temperature, promptLimit } = tuned.tunables
    const source = readStateText(state, 'source_text')
    if (source === undefined) return degraded('claim-strategy', '输入为空（state.source_text 缺失）')
    const novelty = getStateString(state, 'novelty_conclusion')
    const priorArt = getStateArray(state, 'prior_art')
    const name = resolveInventionName(state, source)
    const maxClaims = state['max_claims']
    const maxClaimCount = typeof maxClaims === 'number' && Number.isInteger(maxClaims) && maxClaims > 0 ? maxClaims : undefined
    const domain = getStateString(state, 'tech_domain')
    const confirmed = readConfirmed(state['confirmed_features'])
    if (typeof confirmed === 'string') return degraded('claim-strategy', confirmed)

    let raw: Record<string, unknown>
    if (confirmed !== undefined) {
      raw = confirmed
    } else {
      const missing = requireLlm(provider, 'claim-strategy')
      if (missing) return missing
      const pfeTriples = getStateArray(state, 'pfe_triples')
      const pfeFeatures = getStateArray(state, 'features')
      const pfe = pfeTriples.length > 0
        ? JSON.stringify(pfeTriples, null, 2)
        : pfeFeatures.length > 0
          ? JSON.stringify(pfeFeatures, null, 2)
          : getStateString(state, 'merge_result')
      const priorArtText = priorArt.length > 0 ? JSON.stringify(priorArt, null, 2) : '(无已过滤文献)'
      const prompt = withStageWritingSkills([
        '你是专利代理师，负责在撰写权利要求正文前确定特征归属与从权分层。',
        '只做决定，不写权利要求正文；正文随后由确定性渲染器按你的策略表生成。',
        '要求：',
        '- 先枚举交底书支持的保护客体（产品/方法/系统/用途）：每个有独立技术方案的客体填写 subject_groups 的一项，给出 subject、claim_name（该客体的权利要求主题名称，不含「一种」前缀，如「牙种植体」或「牙种植体的制备方法」）、essential_features、optional_features 与 dependent_tree（编号在本组内从 2 起连续）；只有一个客体时不要填 subject_groups，改用顶层字段；',
        '- 多客体时不得把方法特征混入产品独权，反之亦然；每个客体的独立权利要求都应独立解决一个技术问题；',
        '- 必要特征：解决技术问题不可缺少的特征，全部进入独立权利要求；不得混入实施例细节；',
        '- 可选特征：优选方案、备用方案或数值范围，进入从属权利要求；',
        '- essential_features 与 optional_features 的每一项都是对象，必须含 id（如 F1、F2，全表唯一）、text、anchor；可选特征另加 kind（fallback/preferred/range 之一）；',
        '- dependent_tree 的每一项都是对象，必须含 number（从权序号，整数，2 起连续）、parent（被引用的权项号，或表示择一引用的数组）、feature_id；',
        '- dependent_tree 的 feature_id 必须引用上面给出的 id，不得引用 PFIE 编号或数组序号；',
        ...(maxClaimCount === undefined
          ? []
          : [`- 本次撰写指令的权项上限为 ${maxClaimCount} 项：dependent_tree 至多 ${maxClaimCount - 1} 项从权；优先保留与独立权利要求有结构关系的从权，其余特征不列或写入 notes。`]),
        '- PFIE 条目带 parentId 时表示它是该上位条目的下位拆解：独权的必要特征必须覆盖每一个顶层条目（无 parentId）的问题与发明认知；下位条目的特征进可选特征（kind 取 fallback 或 preferred），其从权项挂在承接该上位条目特征的那一项下；',
        '- 出现两个以上顶层条目时，先判断它们是否共享同一特定技术特征（第31条第1款）：共享则写一个独权并把各顶层特征归入必要特征，不共享则只为主构思写独权，其余在 notes 里说明应分案；',
        '- anchor 必须逐字摘录技术交底书原文，用于程序复核；摘录不得改写、拼接或转述；',
        '- prior_art_ref 只写新颖性结论或已过滤文献中出现的编号；没有点名最接近现有技术时写 null。',
        '',
        '【发明名称】',
        dataBlock(name),
        '',
        '【PFIE 参考】',
        dataBlock(pfe.slice(0, promptLimit)),
        '',
        novelty.trim().length > 0 ? `【新颖性结论】\n${dataBlock(novelty.slice(0, 2000))}` : '',
        '',
        '【已过滤文献】',
        dataBlock(priorArtText.slice(0, 4000)),
        '',
        '【技术交底书原文】',
        dataBlock(source.slice(0, promptLimit)),
        '',
        '请严格输出 JSON：subject_groups（可选）、essential_features、optional_features、dependent_tree、prior_art_ref，notes 可选。',
      ].filter(line => line !== '').join('\n'), provider, 'claim_strategy')
      const res = await callLlm(
        provider,
        'claim-strategy',
        prompt,
        { schema: CLAIM_STRATEGY_SCHEMA, temperature },
        signal,
      )
      if (!res.ok) return res.error
      const parsed = tryParseJson(res.raw)
      if (parsed === undefined) return degraded('claim-strategy', '模型输出不是 JSON 对象')
      raw = parsed
    }

    const built = buildStrategy(raw, source, novelty, priorArt, name, domain)
    if (!built.ok) return degraded('claim-strategy', built.reason)
    return {
      claim_strategy: JSON.stringify(built.strategy),
      claim_strategy_report: renderClaimStrategyReport(built.strategy, readHierarchyReading(state)),
      // 本阶段已按必要特征解析过领域；下游（说明书、A26.3/A26.4 核验）读同一结论，
      // 不再拿整段交底文本重判。用独立键，避免与调用方输入的 `tech_domain` 同名——
      // 同名输出会在阶段回退清理时先删掉输入。
      resolved_tech_domain: built.strategy.tech_domain,
    }
  }
}
