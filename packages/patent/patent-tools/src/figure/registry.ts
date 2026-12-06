/**
 * 附图类型注册表：规范 id、旧工具名别名、稳定排序与申请类型规则裁剪。
 *
 * 规范 id 只来自 `DRAWING_TYPE_IDS`；旧工具名作为别名登记，解析结果始终是规范
 * id。`dot.raw` 与 `template.generic` 是兼容投影项，标记 `escapeHatch`，新案
 * 规划（`planning: true`）不得返回它们。
 *
 * 申请类型的附图规则差异（照片、仅曲线图、形状构造附图）也由本模块持有：
 * 调用方查询 {@link drawingRuleSet} 或 {@link figureRuleVerdict}，不再在交付复核
 * 或规划代码里散落 `patentType === 'utility_model'`。外观设计不在 `PatentType`
 * 内，另行立项。
 *
 * `resolve()` 是纯函数：不读模型、不做 I/O、不依赖调用顺序；`list()` 按 id 的
 * UTF-16 码元升序返回同一序列。注册表语义变化时递增
 * {@link DRAWING_TYPE_REGISTRY_VERSION}，该版本进入 artifact 的 `typeRef`。
 * @module @deepseek-ai/dsh-patent-tools/figure/registry
 */

import type { DrawingTypeId, PatentType } from '@deepseek-ai/dsh-patent-core'
import { DRAWING_TYPE_IDS } from './drawing-type.ts'
import type { BuiltinDrawingTypeId } from './drawing-type.ts'

/**
 * 注册表版本；图型集合、别名、escape hatch 归属或申请类型规则变化时递增。
 *
 * 版本进入 `DrawingTypeRef.registryVersion` 与 `typeRef.digest`，使旧 artifact
 * 的图型解释在注册表变化后不再被静默沿用。版本 2 加入申请类型规则裁剪。
 */
export const DRAWING_TYPE_REGISTRY_VERSION = 2

/** 当前支持裁剪附图规则的申请类型；外观设计不在本期。 */
export const APPLICATION_TYPES = ['invention', 'utility_model'] as const satisfies readonly PatentType[]

/**
 * 判断一个 JSON 值是否是受支持的申请类型。
 * @param value - 待判断的值。
 * @returns 是 `invention` 或 `utility_model` 时为 true。
 */
export function isApplicationType(value: unknown): value is PatentType {
  return APPLICATION_TYPES.some(type => type === value)
}

/** 受申请类型裁剪的附图规则 id；与交付复核的 `check` 标识对齐。 */
export type FigureRuleId =
  | 'figure-photo'
  | 'figure-plot-only'
  | 'figure-shape-structure'

/** 规则结论：允许、提示级复核或阻断。 */
export type FigureRuleVerdict = 'allowed' | 'advisory' | 'blocking'

/** 一个申请类型的附图规则裁剪。 */
export type DrawingRuleSet = {
  /** 规则所属的申请类型。 */
  readonly applicationType: PatentType
  /** 每个规则在本申请类型下的结论。 */
  readonly rules: Readonly<Record<FigureRuleId, FigureRuleVerdict>>
}

/** 发明与实用新型的规则差异；键集合由 `PatentType` 约束。 */
const RULE_SETS: Readonly<Record<PatentType, DrawingRuleSet>> = {
  invention: {
    applicationType: 'invention',
    rules: {
      // 照片只在特殊情况下允许；是否属于特例由代理师复核。
      'figure-photo': 'advisory',
      // 曲线图可以表达发明要解决的技术效果。
      'figure-plot-only': 'allowed',
      // 仅在理解发明需要时必须有附图；形状构造图缺失交人工复核。
      'figure-shape-structure': 'advisory',
    },
  },
  utility_model: {
    applicationType: 'utility_model',
    rules: {
      // 实用新型附图须表示产品的形状、构造（指南第一部分第二章 7.3）。
      'figure-photo': 'blocking',
      // 不得仅有表示效果、性能的附图（7.3(10)）。
      'figure-plot-only': 'blocking',
      'figure-shape-structure': 'blocking',
    },
  },
}

/**
 * 取一个申请类型的规则裁剪。
 * @param applicationType - `invention` 或 `utility_model`。
 * @returns 该申请类型的规则集合；对象只读，调用方修改不影响注册表。
 */
