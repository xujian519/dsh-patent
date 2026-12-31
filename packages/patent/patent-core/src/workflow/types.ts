/**
 * src/patent/workflow — 声明式工作流类型契约。
 *
 * 从 workflow.ts 拆出（轮次 1 纯搬移）：类型/接口 + WorkflowError，供执行器
 * 与消费方（workflow-store / workflow-dag / graph/adapter / flexible-plan /
 * 工具层）共享，解除对执行器文件的类型级耦合。
 */

import type { AtomRegistry, PipelineState, StageHandlerRegistry } from '../atoms/index.ts'
import type { WorkflowEvidenceLedger } from '../evidence/index.ts'
import type { StageProvider } from '../types.ts'
import type { PatentPlanId, PlanSelection } from './plan-types.ts'

/** 工作流声明允许的最大重试预算，供 manifest 与执行器共用。 */
export const MAX_WORKFLOW_RETRIES = 100

/** 阶段执行策略：chain / react / sub_agent。 */
export type WorkflowStrategy = 'chain' | 'react' | 'sub_agent'

/**
 * 计划编译标注。缺省视为 mandatory：任何未被显式标注的阶段都不会被计划删除。
 * `analysis` 阶段按主张的法定理由选择；`dependent` 阶段在列出的任一阶段被执行时执行。
 */
export type StageSelection =
  | { kind: 'mandatory' }
  | { kind: 'analysis'; requiresGrounds: readonly string[] }
  | { kind: 'dependent'; requiresStages: readonly string[] }

/**
 * 阶段执行策略全集。表驱动判定与联合类型保持同步：新增策略却漏写此表会编译失败。
 */
export const WORKFLOW_STRATEGIES = {
  chain: true,
  react: true,
  sub_agent: true,
} as const satisfies Record<WorkflowStrategy, true>

/**
 * 判断值是否为已声明的阶段执行策略。
 * @param value - 待判定的值。
 * @returns 值是否为 WorkflowStrategy。
 */
export function isWorkflowStrategy(value: unknown): value is WorkflowStrategy {
  return typeof value === 'string' && Object.hasOwn(WORKFLOW_STRATEGIES, value)
}

/** 单个工作流阶段：id、策略、描述与可选原子/参数/重试配置。 */
export type WorkflowStage = {
  id: string
  strategy: WorkflowStrategy
  description: string
  /**
   * 可选：Pipeline 原子操作名（如 "extract"/"search"/"compare"/"reasoning"/"approval-gate"）。
   * 声明后 runWorkflow 按 atom 分发到 StageHandler；缺省回退 executor。
   */
  atom?: string
  /**
   * 可选：传递给 StageHandler 的静态参数（执行前合并进 PipelineState，handler 经 state 读取）。
   * 用于同一原子在不同阶段的差异化配置（如 extract 三路的 output_key / extraction_type）。
   */
  params?: Record<string, unknown>
  /**
   * 可选：阶段法律指引（收口阶段由通用执行器拼入系统提示词；原子阶段由 handler 决定是否消费）。
   * 承载该阶段的法条操作框架与输出要求（如三步法边界条件、驳回类型解析表），是纯数据、非运行时路由。
   */
  guidance?: string
  /**
   * 可选：本阶段依赖的上游阶段 id，只能引用其之前出现的阶段。
   *
   * 声明的是**数据依赖**：执行器按此把上游阶段输出（`state[上游阶段 id]`）拼入提示词。
   * 阶段描述与 guidance 都不携带上游产出，未声明即读不到——三步法第二步看不到第一步选定的
   * 最接近现有技术，逐特征新颖性看不到检索证据，都属这一类。原子阶段的 handler 直接读共享
   * state（其中已有全部阶段输出），无需声明。
   *
   * 条目可带一个 `#` 投影键（`'claim-chart#rows'`）：只把该阶段产出的命名投影交给提示词，
   * 而不是全文。投影用于结构化产出（对照表 JSON、解析结果 JSON）——它们的全文既占篇幅，
   * 又带着下游不用的字段。投影键必须在执行器注册过的投影表里，否则 `validateWorkflowManifest`
   * （提供 `projections` 时）与运行时渲染两处都 fail-loud。不带 `#` 即取全文。
   */
  consumes?: readonly string[]
  /**
   * 可选：计划编译标注。缺省视为 mandatory；只有显式标注为 `analysis` 的阶段
   * 才参与按案由裁剪，`dependent` 阶段在列出的任一阶段被执行时执行。
   */
  selection?: StageSelection
  /**
   * 可选：一致性重试循环（对齐 Mady disclosure 管线的 check_consistency 条件回退边）。
   * 本阶段输出匹配 whenOutputMatches（信号：需要重做）或返回结构化 RetrySignal
   * （whenRevisionRequested）时，回退到 rewindTo 阶段重新执行（含中间阶段），
   * 最多 maxRetries 次。
   */
  retry?: {
    /** 触发回退的输出信号（正则源文本；如 "不一致|矛盾|缺少"）。 */
    whenOutputMatches?: string
    /**
     * 启用结构化触发：阶段返回 `_revision_signals`（RetrySignal[]）时回退。
     * 与 whenOutputMatches 至少给出一个。
     */
    whenRevisionRequested?: boolean
    /** 回退目标阶段 id；缺省重试当前阶段。结构化信号未命中 `routes` 时用它。 */
    rewindTo?: string
    /**
     * 结构化信号的分缺口路由：`RetrySignal.gapId` → 回退目标阶段 id。
     * 只对 `whenRevisionRequested` 生效；未命中的信号使用 `rewindTo`。
     * 一次回退重做所有请求目标中最早的一个，较晚目标随下游阶段一并重跑。
     */
    routes?: Readonly<Record<string, string>>
    /** 最大回退次数（缺省 1）。 */
    maxRetries?: number
  }
}

