/**
 * 附图关系词汇：统一 PDIR-S 的 12 种 `RelationKind`、旧连接词的迁移别名、
 * 关系方向默认值，以及框图连接与剖视装配关系允许的输入子集。
 *
 * A3 关系比对以本模块为唯一词汇来源：出图输入、PDIR-S 投影、识图输出与
 * 权项检查共用同一组类型和默认方向，不再各自维护枚举。
 * @module @deepseek-ai/dsh-patent-tools/figure/relations
 */

import type { RelationKind } from '@deepseek-ai/dsh-patent-core'

/** 12 种权威关系词汇，与 PDIR-S `RelationKind` 逐项一致。 */
export const RELATION_KINDS = ([
  'contains',
  'supports',
  'connects',
  'drives',
  'slides',
  'rotates',
  'coaxial',
  'adjacent',
  'data_flow',
  'control_flow',
  'electrical',
  'message',
] as const) satisfies readonly RelationKind[]

/** 关系方向取值。 */
export const RELATION_DIRECTIONS = ['directed', 'undirected'] as const

/** 关系方向。 */
export type RelationDirection = (typeof RELATION_DIRECTIONS)[number]

/** 分析输出允许的关系类型：权威 12 种加 `unknown`（无法可靠判断）。 */
export const ANALYSIS_RELATION_KINDS = [...RELATION_KINDS, 'unknown'] as const

/** 分析输出的关系类型。 */
export type AnalysisRelationKind = (typeof ANALYSIS_RELATION_KINDS)[number]

/** 框图连接允许的关系类型。 */
export const BLOCK_CONNECTION_KINDS = ([
  'data_flow',
  'control_flow',
  'supports',
  'connects',
] as const) satisfies readonly RelationKind[]

/** 框图连接的关系类型。 */
export type BlockConnectionKind = (typeof BLOCK_CONNECTION_KINDS)[number]

/** 剖视图装配关系允许的关系类型。 */
export const SECTION_RELATION_KINDS = ([
  'supports',
  'connects',
  'coaxial',
  'adjacent',
] as const) satisfies readonly RelationKind[]

/** 剖视图装配关系的关系类型。 */
export type SectionRelationKind = (typeof SECTION_RELATION_KINDS)[number]

/** 旧连接词到权威关系词汇的迁移别名；`mechanical` 归入 `connects`。 */
const RELATION_KIND_ALIASES: Readonly<Record<string, AnalysisRelationKind>> = {
  contains: 'contains',
  supports: 'supports',
  connects: 'connects',
  drives: 'drives',
  slides: 'slides',
  rotates: 'rotates',
  coaxial: 'coaxial',
  adjacent: 'adjacent',
  data_flow: 'data_flow',
  control_flow: 'control_flow',
  electrical: 'electrical',
  message: 'message',
  unknown: 'unknown',
  mechanical: 'connects',
  electrical_connection: 'electrical',
  connected_to: 'connects',
  coaxial_with: 'coaxial',
  relative_position: 'adjacent',
}

/** 对称关系：不按文本或输入先后定向。 */
const UNDIRECTED_KINDS: Readonly<Record<RelationKind, boolean>> = {
  contains: false,
  supports: false,
  connects: true,
  drives: false,
  slides: false,
  rotates: false,
  coaxial: true,
  adjacent: true,
  data_flow: false,
  control_flow: false,
  electrical: true,
  message: false,
}

/**
 * 规范化关系类型：接受权威词汇与迁移别名，其余值归为 `unknown`。
 * @param value - 输入或模型输出中的类型值。
 * @returns 权威关系类型；无法识别时为 `unknown`。
 */
export function normalizeRelationKind(value: unknown): AnalysisRelationKind {
  if (typeof value !== 'string') return 'unknown'
  return RELATION_KIND_ALIASES[value.trim()] ?? 'unknown'
}

/**
 * 规范化关系方向：仅接受 `directed`、`undirected`，其余值视为未知。
 * @param value - 输入或模型输出中的方向值。
 * @returns 关系方向；缺省或无法识别时为 undefined。
 */
export function normalizeRelationDirection(value: unknown): RelationDirection | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === 'directed' || trimmed === 'undirected' ? trimmed : undefined
}

/**
 * 关系类型的默认方向：对称关系无向，其余关系有向。
 * @param kind - 权威关系类型。
 * @returns 未显式声明方向时使用的方向。
 */
export function defaultRelationDirection(kind: RelationKind): RelationDirection {
  return UNDIRECTED_KINDS[kind] ? 'undirected' : 'directed'
}

/** 一条关系的原始输入字段。 */
export type RelationCoreFields = {
  /** 源部件标号。 */
  source: string
  /** 目标部件标号。 */
  target: string
  /** 关系类型（权威词汇或旧别名）。 */
  kind: string
  /** 关系方向；缺省表示未声明。 */
  direction?: string | undefined
}

/**
 * 复制关系字段：保留已声明的方向，缺省时不写出 `direction`。
 * @param relation - 原始关系字段。
 * @returns 只含关系键的浅拷贝。
 */
export function copyRelationFields(relation: RelationCoreFields): {
  source: string
  target: string
  kind: string
  direction?: string
} {
  return {
    source: relation.source,
    target: relation.target,
    kind: relation.kind,
    ...(relation.direction === undefined ? {} : { direction: relation.direction }),
  }
}

/**
 * 归一关系端点、类型与方向；端点为空时返回 undefined。
 * @param relation - 原始关系字段。
 * @returns 归一后的关系字段；端点为空时 undefined。
 */
export function normalizeRelationCore(relation: RelationCoreFields): {
  source: string
  target: string
  kind: AnalysisRelationKind
  direction: RelationDirection | undefined
} | undefined {
  const source = relation.source.trim()
  const target = relation.target.trim()
  if (source === '' || target === '') return undefined
  return {
    source,
    target,
    kind: normalizeRelationKind(relation.kind),
    direction: normalizeRelationDirection(relation.direction),
  }
}

/** 图面关系数据可用性：可核对、未评估、本图型不适用。 */
export type RelationDataStatus = 'available' | 'not_assessed' | 'not_applicable'

/**
 * 按图型与已有关系条目判断关系数据是否可核对。
 *
 * 剖视图、结构线稿、装配图和 escape hatch 没有关系输入；已有关系条目存在的图
 * 仍按可核对处理，空关系不能当作“确定没有关系”。曲线图与外观图不携带关系，
 * 记 `not_applicable`。其余关系图型（框图、流程图、电路图等）以空数组表示
 * 确定没有关系，记 `available`。
 * @param typeId - 图面图型 id。
 * @param relationCount - 该图已有的关系条目数。
 * @param escapeHatch - 是否是不携带结构化语义的转义图型。
 * @returns 关系数据可用性状态。
 */
export function relationDataStatus(
  typeId: string,
  relationCount: number,
  escapeHatch = false,
): RelationDataStatus {
  if (escapeHatch) return 'not_assessed'
  if (
    typeId === 'mechanical.section'
    || typeId === 'mechanical.structure'
    || typeId === 'mechanical.assembly'
  ) {
    return relationCount > 0 ? 'available' : 'not_assessed'
  }
  if (typeId === 'mechanical.plot' || typeId === 'appearance.view') return 'not_applicable'
  return 'available'
}
