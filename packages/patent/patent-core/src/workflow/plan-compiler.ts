/**
 * 确定性计划编译：按案由信号裁剪分析阶段，同时保留全部必经阶段。
 *
 * 输入是基础 manifest、确定性理由信号与逐理由覆盖表；输出是一份仍通过
 * `validateWorkflowManifest` 的可执行 manifest 与选择记录。编译器不调用模型，
 * 不修改基础 manifest，也不生成新的阶段 id。
 *
 * 失败方向：信号缺失、理由未登记或依赖被裁剪时，按保守策略执行全部阶段；
 * 只有标注、依赖或重写结果自相矛盾时抛 {@link PlanCompilationError}。
 *
 * @module @deepseek-ai/dsh-patent-core/workflow/plan-compiler
 */

import { validateWorkflowManifest } from './manifest.ts'
import { parseConsumeRef } from './consume-ref.ts'
import { digestPlan, digestSignal, makePlanId } from './plan-digest.ts'
import {
  PlanCompilationError,
  type CompiledPlan,
  type CompilePlanOptions,
  type GroundCoverage,
  type PlanFallback,
  type PlanGroundRecord,
  type PlanSelection,
  type PlanSignal,
  type PlanSkippedStage,
} from './plan-types.ts'
import type { WorkflowManifest, WorkflowStage } from './types.ts'

/**
 * 编译计划。
 * @param base - 基础 manifest；不会被修改。
 * @param signal - 确定性案由信号。
 * @param coverage - 逐理由覆盖表；键为理由 id。
 * @param options - 模式与 manifest 校验所需的注册表。
 * @returns 裁剪后的 manifest、选择记录与摘要。
 * @throws {PlanCompilationError} 当标注非法、依赖被裁剪为空或结果 manifest 校验失败时。
 */
export function compilePlan(
  base: WorkflowManifest,
  signal: PlanSignal,
  coverage: Readonly<Record<string, GroundCoverage>>,
  options: CompilePlanOptions,
): CompiledPlan {
  validateBase(base, options)
  const mandatory = base.stages.filter(stage => stage.selection?.kind !== 'analysis' && stage.selection?.kind !== 'dependent')
  const analysis = base.stages.filter(stage => stage.selection?.kind === 'analysis')
  const dependent = base.stages.filter(stage => stage.selection?.kind === 'dependent')

  const entries = uniqueGrounds(signal)
  const asserted = new Set(entries.filter(entry => !entry.negated).map(entry => entry.id))
  const unknown = [...asserted].filter(id => !Object.hasOwn(coverage, id))
  const fallback: PlanFallback = asserted.size === 0
    ? 'empty-signal'
    : unknown.length > 0
      ? 'all-unknown-ground'
      : 'none'

  const executed = new Set<string>(mandatory.map(stage => stage.id))
  for (const stage of analysis) {
    if (fallback !== 'none' || isAnalysisSelected(stage, asserted)) executed.add(stage.id)
  }
  for (const stage of dependent) {
    if (stage.selection?.kind !== 'dependent') continue
    if (stage.selection.requiresStages.some(id => executed.has(id))) executed.add(stage.id)
  }

  const skipped = buildSkipped(base.stages, executed)
  const allStageIds = new Set(base.stages.map(stage => stage.id))
  const stages = base.stages
    .filter(stage => executed.has(stage.id))
    .map(stage => rewriteStage(stage, executed, allStageIds))

  const manifest: WorkflowManifest = {
    ...base,
    stages,
    validation: { ...base.validation, requireAllSteps: true },
  }
  try {
    validateWorkflowManifest(manifest, {
      atomNames: options.atomNames,
      projections: options.projections,
    })
  } catch (error) {
    throw new PlanCompilationError(
      `计划编译结果未通过 manifest 校验: ${error instanceof Error ? error.message : String(error)}`,
    )
  }

  const signalDigest = digestSignal(signal)
  const digest = digestPlan({
    baseManifestId: base.id,
    executed: stages.map(stage => stage.id),
    skipped,
    fallback,
    signalDigest,
  })
  const selection: PlanSelection = {
    planId: makePlanId(base.id, digest),
    baseManifestId: base.id,
    mode: options.mode,
    applied: options.mode === 'enforce',
    executed: stages.map(stage => stage.id),
    skipped,
    grounds: buildGroundRecords(entries, coverage, executed),
    fallback,
    signalSource: signal.source,
    signalDigest,
  }
  return { manifest, selection, digest }
}

