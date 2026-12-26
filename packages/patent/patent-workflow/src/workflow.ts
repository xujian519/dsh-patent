/**
 * 声明式工作流执行器（门面）。
 *
 * 只保留一条声明式路径 —— WorkflowManifest（JSON/YAML 可序列化）+ 单一执行器 runWorkflow。
 * 类型契约、WorkflowError 与 validateWorkflowManifest 已在 dsh-patent-core 前置
 * （src/workflow/types.ts + manifest.ts），本文件保留执行器本体并 re-export。
 *
 * 原子执行（v2，移植自 Mady agentcore/atom.go + pipeline_handler.go）：
 * - WorkflowStage 可声明 atom；runWorkflow 优先按 atom 分发到 StageHandler
 *   （经注入的 handlers 注册表或全局注册表），handler 内部调用 LLM/检索器。
 * - 未声明 atom 的阶段回退到调用方 executor。
 * - 审批门等 handler 抛 InterruptStageError 时，runWorkflow 暂停并返回 interrupted。
 */

import { randomUUID } from 'node:crypto'
import {
  WorkflowError,
  buildWorkflowEvidenceLedger,
  clearStageOutputs,
  digestText,
  globalAtomRegistry,
  globalStageHandlerRegistry,
  validateWorkflowManifest,
  type PipelineState,
  type RetrySignal,
  type RevisionRecord,
  type StageExecutor,
  type StageHandlerRegistry,
  type WorkflowContext,
  type WorkflowInterrupt,
  type WorkflowManifest,
  type WorkflowMaterialSummary,
  type WorkflowRunOptions,
  type WorkflowRunResult,
  type WorkflowStage,
  type WorkflowStageResult,
} from '@deepseek-ai/dsh-patent-core'
import { signalFor, signalMatches } from './workflow/signal.ts'
import { runStageOnce, type RunStageOnceOptions } from './workflow/executor.ts'
import { workflowOperationBaseId } from './workflow-operation.ts'

// ---- 门面再导出（保持消费面不变） ----
export { WorkflowError, validateWorkflowManifest } from '@deepseek-ai/dsh-patent-core'
export type {
  RetrySignal,
  RevisionRecord,
  StageExecutor,
  WorkflowContext,
  WorkflowInterrupt,
  WorkflowManifest,
  WorkflowMaterialSummary,
  WorkflowOperationJournal,
  WorkflowOperationRecord,
  WorkflowOperationStateChanges,
  WorkflowRunOptions,
  WorkflowRunRecovery,
  WorkflowRunResult,
  WorkflowRunStore,
  WorkflowStage,
  WorkflowStageResult,
  WorkflowStrategy,
} from '@deepseek-ai/dsh-patent-core'
export {
  builtinPatentManifests,
  OA_RESPONSE_DRAFT_BUDGET,
  patentDisclosureManifest,
  patentInfringementManifest,
  patentInventivenessManifest,
  patentInvalidationManifest,
  patentNoveltyManifest,
  patentOaResponseManifest,
  patentPatentabilityManifest,
  patentReexaminationManifest,
  SHIPPED_GUIDELINE_REVISION,
} from './workflow/manifests.ts'
export { runStageOnce, type RunStageOnceOptions } from './workflow/executor.ts'
export { compileSignal, signalFor, signalMatches } from './workflow/signal.ts'

/**
 * 单一执行器：按顺序执行各阶段。
 * - 声明 atom 的阶段经 StageHandler 执行，输出合并进 PipelineState
 * - 未声明 atom 的阶段回退调用方 executor（输出为空时标记 degraded 而非中断）
 * - 审批门等中断（InterruptStageError）：暂停执行并返回 interrupted（不执行后续阶段）
 * @param manifest - 工作流清单。
 * @param ctx - 工作流上下文。
 * @param executor - 可选调用方阶段执行器（未声明 atom 的阶段回退使用；接收已累积的执行态，
 *                   按 `stage.consumes` 取上游阶段输出）。
 * @param options - 可选执行配置（handlers/atoms/provider/approvalGrants/persist/runId）。
 * @returns 工作流执行结果。
 */