/**
 * 结构化回退请求：阶段用自己的产出声明「这处缺口需要上游重做」。
 *
 * 与正则信号的区别是触发源由确定性检查给出，而不是模型自述。类型保持通用：
 * 不引用 claim-chart 的 GapKind，任何阶段都可以返回自己的缺口编号。
 */
export type RetrySignal = {
  /** 稳定缺口编号（如 `claim-1-unevaluated` / `evidence-deadline`）。 */
  gapId: string
  /** 为什么需要重做；进入 RevisionRecord，供人工复核。 */
  rationale: string
  /** 可选证据引用（状态键、条文号或原文 span 标识）。 */
  evidence?: string | undefined
}

/**
 * 一次回退的留痕记录：哪个缺口触发了回退、重做了哪个阶段、前后产出摘要。
 *
 * `before` / `after` 是产出文本的短摘要（sha256 前 16 位），不保存全文，避免把
 * 每次重做都复制进会话日志。`after` 在回退目标重新产出后补齐；运行中断或耗尽时
 * 可以缺席。
 */
export type RevisionRecord = {
  /** 触发回退的缺口编号；正则信号取阶段 id。 */
  gapId: string
  /** 被重做的阶段 id。 */
  rewindTo: string
  /** 发出信号的阶段 id。 */
  requestedBy: string
  /** 该阶段第几次回退（1 基）。 */
  round: number
  /** 触发回退时被替换产出的摘要。 */
  before: string
  /** 回退目标重新产出后的摘要；耗尽或中断时缺席。 */
  after?: string
  /** 回退原因（结构化信号原文；正则信号为匹配到的模式）。 */
  rationale: string
  /** 可选证据引用。 */
  evidence?: string
  /** 回退是否实际执行；耗尽表示达到上限后保留了原产出。 */
  outcome: 'applied' | 'exhausted'
  /**
   * 记录时间（ISO 8601）；仅在调用方注入时钟时写入。缺省不写，使持久化结果与
   * 录制会话保持确定性（审计轮次与阶段顺序由 `round` / `rewindTo` 给出）。
   */
  at?: string
}

/** 声明式工作流 manifest：id、名称、案例类型、阶段列表与可选校验配置。 */
export type WorkflowManifest = {
  id: string
  name: string
  caseType: string
  /**
   * Revision of 《专利审查指南》 the manifest's law references target, e.g.
   * `2023 年修订版（2024-01-20 施行）`. When a run supplies an expected
   * revision, a different declaration fails before any stage executes.
   */
  guidelineRevision?: string
  stages: WorkflowStage[]
  validation?: {
    /** 是否要求所有步骤都产生输出（缺省 true） */
    requireAllSteps?: boolean
    maxRetries?: number
  }
}

/** 工作流运行上下文：案例 id、输入与可扩展的附加键值。 */
export type WorkflowContext = {
  /** 案例目录或案例 ID，用于输入输出路径（可含 {caseId} 占位） */
  caseId?: string
  /** 用户输入/初始事实 */
  input?: string
  /** 计划选择记录；未启用计划编译时缺席。 */
  plan_selection?: PlanSelection
  [key: string]: unknown
}

