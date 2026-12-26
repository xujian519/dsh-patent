/**
 * Service Definition for the patent execution pipeline (ctx.patentWorkflow):
 * the workflow executor, the flexible-plan layer, and the plantask HITL state
 * machine. plantask awaiting_approval resolves through ctx.get('approval')
 * (optional composition); plan-compiled, workflow-run, and plantask state are
 * appended to the calling agent's session as patent/* events when a session is
 * available.
 * @module @deepseek-ai/dsh-patent-workflow
 */

import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { Context, Service } from '@deepseek-ai/cordis'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { SessionId, type Session } from '@deepseek-ai/dsh-session'
import { SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-session-store'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import z from '@deepseek-ai/schemastery'
import type {
  PlanSelection,
  StageExecutor,
  WorkflowContext,
  WorkflowManifest,
  WorkflowRunOptions,
  WorkflowRunResult,
} from '@deepseek-ai/dsh-patent-core'
import { registerBuiltinAtoms } from '@deepseek-ai/dsh-patent-core'
import { runWorkflow as runWorkflowPipeline } from './workflow.ts'
import { PlanTaskSemanticError, PlanTaskStateMachine, syncPlanToTasks, type PlanTask, type PlanTaskState } from './plantask.ts'
import {
  PLANTASK_RECOVERY_SCHEMA_VERSION,
  PlantaskRecoveryError,
  hasOutcomeUnknown,
  isPendingPlantask,
  latestPlantaskRecoveryRecord,
  parsePlantaskRecoveryRecord,
  plantaskCheckpointId,
  plantaskMatterKey,
  plantaskOperationDigest,
  plantaskOperationId,
  plantaskRecoveryDomainSpec,
  plantaskWorkspaceId,
  recoveryTasks,
  type PlantaskRecoveryRecord,
} from './plantask-recovery.ts'
import { roundCapReached } from './docket-issue.ts'
import { appendPlanCompiledEvent as appendPlanEvent } from './plan/event.ts'
import { DomainWorkflowOperationJournal } from './workflow-operation.ts'
import type {
  PatentAgent,
  PatentApprovalOutcome,
  PatentApprovalSeam,
  PatentWorkflowRunEvent,
  PlantaskApprovalDecision,
  PlantaskRejectionDecision,
  PlantaskRunOptions,
  PlantaskRunResult,
} from './types.ts'

// ---- pipeline API re-exports ----
export * from './workflow.ts'
export * from './plantask.ts'
export { PlantaskRecoveryError } from './plantask-recovery.ts'
export type { PlantaskRecoveryErrorCode, PlantaskRecoveryRecord } from './plantask-recovery.ts'
export * from './docket-issue.ts'
export * from './flexible-plan.ts'
export * from './flexible-plan-store.ts'
export * from './worker-contract.ts'
export * from './role-contracts.ts'
export * from './workflow-store.ts'
export * from './workflow-dag.ts'
export * from './model-call-log.ts'
export * from './flow-graph.ts'
export type * from './types.ts'

/** Plugin config. */
export interface Config {
  /**
   * 一个案卷允许的规划轮次上限。达到上限后反馈不再驱动重规划，计划只能收在
   * 终态（finished）。轮次按 caseId 累计，计划获批进入 executing 或收到终态时
   * 清零；0 表示一次重规划都不允许。
   */
  maxRounds?: number
  /**
   * 计划编译模式：off 关闭；shadow 只记录不改变执行；enforce 执行编译结果。
   * 缺省 off；部署可在预设里逐级开启。
   */
  planCompilation?: 'off' | 'shadow' | 'enforce'
  /**
   * Directory holding cross-process plantask locks. Omission uses the Harness home under `patent-workflow`.
   */
  recoveryDir?: string
}

/** 插件配置的解析结果：每个字段都已定值。 */
export type ResolvedConfig = {
  maxRounds: number
  planCompilation: 'off' | 'shadow' | 'enforce'
  recoveryDir: string
}

/** 校验插件配置：字段级类型与取值下界，缺省值不在这里落定。 */
export const Config: z<Config> = z.object({
  maxRounds: z.natural(),
  planCompilation: z.union(['off', 'shadow', 'enforce']),
  recoveryDir: z.string(),
})

/**
 * 解析插件配置：把缺省值落定一次，之后各处只读 {@link ResolvedConfig}。
 * @param config - 校验后的插件配置（可缺省）。
 * @returns 每个字段都已定值的配置。
 */
export function resolveWorkflowConfig(config: Config = {}): ResolvedConfig {
  return {
    maxRounds: config.maxRounds ?? 3,
    planCompilation: config.planCompilation ?? 'off',
    recoveryDir: config.recoveryDir ?? join(resolveDshHome(), 'patent-workflow'),
  }
}

/** Turn a closed approval outcome into the feedback that drives a replanning transition. */
function rejectionFeedback(outcome: PatentApprovalOutcome, feedback?: string): string {
  if (feedback !== undefined && feedback.trim() !== '') return feedback
  if (outcome === 'cancelled') return 'approval cancelled'
  if (outcome === 'unavailable') return 'no approval answerer available (fail closed)'
  return 'plan rejected by human approval'
}

/** Convert a workflow-run result into the durable patent/workflow-run event payload. */
function toWorkflowRunEvent(result: WorkflowRunResult, runId?: string): PatentWorkflowRunEvent {
  return { ...result, ...(runId !== undefined ? { runId } : {}) }
}

/**
 * Append one finished run's durable records to an agent session: the run
 * result, its evidence ledger, and its legal-gaps report. Service and tool
 * paths share this so the same manifest run yields the same event set.
 * @param agent - session-owning agent; when absent nothing is logged.
 * @param result - finished workflow run.
 * @param runId - caller-supplied run identity, when any.
 */
export function appendWorkflowRunEvents(
  agent: PatentAgent | undefined,
  result: WorkflowRunResult,
  runId?: string,
): void {
  if (agent === undefined) return
  agent.session.append('patent/workflow-run', toWorkflowRunEvent(result, runId))
  if (result.evidenceLedger !== undefined) {
    agent.session.append('patent/evidence-ledger', {
      manifestId: result.manifestId,
      ledger: result.evidenceLedger,
      ...(runId !== undefined ? { runId } : {}),
    })
  }
  const legalGaps = result.stages.find(stage => stage.atom === 'legal-gaps')
  if (legalGaps !== undefined) {
    agent.session.append('patent/legal-gaps', {
      manifestId: result.manifestId,
      report: legalGaps.output,
      ...(runId !== undefined ? { runId } : {}),
    })
  }
}

/**
 * PatentWorkflow service: the patent execution pipeline (ctx.patentWorkflow),
 * which runs workflow manifests, drives the plantask HITL state machine, and
 * holds the case-docket issue schema whose blocking and terminal grades the
 * state machine's transition guards enforce. `Config.maxRounds` bounds the
 * replanning rounds one case may spend. Approval is an optional seam read via
 * ctx.get('approval'); storage-backed file products are caller-provided stores
 * (see the package README). The constructor registers patent-core's built-in
 * atoms only: the eleven atoms that `@deepseek-ai/dsh-patent-tools` registers
 * (`admissibility`, `draft-specification`, `eligibility`, `figure-analysis`,
 * `figure-consistency`, `legal-gaps`, `response-check`, `response-ledger`,
 * `slop-gate`, `spec-check`, `tighten`) are absent unless that plugin is mounted or
 * the caller injects their contracts and handlers through the run options, and
 * a manifest declaring one of them fails the unknown-atom check before any
 * stage executes.
 *
 * The built-in `draft-quality-ledger` folds the five gate verdicts into a matrix
 * with a 0–100 scalar and a four-level readiness (`checks-clear`,
 * `revision-required`, `blocking-follow-up`, `undetermined`); with
 * `profile: filing` it folds the seven filing-review gates into the same
 * summary fields, including figure consistency and draft review. The readiness
 * line is the summary's second line and mirrors the `legal-gaps` block/warn
 * severities, not a legal filing conclusion. A revision-ledger entry clears only
 * when the model marks it resolved; dismissed and unclassified entries keep the
 * revision gate open for human review.
 */
export class PatentWorkflow extends Service {
  static Config: z<Config> = Config

  /** 已解析的插件配置。 */
  readonly config: ResolvedConfig

  /** Serialize one service instance's recovery-domain opens; cross-process writers use the matter lock. */
  private recoveryTail: Promise<void> = Promise.resolve()
  /** Discardable fold of the authoritative recovery events, invalidated whenever the Session grows elsewhere. */
  private readonly recoverySessionCache = new WeakMap<Session, {
    seq: number
    records: Map<string, PlantaskRecoveryRecord>
  }>()
  /** Shared operation domain for this service lifetime; injected only when storageDomain is composed. */
  private operationJournal: DomainWorkflowOperationJournal | undefined

  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'patentWorkflow')
    this.config = resolveWorkflowConfig(config)
    this.ctx.inject(['storageDomain'], (scope) => {
      const journal = new DomainWorkflowOperationJournal(scope.storageDomain)
      this.operationJournal = journal
      scope.effect(() => () => journal.close(), 'patentWorkflow.operationJournal')
    })
    // 内置原子注册进全局注册表（幂等）：服务路径的 runWorkflow 与工具路径共用，
    // 不注册则 atom-bearing manifest 在 fail-fast 处抛错。
    registerBuiltinAtoms()
  }

  /**
   * Run a workflow manifest via the ported executor. When an agent is given,
   * the run result is appended to its session as a patent/workflow-run event.
   * @param manifest - the workflow to run.
   * @param wctx - the workflow context (caseId/input + stage state).
   * @param executor - fallback stage executor for stages without an atom.
   * @param options - handlers/atoms/provider/persist/approvalGrants/runId.
   * @param agent - optional agent whose session records the run.
   * @returns the run result (also persisted via options.persist when given).
   */
  async runWorkflow(
    manifest: WorkflowManifest,
    wctx: WorkflowContext,
    executor?: StageExecutor,
    options?: WorkflowRunOptions,
    agent?: PatentAgent,
  ): Promise<WorkflowRunResult> {
    const operationJournal = options?.operationJournal ?? this.operationJournal
    const effectiveOptions = operationJournal === undefined
      ? options
      : { ...(options ?? {}), operationJournal }
    const result = await runWorkflowPipeline(manifest, wctx, executor, effectiveOptions)
    appendWorkflowRunEvents(agent, result, options?.runId)
    return result
  }

  /**
   * Append one compiled plan to the calling agent's session as an ignorable record.
   * @param agent - session-owning agent; when absent nothing is logged.
   * @param selection - the compiled plan selection.
   * @param runId - caller-supplied run identity, when any.
   */
  appendPlanCompiledEvent(
    agent: PatentAgent | undefined,
    selection: PlanSelection,
    runId?: string,
  ): void {
    appendPlanEvent(agent, selection, runId)
  }

  /**
   * Drive a plantask plan through planning → awaiting_approval → executing.
   * A versioned `patent/plantask-recovery` event is the authority; a storage
   * domain indexes the latest record by normalized workspace and matter.
   * The awaiting_approval gate resolves through ctx.get('approval'); without an
   * approval service the plan fails closed (replanning with a feedback) rather
   * than auto-approving. Set options.autoApprove to false to leave the plan
   * pending for an out-of-band approve/reject.
   * @param agent - the owner whose Session records the durable recovery event.
   * @param caseId - matter identity within the owner's workspace.
   * @param planSteps - the ordered plan steps to sync into tasks (non-empty).
   * @param options - autoApprove and approvalReason.
   * @returns the final plantask state plus tasks and the approval outcome.
   */
  async runPlantask(
    agent: PatentAgent,
    caseId: string,
    planSteps: string[],
    options?: PlantaskRunOptions,
  ): Promise<PlantaskRunResult> {
    const { tasks, toRun } = syncPlanToTasks(planSteps)
    if (tasks.length === 0) {
      throw new PlanTaskSemanticError('plantask 计划步骤不能为空：没有任务可取审批')
    }
    const workspaceId = (options?.workspaceId ?? plantaskWorkspaceId(agent.session)).trim()
    if (workspaceId.length === 0) {
      throw new PlantaskRecoveryError('PLANTASK_RECOVERY_INVALID', 'patentWorkflow: workspaceId must not be empty')
    }
    const matterKey = plantaskMatterKey(workspaceId, caseId)
    let reserved: { record: PlantaskRecoveryRecord; indexWarning?: string } | undefined
    await this.serializeRecovery(() => this.withMatterLock(matterKey, () => this.withRecoveryTable(async (table) => {
      const local = await this.readSessionRecord(agent.session, matterKey)
      const index = table.get(matterKey)
      const previous = await this.previousRecordForRun(agent, matterKey, local, index)
      const generation = (previous?.generation ?? 0) + 1
      const runId = `plantask-${matterKey}-g${String(generation)}`
      const checkpointId = plantaskCheckpointId(runId, generation)
      const autoApprove = options?.autoApprove !== false
      const operation = autoApprove
        ? {
          operationId: plantaskOperationId(runId, 'approval-request', generation),
          kind: 'approval-request' as const,
          inputDigest: plantaskOperationDigest({
            workspaceId,
            matterId: caseId,
            plantaskRunId: runId,
            generation,
            tasks,
            approvalReason: options?.approvalReason ?? null,
          }),
          status: 'started' as const,
        }
        : undefined
      const machine = new PlanTaskStateMachine()
      machine.transition('awaiting_approval')
      const record: PlantaskRecoveryRecord = {
        schemaVersion: PLANTASK_RECOVERY_SCHEMA_VERSION,
        matterKey,
        workspaceId,
        matterId: caseId,
        sessionId: SessionId(agent.session.id),
        plantaskRunId: runId,
        state: machine.state,
        tasks,
        toRun,
        rounds: previous?.rounds ?? 0,
        maxRounds: this.config.maxRounds,
        checkpointId,
        generation,
        ...(operation === undefined ? {} : { operation }),
      }
      this.appendRecovery(agent, record)
      await this.flushSession(agent.session)
      const indexWarning = await this.updateRecoveryIndex(table, matterKey, record)
      reserved = { record, ...(indexWarning === undefined ? {} : { indexWarning }) }
    })))
    if (reserved === undefined) {
      throw new PlantaskRecoveryError('PLANTASK_RECOVERY_CORRUPT', `plantask recovery for "${caseId}" was not recorded`)
    }
    const reservedRecord = reserved.record

    if (options?.autoApprove === false) {
      return this.plantaskResult(reservedRecord, undefined, undefined, undefined, reserved.indexWarning)
    }

    let outcome: PatentApprovalOutcome
    try {
      const approval = this.ctx.get('approval') as PatentApprovalSeam | undefined
      outcome = approval !== undefined
        ? await approval.request({ agent, toolName: 'patent_plantask', reason: options?.approvalReason })
        : 'unavailable'
    } catch (error) {
      try {
        await this.recordApprovalFailure(agent, matterKey, reservedRecord.generation)
      } catch (recoveryError) {
        this.ctx.logger.warn('patentWorkflow: failed to record failed approval request: %s', String(recoveryError))
      }
      throw error
    }
    return await this.serializeRecovery(() => this.withMatterLock(matterKey, () => this.withRecoveryTable(table =>
      this.decideUnderLock(agent, matterKey, caseId, outcome, undefined, reservedRecord.generation, false, table))))
  }

  /**
   * Decide a durable plantask owned by the supplied Session. Only the owner
   * Session that recorded the recovery event may approve it.
   * @param agent - the owner Session's agent.
   * @param caseId - matter identity recorded in the recovery event.
   * @param decision - expected generation and optional canonical workspace identity.
   * @returns the final plantask state, tasks, and approval outcome.
   */
  async approve(agent: PatentAgent, caseId: string, decision: PlantaskApprovalDecision): Promise<PlantaskRunResult> {
    return await this.decideFromOwner(agent, caseId, 'allowed-once', decision)
  }

  /**
   * Reject a durable plantask owned by the supplied Session and roll back to
   * replanning unless the recorded round cap is already exhausted.
   * @param agent - the owner Session's agent.
   * @param caseId - matter identity recorded in the recovery event.
   * @param decision - expected generation, optional workspace identity, and rejection feedback.
   * @returns the final plantask state, tasks, and approval outcome.
   */
  async reject(agent: PatentAgent, caseId: string, decision: PlantaskRejectionDecision): Promise<PlantaskRunResult> {
    return await this.decideFromOwner(agent, caseId, 'rejected', decision, decision.feedback)
  }

  private async decideFromOwner(
    agent: PatentAgent,
    caseId: string,
    outcome: PatentApprovalOutcome,
    decision: PlantaskApprovalDecision,
    feedback?: string,
  ): Promise<PlantaskRunResult> {
    if (!Number.isSafeInteger(decision.expectedGeneration) || decision.expectedGeneration < 1) {
      throw new PlantaskRecoveryError(
        'PLANTASK_RECOVERY_INVALID',
        'patentWorkflow: decision.expectedGeneration must be a positive safe integer',
      )
    }
    const workspaceId = decision.workspaceId?.trim()
    if (workspaceId !== undefined && workspaceId.length === 0) {
      throw new PlantaskRecoveryError('PLANTASK_RECOVERY_INVALID', 'patentWorkflow: decision.workspaceId must not be empty')
    }
    const matterKey = await this.matterKeyForDecision(agent, caseId, workspaceId)
    return await this.serializeRecovery(() => this.withMatterLock(matterKey, () => this.withRecoveryTable(table =>
      this.decideUnderLock(agent, matterKey, caseId, outcome, feedback, decision.expectedGeneration, true, table))))
  }

  private async decideUnderLock(
    agent: PatentAgent,
    matterKey: string,
    caseId: string,
    outcome: PatentApprovalOutcome,
    feedback: string | undefined,
    expectedGeneration: number | undefined,
    explicitOwnerDecision: boolean,
    table: KvTable<string, PlantaskRecoveryRecord>,
  ): Promise<PlantaskRunResult> {
    const local = await this.readSessionRecord(agent.session, matterKey)
    const index = table.get(matterKey)
    if (local === undefined) {
      if (index !== undefined && index.sessionId !== agent.session.id && isPendingPlantask(index)) {
        throw new PlantaskRecoveryError(
          'PLANTASK_RECOVERY_OWNER_MISMATCH',
          `patentWorkflow: caseId "${caseId}" 的挂起计划属于会话 ${index.sessionId}，当前会话 ${agent.session.id} 不能批准或拒绝`,
        )
      }
      throw new PlantaskRecoveryError('PLANTASK_RECOVERY_NOT_FOUND', `patentWorkflow: no pending plantask for caseId "${caseId}"`)
    }
    if (local.sessionId !== agent.session.id) {
      throw new PlantaskRecoveryError(
        'PLANTASK_RECOVERY_OWNER_MISMATCH',
        `patentWorkflow: caseId "${caseId}" 的记录属于会话 ${local.sessionId}，当前会话 ${agent.session.id} 不能批准或拒绝`,
      )
    }
    if (index !== undefined) {
      if (index.sessionId !== local.sessionId && isPendingPlantask(index)) {
        throw new PlantaskRecoveryError(
          'PLANTASK_RECOVERY_OWNER_MISMATCH',
          `patentWorkflow: caseId "${caseId}" 的索引指向另一会话 ${index.sessionId}，拒绝覆盖`,
        )
      }
      if (index.generation > local.generation) {
        throw new PlantaskRecoveryError(
          'PLANTASK_RECOVERY_CONFLICT',
          `patentWorkflow: caseId "${caseId}" 的恢复索引领先于当前会话日志，请重新加载会话后重试`,
        )
      }
    }
    if (expectedGeneration !== undefined && local.generation !== expectedGeneration) {
      throw new PlantaskRecoveryError(
        'PLANTASK_RECOVERY_CONFLICT',
        `patentWorkflow: caseId "${caseId}" 已被其他决策推进（期望 generation ${expectedGeneration}，当前 ${local.generation}）`,
      )
    }
    if (!isPendingPlantask(local)) {
      throw new PlantaskRecoveryError('PLANTASK_RECOVERY_NOT_FOUND', `patentWorkflow: no pending plantask for caseId "${caseId}"`)
    }
    const recoveredOutcomeUnknown = explicitOwnerDecision && hasOutcomeUnknown(local)
    const machine = new PlanTaskStateMachine(local.state)
    const tasks = recoveryTasks(local)
    const rounds = local.rounds
    let nextRounds = rounds
    let roundCapExhausted = false
    if (outcome === 'allowed-once') {
      machine.transition('executing', { tasks })
      nextRounds = 0
    } else if (roundCapReached(rounds, local.maxRounds)) {
      machine.transition('finished')
      roundCapExhausted = true
      nextRounds = 0
    } else {
      machine.transition('replanning', {
        feedback: rejectionFeedback(outcome, feedback),
        rounds,
        maxRounds: local.maxRounds,
      })
      nextRounds = rounds + 1
    }
    const generation = local.generation + 1
    const checkpointId = plantaskCheckpointId(local.plantaskRunId, generation)
    const operation = expectedGeneration !== undefined && local.operation?.kind === 'approval-request'
      ? { ...local.operation, status: 'completed' as const, outcome }
      : {
        operationId: plantaskOperationId(local.plantaskRunId, 'manual-decision', local.generation),
        kind: 'manual-decision' as const,
        inputDigest: plantaskOperationDigest({
          workspaceId: local.workspaceId,
          matterId: caseId,
          plantaskRunId: local.plantaskRunId,
          generation: local.generation,
          outcome,
          feedback: feedback ?? null,
        }),
        status: 'completed' as const,
        outcome,
      }
    const next: PlantaskRecoveryRecord = {
      ...local,
      state: machine.state,
      tasks,
      rounds: nextRounds,
      checkpointId,
      generation,
      operation,
      approvalOutcome: outcome,
      ...(feedback === undefined ? {} : { feedback }),
    }
    this.appendRecovery(agent, next)
    await this.flushSession(agent.session)
    const indexWarning = await this.updateRecoveryIndex(table, matterKey, next)
    return this.plantaskResult(next, outcome, feedback, roundCapExhausted, indexWarning, recoveredOutcomeUnknown)
  }

  private plantaskResult(
    record: PlantaskRecoveryRecord,
    outcome: PatentApprovalOutcome | undefined,
    feedback: string | undefined,
    roundCapExhausted: boolean | undefined,
    indexWarning: string | undefined,
    recoveredOutcomeUnknown = false,
  ): PlantaskRunResult {
    return {
      caseId: record.matterId,
      state: record.state,
      tasks: recoveryTasks(record),
      toRun: [...record.toRun],
      ...(outcome === undefined ? {} : { approvalOutcome: outcome }),
      ...(feedback === undefined ? {} : { feedback }),
      ...(roundCapExhausted === true ? { roundCapExhausted: true } : {}),
      recovery: {
        generation: record.generation,
        checkpointId: record.checkpointId,
        ...(recoveredOutcomeUnknown ? { recoveredOutcomeUnknown: true as const } : {}),
        ...(indexWarning === undefined ? {} : { indexWarning }),
      },
    }
  }

  private async previousRecordForRun(
    agent: PatentAgent,
    matterKey: string,
    local: PlantaskRecoveryRecord | undefined,
    index: PlantaskRecoveryRecord | undefined,
  ): Promise<PlantaskRecoveryRecord | undefined> {
    let previous = local
    if (local !== undefined && isPendingPlantask(local) && (index === undefined || index.sessionId !== local.sessionId)) {
      throw new PlantaskRecoveryError(
        'PLANTASK_RECOVERY_PENDING',
        `patentWorkflow: caseId "${local.matterId}" 已有挂起的 plantask，拒绝覆盖（先 approve/reject 或等待其完成）`,
      )
    }
    if (index !== undefined && local !== undefined && index.sessionId === local.sessionId) {
      if (index.generation > local.generation) {
        throw new PlantaskRecoveryError(
          'PLANTASK_RECOVERY_CONFLICT',
          `patentWorkflow: caseId "${local.matterId}" 的恢复索引领先于当前会话日志，请重新加载会话`,
        )
      }
      previous = local
      if (isPendingPlantask(local)) {
        throw new PlantaskRecoveryError(
          'PLANTASK_RECOVERY_PENDING',
          `patentWorkflow: caseId "${local.matterId}" 已有挂起的 plantask，拒绝覆盖（先 approve/reject 或等待其完成）`,
        )
      }
    } else if (index !== undefined) {
      if (isPendingPlantask(index)) {
        if (index.sessionId !== agent.session.id) {
          const owner = await this.readRecordForSession(index.sessionId, matterKey)
          if (owner === undefined) {
            throw new PlantaskRecoveryError(
              'PLANTASK_RECOVERY_PENDING',
              `patentWorkflow: caseId "${index.matterId}" 已有挂起的 plantask（所有者会话 ${index.sessionId} 当前不可读），拒绝覆盖`,
            )
          }
          if (isPendingPlantask(owner)) {
            throw new PlantaskRecoveryError(
              'PLANTASK_RECOVERY_PENDING',
              `patentWorkflow: caseId "${index.matterId}" 已有挂起的 plantask，拒绝覆盖（先 approve/reject 或等待其完成）`,
            )
          }
          if (owner.generation < index.generation) {
            throw new PlantaskRecoveryError(
              'PLANTASK_RECOVERY_CONFLICT',
              `patentWorkflow: caseId "${index.matterId}" 的所有者日志落后于恢复索引，拒绝覆盖`,
            )
          }
          previous = owner
        } else {
          throw new PlantaskRecoveryError(
            'PLANTASK_RECOVERY_PENDING',
            `patentWorkflow: caseId "${index.matterId}" 已有挂起的 plantask，拒绝覆盖（先 approve/reject 或等待其完成）`,
          )
        }
      } else if (previous === undefined || index.generation > previous.generation) {
        previous = index
      }
    }
    if (previous !== undefined && isPendingPlantask(previous)) {
      throw new PlantaskRecoveryError(
        'PLANTASK_RECOVERY_PENDING',
        `patentWorkflow: caseId "${previous.matterId}" 已有挂起的 plantask，拒绝覆盖（先 approve/reject 或等待其完成）`,
      )
    }
    return previous
  }

  private async recordApprovalFailure(agent: PatentAgent, matterKey: string, expectedGeneration: number): Promise<void> {
    await this.serializeRecovery(() => this.withMatterLock(matterKey, () => this.withRecoveryTable(async (table) => {
      const local = await this.readSessionRecord(agent.session, matterKey)
      if (local === undefined || local.generation !== expectedGeneration || !isPendingPlantask(local)) return
      const machine = new PlanTaskStateMachine(local.state)
      machine.transition('finished')
      const generation = local.generation + 1
      const next: PlantaskRecoveryRecord = {
        ...local,
        state: machine.state,
        rounds: 0,
        generation,
        checkpointId: plantaskCheckpointId(local.plantaskRunId, generation),
        ...(local.operation === undefined
          ? {}
          : { operation: { ...local.operation, status: 'failed' as const } }),
      }
      this.appendRecovery(agent, next)
      await this.flushSession(agent.session)
      await this.updateRecoveryIndex(table, matterKey, next)
    })))
  }

  private async serializeRecovery<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.recoveryTail.then(operation, operation)
    this.recoveryTail = run.then(() => undefined, () => undefined)
    return await run
  }

  private async withMatterLock<T>(matterKey: string, operation: () => Promise<T>): Promise<T> {
    const locks = join(this.config.recoveryDir, 'locks')
    await mkdir(locks, { recursive: true, mode: 0o700 })
    return await withFileLock(join(locks, matterKey), operation)
  }

  private async withRecoveryTable<T>(
    operation: (table: KvTable<string, PlantaskRecoveryRecord>) => Promise<T>,
  ): Promise<T> {
    const facility = this.ctx.get('storageDomain')
    if (facility === undefined) {
      throw new PlantaskRecoveryError(
        'PLANTASK_RECOVERY_UNAVAILABLE',
        'patentWorkflow: plantask recovery requires ctx.storageDomain with a durable KV backend',
      )
    }
    const domain = await facility.open(plantaskRecoveryDomainSpec)
    try {
      return await operation(domain.table('records'))
    } finally {
      await domain.close()
    }
  }

  private async readSessionRecord(session: Session, matterKey: string): Promise<PlantaskRecoveryRecord | undefined> {
    return (await this.recoveryRecordsForSession(session)).get(matterKey)
  }

  private async matterKeyForDecision(agent: PatentAgent, caseId: string, workspaceId?: string): Promise<string> {
    if (workspaceId !== undefined) return plantaskMatterKey(workspaceId, caseId)
    const ownerRecords: PlantaskRecoveryRecord[] = []
    for (const record of (await this.recoveryRecordsForSession(agent.session)).values()) {
      if (record.matterId !== caseId || record.sessionId !== agent.session.id) continue
      ownerRecords.push(record)
    }
    if (ownerRecords.length > 1) {
      throw new PlantaskRecoveryError(
        'PLANTASK_RECOVERY_CONFLICT',
        `patentWorkflow: caseId "${caseId}" exists in multiple workspaces (${ownerRecords.map(record => JSON.stringify(record.workspaceId)).join(', ')}); pass decision.workspaceId`,
      )
    }
    return ownerRecords[0]?.matterKey ?? plantaskMatterKey(plantaskWorkspaceId(agent.session), caseId)
  }

  private async recoveryRecordsForSession(session: Session): Promise<Map<string, PlantaskRecoveryRecord>> {
    const cached = this.recoverySessionCache.get(session)
    if (cached !== undefined && cached.seq === Number(session.seq)) return cached.records
    const events = await session.readEvents()
    const records = new Map<string, PlantaskRecoveryRecord>()
    for (const event of events) {
      if (event.type !== 'patent/plantask-recovery') continue
      const record = parsePlantaskRecoveryRecord(event.data)
      records.set(record.matterKey, record)
    }
    this.recoverySessionCache.set(session, { seq: Number(session.seq), records })
    return records
  }

  private async readRecordForSession(sessionId: SessionId, matterKey: string): Promise<PlantaskRecoveryRecord | undefined> {
    const live = this.ctx.get('sessions')?.get(sessionId)
    if (live !== undefined) return await this.readSessionRecord(live, matterKey)
    const persistence = this.ctx.get('sessionPersistence')
    if (persistence === undefined) return undefined
    try {
      const handle = await persistence.open(sessionId, 'read')
      try {
        const stored = await handle.read()
        return latestPlantaskRecoveryRecord(stored.events, matterKey)
      } finally {
        await handle.close()
      }
    } catch (error) {
      if (error instanceof SessionPersistenceNotFoundError) return undefined
      throw new PlantaskRecoveryError(
        'PLANTASK_RECOVERY_CONFLICT',
        `patentWorkflow: cannot reconcile recovery owner session "${sessionId}"`,
        { cause: error },
      )
    }
  }

  private async flushSession(session: Session): Promise<void> {
    const sessions = this.ctx.get('sessions')
    if (sessions?.get(session.id) !== session) return
    try {
      await sessions.flush(session)
    } catch (error) {
      throw new PlantaskRecoveryError(
        'PLANTASK_RECOVERY_UNAVAILABLE',
        'patentWorkflow: plantask recovery event was appended but Session durability failed',
        { cause: error },
      )
    }
  }

  private async updateRecoveryIndex(
    table: KvTable<string, PlantaskRecoveryRecord>,
    matterKey: string,
    record: PlantaskRecoveryRecord,
  ): Promise<string | undefined> {
    try {
      await table.put(matterKey, record)
      return undefined
    } catch (error) {
      const warning = `plantask recovery index write failed after durable Session append: ${error instanceof Error ? error.message : String(error)}`
      this.ctx.logger.warn('patentWorkflow: %s', warning)
      return warning
    }
  }

  private appendRecovery(agent: PatentAgent, record: PlantaskRecoveryRecord): void {
    agent.session.append('patent/plantask-recovery', record)
    this.appendPlantask(agent, record.matterId, record.state, recoveryTasks(record), record.feedback)
    const cached = this.recoverySessionCache.get(agent.session)
    if (cached !== undefined) {
      cached.records.set(record.matterKey, record)
      cached.seq = Number(agent.session.seq)
    }
  }

  private appendPlantask(
    agent: PatentAgent,
    caseId: string,
    state: PlanTaskState,
    tasks: PlanTask[],
    feedback?: string,
  ): void {
    agent.session.append('patent/plantask', {
      caseId,
      state,
      tasks,
      ...(feedback !== undefined ? { feedback } : {}),
    })
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    patentWorkflow: PatentWorkflow
  }
}

export default PatentWorkflow