export async function runWorkflow(
  manifest: WorkflowManifest,
  ctx: WorkflowContext,
  executor?: StageExecutor,
  options: WorkflowRunOptions = {},
): Promise<WorkflowRunResult> {
  validateWorkflowManifest(manifest, {
    ...(options.guidelineRevision !== undefined ? { guidelineRevision: options.guidelineRevision } : {}),
  })
  assertApprovalGrants(manifest, options.approvalGrants)
  const atoms = options.atoms ?? globalAtomRegistry
  const handlers = options.handlers ?? globalStageHandlerRegistry
  assertKnownAtoms(manifest, atoms, handlers, options.atomStagesMayUseExecutor === true)
  const resumed = options.resumeFrom === undefined ? undefined : restoreRun(manifest, options.resumeFrom)
  const recordedMaterials = resumed === undefined
    ? undefined
    : resumed.materials ?? materialSummary(resumed.state)
  const currentMaterials = materialSummary(ctx)
  if (recordedMaterials !== undefined && currentMaterials !== undefined) {
    for (const key of MATERIAL_KEYS) {
      if (recordedMaterials[key] !== currentMaterials[key]) {
        throw new WorkflowError(
          `续跑材料 ${key} 与恢复点不一致：已执行阶段的产出对应旧材料，继续会得到材料与上游事实互相矛盾的账本；请保持不变续跑，或整次重跑`,
        )
      }
    }
  }
  // 初始材料摘要只在首次运行时采集；续跑沿用恢复点里的记录，旧记录从恢复态回退提取。
  const materials = resumed === undefined
    ? currentMaterials
    : recordedMaterials
  const operationRunId = resumed?.operationRunId
    ?? options.runId
    ?? (options.operationJournal === undefined ? manifest.id : `workflow-${randomUUID()}`)
  const run: StageRun = {
    manifest,
    options,
    operationRunId,
    state: resumed === undefined ? { ...ctx } : mergeResumeState(resumed, ctx),
    stageOptions: {
      handlers,
      atoms,
      provider: options.provider,
      executor,
      maxRetries: manifest.validation?.maxRetries ?? 2,
      approvalGrants: options.approvalGrants,
      ctx,
      runId: operationRunId,
      manifestId: manifest.id,
      ...(options.operationJournal !== undefined ? { operationJournal: options.operationJournal } : {}),
      ...(options.retryUnknownOperations !== undefined ? { retryUnknownOperations: options.retryUnknownOperations } : {}),
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
    },
    atoms,
    requireAll: manifest.validation?.requireAllSteps ?? true,
    maxParallelStages: options.maxParallelStages ?? 4,
    stageIds: new Map(manifest.stages.map((s, i) => [s.id, i])),
    rewindCounts: resumed?.rewindCounts ?? new Map<string, number>(),
    signalCache: new Map(),
    results: resumed?.stages ?? [],
    revisions: resumed?.revisions ?? [],
    pendingRevisions: resumed?.pendingRevisions ?? [],
    revisionsTruncated: resumed?.revisionsTruncated ?? false,
    warnings: [],
    resumeIndex: 0,
    materials,
    callerState: new Map(Object.entries(ctx)),
    now: options.now,
  }
  const interrupted = await runStages(run, resumed?.nextStageIndex ?? 0)
  return await assembleRunResult(run, interrupted)
}

/**
 * 校验并展开一次中断运行的恢复点。
 *
 * 任何不符都在阶段执行前抛出：续跑拿不到正确的上游产出时，静默回退成整次重跑会
 * 让调用方以为「续跑成功」却重复计费。
 * @param manifest - 本次要运行的清单。
 * @param resume - 上一次中断的运行结果。
 * @returns 恢复主循环所需的游标、结果前缀与执行态。
 * @throws WorkflowError 缺恢复点、非中断运行、manifest 不符或阶段前缀对不上。
 */
function restoreRun(manifest: WorkflowManifest, resume: WorkflowRunResult): {
  nextStageIndex: number
  stages: WorkflowStageResult[]
  state: PipelineState
  revisions: RevisionRecord[]
  pendingRevisions: RevisionRecord[]
  revisionsTruncated: boolean
  rewindCounts: Map<string, number>
  materials: WorkflowMaterialSummary | undefined
  operationRunId: string | undefined
} {
  const recovery = resume.recovery
  if (recovery === undefined) {
    throw new WorkflowError(`运行 ${resume.manifestId} 的记录不含恢复点，无法续跑；请不带 resumeFrom 整次重跑`)
  }
  if (resume.interrupted === undefined) {
    throw new WorkflowError(`运行 ${resume.manifestId} 未处于中断状态，只能续跑审批门暂停的运行`)
  }
  if (resume.manifestId !== manifest.id || resume.caseType !== manifest.caseType) {
    throw new WorkflowError(`续跑记录 ${resume.manifestId}（${resume.caseType}）与 manifest ${manifest.id}（${manifest.caseType}）不符`)
  }
  const next = recovery.nextStageIndex
  if (!Number.isInteger(next) || next < 0 || next >= manifest.stages.length) {
    throw new WorkflowError(`恢复点下一阶段下标 ${next} 超出 manifest ${manifest.id} 的阶段范围`)
  }
  if (resume.stages.length !== next) {
    throw new WorkflowError(`恢复点要求 ${next} 条阶段结果前缀，记录里只有 ${resume.stages.length} 条`)
  }
  for (let index = 0; index < next; index += 1) {
    if (resume.stages[index]?.stageId !== manifest.stages[index]?.id) {
      throw new WorkflowError(`续跑记录的第 ${index + 1} 个阶段与 manifest ${manifest.id} 不一致（清单可能已修改）`)
    }
  }
  if (manifest.stages[next]?.id !== resume.interrupted.stageId) {
    throw new WorkflowError(`恢复点指向阶段 ${manifest.stages[next]?.id}，与中断阶段 ${resume.interrupted.stageId} 不符`)
  }
  return {
    nextStageIndex: next,
    stages: [...resume.stages],
    state: recovery.state,
    revisions: [...resume.revisions ?? []],
    pendingRevisions: [...recovery.pendingRevisions],
    revisionsTruncated: resume.revisionsTruncated ?? false,
    rewindCounts: new Map(Object.entries(recovery.rewindCounts)),
    materials: recovery.materials,
    operationRunId: recovery.operationRunId,
  }
}

