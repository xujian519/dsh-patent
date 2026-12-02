/**
 * 确定性计划编译的类型契约：案由信号、逐理由覆盖、选择记录与编译结果。
 *
 * 编译不调用模型：信号由 `notice/grounds` 的确定性识别得到，选择只按
 * `StageSelection` 标注与覆盖表推演。`PlanSelection` 是可持久化的审计记录，
 * 也是 `legal-gaps` 与审批上下文的输入。
 *
 * @module @deepseek-ai/dsh-patent-core/workflow/plan-types
 */

import type { Branded } from '@deepseek-ai/dsh-brand'
import type { WorkflowManifest } from './types.ts'

/** 一次计划编译的稳定标识：`<baseManifestId>@<digest 前 12 位>`。 */
export type PatentPlanId = Branded<'PatentPlanId'>

/**
 * 一个法定理由的处置方式。`analyzedBy` 指向专属分析阶段；`handledBy` 表示
 * 该理由没有专属阶段，由撰写指导或确定性检查覆盖，因此不触发全量回退。
 */
export type GroundCoverage =
  | { analyzedBy: string }
  | { handledBy: 'draft' | 'deterministic' }

/** 信号中的一条理由识别结果（由 `GroundFinding` 映射而来）。 */
export type PlanSignalEntry = {
  /** 理由 id，与 `StageSelection.requiresGrounds` 同一取值域。 */
  id: string
  /** 中文标签，进入选择记录与审批摘要。 */
  label: string
  /** 法条依据，如 `专利法第22条第2款`。 */
  article: string
  /** 命中词是否处于否定表述中；编译只使用非否定项。 */
  negated: boolean
  /** 首处命中的原文片段，供人工核对。 */
  matched: string
}

/** 案由信号：程序文书中的理由援引。 */
export type PlanSignal = {
  /** 识别所用文本的来源键。 */
  source: 'grounds_text' | 'input'
  /** 识别到的理由，按理由表顺序。 */
  grounds: readonly PlanSignalEntry[]
}

/** 跳过阶段的稳定原因码。 */
export type PlanSkipReason =
  | 'ground-not-asserted'
  | 'no-executed-dependency'
  | 'not-applicable'
  | 'user-excluded'

/** 一个被计划跳过的阶段及其原因。 */
export type PlanSkippedStage = {
  /** 阶段 id。 */
  stageId: string
  /** 跳过原因码。 */
  reasonCode: PlanSkipReason
  /** 与该阶段相关的理由 id；dependent 阶段为空。 */
  groundIds: readonly string[]
  /** 面向审计的中文说明。 */
  detail: string
}

/** 已主张理由的处置结果。 */
export type PlanGroundDisposition =
  | 'analyzed'
  | 'not-analyzed'
  | 'handled-by-draft'
  | 'handled-by-deterministic'
  | 'unknown'

/** 选择记录中的一条理由处置。 */
export type PlanGroundRecord = {
  /** 理由 id。 */
  id: string
  /** 中文标签。 */
  label: string
  /** 该理由的处置结果。 */
  disposition: PlanGroundDisposition
}

/** 回退策略：none 正常裁剪；其余两种表示保守地执行全部分析阶段。 */
export type PlanFallback = 'none' | 'all-unknown-ground' | 'empty-signal'

/** 一次计划编译的完整选择记录。 */
export type PlanSelection = {
  /** 稳定计划标识。 */
  planId: PatentPlanId
  /** 基础 manifest id；编译结果沿用同一 id。 */
  baseManifestId: string
  /** 记录产生时的模式。 */
  mode: 'shadow' | 'enforce'
  /** 该选择是否真的被执行；shadow 为 false。 */
  applied: boolean
  /** 执行阶段 id，按基础 manifest 顺序。 */
  executed: readonly string[]
  /** 跳过阶段及原因，按基础 manifest 顺序。 */
  skipped: readonly PlanSkippedStage[]
  /** 已主张理由的处置，按信号顺序。 */
  grounds: readonly PlanGroundRecord[]
  /** 回退策略。 */
  fallback: PlanFallback
  /** 信号来源键。 */
  signalSource: PlanSignal['source']
  /** 只覆盖排序后的理由 id，保证同一组理由产生稳定摘要。 */
  signalDigest: string
}

/** 编译选项：模式与 manifest 校验所需的注册表。 */
export type CompilePlanOptions = {
  /** shadow 只记录；enforce 执行编译结果。 */
  mode: 'shadow' | 'enforce'
  /** 已注册的 atom 名；编译结果必须通过未知 atom 校验。 */
  atomNames: ReadonlySet<string>
  /** 已注册的 consumes 投影键。 */
  projections: ReadonlySet<string>
}

/** 编译结果：可执行的 manifest、选择记录与摘要。 */
export type CompiledPlan = {
  /** 裁剪后的 manifest；沿用基础 manifest 的 id。 */
  manifest: WorkflowManifest
  /** 选择记录。 */
  selection: PlanSelection
  /** 选择摘要，用作 runId 的区分后缀。 */
  digest: string
}

/** 编译期错误：非法标注、依赖被裁剪为空或结果 manifest 校验失败。 */
export class PlanCompilationError extends Error {
  /**
   * @param message - 面向维护者的失败原因。
   */
  constructor(message: string) {
    super(message)
    this.name = 'PlanCompilationError'
  }
}
