/**
 * src/patent/graph — 图引擎契约（移植自 Mady graph/pregel.go）。
 *
 * 核心语义（对齐 Mady Pregel）：
 * - 节点（GraphNode）：接收共享 state 的**深拷贝快照**，返回**增量片段**（只含自己
 *   产生的 key），引擎按 Reducer 确定性合并回共享 state —— 同超步并行无数据竞争。
 * - 边：静态边（from → to[]）+ 条件边（EdgeRouter 运行时返回目标节点列表），
 *   支持扇出（fan-out）与受控循环；GRAPH_END 哨兵表示终止。
 * - 无拓扑排序、无环检测：靠 maxSteps（默认 100）防死循环。
 */

import type { StageProvider } from '../types.ts'

/** 图共享状态（与原子层 PipelineState 同构：字符串键 → 任意值）。 */
export type GraphState = Record<string, unknown>

/** 节点返回值：只包含自己产生的 key 的增量片段（不得返回整个 state）。 */
export type StateDelta = Record<string, unknown>

/** 节点执行上下文：state 为本节点专属的深拷贝快照（同超步所有节点看到同一版本，互不污染）。 */
export type GraphNodeContext = {
  state: GraphState
  /**
   * 引擎注入的节点在图内的注册名：供节点判定**自身粒度**的事实，典型用途是审批门
   * 按门 id 放行（`isGateApproved`），避免一次放行泄漏到同 run 内的后续门。
   * 直接构造上下文调用节点时为 undefined——此时节点不得退化为"任意放行"。
   */
  nodeName?: string
  /** 复用原子层注入点（callLLM / search）。未注入时 LLM 节点应降级而非抛错。 */
  provider?: StageProvider
  /** 超时/取消信号（节点策略注入；节点可监听做提前退出）。 */
  signal?: AbortSignal
}

/** 图节点：接收快照，返回增量。 */
export type GraphNode = (ctx: GraphNodeContext) => Promise<StateDelta>

/** 条件边路由结果：目标节点与路由产生的状态写入。
 *
 * `apply` 由引擎在计算下一超步前调用；router 自身不得修改传入的 state，
 * 否则写入绕过 merge 阶段且没有对应的节点增量记录。
 */
export type EdgeRoute = {
  /** 下一超步目标节点；含 GRAPH_END 即终止。 */
  targets: string[]
  /** 路由附带的状态写入（重试计数、回退清理等）。 */
  apply?: (state: GraphState) => void
}

/** 条件边路由器：运行时决定下一超步目标节点列表；返回 GRAPH_END 即终止。
 *
 * 只读路由返回数组；需要写 state 时返回 {@link EdgeRoute}，由引擎调用 `apply`。
 */
export type EdgeRouter = (state: GraphState) => string[] | EdgeRoute | Promise<string[] | EdgeRoute>

/** 终止哨兵（保留字，不可注册为节点）。 */
export const GRAPH_END = '__end__'

/**
 * 节点策略（编译时快照，执行期不可变）：
 * - 重试：maxRetries 次，间隔 retryDelayMs * 2^(attempt-1)（指数退避）；
 * - 超时：timeoutMs 为**单次节点执行总时长（含全部重试）**，0 = 无；
 *   超时后中止重试（对齐 Mady 超时跨重试截断语义）；
 * - sideEffect：true 时返回的 delta 不合并（I/O 型节点，如通知/落盘）。
 */
export type NodePolicy = {
  maxRetries?: number
  retryDelayMs?: number
  timeoutMs?: number
  sideEffect?: boolean
}

/**
 * 同超步内并发节点写同一 key 的合并策略（Schema 注册；未注册 key 回落 LWW）：
 * - last_write_wins：节点名字典序后者覆盖（保证确定性）；
 * - append：追加到已有数组；
 * - union：数组合并去重（保持顺序）；
 * - merge_map：map 浅合并；
 * - fail_on_conflict：同 key 重复写入立即报错。
 */