export function drawingRuleSet(applicationType: PatentType): DrawingRuleSet {
  return RULE_SETS[applicationType]
}

/**
 * 查询单条规则在指定申请类型下的结论。
 * @param applicationType - `invention` 或 `utility_model`。
 * @param rule - 规则 id。
 * @returns `allowed`、`advisory` 或 `blocking`。
 */
export function figureRuleVerdict(applicationType: PatentType, rule: FigureRuleId): FigureRuleVerdict {
  return RULE_SETS[applicationType].rules[rule]
}

/** 一个已登记图型。 */
export type DrawingTypeEntry = {
  /** 规范 id。 */
  readonly id: DrawingTypeId
  /** 旧工具图型名；解析后返回 {@link id}。 */
  readonly aliases: readonly string[]
  /** 兼容投影项：保留旧通路，但不参与新案规划。 */
  readonly escapeHatch?: true
}

/** 解析选项。 */
export type DrawingTypeResolveOptions = {
  /** 新案规划；为 true 时拒绝 escape hatch 图型。 */
  readonly planning?: boolean
}

/** 解析结果；失败时给出稳定代码与可读原因。 */
export type DrawingTypeResolution =
  | { readonly ok: true; readonly type: DrawingTypeEntry }
  | { readonly ok: false; readonly code: 'unknown-type' | 'escape-hatch'; readonly message: string }

/** 每个规范 id 的别名与兼容投影标记；键集合由 {@link DRAWING_TYPE_IDS} 约束。 */
const REGISTRY: Readonly<Record<BuiltinDrawingTypeId, {
  readonly aliases: readonly string[]
  readonly escapeHatch?: true
}>> = {
  'software.flow': { aliases: ['flowchart'] },
  'software.state': { aliases: ['state_diagram'] },
  'software.sequence': { aliases: ['sequence_diagram'] },
  'system.block': { aliases: ['block_diagram'] },
  'system.hierarchy': { aliases: ['component_hierarchy'] },
  'electrical.circuit': { aliases: ['circuit'] },
  'mechanical.plot': { aliases: ['plot'] },
  'mechanical.section': { aliases: ['cross_section'] },
  'mechanical.assembly': { aliases: [] },
  'mechanical.structure': { aliases: [] },
  'appearance.view': { aliases: ['appearance_view'] },
  'template.generic': { aliases: ['template'], escapeHatch: true },
  'dot.raw': { aliases: ['raw_dot'], escapeHatch: true },
}

/** 全部已登记图型；顺序与 {@link DRAWING_TYPE_IDS} 一致。 */
const ENTRIES: readonly DrawingTypeEntry[] = DRAWING_TYPE_IDS.map(id => ({ id, ...REGISTRY[id] }))

/** 规范 id 与别名到登记的索引；别名不得覆盖规范 id。 */
const BY_NAME: ReadonlyMap<string, DrawingTypeEntry> = new Map(
  ENTRIES.flatMap(entry => [
    [entry.id, entry] as const,
    ...entry.aliases.map(alias => [alias, entry] as const),
  ]),
)

/**
 * 解析规范 id 或旧工具名。
 * @param typeId - 规范 id 或旧工具名。
 * @param options - `planning: true` 时拒绝 escape hatch 图型。
 * @returns 规范登记或带代码的失败原因。
 */
export function resolveDrawingType(typeId: string, options: DrawingTypeResolveOptions = {}): DrawingTypeResolution {
  const type = BY_NAME.get(typeId)
  if (type === undefined) {
    return { ok: false, code: 'unknown-type', message: `图型没有登记：${typeId}` }
  }
  if (options.planning === true && type.escapeHatch === true) {
    return {
      ok: false,
      code: 'escape-hatch',
      message: `图型 ${type.id} 是兼容投影（escape hatch），不参与新案规划`,
    }
  }
  return { ok: true, type }
}

/**
 * 列出已登记图型，按 id 的 UTF-16 码元升序。
 * @param options - `planning: true` 时排除 escape hatch 图型。
 * @returns 新的只读数组；调用方修改不影响注册表。
 */
export function listDrawingTypes(options: DrawingTypeResolveOptions = {}): readonly DrawingTypeEntry[] {
  const entries = options.planning === true
    ? ENTRIES.filter(entry => entry.escapeHatch !== true)
    : [...ENTRIES]
  return entries.sort((left, right) => left.id < right.id ? -1 : 1)
}