/** 恢复点材料摘要覆盖的状态键；与证据账本的 MATERIAL / CLAIMS 条目同源。 */
const MATERIAL_KEYS = ['input', 'claims'] as const

/**
 * 采集首次运行的材料摘要（sha256 前 16 位）；没有非空材料时返回 undefined。
 * @param state - 首次运行的上下文或恢复态执行态。
 * @returns 每类材料的摘要；全部缺席时为 undefined。
 */
function materialSummary(state: WorkflowContext | PipelineState): WorkflowMaterialSummary | undefined {
  const summary: WorkflowMaterialSummary = {}
  for (const key of MATERIAL_KEYS) {
    const value = state[key]
    if (typeof value === 'string' && value.trim().length > 0) summary[key] = digestText(value)
  }
  return Object.keys(summary).length > 0 ? summary : undefined
}

/**
 * 合并续跑执行态：恢复态为基底，本次上下文覆盖同名键，已执行阶段的产出键除外。
 *
 * 阶段 id 与材料键同名（如 `input`）时，直接展开会让本次材料替换上游阶段产出，
 * 下游 `consumes` 与回退比对都会读到错误的上游事实。
 * @param resumed - 恢复点带来的执行态与阶段结果前缀。
 * @param ctx - 本次续跑的调用上下文。
 * @returns 合并后的执行态。
 */
function mergeResumeState(
  resumed: { state: PipelineState; stages: WorkflowStageResult[] },
  ctx: WorkflowContext,
): PipelineState {
  const stageIds = new Set(resumed.stages.map(stage => stage.stageId))
  const merged: PipelineState = { ...resumed.state }
  for (const [key, value] of Object.entries(ctx)) {
    if (stageIds.has(key)) continue
    merged[key] = value
  }
  return merged
}

/** atom 契约注册表（执行配置的 atoms 字段，缺省取全局注册表）。 */
type StageAtoms = NonNullable<WorkflowRunOptions['atoms']>

/** 单次 runWorkflow 的累积态：阶段执行选项、重试记账与已产出的阶段结果。 */
type StageRun = {
  manifest: WorkflowManifest
  options: WorkflowRunOptions
  /** Stable run identity used by operation receipts and interrupted recovery records. */
  operationRunId: string
  /** 累积的执行态；阶段输出合并进该对象，回退时按阶段清除。 */
  state: PipelineState
  stageOptions: RunStageOnceOptions
  atoms: StageAtoms
  /** requireAllSteps：存在降级阶段时是否判定未完成。 */
  requireAll: boolean
  maxParallelStages: number
  /** 阶段 id → 序号，供 rewindTo 定位。 */
  stageIds: ReadonlyMap<string, number>
  /** 阶段 id → 已回退次数。 */
  rewindCounts: Map<string, number>
  signalCache: Map<string, RegExp>
  results: WorkflowStageResult[]
  /** 回退留痕（有上限）；只存产出摘要，不复制全文。 */
  revisions: RevisionRecord[]
  /** 等待回退目标重新产出后补 `after` 的记录。 */
  pendingRevisions: RevisionRecord[]
  /** 留痕达到上限后置 true，后续回退仍执行但不记录。 */
  revisionsTruncated: boolean
  /** 制品导出等非致命失败；随结果返回，不改变阶段成败。 */
  warnings: string[]
  /** 中断发生的阶段下标（0 基）；恢复点的游标，未中断时无意义。 */
  resumeIndex: number
  /** 首次运行的材料摘要；续跑沿用，不随本次材料改写。 */
  materials: WorkflowMaterialSummary | undefined
  /** 调用方本次带入的键初值；回退清理据此恢复而不是删除同名输入。 */
  callerState: ReadonlyMap<string, unknown>
  /** 可注入时钟；缺省时 RevisionRecord 不写 `at`。 */
  now: (() => string) | undefined
}

/** 单次运行最多保留的回退记录数；超过后只标记截断，不无限增长。 */
const MAX_REVISIONS = 64

/** 单阶段之后的走向：下一阶段序号（null 表示停止循环），或中断。 */
type StageStep = {
  nextIndex: number | null
  interrupted?: WorkflowInterrupt | undefined
}