/**
 * 阶段执行器：消费阶段、运行上下文、已累积的执行态与调用方取消信号，产出阶段输出。
 *
 * `state` 是共享执行态：每个已执行阶段都以自身 id 为键存放其输出（`state[stageId]`，
 * 与图适配器同一约定），故执行器可按 `stage.consumes` 取用上游产出。
 *
 * `signal` 是本次运行的调用方取消信号：执行器收到已中止的信号后应尽快返回，并抛出
 * 原始错误或 `StageCancelledError`；执行器不传播信号时，取消仍在阶段边界生效。
 */
export type StageExecutor = (
  stage: WorkflowStage,
  ctx: WorkflowContext,
  state: PipelineState,
  signal?: AbortSignal,
  operation?: {
    /** Identity of this concrete attempt for receipts and diagnostics. */
    readonly operationId: string
    /** Identity shared by all attempts of this stage invocation. */
    readonly baseOperationId: string
    /** Stable key that an idempotent external adapter can pass to its downstream system. */
    readonly idempotencyKey: string
  },
) => Promise<string>

/** Durable state changes produced by one recorded workflow operation. */
export type WorkflowOperationStateChanges = {
  /** Top-level state keys written or replaced by the completed operation. */
  set: Record<string, unknown>
  /** Top-level state keys removed by the completed operation. */
  delete: string[]
}

/** Durable record of one potentially external workflow-stage operation. */
export type WorkflowOperationRecord = {
  /** Stable identity for this concrete attempt. */
  operationId: string
  /** Stable identity shared by retries/resumptions of this stage invocation. */
  baseOperationId: string
  runId: string
  manifestId: string
  stageId: string
  attempt: number
  /** Digest of the stage declaration and pre-operation state. */
  inputDigest: string
  /** Declared action category, such as `atom:draft-claims` or `executor`. */
  plannedAction: string
  status: 'started' | 'completed' | 'failed'
  /** Present on completed operations; enough to replay without calling the adapter again. */
  stateChanges?: WorkflowOperationStateChanges | undefined
  /** Completed stage output, when the operation completed. */
  output?: string | undefined
  /** Whether the completed output is a degraded result. */
  degraded?: boolean | undefined
  /** Structured rewind requests returned by the completed operation. */
  revisionSignals?: RetrySignal[] | undefined
  /** Internal retry count recorded with a completed or failed attempt. */
  retries?: number | undefined
  /** Digest of the failure, never the raw exception text. */
  errorDigest?: string | undefined
}

/** Persistence port consumed by the workflow executor around external actions. */
export interface WorkflowOperationJournal {
  /** Latest record for one base operation, or undefined before its first attempt. */
  lookup(baseOperationId: string): Promise<WorkflowOperationRecord | undefined>
  /** Durably record a started attempt before the external call. */
  begin(record: WorkflowOperationRecord): Promise<void>
  /** Durably record the known result of an attempt. */
  complete(record: WorkflowOperationRecord): Promise<void>
}

