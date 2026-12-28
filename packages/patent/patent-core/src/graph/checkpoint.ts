/**
 * src/patent/graph — 检查点（移植自 Mady graph/checkpoint.go PregelCheckpointer）。
 *
 * 粒度 = 超步：每个超步开始前持久化 { state, activeNodes, stepIndex }，
 * 崩溃/中断后 loadLatest 恢复，从该超步继续。
 *
 * ⚠️ 超步粒度恢复会重放该超步内已完成的外部副作用调用（LLM/API）——
 * 假定节点幂等（同输入同输出），审批门场景下 LLM 节点在门之前，重放影响有限。
 */

import { randomUUID } from 'node:crypto'
import { APPROVAL_GRANTED_NODES_KEY } from '../atoms/index.ts'
import {
  GRAPH_CHECKPOINT_SCHEMA_VERSION,
  GraphEngineError,
  type CheckpointStore,
  type GraphCheckpoint,
  type GraphRunResult,
  type GraphState,
  type RunOptions,
} from './types.ts'
import { cloneState } from './state.ts'

/** 同一运行的检查点内排序：超步优先，时间与 id 仅作稳定兜底。 */
function compareWithinRun(left: GraphCheckpoint, right: GraphCheckpoint): number {
  return left.stepIndex - right.stepIndex
    || left.createdAt - right.createdAt
    || left.id.localeCompare(right.id)
}

/** 一次运行的创建顺序键：优先运行创建时间，旧记录退回首检查点时间。 */
function runCreationKey(checkpoints: readonly GraphCheckpoint[]): number {
  const first = [...checkpoints].sort(compareWithinRun)[0] as GraphCheckpoint
  return first.runCreatedAt ?? first.createdAt
}

/**
 * 将检查点按“最旧运行在前、同运行内超步递增”排序。
 * @param checkpoints - 同一 graphId 的检查点集合。
 * @returns 面向 list/loadLatest 的稳定顺序。
 */
export function sortGraphCheckpointsForResume(checkpoints: readonly GraphCheckpoint[]): GraphCheckpoint[] {
  const runs = new Map<string, GraphCheckpoint[]>()
  for (const checkpoint of checkpoints) {
    const key = checkpoint.runInstanceId ?? ''
    const bucket = runs.get(key)
    if (bucket === undefined) runs.set(key, [checkpoint])
    else bucket.push(checkpoint)
  }
  const orderedRuns = [...runs.entries()].map(([key, entries]) => ({
    key,
    createdAt: runCreationKey(entries),
    entries: [...entries].sort(compareWithinRun),
  }))
  orderedRuns.sort((left, right) => left.createdAt - right.createdAt || left.key.localeCompare(right.key))
  return orderedRuns.flatMap(run => run.entries)
}

/** 单调运行创建时间：同毫秒或时钟回拨时也保持新运行更晚。 */
let lastRunCreatedAt = 0
function nextRunCreatedAt(): number {
  lastRunCreatedAt = Math.max(Date.now(), lastRunCreatedAt + 1)
  return lastRunCreatedAt
}

/** 内存检查点存储（默认；单进程内可用）。 */
export class InMemoryCheckpointStore implements CheckpointStore {
  private readonly checkpoints = new Map<string, GraphCheckpoint>()

  /** 返回克隆：调用方（resume/loadLatest）不应能通过引用改坏存储内状态。 */
  private cloneCheckpoint(cp: GraphCheckpoint): GraphCheckpoint {
    return { ...cp, state: cloneState(cp.state), activeNodes: [...cp.activeNodes] }
  }

  // oxlint-disable-next-line typescript/require-await -- CheckpointStore contract requires Promise methods
  async save(checkpoint: GraphCheckpoint): Promise<void> {
    this.checkpoints.set(checkpoint.id, this.cloneCheckpoint(checkpoint))
  }

  // oxlint-disable-next-line typescript/require-await -- CheckpointStore contract requires Promise methods
  async load(id: string): Promise<GraphCheckpoint | undefined> {
    const cp = this.checkpoints.get(id)
    return cp === undefined ? undefined : this.cloneCheckpoint(cp)
  }

  // oxlint-disable-next-line typescript/require-await -- CheckpointStore contract requires Promise methods
  async loadLatest(graphId: string): Promise<GraphCheckpoint | undefined> {
    const candidates = sortGraphCheckpointsForResume([...this.checkpoints.values()].filter(cp => cp.graphId === graphId))
    const cp = candidates.at(-1)
    return cp === undefined ? undefined : this.cloneCheckpoint(cp)
  }

  // oxlint-disable-next-line typescript/require-await -- CheckpointStore contract requires Promise methods
  async list(graphId: string): Promise<string[]> {
    return sortGraphCheckpointsForResume([...this.checkpoints.values()].filter(cp => cp.graphId === graphId))
      .map(cp => cp.id)
  }
}

/** 带检查点的运行选项。 */
export type CheckpointedRunOptions = RunOptions & {
  store: CheckpointStore
  graphId: string
  /** 非空时从该检查点恢复（resume），否则从头运行。 */
  resumeFrom?: GraphCheckpoint
}