/**
 * 原子契约存在性 fail-fast：声明了未知 atom（连契约都没有）直接抛错；
 * 已知 atom 但 handler 未注册时，只有在测试与低层重放（`allowExecutorForAtoms`）才回退 executor。
 * @param manifest - 工作流清单。
 * @param atoms - atom 契约注册表。
 * @param handlers - 本次运行的阶段处理器注册表。
 * @param allowExecutorForAtoms - 测试与低层重放时为 true，允许 atom 阶段退回 executor。
 * @throws WorkflowError 阶段声明了未注册的 atom，或 atom 阶段缺少 handler。
 */
function assertKnownAtoms(
  manifest: WorkflowManifest,
  atoms: StageAtoms,
  handlers: StageHandlerRegistry,
  allowExecutorForAtoms: boolean,
): void {
  for (const stage of manifest.stages) {
    if (stage.atom === undefined) continue
    if (!atoms.lookup(stage.atom)) {
      throw new WorkflowError(
        `阶段 ${stage.id} 声明了未知 atom "${stage.atom}"（请先 RegisterAtom；若为内置 manifest，请确认已加载提供该原子的插件）`,
      )
    }
    // 审批门必须由 handler 执行：否则 executor 填的一段文本会被记成「门已放行」，
    // 运行仍报 completed。其余 atom 允许回退 executor（契约可先注册、实现延迟）。
    if (stage.atom === 'approval-gate' && !allowExecutorForAtoms && !handlers.lookup(stage.atom)) {
      throw new WorkflowError(
        `阶段 ${stage.id} 是审批门，但本次运行没有注册 approval-gate handler；`
          + '门必须由 handler 询问（测试重放请显式传 atomStagesMayUseExecutor: true）',
      )
    }
  }
}

/**
 * 审批放行名单 fail-fast：只接受本 manifest 的审批门阶段 id。
 *
 * 放行按阶段 id 命中；拼错或指向非门阶段的条目在运行时会被静默跳过，运行再次停在
 * 门口且没有任何诊断，调用方无法区分「放行名单写错」与「门被拒绝」。因此在执行前拒绝。
 * @param manifest - 工作流清单。
 * @param grants - 宿主给出的已批准阶段 id 列表。
 * @throws WorkflowError 名单含非审批门阶段（含不存在的阶段）的 id。
 */
function assertApprovalGrants(manifest: WorkflowManifest, grants: readonly string[] | undefined): void {
  if (grants === undefined) return
  const gateIds = new Set(
    manifest.stages.filter(stage => stage.atom === 'approval-gate').map(stage => stage.id),
  )
  for (const grant of grants) {
    if (gateIds.has(grant)) continue
    const available = gateIds.size > 0 ? [...gateIds].join('、') : '该 manifest 没有审批门'
    throw new WorkflowError(`approvalGrants 中的 "${grant}" 不是本 manifest 的审批门阶段（可用: ${available}）`)
  }
}

/**
 * 把调用方取消落成一次可续跑的边界中断。
 *
 * 已完成阶段的付费产出、运行记录与恢复点都随结果保留，续跑从取消时未执行的
 * 阶段继续；`data.cancelled` 让调用方把它与审批门暂停区分开。stage 内部的长
 * 调用由调用方另行取消，这里只负责阶段边界的收尾。
 * @param stage - 取消时本来要执行的阶段。
 * @returns 标记为取消的中断。
 */
function cancellationInterrupt(stage: WorkflowStage): WorkflowInterrupt {
  return {
    stageId: stage.id,
    message: '调用方取消：已执行阶段的产出与恢复点已保留，可从本阶段续跑',
    data: { cancelled: true },
  }
}

/**
 * The stage's declared input keys, recorded only when its atom opts in.
 * @param run - 执行态，携带本次运行的原子契约。
 * @param stage - 产出所属阶段。
 * @returns 输入键列表；原子未声明记录能力或未注册时返回 undefined。
 */
function inputScopeFor(run: StageRun, stage: WorkflowStage): string[] | undefined {
  if (stage.atom === undefined) return undefined
  const atom = run.atoms.lookup(stage.atom)
  if (atom?.logInputScope !== true || atom.inputSchema.length === 0) return undefined
  return [...atom.inputSchema]
}

function stageResult(
  run: StageRun,
  stage: WorkflowStage,
  outcome: { output: string; degraded: boolean; retries: number },
): WorkflowStageResult {
  const inputScope = inputScopeFor(run, stage)
  return {
    stageId: stage.id,
    strategy: stage.strategy,
    output: outcome.output,
    degraded: outcome.degraded,
    retries: outcome.retries,
    ...(stage.atom !== undefined ? { atom: stage.atom } : {}),
    ...(inputScope !== undefined ? { inputScope } : {}),
  }
}

/**
 * 把已记录的阶段产出交给只读导出回调。回调抛错只记告警：制品导出失败不应
 * 把已完成的分析阶段改判为失败。
 * @param run - 执行态。
 * @param stage - 刚记录结果的阶段。
 */
