/**
 * claim-strategy 的策略表类型、模型输出 JSON Schema 与逐字段读取。
 *
 * 策略表把「哪些特征进独权、哪些进从权、怎么分层」固化成带原文锚点的对象；
 * 本模块只按声明的字段与类型逐项读取：缺字段、类型不符、`kind` 取值非法即返回
 * 可展示原因，由执行器降级。摘录是否命中交底书原文、从权树的编号连续与引用方向
 * 在 claim-strategy-build.ts 判定，报告渲染在 claim-strategy-report.ts。
 *
 * @module @deepseek-ai/dsh-patent-core/atoms/handlers/builtin/claim-strategy-parse
 */

import { type AnchorRange, type AnchorReason } from '../../../anchor/index.ts'
import { type ClaimSubject, type TechDomain, PARENT_SCHEMA } from '../../../claim-draft/index.ts'
import { readJsonString, tryParseJson } from '../../../llm-json.ts'
import { readClaimNumber, readParent } from './claim-json.ts'
import { isRecord } from './state-keys.ts'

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

/** 模型输出的单条特征。 */
export type ModelFeature = {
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
export const CLAIM_STRATEGY_SCHEMA = {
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
export function readFeatureList(value: unknown, optional: boolean): ModelFeature[] | string {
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
export function readTree(value: unknown): ClaimStrategyNode[] | string {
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
 * 读取调用方注入的 `confirmed_features`。
 * @param value - 状态值；对象或 JSON 字符串。
 * @returns 解析后的对象，或失败原因；未注入时返回 undefined。
 */
export function readConfirmed(value: unknown): Record<string, unknown> | string | undefined {
  if (value === undefined) return undefined
  if (isRecord(value)) return value
  if (typeof value !== 'string') return 'confirmed_features 既不是对象也不是 JSON 字符串'
  const parsed = tryParseJson(value)
  return isRecord(parsed) ? parsed : 'confirmed_features 不是 JSON 对象'
}