/** 带检查点的运行结果。 */
export type CheckpointedRunResult = {
  result: GraphRunResult
  /**
   * 最后一个保存的检查点 id：在**最后超步开始前**保存（state 为该超步起点，
   * 不含该超步合并结果）。中断后可 resume；完成时续跑会重放最后超步（幂等前提）。
   */
  checkpointId?: string
}

/**
 * 人工批准审批门：把**被批准的门节点 id 集合**（= 本检查点的 `activeNodes`，即正在等待的
 * 那道门）写入检查点 state 并持久化，返回更新后的检查点。调用方用返回值 resume——
 * 审批门节点重放时经 `isGateApproved(state, nodeName)` 判定自己已获批，把放行标记注入
 * handler **执行态**并放行（不再中断），后续节点继续执行。
 * 幂等：重复批准同一检查点无副作用。检查点不存在时返回 undefined。
 *
 * ⚠️ 放行是**门粒度**的：只放行该检查点正在等待的门。批准一个非门检查点
 * （`activeNodes` 里没有审批门）不会放行任何门——resume 后仍会在门处暂停
 * （fail-closed，绝不静默放行）。历史形态是往 state 写全局布尔
 * `APPROVAL_GRANTED_KEY=true`，那会让一次批准放行同 run 内**后续所有**门
 * （详见 `atoms/handlers/builtin/gate.ts` 的 `APPROVAL_GRANTED_NODES_KEY` 说明）。
 * @param store - 检查点存储。
 * @param checkpointId - 要批准的检查点 id。
 * @returns 更新后的检查点；检查点不存在时返回 undefined。
 */
export async function grantApproval(
  store: CheckpointStore,
  checkpointId: string,
): Promise<GraphCheckpoint | undefined> {
  const cp = await store.load(checkpointId)
  if (cp === undefined) return undefined
  cp.state[APPROVAL_GRANTED_NODES_KEY] = [...cp.activeNodes]
  await store.save(cp)
  return cp
}

/**
 * 带检查点的图运行：每超步开始前保存 checkpoint。
 * resumeFrom 提供时从该检查点继续（等价"断点续跑"）。
 * 返回最后一个 checkpoint id 供中断后 resume。
 * @param graph - 支持 run/resume 的图。
 * @param initial - 初始图状态。
 * @param opts - 带检查点的运行选项。
 * @returns 图运行结果与最后一个检查点 id。
 */
export async function runGraphWithCheckpoints(
  graph: {
    run(initial: GraphState, opts?: RunOptions): Promise<GraphRunResult>
    resume(checkpoint: GraphCheckpoint, opts?: RunOptions): Promise<GraphRunResult>
  },
  initial: GraphState,
  opts: CheckpointedRunOptions,
): Promise<CheckpointedRunResult> {
  let lastCheckpointId: string | undefined
  // 检查点 id 以「图-步」命名，同一案卷的第二次运行会覆盖第一次。首次保存发现 id
  // 已存在时切换到本次运行专属前缀；旧记录保持可寻址，旧 id 恢复不会读到本次状态。
  let idPrefix = opts.graphId
  const runTag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
  const runInstanceId = opts.resumeFrom?.runInstanceId
    ?? (opts.resumeFrom === undefined ? `run-${randomUUID()}` : `legacy-${opts.resumeFrom.id}`)
  const runCreatedAt = opts.resumeFrom?.runCreatedAt
    ?? (opts.resumeFrom === undefined ? nextRunCreatedAt() : opts.resumeFrom.createdAt)

  const checkpointingOpts: RunOptions = {
    ...(opts.provider !== undefined ? { provider: opts.provider } : {}),
    ...(opts.failFast !== undefined ? { failFast: opts.failFast } : {}),
    ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
    onSuperStepStart: async (step, activeNodes, state) => {
      await opts.onSuperStepStart?.(step, activeNodes, state)
      let id = `${idPrefix}-${step}`
      if (idPrefix === opts.graphId && await opts.store.load(id) !== undefined) {
        idPrefix = `${opts.graphId}-r${runTag}`
        id = `${idPrefix}-${step}`
      }
      const checkpoint: GraphCheckpoint = {
        schemaVersion: GRAPH_CHECKPOINT_SCHEMA_VERSION,
        id,
        graphId: opts.graphId,
        stepIndex: step,
        state: cloneState(state),
        activeNodes: [...activeNodes],
        createdAt: Date.now(),
        runInstanceId,
        runCreatedAt,
      }
      await opts.store.save(checkpoint)
      lastCheckpointId = checkpoint.id
    },
  }

  if (opts.resumeFrom !== undefined && opts.resumeFrom.graphId !== opts.graphId) {
    throw new GraphEngineError(
      `检查点 ${opts.resumeFrom.id} 属于图 ${opts.resumeFrom.graphId}，不能用于恢复图 ${opts.graphId}`,
    )
  }

  const result = opts.resumeFrom
    ? await graph.resume(opts.resumeFrom, checkpointingOpts)
    : await graph.run(initial, checkpointingOpts)

  return { result, ...(lastCheckpointId !== undefined ? { checkpointId: lastCheckpointId } : {}) }
}