function emitStageOutput(run: StageRun, stage: WorkflowStage): void {
  const callback = run.options.onStageOutput
  if (callback === undefined) return
  try {
    callback(stage.id, run.state)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    run.warnings.push(`阶段 ${stage.id} 的制品导出失败: ${detail}`)
  }
}

/**
 * 把一次阶段产出记入结果列表：空输出与降级标记都算 degraded。
 * @param run - 执行态。
 * @param stage - 产出所属阶段。
 * @param outcome - 阶段的输出、重试次数与可选的显式降级标记。
 */
function pushStageResult(
  run: StageRun,
  stage: WorkflowStage,
  outcome: { output: string; retries: number; degraded?: boolean },
): void {
  // 每条留痕的 after 只由它自己的回退目标产出补齐：一次多目标回退会重跑多个阶段，
  // 最早目标的产出不能充当其余目标阶段的 after。
  if (run.pendingRevisions.length > 0) {
    const digest = digestText(outcome.output)
    const remaining: RevisionRecord[] = []
    for (const record of run.pendingRevisions) {
      if (record.rewindTo === stage.id) record.after = digest
      else remaining.push(record)
    }
    run.pendingRevisions = remaining
  }
  run.results.push(stageResult(run, stage, {
    output: outcome.output,
    degraded: outcome.degraded
      ?? (outcome.output.trim().length === 0 || outcome.output.startsWith('[WORKFLOW_DEGRADED]')),
    retries: outcome.retries,
  }))
  emitStageOutput(run, stage)
}

/**
 * 计算可并行窗口（从当前 stage 起，连续且无 retry、无 consumes、同 atom 的阶段）。
 * @param manifest - 工作流清单。
 * @param index - 窗口起始阶段序号。
 * @param maxParallelStages - 窗口长度上限。
 * @returns 窗口长度；起始阶段不存在时为 0。
 */
function stageWindow(manifest: WorkflowManifest, index: number, maxParallelStages: number): number {
  let window = 1
  const current = manifest.stages[index]
  if (current === undefined) return 0
  // 声明 retry 的阶段必须单跑：并行窗口走 Promise.all，回退/重试会被静默跳过。
  // 声明 consumes 的首阶段同样单跑，避免与同组上游并发读写同一 state。
  // 审批门一次只取一个人工决策：同一窗口内的两个门会并发询问，拒绝第一个门也拦不住
  // 第二个门已经被追问，因此门阶段不进入并行窗口。
  if (current.retry !== undefined || current.consumes !== undefined || current.atom === 'approval-gate') return 1
  const groupAtom = current.atom
  while (index + window < manifest.stages.length && window < maxParallelStages) {
    const candidate = manifest.stages[index + window]
    if (candidate === undefined) break
    // 声明 consumes 的阶段排除在并行窗口外：同组阶段并发读写同一 state，
    // 它可能读到同组上游尚未合并的产出。
    if (
      candidate.retry !== undefined ||
      candidate.consumes !== undefined ||
      candidate.atom !== groupAtom ||
      groupAtom === undefined
    ) break
    window += 1
  }
  return window
}

/** Stable operation base for the current stage invocation and rewind epoch. */
function stageOperationBaseId(run: StageRun, stage: WorkflowStage): string | undefined {
  if (run.options.operationJournal === undefined) return undefined
  const epoch = [...run.rewindCounts.values()].reduce((sum, count) => sum + count, 0)
  return workflowOperationBaseId(run.operationRunId, run.manifest.id, stage.id, epoch)
}

/**
 * 并行组：各阶段独立执行，组内出现中断即停止本组。
 * @param run - 执行态。
 * @param group - 本组阶段（并行窗口切片）。
 * @returns 组内中断；无中断时为 undefined。
 */
async function runParallelGroup(
  run: StageRun,
  group: readonly WorkflowStage[],
  startIndex: number,
): Promise<WorkflowInterrupt | undefined> {
  // 通知与顺序路径同一时机（阶段开始前）；稀疏阶段数组在窗口内可能有空洞，故按
  // 既有守卫写法逐位读取，遇空即止。
  for (let gi = 0; gi < group.length; gi += 1) {
    const groupStage = group[gi]
    if (groupStage === undefined) break
    run.options.onStage?.(groupStage.id, startIndex + gi, run.manifest.stages.length)
  }
  const baseState = structuredClone(run.state)
  const isolatedStates: Array<PipelineState | undefined> = []
  const outcomes = await Promise.all(group.map((stage, index) => {
    const operationBaseId = stageOperationBaseId(run, stage)
    const isolatedState = structuredClone(baseState)
    isolatedStates[index] = isolatedState
    return runStageOnce(stage, isolatedState, {
      ...run.stageOptions,
      isolateMainKey: true,
      ...(operationBaseId === undefined ? {} : { operationBaseId }),
    })
  }))
  for (let gi = 0; gi < outcomes.length; gi += 1) {
    const outcome = outcomes[gi]
    const groupStage = group[gi]
    if (outcome === undefined || groupStage === undefined) break
    if (outcome.outcomeUnknown !== undefined) {
      run.resumeIndex = startIndex + gi
      return {
        stageId: groupStage.id,
        message: outcome.outcomeUnknown.message,
        data: { outcomeUnknown: true, operationId: outcome.outcomeUnknown.operationId },
      }
    }
    if (outcome.interrupted) {
      // 并行窗口内已落地的结果前缀即恢复点游标：中断阶段自身不产生结果。
      run.resumeIndex = startIndex + gi
      return outcome.interrupted
    }
    const isolatedState = isolatedStates[gi]
    if (isolatedState !== undefined) mergeIsolatedState(run.state, baseState, isolatedState)
    pushStageResult(run, groupStage, outcome)
  }
  return undefined
}

