/**
 * 制品采集：按阶段 id 从执行态读取具名键，写入案件级制品 store。
 *
 * 采集只在阶段完成后发生，读取的是合并后的共享 state；结构化键（如
 * `claim_strategy`）序列化为 JSON，空文本不落盘。回调本身只把写入排进队列，
 * 真正的磁盘操作在 run 结束后由 {@link ArtifactCollector.flush} 等待；
 * 任何写入失败都只记告警，不改变 run 结果。
 * @module @deepseek-ai/dsh-patent-workflow/artifacts/collect
 */

import type { PipelineState, WorkflowRunResult } from '@deepseek-ai/dsh-patent-core'
import {
  bindArtifactStore,
  createUnconfinedArtifactStore,
  type ArtifactName,
  type ArtifactStore,
  type ScopedArtifactStore,
} from './store.ts'

/** 一个阶段可能产出的制品：名字与按优先级尝试的 state 键。 */
type ArtifactPlan = {
  name: ArtifactName
  stateKeys: readonly string[]
}

/**
 * 阶段 id → 制品计划。只登记主输出制品，避免同一阶段重复写多个同义文件。
 *
 * `claim_strategy` 优先取可读报告，报告缺席时序列化结构化表；`feature_table`
 * 取结构化表本身。`spec_draft` 的 state 键是 `specification`。
 */
const STAGE_ARTIFACTS: Readonly<Record<string, readonly ArtifactPlan[]>> = {
  claim_strategy: [
    { name: 'claim_strategy', stateKeys: ['claim_strategy_report', 'claim_strategy'] },
    { name: 'feature_table', stateKeys: ['claim_strategy'] },
  ],
  draft_claims: [{ name: 'claims_draft', stateKeys: ['claims_draft'] }],
  draft_specification: [{ name: 'spec_draft', stateKeys: ['specification'] }],
  search: [{ name: 'search_summary', stateKeys: ['search_summary'] }],
  'response-plan': [{ name: 'response_plan', stateKeys: ['response_plan'] }],
}

/** 待写入的一份制品。 */
export type CollectedArtifact = {
  /** 具名制品名。 */
  name: ArtifactName
  /** 制品正文。 */
  text: string
}

/** 收口写入使用的阶段 id；不是 manifest 里的真实阶段。 */
const RESPONSE_CLOSEOUT_STAGE = 'response-closeout'

/** 需要写回上一轮权项的案由。 */
const RESPONSE_CASE_TYPE = 'oa_response'

/** 只读导出回调与其异步写入队列。 */
export type ArtifactCollector = {
  /**
   * 阶段完成后调用；同步读取 state 并把写入排进队列。
   * @param stageId - 阶段 id。
   * @param state - 合并后的执行态。
   */
  onStageOutput: (stageId: string, state: Readonly<PipelineState>) => void
  /**
   * 等待全部排队写入结束；答复链完成时另写回 `oa_previous_*`。
   * @param options - `completed` 为 false（审批门暂停等）时跳过收口写回。
   * @returns 写入失败告警；全部成功时为空数组。
   */
  flush: (options?: { completed?: boolean }) => Promise<string[]>
}

/** 采集器绑定的一次 run 身份。 */
export type ArtifactCollectorOptions = {
  /** manifest id，写入制品元数据。 */
  manifestId: string
  /** run id，写入制品元数据。 */
  runId: string
  /** manifest 案由；`oa_response` 在完成时写回上一轮权项与策略。 */
  caseType?: string
} & (
  | {
    /** 案件根目录（绝对路径）。 */
    caseDir: string
    /** 制品存储；缺省不设根。写入生产调用方应传入绑定案卷根的受限实例。 */
    store?: ArtifactStore
  }
  | {
    /** 受管制品端口；managed 模式不提供案件路径。 */
    artifacts: ScopedArtifactStore
  }
)

/**
 * 读取一个阶段应导出的制品；没有登记或值全空时返回空数组。
 * @param stageId - 阶段 id。
 * @param state - 合并后的执行态。
 * @returns 待写入制品。
 */
export function collectStageArtifacts(
  stageId: string,
  state: Readonly<PipelineState>,
): CollectedArtifact[] {
  const plans = STAGE_ARTIFACTS[stageId]
  if (plans === undefined) return []
  const collected: CollectedArtifact[] = []
  for (const plan of plans) {
    const text = firstStateText(state, plan.stateKeys)
    if (text !== undefined) collected.push({ name: plan.name, text })
  }
  return collected
}

/**
 * 创建一个绑定 run 身份的采集器。
 * @param options - 案件目录、manifest id 与 run id。
 * @returns 同步回调与异步 flush。
 */
export function createArtifactCollector(options: ArtifactCollectorOptions): ArtifactCollector {
  let queue: Promise<void> = Promise.resolve()
  let lastState: Readonly<PipelineState> | undefined
  const warnings: string[] = []
  const artifacts = scopedArtifacts(options)
  return {
    onStageOutput(stageId, state) {
      lastState = state
      for (const artifact of collectStageArtifacts(stageId, state)) {
        queue = queue.then(async () => {
          try {
            await artifacts.putArtifact({
              name: artifact.name,
              text: artifact.text,
              stageId,
              manifestId: options.manifestId,
              runId: options.runId,
            })
          } catch (error) {
            warnings.push(`阶段 ${stageId} 的制品 ${artifact.name} 写入失败: ${errorMessage(error)}`)
          }
        })
      }
    },
    async flush(flushOptions) {
      await queue
      if (options.caseType === RESPONSE_CASE_TYPE && flushOptions?.completed !== false && lastState !== undefined) {
        warnings.push(...await writeResponseCloseout(options, lastState, artifacts))
      }
      return warnings
    },
  }
}