/** 编译前校验基础 manifest：坏标注即使会被跳过，也必须在编译期失败。 */
function validateBase(base: WorkflowManifest, options: CompilePlanOptions): void {
  try {
    validateWorkflowManifest(base, {
      atomNames: options.atomNames,
      projections: options.projections,
    })
  } catch (error) {
    throw new PlanCompilationError(
      `基础 manifest 未通过校验: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

/** 去重理由条目：同一理由保留首条，避免识别表重叠导致重复处置。 */
function uniqueGrounds(signal: PlanSignal): readonly PlanSignal['grounds'][number][] {
  const seen = new Set<string>()
  const entries: PlanSignal['grounds'][number][] = []
  for (const entry of signal.grounds) {
    if (seen.has(entry.id)) continue
    seen.add(entry.id)
    entries.push(entry)
  }
  return entries
}

/** 判断一个 analysis 阶段是否被任一已主张理由触发。 */
function isAnalysisSelected(stage: WorkflowStage, asserted: ReadonlySet<string>): boolean {
  if (stage.selection?.kind !== 'analysis') return false
  return stage.selection.requiresGrounds.some(ground => asserted.has(ground))
}

/** 按 manifest 顺序生成跳过记录，只包含 analysis 与 dependent 两类。 */
function buildSkipped(stages: readonly WorkflowStage[], executed: ReadonlySet<string>): PlanSkippedStage[] {
  const skipped: PlanSkippedStage[] = []
  for (const stage of stages) {
    if (executed.has(stage.id)) continue
    const selection = stage.selection
    if (selection?.kind === 'analysis') {
      skipped.push({
        stageId: stage.id,
        reasonCode: 'ground-not-asserted',
        groundIds: [...selection.requiresGrounds],
        detail: `未主张：${selection.requiresGrounds.join(' / ')}`,
      })
    } else if (selection?.kind === 'dependent') {
      skipped.push({
        stageId: stage.id,
        reasonCode: 'no-executed-dependency',
        groundIds: [],
        detail: `依赖阶段均未执行：${selection.requiresStages.join(' / ')}`,
      })
    }
  }
  return skipped
}

/**
 * 重写一个被执行阶段：过滤 consumes 与依赖键，保留仍成立的依赖。
 * @param stage - 基础阶段。
 * @param executed - 已执行阶段集合。
 * @param allStageIds - 基础 manifest 的全部阶段 id，用于区分阶段键与自定义键。
 * @returns 可进入编译 manifest 的阶段副本。
 * @throws {PlanCompilationError} 当 consumes 或引用文本键被裁剪为空时。
 */
function rewriteStage(
  stage: WorkflowStage,
  executed: ReadonlySet<string>,
  allStageIds: ReadonlySet<string>,
): WorkflowStage {
  const next: WorkflowStage = { ...stage }
  if (stage.consumes !== undefined) {
    const consumes = stage.consumes.filter(entry => executed.has(parseConsumeRef(entry).stageId))
    if (consumes.length === 0) {
      throw new PlanCompilationError(`阶段 ${stage.id} 的 consumes 在计划编译后为空`)
    }
    next.consumes = consumes
  }
  if (stage.selection?.kind === 'dependent') {
    const requiresStages = stage.selection.requiresStages.filter(id => executed.has(id))
    if (requiresStages.length === 0) {
      throw new PlanCompilationError(`阶段 ${stage.id} 的 selection.requiresStages 在计划编译后为空`)
    }
    next.selection = { kind: 'dependent', requiresStages }
  }
  if (stage.params !== undefined) {
    next.params = rewriteParams(stage, executed, allStageIds)
  }
  return next
}

/**
 * 重写阶段参数中引用其他阶段产出的键。
 * @param stage - 基础阶段。
 * @param executed - 已执行阶段集合。
 * @param allStageIds - 基础 manifest 的全部阶段 id；不在其中的键是自定义键，原样保留。
 * @returns 过滤后的参数；未涉及依赖键时原样返回。
 * @throws {PlanCompilationError} 当依赖键不是字符串数组或引用文本键被裁剪为空时。
 */
function rewriteParams(
  stage: WorkflowStage,
  executed: ReadonlySet<string>,
  allStageIds: ReadonlySet<string>,
): Record<string, unknown> {
  const params = stage.params ?? {}
  switch (stage.atom) {
    case 'approval-gate': {
      const keys = readStringArray(params, 'review_keys', stage.id)
      if (keys === undefined) return params
      return { ...params, review_keys: filterStageKeys(keys, allStageIds, executed) }
    }
    case 'citation-check': {
      const keys = readStringArray(params, 'ref_text_keys', stage.id)
      if (keys === undefined) return params
      const filtered = filterStageKeys(keys, allStageIds, executed)
      if (filtered.length === 0) {
        throw new PlanCompilationError(`阶段 ${stage.id} 的 params.ref_text_keys 在计划编译后为空`)
      }
      return { ...params, ref_text_keys: filtered }
    }
    default:
      return params
  }
}

/**
 * 只删除被跳过的阶段键；不在基础 manifest 中的键是自定义键，原样保留。
 * @param keys - 参数中的键列表。
 * @param allStageIds - 基础 manifest 的全部阶段 id。
 * @param executed - 已执行阶段集合。
 * @returns 过滤后的键列表。
 */
function filterStageKeys(
  keys: readonly string[],
  allStageIds: ReadonlySet<string>,
  executed: ReadonlySet<string>,
): string[] {
  return keys.filter(key => !allStageIds.has(key) || executed.has(key))
}

/** 读取可选的字符串数组参数；未声明返回 undefined，声明但类型非法即抛错。 */
function readStringArray(
  params: Record<string, unknown>,
  key: string,
  stageId: string,
): readonly string[] | undefined {
  const value = params[key]
  if (value === undefined) return undefined
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) {
    throw new PlanCompilationError(`阶段 ${stageId} 的 params.${key} 必须是字符串数组`)
  }
  return value
}

/** 为每个已主张理由生成处置记录。 */
function buildGroundRecords(
  entries: readonly PlanSignal['grounds'][number][],
  coverage: Readonly<Record<string, GroundCoverage>>,
  executed: ReadonlySet<string>,
): PlanGroundRecord[] {
  return entries
    .filter(entry => !entry.negated)
    .map((entry) => {
      const disposition = groundDisposition(entry.id, coverage, executed)
      return { id: entry.id, label: entry.label, disposition }
    })
}

/** 判定一个理由的处置结果。 */
function groundDisposition(
  id: string,
  coverage: Readonly<Record<string, GroundCoverage>>,
  executed: ReadonlySet<string>,
): PlanGroundRecord['disposition'] {
  const entry = coverage[id]
  if (entry === undefined) return 'unknown'
  if ('analyzedBy' in entry) return executed.has(entry.analyzedBy) ? 'analyzed' : 'not-analyzed'
  return entry.handledBy === 'draft' ? 'handled-by-draft' : 'handled-by-deterministic'
}