/** Compare JSON state values without collapsing distinct primitive types. */
function comparableStateValue(value: unknown): string {
  return `${typeof value}:${JSON.stringify(value)}`
}

/** Merge only the keys changed by one isolated parallel stage back into the shared state. */
function mergeIsolatedState(target: PipelineState, before: PipelineState, after: PipelineState): void {
  for (const key of Object.keys(before)) {
    if (!Object.hasOwn(after, key)) Reflect.deleteProperty(target, key)
  }
  for (const [key, value] of Object.entries(after)) {
    if (!Object.hasOwn(before, key) || comparableStateValue(before[key]) !== comparableStateValue(value)) {
      target[key] = structuredClone(value)
    }
  }
}

/**
 * 单阶段执行，含一致性重试回退：输出触发信号时回退到 rewindTo 阶段重新执行，
 * 超过最大回退次数则保留不一致输出并标记 degraded。
 * @param run - 执行态。
 * @param index - 当前阶段序号。
 * @returns 下一阶段序号（null 表示停止循环），或中断。
 */
async function runSingleStage(run: StageRun, index: number): Promise<StageStep> {
  const stage = run.manifest.stages[index]
  if (stage === undefined) return { nextIndex: null }
  run.options.onStage?.(stage.id, index, run.manifest.stages.length)
  const operationBaseId = stageOperationBaseId(run, stage)
  const outcome = await runStageOnce(stage, run.state, {
    ...run.stageOptions,
    ...(operationBaseId === undefined ? {} : { operationBaseId }),
  })
  if (outcome.outcomeUnknown !== undefined) {
    return {
      nextIndex: null,
      interrupted: {
        stageId: stage.id,
        message: outcome.outcomeUnknown.message,
        data: { outcomeUnknown: true, operationId: outcome.outcomeUnknown.operationId },
      },
    }
  }
  if (outcome.interrupted) return { nextIndex: null, interrupted: outcome.interrupted }
  const { output, retries, revisionSignals = [] } = outcome

  // 一致性重试循环：文本信号或结构化缺口信号命中时回退到 rewindTo 阶段重新执行。
  // 结构化信号不依赖输出文本：门阶段可能以空输出加缺口信号表达「需要上游补事实」。
  const structuredRequested = stage.retry?.whenRevisionRequested === true && revisionSignals.length > 0
  const textAvailable = output.trim().length > 0
  if (stage.retry !== undefined && (textAvailable || structuredRequested)) {
    const signal = textAvailable && stage.retry.whenOutputMatches !== undefined
      ? signalFor(stage, run.signalCache)
      : undefined
    const textMatched = signal !== undefined && signalMatches(output, signal)
    if (textMatched || structuredRequested) {
      const retry = stage.retry
      const defaultRewindTo = retry.rewindTo ?? stage.id
      // 结构化信号可按缺口路由到不同上游；一次回退只能选一个起点，取请求目标中
      // 最早的一个，较晚的目标随其下游阶段一并重跑。
      const targetFor = (revisionSignal: RetrySignal): string =>
        retry.routes?.[revisionSignal.gapId] ?? defaultRewindTo
      const targetIds = structuredRequested
        ? [...new Set(revisionSignals.map(signal => targetFor(signal)))]
        : [defaultRewindTo]
      const targets = targetIds
        .map(id => ({ id, index: run.stageIds.get(id) }))
        .filter((entry): entry is { id: string; index: number } => entry.index !== undefined)
      if (targets.length !== targetIds.length) return { nextIndex: null }
      const first = targets.reduce((left, right) => (right.index < left.index ? right : left))
      const rewindIndex = first.index
      const rewindTo = first.id
      const rewindCount = (run.rewindCounts.get(stage.id) ?? 0) + 1
      const maxRewind = stage.retry.maxRetries ?? 1
      const exhausted = rewindCount > maxRewind
      const records = revisionRecords({
        stage,
        // before/after 必须描述同一个阶段：before 取被替换的回退目标产出，而不是
        // 发出信号的阶段产出，否则两个摘要不可比较。
        before: target => digestText(
          /* v8 ignore next -- 回退目标必然已执行；空串分支只防稀疏结果 */
          run.results[run.stageIds.get(target) ?? rewindIndex]?.output ?? (target === stage.id ? output : ''),
        ),
        rewindTo,
        targetFor,
        round: rewindCount,
        outcome: exhausted ? 'exhausted' : 'applied',
        signals: revisionSignals,
        textPattern: textMatched ? stage.retry.whenOutputMatches : undefined,
        now: run.now,
      })
      for (const record of records) appendRevision(run, record)

      if (exhausted) {
        // 文本信号耗尽说明阶段自身失败，标 degraded 才不会把未完成的阶段写进
        // 「N/N 阶段完成」。结构化信号不同：耗尽只表示「补提之后仍有缺口」，
        // 这是缺口门与评审门的正常结论，已由 revisions[].outcome='exhausted'
        // 如实记录；再标 degraded 会让「检出缺口」被读成「流程没跑完」。
        if (textMatched) {
          run.results.push(stageResult(run, stage, {
            output: `[WORKFLOW_RETRY_EXHAUSTED] ${stage.id}: ${output}`,
            degraded: true,
            retries,
          }))
          emitStageOutput(run, stage)
        } else {
          pushStageResult(run, stage, {
            output: `[WORKFLOW_REVISION_EXHAUSTED] ${stage.id}: ${output}`,
            retries,
          })
        }
        return { nextIndex: index + 1 }
      }
      // 覆盖从 rewindTo 起的结果与 state 键（防陈旧输出被兜底复用），回退重执行。
      run.rewindCounts.set(stage.id, rewindCount)
      run.results.splice(rewindIndex)
      clearStageOutputs({
        state: run.state,
        stages: run.manifest.stages.slice(rewindIndex),
        atoms: run.atoms,
        restore: run.callerState,
      })
      run.pendingRevisions.push(...records.filter(record => record.outcome === 'applied'))
      return { nextIndex: rewindIndex }
    }
  }

  pushStageResult(run, stage, { output, retries })
  return { nextIndex: index + 1 }
}