/** 工作流运行选项：处理器/原子注册表、提供方、审批授权、持久化与运行 id。 */
export type WorkflowRunOptions = {
  /** 阶段处理器注册表（缺省全局注册表）。传空注册表可禁用原子执行（收口语义）。 */
  handlers?: StageHandlerRegistry
  /** Atom 声明注册表（缺省全局注册表），用于解析 atom.outputSchema[0] 主输出键。 */
  atoms?: AtomRegistry
  /** 原子执行所需的外部能力（LLM/检索器），由宿主注入。 */
  provider?: StageProvider
  /**
   * 已人工批准的审批门阶段 id 列表：命中时把放行标记注入该门的执行态，由审批门
   * handler 放行并写出 "APPROVED" 占位；未命中的审批门照常中断。人工批准后重跑时
   * 传入；同时给出 {@link WorkflowRunOptions.resumeFrom} 时从恢复点继续，否则整次
   * 重跑（从第一个阶段开始）。名单里出现非审批门阶段时，运行在开始前抛
   * WorkflowError。
   */
  approvalGrants?: string[]
  /**
   * 上一次中断的运行结果（含 {@link WorkflowRunResult.recovery}）：给出时从
   * `recovery.nextStageIndex` 继续执行，复用其阶段结果前缀、执行态、回退计数与
   * 留痕，门前阶段不重复执行。缺 `recovery`、manifest/caseType 不符、下标或阶段
   * 前缀对不上时，在任何阶段执行前抛 WorkflowError——不静默回退成整次重跑。
   */
  resumeFrom?: WorkflowRunResult
  /**
   * 结果持久化存储：执行结束时调用 saveRun（可选）。
   * 实现见 `@deepseek-ai/dsh-patent-workflow` 的 workflow-store.ts
   * （InMemoryWorkflowRunStore / JsonFileWorkflowRunStore）。
   */
  persist?: WorkflowRunStore
  /** 持久化键（runId），用于区分同一 manifest 的多次执行；缺省 manifestId。 */
  runId?: string
  /** 本次运行使用的计划标识；计划编译启用时由调用方传入并写入运行结果。 */
  planId?: PatentPlanId
  /** Durable journal used to make external stage actions recoverable. */
  operationJournal?: WorkflowOperationJournal | undefined
  /** Base operation ids the caller explicitly allows to retry after verifying an unknown outcome. */
  retryUnknownOperations?: readonly string[] | undefined
  /** 并行窗口上限（连续、同 atom、无 retry 的阶段并行数）；缺省 4。 */
  maxParallelStages?: number
  /**
   * 每个阶段开始前通知一次：阶段 id、序号（0 基）与阶段总数（顺序执行与并行窗口内
   * 的阶段都是同一时机）。调用方用它把长运行的进展报给等待方——工作流本身不消费返回值，
   * 也不捕获异常，回调抛错即中止运行。
   */
  onStage?: (stageId: string, index: number, total: number) => void
  /**
   * 每阶段主输出合并进共享 state 后的只读回调：阶段 id 与当前执行态。
   * 用于把具名状态键导出为案件制品。回调抛出的错误被捕获并写入
   * {@link WorkflowRunResult.warnings}，不改变阶段成败或运行结果。
   */
  onStageOutput?: (stageId: string, state: Readonly<PipelineState>) => void
  /**
   * 运行结束时通知一次：最终结果与执行态。调用方用它读取结构化产出
   * （例如构建提交前审核 receipt），不修改结果；回调抛出的错误被捕获并写入
   * {@link WorkflowRunResult.warnings}，不改变阶段成败。
   */
  onComplete?: (context: { result: WorkflowRunResult; state: Readonly<PipelineState> }) => void
  /** 调用方取消信号：阶段边界检查；阶段内取消以 StageCancelledError 拒绝整次运行。 */
  signal?: AbortSignal
  /**
   * 可注入时钟：给出时，每条 RevisionRecord 写入 `at`（ISO 8601）。缺省不写时间，
   * 让同一输入在重放/录制会话中产生逐字相同的持久化结果。
   */
  now?: () => string
  /**
   * 本次部署预期使用的《专利审查指南》版本。给出时，manifest 必须声明同一
   * `guidelineRevision`，否则校验失败；用于在加载/运行前拦截按旧版条文编写的清单。
   */
  guidelineRevision?: string
  /**
   * 测试与低层重放专用：允许审批门阶段在没有 handler 时退回 executor 填充。
   * 缺省 false——门必须由 handler 询问，否则调用方给的一段文本就能顶替
   * 「门已问过」，而结果仍报 completed。内置工具不传此开关。
   */
  atomStagesMayUseExecutor?: boolean
}

/** 单个阶段执行结果：阶段 id、策略、输出、降级标记、重试次数与原子名。 */
export type WorkflowStageResult = {
  stageId: string
  strategy: WorkflowStrategy
  output: string
  /** 该步骤是否降级（无输出时标记，不中断流程） */
  degraded: boolean
  /** 已重试次数：0 表示首次尝试即成功或未重试；耗尽时等于 `maxRetries`。 */
  retries: number
  /** 该阶段声明的原子名（如有） */
  atom?: string
  /**
   * 该阶段声明读取的状态键（原子的 `inputSchema`），仅当原子设置
   * `logInputScope` 时记录。用于让隔离型阶段的输入范围随运行结果进入会话日志。
   */
  inputScope?: string[]
}

/** 工作流中断信息（如审批门）：阶段 id、消息与附加数据。 */
export type WorkflowInterrupt = {
  stageId: string
  message: string
  data: Record<string, unknown>
}