export type Reducer = 'last_write_wins' | 'append' | 'union' | 'merge_map' | 'fail_on_conflict'

/** 单个节点执行结果（merge 阶段输入；记录节点名保证合并确定性）。 */
export type NodeResult = {
  node: string
  delta: StateDelta
}

/** 节点执行失败（ok=false 时由引擎按 policy 标记降级或终止）。 */
export type NodeOutcome = { ok: true; delta: StateDelta } | { ok: false; error: unknown }

/** 运行选项（run/resume 共用）。 */
export type RunOptions = {
  provider?: StageProvider
  /** 节点失败是否立即终止全图（默认 false：失败节点降级、其余继续）。 */
  failFast?: boolean
  /** 每超步开始前钩子（检查点/审计预留；可 async）。 */
  onSuperStepStart?: (step: number, activeNodes: string[], state: GraphState) => void | Promise<void>
  /** 调用方取消信号：超步边界与节点内取消都会中止执行；节点内取消以 StageCancelledError 拒绝。 */
  signal?: AbortSignal
}

/** 图运行结果。 */
export type GraphRunResult = {
  state: GraphState
  completed: boolean
  steps: number
  /** 全图数据降级标记汇总（含节点失败降级）。 */
  degraded: DegradationMark[]
  /** 中断（审批门等）：存在表示暂停待人工介入，completed=false。 */
  interrupted?: { node: string; message: string; data: Record<string, unknown> }
}

/** 数据级降级标记（见 degradation.ts）。 */
export type DegradationMark = {
  reason: DegradationReason
  message: string
  severity: 'warning' | 'critical'
}

/** 降级原因枚举。 */
export type DegradationReason =
  | 'llm_unavailable'
  | 'llm_invalid_output'
  | 'retriever_unavailable'
  | 'search_failed'
  | 'node_failed'
  | 'not_implemented'

/** 节点抛出的中断信号（审批门等需要人工介入的场景）；引擎捕获后暂停执行。 */
export class GraphInterruptError extends Error {
  override readonly message: string
  /** 中断附带的数据（审批门等场景携带给调用方）。 */
  readonly data: Record<string, unknown>

  constructor(message: string, data: Record<string, unknown> = {}) {
    super(message)
    this.name = 'GraphInterruptError'
    this.message = message
    this.data = data
  }
}

/** 判断错误是否为 GraphInterruptError（类型守卫）。
 * @param err - 待判断的错误。
 * @returns 为 true 表示 err 是 GraphInterruptError。
 */
export function isGraphInterruptError(err: unknown): err is GraphInterruptError {
  return err instanceof GraphInterruptError
}

/** 图引擎错误（构建/执行/合并层）。 */
export class GraphEngineError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GraphEngineError'
  }
}

/** Current persisted graph checkpoint schema version. */
export const GRAPH_CHECKPOINT_SCHEMA_VERSION = 2 as const

/** Versioned graph checkpoint saved before a superstep starts. */
export type GraphCheckpoint = {
  /** Persisted record version; readers accept unversioned legacy files only as read-only input. */
  schemaVersion: typeof GRAPH_CHECKPOINT_SCHEMA_VERSION
  id: string
  graphId: string
  /** 保存该检查点的超步序号（resume 时从该超步继续）。 */
  stepIndex: number
  state: GraphState
  /** 下一超步待执行节点。 */
  activeNodes: string[]
  createdAt: number
  /** 同一次运行的不可变标识；旧版记录缺省。 */
  runInstanceId?: string
  /** 运行创建时记录的单调时间，用于按创建顺序而非单检查点时间选择最新运行。 */
  runCreatedAt?: number
}

/** 检查点存储契约（对齐 Mady PregelCheckpointer.CheckpointStore）。 */
export type CheckpointStore = {
  save(checkpoint: GraphCheckpoint): Promise<void>
  load(id: string): Promise<GraphCheckpoint | undefined>
  loadLatest(graphId: string): Promise<GraphCheckpoint | undefined>
  list(graphId: string): Promise<string[]>
}