/**
 * 生成一次回退的留痕记录。
 * @param options - 阶段、回退目标被替换产出的摘要、轮次、触发源与可选时钟。
 * @returns 每个结构化信号一条记录；纯正则触发时一条记录。
 */
function revisionRecords(options: {
  stage: WorkflowStage
  /** 某个回退目标被替换产出的摘要（与 `after` 同一阶段）。 */
  before: (rewindTo: string) => string
  /** 本次回退的起点（所有请求目标中最早的一个）。 */
  rewindTo: string
  /** 单个结构化信号实际请求的回退目标。 */
  targetFor: (signal: RetrySignal) => string
  round: number
  outcome: RevisionRecord['outcome']
  signals: readonly RetrySignal[]
  textPattern: string | undefined
  now: (() => string) | undefined
}): RevisionRecord[] {
  const base = {
    requestedBy: options.stage.id,
    round: options.round,
    outcome: options.outcome,
    ...(options.now !== undefined ? { at: options.now() } : {}),
  }
  if (options.signals.length > 0) {
    return options.signals.map((signal) => {
      const rewindTo = options.targetFor(signal)
      return {
        ...base,
        rewindTo,
        before: options.before(rewindTo),
        gapId: signal.gapId,
        rationale: signal.rationale,
        ...(signal.evidence !== undefined ? { evidence: signal.evidence } : {}),
      }
    })
  }
  return [{
    ...base,
    rewindTo: options.rewindTo,
    before: options.before(options.rewindTo),
    gapId: options.stage.id,
    /* v8 ignore next -- 文本触发时 textPattern 必然已定义 */
    rationale: `输出匹配回退信号 /${options.textPattern ?? ''}/`,
  }]
}

/**
 * 追加留痕，超过上限时只标记截断。
 * @param run - 执行态。
 * @param record - 待追加的记录。
 */
function appendRevision(run: StageRun, record: RevisionRecord): void {
  if (run.revisions.length >= MAX_REVISIONS) {
    run.revisionsTruncated = true
    return
  }
  run.revisions.push(record)
}

/**
 * 主循环：按并行窗口推进阶段。
 * @param run - 执行态。
 * @param startIndex - 起始阶段下标；续跑时取恢复点游标，门前阶段不重复执行。
 * @returns 中断（审批门暂停）；无中断时为 undefined。
 */
async function runStages(run: StageRun, startIndex: number): Promise<WorkflowInterrupt | undefined> {
  for (let index = startIndex; index < run.manifest.stages.length; ) {
    if (run.options.signal?.aborted === true) {
      run.resumeIndex = index
      const stage = run.manifest.stages[index]
      /* v8 ignore next -- 循环条件保证下标在界内；取不到说明清单在运行中被改坏。 */
      if (stage === undefined) break
      return cancellationInterrupt(stage)
    }
    const window = stageWindow(run.manifest, index, run.maxParallelStages)
    if (window > 1) {
      const group = run.manifest.stages.slice(index, index + window)
      const interrupted = await runParallelGroup(run, group, index)
      if (interrupted !== undefined) return interrupted
      index += window
      continue
    }
    const step = await runSingleStage(run, index)
    if (step.interrupted !== undefined) {
      run.resumeIndex = index
      return step.interrupted
    }
    if (step.nextIndex === null) break
    index = step.nextIndex
  }
  return undefined
}