/**
 * 答复链收口：把本轮的权项与策略写成下一轮可引用的 `oa_previous_*` 制品。
 *
 * 有 `claims_draft`（撰写链产出）时以它为准；答复链没有独立权项阶段时，
 * `claims` 就是本轮在案权项。策略按 `claim_strategy`（结构化表）、
 * `claim_strategy_report`（可读报告）、`previous_claim_strategy`（已注入的上一轮策略）
 * 依次回退。空值不落盘。
 * @param options - 案件目录与 run 身份。
 * @param state - 最后一个阶段的合并执行态。
 * @returns 写入失败告警；全部成功时为空数组。
 */
async function writeResponseCloseout(
  options: ArtifactCollectorOptions,
  state: Readonly<PipelineState>,
  artifacts: ScopedArtifactStore,
): Promise<string[]> {
  const warnings: string[] = []
  const claims = firstStateText(state, ['claims_draft', 'claims'])
  if (claims !== undefined) {
    try {
      await artifacts.putArtifact({
        name: 'oa_previous_claims',
        text: claims,
        stageId: RESPONSE_CLOSEOUT_STAGE,
        manifestId: options.manifestId,
        runId: options.runId,
      })
    } catch (error) {
      warnings.push(`答复链收口写入 oa_previous_claims 失败: ${errorMessage(error)}`)
    }
  }
  const strategy = firstStateText(state, ['claim_strategy', 'claim_strategy_report', 'previous_claim_strategy'])
  if (strategy !== undefined) {
    try {
      await artifacts.putArtifact({
        name: 'oa_previous_claim_strategy',
        text: strategy,
        stageId: RESPONSE_CLOSEOUT_STAGE,
        manifestId: options.manifestId,
        runId: options.runId,
      })
    } catch (error) {
      warnings.push(`答复链收口写入 oa_previous_claim_strategy 失败: ${errorMessage(error)}`)
    }
  }
  return warnings
}

/** 续跑补采参数。 */
export type BackfillArtifactsOptions = {
  /** manifest id，写入制品元数据。 */
  manifestId: string
  /** 源 run id：补采制品来自这份已持久化的运行结果。 */
  sourceRunId: string
  /** 上一次中断的运行结果；其 `stages[]` 是已完成阶段的前缀。 */
  resumeFrom: WorkflowRunResult
} & (
  | {
    /** 案件根目录（绝对路径）。 */
    caseDir: string
    /** 制品存储；缺省不设根。写入生产调用方应传入绑定案卷根的受限实例。 */
    store?: ArtifactStore
  }
  | {
    /** 受管制品端口；managed 模式不提供案件路径。 */
    artifacts: ScopedArtifactStore
  }
)

/**
 * 续跑补采：从恢复点的阶段结果回填主输出制品。
 *
 * 续跑跳过已完成阶段，`onStageOutput` 不会为它们触发；这里按阶段 id 反查采集表，
 * 只写每个阶段的第一份制品，并标记 `recoveredFromRun`。结构化键无法从
 * `stages[].output` 还原，标记用于提醒调用方该制品可能不完整。
 * @param options - 案件目录、manifest、源 run id 与恢复点。
 * @returns 写入失败告警；全部成功时为空数组。
 */
export async function backfillArtifacts(options: BackfillArtifactsOptions): Promise<string[]> {
  const warnings: string[] = []
  const artifacts = scopedArtifacts(options)
  for (const stage of options.resumeFrom.stages) {
    const plan = STAGE_ARTIFACTS[stage.stageId]?.[0]
    if (plan === undefined) continue
    try {
      if (stage.output.trim().length === 0) continue
      await artifacts.putArtifact({
        name: plan.name,
        text: stage.output,
        stageId: stage.stageId,
        manifestId: options.manifestId,
        runId: options.sourceRunId,
        recoveredFromRun: options.sourceRunId,
      })
    } catch (error) {
      warnings.push(`阶段 ${stage.stageId} 的制品 ${plan.name} 补采失败: ${errorMessage(error)}`)
    }
  }
  return warnings
}

/** 解析 legacy 路径或受管端口；两者都不可用时返回绑定默认无根旧存储的适配器。 */
function scopedArtifacts(
  options: { caseDir: string; store?: ArtifactStore } | { artifacts: ScopedArtifactStore },
): ScopedArtifactStore {
  if ('artifacts' in options) return options.artifacts
  return bindArtifactStore(options.store ?? createUnconfinedArtifactStore(), options.caseDir)
}

/**
 * 按优先级读取第一个非空 state 值；对象序列化为缩进 JSON。
 * @param state - 执行态。
 * @param keys - 候选键，按优先级排列。
 * @returns 文本；全部为空时 undefined。
 */
function firstStateText(state: Readonly<PipelineState>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const text = stateText(state[key])
    if (text !== undefined) return text
  }
  return undefined
}

/**
 * 把一个 state 值转成制品正文。
 * @param value - state 值。
 * @returns 非空文本；空串、null、undefined 返回 undefined。
 */
function stateText(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim().length > 0 ? value : undefined
  if (value === undefined || value === null) return undefined
  if (typeof value === 'object') return JSON.stringify(value, null, 2)
  return typeof value === 'number' ? String(value) : undefined
}

/** 错误消息。 */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