/**
 * 首次运行收到的材料摘要。续跑时执行态里的材料键会被本次上下文覆盖，此处保留
 * 首次材料的指纹，使恢复态能区分本次材料与初始材料。
 *
 * 只存摘要（sha256 前 16 位），不复制材料全文；全文仍在首次运行的执行态与原
 * runId 记录里，读取方不应把摘要当作文本使用。
 */
export type WorkflowMaterialSummary = {
  /** `input`（初始材料）的摘要；首次运行未提供时缺席。 */
  input?: string
  /** `claims`（权利要求书）的摘要；首次运行未提供时缺席。 */
  claims?: string
}

/**
 * 中断时的恢复点：续跑所需的执行态快照。
 *
 * 阶段结果前缀、回退留痕与截断标记已在 {@link WorkflowRunResult} 上，这里只补
 * 主循环的游标与执行态。它随运行结果持久化，不属于模型可见输出。
 */
export type WorkflowRunRecovery = {
  /** 续跑起始阶段下标（0 基）；等于已记录的阶段结果前缀长度。 */
  nextStageIndex: number
  /** 中断时的完整执行态（含运行上下文与各阶段产出），按 JSON 值持久化。 */
  state: PipelineState
  /** 阶段 id → 已回退次数；续跑继续计入同一上限。 */
  rewindCounts: Record<string, number>
  /** 等待回退目标重新产出后补 `after` 的留痕记录。 */
  pendingRevisions: RevisionRecord[]
  /**
   * 首次运行收到的材料摘要；续跑沿用该记录而不是本次上下文。旧记录没有此字段，
   * 续跑时从恢复态的执行态回退提取。
   */
  materials?: WorkflowMaterialSummary
  /** Stable operation-journal identity inherited across resumptions with a new storage runId. */
  operationRunId?: string
}

/** 一次工作流运行结果：完成状态、各阶段结果、降级步骤、摘要与可选中断/告警。 */
export type WorkflowRunResult = {
  manifestId: string
  /** 本次运行使用的计划标识；未启用计划编译时缺席。 */
  planId?: PatentPlanId
  caseType: string
  completed: boolean
  stages: WorkflowStageResult[]
  /** 未产生输出的步骤 id */
  degradedSteps: string[]
  summary: string
  /** 审批门等中断信息：存在表示执行被人工介入暂停（暂停 ≠ 失败） */
  interrupted?: WorkflowInterrupt
  /** 可选：结果持久化失败时的告警（执行本身不受影响） */
  persistWarning?: string
  /**
   * 非致命告警：制品采集、回调或补采失败等。执行本身不受影响；无告警时缺席。
   * 与 `persistWarning` 分开：持久化告警只描述 run 记录写入，本字段描述阶段产出导出。
   */
  warnings?: string[]
  /**
   * Evidence sources the run consumed, one receipt per source with a stable
   * citation id. Lets a persisted run or session log rebuild the documents
   * behind a citation without replaying the stages.
   */
  evidenceLedger?: WorkflowEvidenceLedger
  /**
   * Rewinds the run performed, one record per triggered gap. Absent when no
   * retry signal fired. Digests keep the log bounded; the full stage outputs
   * stay in `stages`.
   */
  revisions?: RevisionRecord[]
  /** True when the revision log hit its record cap and later rewinds were not recorded. */
  revisionsTruncated?: boolean
  /**
   * 中断时的恢复点：仅当中断可续跑时写入，供 {@link WorkflowRunOptions.resumeFrom}
   * 从暂停阶段继续。持久化专用，渲染与模型可见输出不读它。
   */
  recovery?: WorkflowRunRecovery
  /** A started external operation whose outcome must be verified before advancing. */
  outcomeUnknown?: {
    stageId: string
    operationId: string
    message: string
  }
}

/**
 * WorkflowRun 持久化契约（save/load/list 三接口；此处持久化对象为
 * patent 域的 WorkflowRunResult）。实现见 `@deepseek-ai/dsh-patent-workflow`
 * 的 workflow-store.ts（InMemoryWorkflowRunStore / JsonFileWorkflowRunStore）。
 */
export interface WorkflowRunStore {
  saveRun(result: WorkflowRunResult, runId?: string): Promise<void>
  loadRun(runId: string): Promise<WorkflowRunResult | undefined>
  listRuns(): Promise<string[]>
}

/** 工作流错误：非法 manifest 或运行失败时抛出的领域错误。 */
export class WorkflowError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WorkflowError'
  }
}