/**
 * 汇总执行结果，并把持久化失败降级为结果里的告警。
 * @param run - 执行态。
 * @param interrupted - 中断（审批门暂停），无中断时为 undefined。
 * @returns 工作流执行结果。
 */
async function assembleRunResult(run: StageRun, interrupted: WorkflowInterrupt | undefined): Promise<WorkflowRunResult> {
  const degradedSteps = run.results.filter(r => r.degraded).map(r => r.stageId)
  const unexecutedStages = run.manifest.stages.length - run.results.length
  // 中断（审批门暂停）≠ 完成：即使 requireAllSteps=false（容忍降级），暂停中的
  // 运行也必须报告 incomplete，否则"未确认"会被误读为"已完成"。
  // 提前收尾（稀疏阶段等防御路径）同样不算完成：结果必须覆盖 manifest 的每个阶段。
  const completed = interrupted === undefined
    && unexecutedStages === 0
    && (run.requireAll ? degradedSteps.length === 0 : true)
  const okCount = run.results.filter(r => !r.degraded).length

  let summary: string
  if (interrupted) {
    summary = interrupted.data['cancelled'] === true
      ? `工作流 ${run.manifest.id}（${run.manifest.name}）: 已执行 ${run.results.length}/${run.manifest.stages.length} 阶段后取消，恢复点停在第 ${String(run.resumeIndex + 1)} 个阶段`
      : `工作流 ${run.manifest.id}（${run.manifest.name}）: 已执行 ${run.results.length}/${run.manifest.stages.length} 阶段，在 "${interrupted.stageId}" 暂停等待人工确认`
  } else {
    summary = `工作流 ${run.manifest.id}（${run.manifest.name}）: ${okCount}/${run.results.length} 阶段完成${degradedSteps.length > 0 ? `，降级阶段: ${degradedSteps.join('、')}` : ''}${unexecutedStages > 0 ? `，${unexecutedStages} 个阶段未执行` : ''}`
  }

  const evidenceLedger = buildWorkflowEvidenceLedger(run.state, {
    manifestId: run.manifest.id,
    ...(run.options.runId !== undefined ? { runId: run.options.runId } : {}),
  })
  const unknownOperationId = interrupted?.data['outcomeUnknown'] === true
    ? interrupted.data['operationId']
    : undefined
  let interruptedFields: Pick<WorkflowRunResult, 'interrupted' | 'recovery'> = {}
  if (interrupted !== undefined) {
    const recovery: NonNullable<WorkflowRunResult['recovery']> = {
      nextStageIndex: run.resumeIndex,
      state: run.state,
      rewindCounts: Object.fromEntries(run.rewindCounts),
      pendingRevisions: run.pendingRevisions,
    }
    if (run.materials !== undefined) recovery.materials = run.materials
    if (run.options.operationJournal !== undefined) {
      recovery.operationRunId = run.operationRunId
    }
    interruptedFields = { interrupted, recovery }
  }
  const result: WorkflowRunResult = {
    manifestId: run.manifest.id,
    ...(run.options.planId !== undefined ? { planId: run.options.planId } : {}),
    caseType: run.manifest.caseType,
    completed,
    stages: run.results,
    degradedSteps,
    summary,
    ...(run.warnings.length > 0 ? { warnings: run.warnings } : {}),
    // 没有证据来源时不写空台账：缺席表示"未记录"，空台账会被读成"已确认没有证据"。
    ...(evidenceLedger.receipts.length > 0 ? { evidenceLedger } : {}),
    ...(run.revisions.length > 0 ? { revisions: run.revisions } : {}),
    ...(run.revisionsTruncated ? { revisionsTruncated: true } : {}),
    ...interruptedFields,
    ...(interrupted !== undefined && typeof unknownOperationId === 'string'
      ? {
        outcomeUnknown: {
          stageId: interrupted.stageId,
          operationId: unknownOperationId,
          message: interrupted.message,
        },
      }
      : {}),
  }
  // 持久化失败不阻断执行结果，仅把告警带回结果供调用方展示。
  try {
    await run.options.persist?.saveRun(result, run.options.runId)
  } catch (error) {
    result.persistWarning = `持久化失败（不影响执行结果）: ${error instanceof Error ? error.message : String(error)}`
  }
  if (run.options.onComplete !== undefined) {
    try {
      run.options.onComplete({ result, state: run.state })
    } catch (error) {
      result.warnings = [
        ...(result.warnings ?? []),
        `完成回调失败: ${error instanceof Error ? error.message : String(error)}`,
      ]
    }
  }
  return result
}
