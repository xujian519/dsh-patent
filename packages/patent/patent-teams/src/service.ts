/**
 * Service Definition for the patent-team capability (ctx.patentTeams): a
 * captain-led durable team of continuable subagents with dependency-aware
 * tasks, mailbox messaging, and an event-driven shared-task scheduler.
 *
 * The service owns team state transitions (create/read/update/archive), the
 * task status machine with attempt revocation, member lifecycle (spawn,
 * interrupt, retire), mailbox persistence, and the scheduler kicks. The
 * `patent_teams_*` tools in this package are its sole Consumer; the member
 * spawn/fork provider is a configurable internal backend.
 * @module @deepseek-ai/dsh-patent-teams
 */

import type { Context } from '@deepseek-ai/cordis'
import { Service } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { requireTeamApproval } from './approval.ts'
import { appendTeamEvent, captainSessionOf } from './events.ts'
import { PatentTeamsMessageId, PatentTeamsTeamId } from './ids.ts'
import {
  appendMailbox,
  createMessage,
  settleMailboxDelivery,
} from './mailbox.ts'
import {
  addMember as addMemberImpl,
  type AddMemberArgs,
  type AddMemberResult,
  type MemberOpsHost,
  removeMember as removeMemberImpl,
  type RemoveMemberResult,
} from './member-runtime.ts'
import { deliverToMember, interruptMember, waitForMemberIdle } from './members.ts'
import { reconcileOnMount, reconcileTeam, type ReconcileResult } from './reconcile.ts'
import { summarizeTeam, type TeamRunSummary } from './run-summary.ts'
import { installTeamScheduler, type TeamScheduler } from './scheduler.ts'
import { buildTeamStatus } from './status-view.ts'
import {
  archiveTeamDir,
  CAPTAIN_KEY,
  createTeamDir,
  findTeamByCaptain,
  listArchivedTeamIds,
  readArchivedTeam,
  readTeam,
  recordRetiredMemberIds,
  RESERVED_TEAM_IDS,
  revokeTaskAttempt,
  writeTeam,
} from './state.ts'
import {
  claimTask as claimTaskImpl,
  type ClaimTaskArgs,
  type ClaimTaskResult,
  createTask as createTaskImpl,
  type CreateTaskArgs,
  type CreateTaskResult,
  reassignTask as reassignTaskImpl,
  type ReassignTaskArgs,
  type ReassignTaskResult,
  type TaskOpsHost,
  updateTask as updateTaskImpl,
  type UpdateTaskArgs,
  type UpdateTaskResult,
} from './task-ops.ts'
import {
  captainTeam,
  freshCaptainTeam,
  participantTeam,
  requireMember,
  stateRootFor,
  withParticipant,
} from './team-access.ts'
import { TEAM_WAIT_MAX_MS, TEAM_WAIT_MIN_MS, TeamActivity } from './team-activity.ts'
import { taskBase } from './task-view.ts'
import { sanitizeKey, teamLockKey, withTeamLock } from './team-lock.ts'
import { PatentTeamsError, type TeamMessage, type TeamState } from './types.ts'

/** Resolved plugin config consumed by the service. */
export interface PatentTeamsConfig {
  /** State directory name under the captain's workspace. */
  stateDir: string
  /** Member subagent provider name. */
  memberProvider: string
  /** Optional member model override. */
  memberModel?: string
  /** Member delegation depth cap. */
  memberMaxDepth?: number
  /** Team size cap (members). */
  maxMembers: number
  /** Run the composite quality gate on contract-backed task completion. */
  qualityGate: boolean
  /** Comprehensive-eval pass score threshold (0..1). */
  passThreshold: number
  /** Live-delivery lease before a claimed mailbox message is retried (ms). */
  mailboxDeliveryLeaseMs: number
  /** Maximum accepted task output length in characters. */
  maxTaskOutputChars?: number
  /** Ask the approval answerers before creating a team. */
  approveCreation?: boolean
  /** Ask the approval answerers before archiving a team. */
  approveClosure?: boolean
  /** Age after which a claimed/in-progress task whose member is not running is reported stale (ms). */
  staleTaskWarningMs: number
  /** Rejected quality-gate completions after which an unfinished task is reported. */
  gateRejectionWarningThreshold: number
  /** Sweep and clean persisted teams once at plugin mount (absolute state roots only). */
  autoReconcileOnMount: boolean
  /** Start a registered member only when the scheduler first has work for it. */
  lazyMemberStart: boolean
  /** Per-role default LLM routes applied when the member call does not name its own route. */
  roleModelRoutes: Record<string, RoleModelRoute>
}

/** One role's default member route; `model` may stand alone (the captain's provider is kept), `provider` may not. */
export interface RoleModelRoute {
  /** Provider override for this role's members; requires a matching `model`, so a bare provider swap is rejected. */
  readonly provider?: string
  /** Model override for this role's members; may stand alone and keeps the resolved provider. */
  readonly model?: string
  /** Reasoning effort override for this role's members, persisted at registration and replayed on the lazy first spawn. */
  readonly reasoningEffort?: string
}

/** The caller agent, or a loud failure for non-agent callers. */
function requireAgent(exec: ToolRunContext): Agent {
  if (!exec.agent) {
    throw new Error('patent_teams tools require a calling agent (exec.agent was undefined)')
  }
  return exec.agent
}

/**
 * Deliver a durable member report at the captain's nearest model boundary.
 *
 * `Agent.steer()` targets the next step while the captain is running, wakes a
 * new turn when it is idle, and lets the Agent runtime reclassify an aborted
 * activity to `next-turn`. This prevents reports from waiting behind the
 * captain's entire orchestration turn.
 */
function steerCaptainReport(
  captain: Pick<Agent, 'steer'>,
  from: string,
  senderSessionId: string,
  content: string,
): boolean {
  try {
    captain.steer(createUserMessage({
      content: [{ type: 'text', text: `PatentTeams message from member ${from}:\n\n${content}` }],
      source: { kind: 'patent-teams-report', form: 'relay', from, senderSessionId },
    }))
    return true
  } catch {
    // The plugin mailbox was persisted before this best-effort live delivery.
    return false
  }
}

/**
 * The durable team capability service.
 *
 * One captain leads one active team at a time; every mutation runs inside the
 * per-team in-process lock and is persisted atomically before any notification
 * fires. Members are continuable subagents whose durable session ids are
 * recorded in the team file, so a team survives harness restarts.
 */
export class PatentTeamsService extends Service {
  private readonly config: PatentTeamsConfig
  private readonly scheduler: TeamScheduler
  private readonly activity = new TeamActivity()
  private readonly tasks: TaskOpsHost
  private readonly members: MemberOpsHost

  /**
   * @param ctx - the plugin context the service registers on.
   * @param config - the resolved plugin configuration.
   */
  constructor(ctx: Context, config: PatentTeamsConfig) {
    super(ctx, 'patentTeams')
    this.config = config
    this.scheduler = installTeamScheduler(ctx, {
      stateDir: config.stateDir,
      activity: this.activity,
      deliveryLeaseMs: config.mailboxDeliveryLeaseMs,
      memberRuntime: {
        provider: config.memberProvider,
        ...config.memberMaxDepth === undefined ? {} : { maxDepth: config.memberMaxDepth },
      },
      lazyMemberStart: config.lazyMemberStart,
    })
    this.tasks = {
      ctx,
      stateDir: config.stateDir,
      scheduler: this.scheduler,
      activity: this.activity,
      qualityGate: config.qualityGate,
      passThreshold: config.passThreshold,
      maxTaskOutputChars: config.maxTaskOutputChars ?? 100_000,
    }
    this.members = {
      ctx,
      stateDir: config.stateDir,
      ...config.memberModel === undefined ? {} : { memberModel: config.memberModel },
      roleModelRoutes: config.roleModelRoutes,
      maxMembers: config.maxMembers,
      scheduler: this.scheduler,
      activity: this.activity,
    }
    ctx.effect(() => () => { this.activity.close() })
  }

  /**
   * Create a team: the calling agent becomes its captain. A captain leads one
   * team at a time.
   * @param agent - the calling agent (the new captain).
   * @param name - team name, sanitized into the stable team id.
   * @param description - team purpose / goal.
   * @param approval - tool call identity and cancellation for the approval gate.
   * @returns the created team's id, name, and state directory.
   */
  async create(
    agent: Agent,
    name: string,
    description?: string,
    approval?: { callId?: ToolCallId; signal?: AbortSignal },
  ): Promise<{
    team_id: string
    team_name: string
    state_dir: string
  }> {
    if (this.config.approveCreation === true) {
      await requireTeamApproval(this.ctx, {
        agent,
        toolName: 'patent_teams_create',
        callId: approval?.callId ?? ToolCallId('patent-teams-create-service'),
        reason: `创建专利团队「${name}」${description === undefined ? '' : `（目标：${description}）`}：团队方案（成员与任务分工）需用户确认后建队`,
        signal: approval?.signal ?? new AbortController().signal,
      })
    }
    const stateRoot = stateRootFor(agent, this.config.stateDir)
    const teamName = name.trim()
    if (teamName === '') throw new Error('team name must not be empty')
    const teamId = sanitizeKey(teamName)
    if (RESERVED_TEAM_IDS.has(teamId)) {
      throw new PatentTeamsError('TEAM_RESERVED_ID', `team id "${teamId}" is reserved for the archive directory — pick a different team name`)
    }
    const captainLockKey = `captain:${stateRoot}:${agent.id}`
    return withTeamLock(captainLockKey, async () => {
      const current = await findTeamByCaptain(stateRoot, agent.id)
      if (current !== undefined) {
        // v8 ignore next -- findTeamByCaptain matches the caller's own id, so the team is always its own
        const relationship = current.captainSessionId === agent.id ? 'lead' : 'belong to'
        throw new Error(`you already ${relationship} team "${current.name}" — end or leave it before creating another`)
      }
      return withTeamLock(teamLockKey(stateRoot, teamId), async () => {
        const existing = await readTeam(stateRoot, teamId)
        if (existing !== undefined) {
          throw new Error(`team id "${teamId}" is taken by another captain — pick a different team name`)
        }
        // Archive directories are keyed by team id. Reusing a name would make
        // the next delete overwrite the previous generation, so a name stays
        // reserved once its team has been archived.
        if (await readArchivedTeam(stateRoot, teamId) !== undefined) {
          throw new PatentTeamsError(
            'TEAM_NAME_ARCHIVED',
            `team name "${teamName}" belongs to an archived team — pick a different team name; archived teams stay reviewable through patent_teams_archive`,
          )
        }
        const state: TeamState = {
          name: teamName,
          id: teamId,
          ...description === undefined ? {} : { description },
          captainSessionId: agent.id,
          createdAt: Date.now(),
          members: [],
          tasks: [],
          taskSeq: 0,
        }
        await createTeamDir(stateRoot, state)
        appendTeamEvent(this.ctx, agent.session, 'patent-teams/team-created', {
          teamId: PatentTeamsTeamId(state.id),
          captainSessionId: agent.id,
          name: state.name,
          ...state.description !== undefined ? { description: state.description } : {},
        })
        return { team_id: state.id, team_name: state.name, state_dir: join(stateRoot, state.id) }
      })
    })
  }

  /**
   * Add a durable continuable member. By default it snapshots the captain's
   * current LLM route and effort; supply provider/model only for an explicitly
   * requested role-specific route. The route resolution and the child spawn
   * run outside the team lock so one add never stalls the team's other tools;
   * admission and persistence revalidate inside the lock, and a spawn that
   * loses a concurrent race is retired before its failure surfaces.
   * @param agent - the calling captain.
   * @param args - member name, role, optional route/effort.
   * @param signal - caller cancellation, forwarded to the spawn.
   * @returns the created member's identity.
   */
  async addMember(
    agent: Agent,
    args: AddMemberArgs,
    signal: AbortSignal,
  ): Promise<AddMemberResult> {
    return addMemberImpl(this.members, agent, args, signal)
  }

  /**
   * Remove a member safely: revoke its current attempts, return all unfinished
   * owned tasks to the shared pending pool, interrupt its live turn, and mark
   * it removed.
   * @param agent - the calling captain.
   * @param name - member name to remove.
   * @param signal - caller cancellation, forwarded to quiescence waits.
   * @returns the removed member and requeued task ids.
   */
  async removeMember(agent: Agent, name: string, signal: AbortSignal): Promise<RemoveMemberResult> {
    return removeMemberImpl(this.members, agent, name, signal)
  }

  /**
   * Create a task in the team's task list. Tasks can depend on other tasks;
   * a task is only claimable once every dependency is completed.
   * @param agent - the calling captain.
   * @param args - subject, description, dependencies, optional assignee.
   * @param signal - caller cancellation, forwarded to scheduling.
   * @returns the created task's identity.
   */
  async createTask(
    agent: Agent,
    args: CreateTaskArgs,
    signal?: AbortSignal,
  ): Promise<CreateTaskResult> {
    return createTaskImpl(this.tasks, agent, args, signal)
  }

  /**
   * Atomically retry, reassign, or let the captain take over any unfinished or
   * failed task. The old attempt is revoked before its member is interrupted,
   * so late updates cannot overwrite the new owner.
   * @param agent - the calling captain.
   * @param args - task id, target assignee ("captain" for takeover), reason.
   * @param signal - caller cancellation, forwarded to quiescence waits.
   * @returns the task's post-handoff state.
   */
  async reassignTask(
    agent: Agent,
    args: ReassignTaskArgs,
    signal: AbortSignal,
  ): Promise<ReassignTaskResult> {
    return reassignTaskImpl(this.tasks, agent, args, signal)
  }

  /**
   * Claim one ready task for a member (or yourself). An unassigned task must
   * name a member; the captain takes one over by reassigning it to `captain`
   * first. A member cannot own a second unfinished task. The returned
   * attempt_id is required for that member's updates and becomes stale after
   * retry/reassignment.
   * @param agent - the calling captain or member.
   * @param args - task id, optional assignee (captain only).
   * @returns the claimed task's capability.
   */
  async claimTask(
    agent: Agent,
    args: ClaimTaskArgs,
  ): Promise<ClaimTaskResult> {
    return claimTaskImpl(this.tasks, agent, args)
  }

  /**
   * Update a task status/output. Members must supply the current attempt_id
   * returned by claim_task; stale attempts are rejected after takeover or
   * reassignment. Terminal results are immutable.
   * @param agent - the calling captain or member.
   * @param args - task id, status, output, attempt_id.
   * @param signal - caller cancellation, forwarded to scheduling.
   * @returns the task's updated state.
   */
  async updateTask(
    agent: Agent,
    args: UpdateTaskArgs,
    signal?: AbortSignal,
  ): Promise<UpdateTaskResult> {
    return updateTaskImpl(this.tasks, agent, args, signal)
  }

  /**
   * Send a message to the captain or to a teammate. Messages go straight into
   * the recipient's mailbox; when the recipient agent is online the service
   * also schedules live delivery.
   * @param agent - the calling captain or member.
   * @param args - recipient ("captain" or a member name), content, optional from.
   * @param signal - caller cancellation, forwarded to live delivery.
   * @returns the message identity and delivery path.
   */
  async sendMessage(
    agent: Agent,
    args: { to: string; content: string; from?: string },
    signal: AbortSignal,
  ): Promise<{
    message_id: string
    from: string
    to: string
    delivered: 'live' | 'wake' | 'mailbox'
  }> {
    const { stateRoot, team } = await participantTeam(agent, this.config.stateDir)
    const to = args.to.trim()
    const claimToken = randomUUID()
    const prepared = await withParticipant(stateRoot, team.id, agent.id, async (fresh, identity) => {
      const from = identity.name
      // `from` may only be the caller's own identity: impersonating another
      // member (or the captain) would poison the mailbox and event records.
      if (args.from !== undefined && args.from !== from) {
        throw new Error(`patent_teams_send_message: "from" must be your own identity ("${from}"), not "${args.from}"`)
      }
      if (to === CAPTAIN_KEY) {
        const message = { ...createMessage(from, CAPTAIN_KEY, args.content), deliveryClaimedAt: Date.now(), deliveryClaimToken: claimToken }
        await appendMailbox(stateRoot, fresh.id, CAPTAIN_KEY, message)
        recordMessageSent(this.ctx, fresh, agent, message, from, CAPTAIN_KEY)
        this.activity.notify(fresh.id)
        return { kind: 'captain' as const, fresh, identity, message, from }
      }
      const recipient = requireMember(fresh, to)
      const message = {
        ...createMessage(from, recipient.name, args.content),
        deliveryClaimedAt: Date.now(),
        deliveryClaimToken: claimToken,
      }
      await appendMailbox(stateRoot, fresh.id, recipient.name, message)
      recordMessageSent(this.ctx, fresh, agent, message, from, recipient.name)
      this.activity.notify(fresh.id)
      return { kind: 'member' as const, fresh, identity, message, from, recipient }
    })

    // Resolve the exact live captain only after releasing the state lock.
    // The mailbox is already durable if live delivery cannot proceed.
    const captain = this.ctx.get('agents')?.get(prepared.fresh.captainSessionId as SessionId)
    if (prepared.kind === 'captain') {
      let delivered: 'live' | 'mailbox' = 'mailbox'
      if (captain !== undefined && prepared.identity.kind === 'member') {
        delivered = steerCaptainReport(captain, prepared.from, prepared.identity.sessionId, args.content) ? 'live' : 'mailbox'
      }
      await settleMailboxDelivery(
        stateRoot,
        prepared.fresh.id,
        CAPTAIN_KEY,
        [prepared.message.id],
        claimToken,
        delivered === 'live',
      )
      return { message_id: prepared.message.id, from: prepared.from, to: CAPTAIN_KEY, delivered }
    }
    let delivered: 'wake' | 'mailbox' = 'mailbox'
    let accepted = false
    // v8 ignore next 2 -- a live member recipient always has a spawned id
    if (captain !== undefined && prepared.recipient.id !== '') {
      const senderText = prepared.from === CAPTAIN_KEY
        ? args.content
        : `Message from team member ${prepared.from}:\n\n${args.content}`
      const text = `PatentTeams state policy: inspect ${this.config.stateDir}/${prepared.fresh.id}/ read-only; never edit team.json or inbox files directly. Use patent_teams_* tools for team state.\n\n[message id=${prepared.message.id}]\n${senderText}`
      accepted = await deliverToMember(this.ctx, captain, prepared.recipient.id, text, signal)
      delivered = accepted ? 'wake' : 'mailbox'
    }
    await settleMailboxDelivery(stateRoot, prepared.fresh.id, prepared.recipient.name, [prepared.message.id], claimToken, accepted)
    return {
      message_id: prepared.message.id,
      from: prepared.from,
      to: prepared.recipient.name,
      delivered,
    }
  }

  /**
   * Wait for the team's next committed change: a task transition, a mailbox
   * delivery, a roster change, or a member status edge. The captain leads by
   * waiting on work instead of polling for it. A wait observes announcements
   * only, so durable team state stays authoritative — re-read it after waking.
   *
   * With `until: 'members-idle'` the wait instead blocks until the dispatched
   * work has settled: no member is mid-turn and no assigned task is still
   * open (pending, claimed, or in progress), re-checking the fresh state on
   * every change — the captain's "everything reported" barrier after
   * dispatching a work batch.
   * @param agent - the calling captain.
   * @param timeoutMs - bounded wait from {@link TEAM_WAIT_MIN_MS} through {@link TEAM_WAIT_MAX_MS}.
   * @param signal - caller cancellation for this wait only.
   * @param options - `until` selects what the wait blocks on: the next change (default) or the dispatched batch settling.
   * @returns whether the wait ended by timeout rather than by a change or by the batch settling.
   */
  async wait(
    agent: Agent,
    timeoutMs: number,
    signal: AbortSignal,
    options?: { until?: 'change' | 'members-idle' },
  ): Promise<{ timed_out: boolean }> {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < TEAM_WAIT_MIN_MS || timeoutMs > TEAM_WAIT_MAX_MS) {
      throw new Error(`patent_teams_wait: timeout_ms must be an integer from ${TEAM_WAIT_MIN_MS} through ${TEAM_WAIT_MAX_MS}`)
    }
    const until = options?.until ?? 'change'
    if (until === 'change') {
      const { team } = await captainTeam(agent, this.config.stateDir)
      const { timedOut } = await this.activity.wait(team.id, timeoutMs, signal)
      return { timed_out: timedOut }
    }
    const deadline = Date.now() + timeoutMs
    for (;;) {
      signal.throwIfAborted()
      const { team } = await captainTeam(agent, this.config.stateDir)
      const memberBusy = team.members.some(member => member.status !== 'removed' && member.id !== ''
        && this.memberRunning(member.id))
      const workBusy = team.tasks.some(task => task.status === 'claimed'
        || task.status === 'in_progress'
        || (task.status === 'pending' && task.assignee !== undefined))
      if (!memberBusy && !workBusy) return { timed_out: false }
      const remaining = deadline - Date.now()
      // v8 ignore next -- a wake's own timer resolves at the deadline first; this check only guards the wake-after-deadline race
      if (remaining <= 0) return { timed_out: true }
      const { timedOut } = await this.activity.wait(team.id, remaining, signal)
      if (timedOut) return { timed_out: true }
    }
  }

  /**
   * Whether the member's agent is registered and mid-turn. A member that is
   * Whether the member's agent is registered and mid-turn, or mid-settlement:
   * a turn that ended but whose child activation has not finished settling is
   * still running. A member that is not live (cold or unspawned) is not
   * running; its outstanding assignment is accounted for by the task-state
   * half of the members-idle check.
   * @param memberId - the member's session id, as stored in durable team state.
   */
  private memberRunning(memberId: string): boolean {
    if (this.ctx.get('agents')?.get(SessionId(memberId))?.status === 'running') return true
    // A member whose turn ended but whose child activation has not finished
    // settling is still busy: the settled completion notice reaches the
    // captain's inbox before subagent/end, so resolving only after it
    // guarantees the notice is already readable.
    return this.scheduler.isSettling(memberId)
  }

  /**
   * Team snapshot: members with live activity and tasks with status, assignee,
   * dependencies, and output. Captains also see every team mailbox; members
   * see only their own inbox. Reading is a snapshot: it acknowledges only the
   * inbox page it shows and never schedules or wakes a member.
   * @param agent - the calling captain or member.
   * @param signal - caller cancellation, checked while building the snapshot.
   * @param options - `includeSummary` adds the run summary computed from the same snapshot;
   *   `detail` selects full or compact member/task text.
   * @returns the full team status payload.
   */
  async status(agent: Agent, signal?: AbortSignal, options?: { includeSummary?: boolean; detail?: 'full' | 'compact' }): Promise<PatentTeamsStatus> {
    return buildTeamStatus({
      ctx: this.ctx,
      stateDir: this.config.stateDir,
      deliveryLeaseMs: this.config.mailboxDeliveryLeaseMs,
      staleTaskWarningMs: this.config.staleTaskWarningMs,
      gateRejectionWarningThreshold: this.config.gateRejectionWarningThreshold,
      detail: options?.detail ?? 'full',
      // The summary carries a wall-clock duration, so it is opt-in: the default
      // read stays byte-identical for replays and for repeated captain reads.
      includeSummary: options?.includeSummary === true,
    }, agent, signal)
  }

  /**
   * Clean one team's cold-recovery leftovers (dead-process reassignment flags,
   * open tasks owned by removed members) and run one scheduler dispatch pass.
   * A handoff this process is still settling is never touched; the sweep is
   * idempotent, so repeated calls change nothing once the leftovers are gone.
   * @param workspace - the team's workspace (only consulted for a relative stateDir).
   * @param teamId - the team to reconcile.
   * @returns the task ids the cleanup changed.
   */
  async reconcile(workspace: string, teamId: string): Promise<ReconcileResult> {
    return reconcileTeam({
      ctx: this.ctx,
      stateDir: this.config.stateDir,
      scheduler: this.scheduler,
    }, workspace, teamId)
  }

  /**
   * Sweep every persisted team once for cold-recovery leftovers and arm each
   * cleaned team for its captain's first live turn. Absolute state roots only;
   * failures are logged, never thrown, so a mount cannot fail on recovery.
   */
  runMountReconcile(): void {
    if (!this.config.autoReconcileOnMount) return
    reconcileOnMount(this.ctx, {
      ctx: this.ctx,
      stateDir: this.config.stateDir,
      scheduler: this.scheduler,
    })
  }

  /**
   * End the team: interrupt all members (best effort), archive the team's
   * state directory (team file, tasks, mailboxes) under `archive/`.
   * @param agent - the calling captain.
   * @param signal - caller cancellation, forwarded to approval and quiescence waits.
   * @param options - exact tool call identity and optional team id for multi-team resolution.
   * @returns whether the team was archived.
   */
  async delete(
    agent: Agent,
    signal: AbortSignal,
    options?: { callId?: ToolCallId; teamId?: string },
  ): Promise<{ deleted: boolean; team_name: string }> {
    if (this.config.approveClosure === true) {
      await requireTeamApproval(this.ctx, {
        agent,
        toolName: 'patent_teams_delete',
        callId: options?.callId ?? ToolCallId('patent-teams-delete-service'),
        reason: '收口并归档当前专利团队：案件交付需用户放行，队长不得单方收口',
        signal,
      })
    }
    const located = options?.teamId === undefined
      ? await captainTeam(agent, this.config.stateDir)
      : await this.captainTeamById(agent, options.teamId)
    const { stateRoot, team } = located
    let members = await withTeamLock(teamLockKey(stateRoot, team.id), async () => {
      const fresh = await freshCaptainTeam(stateRoot, team.id, agent.id)
      // Include previously removed members so deleting a pre-fix team also
      // retires durable catalog entries left behind by removeMember.
      const roster = fresh.members.map(member => ({ ...member }))
      for (const member of fresh.members) {
        if (member.status === 'removed') continue
        member.status = 'removed'
      }
      // The archive keeps each task's lifecycle state and result, but no task
      // may retain a live capability: a late update must fail after closure.
      for (const task of fresh.tasks) revokeTaskAttempt(task)
      await writeTeam(stateRoot, fresh)
      return roster
    })
    for (;;) {
      try {
        await recordRetiredMemberIds(stateRoot, members.map(member => member.id))
      } catch (error: unknown) {
        this.ctx.logger.warn(`patent-teams: failed to retire members before archive: ${String(error)}`)
      }
      for (const member of members) {
        this.scheduler.untrackMember(member.id)
      }
      // v8 ignore start -- every persisted member was spawned, so ids are never empty
      for (const member of members) {
        if (member.id === '') continue
        interruptMember(this.ctx, agent, member.id)
      }
      // v8 ignore stop
      const quiescence = await Promise.allSettled(members.map(member => waitForMemberIdle(this.ctx, member, signal)))
      for (const result of quiescence) {
        if (result.status === 'rejected') {
          this.ctx.logger.warn(`patent-teams: member did not quiesce cleanly before team archive: ${String(result.reason)}`)
        }
      }
      const extra = await withTeamLock(teamLockKey(stateRoot, team.id), async () => {
        const fresh = await freshCaptainTeam(stateRoot, team.id, agent.id)
        const added = fresh.members.filter(member => member.status !== 'removed')
        if (added.length > 0) {
          // A concurrent add_member landed between the first roster lock and
          // archiving; retire it too before closing the team.
          for (const member of added) member.status = 'removed'
          for (const task of fresh.tasks) revokeTaskAttempt(task)
          await writeTeam(stateRoot, fresh)
          return added.map(member => ({ ...member }))
        }
        appendTeamEvent(this.ctx, captainSessionOf(this.ctx, SessionId(fresh.captainSessionId), agent.session), 'patent-teams/team-deleted', {
          teamId: PatentTeamsTeamId(fresh.id),
        })
        // Archive, not delete: tasks (with their dependency graph) and the
        // mailboxes stay on disk for later review and dependency rebuilds.
        await archiveTeamDir(stateRoot, fresh.id)
        return undefined
      })
      if (extra === undefined) break
      members = extra
    }
    return { deleted: true, team_name: team.name }
  }

  /**
   * Resolve one named team the caller captains, supporting recovery when a
   * captain session is recorded against more than one active team.
   * @param agent - the calling captain.
   * @param teamId - exact active team id.
   * @returns the workspace, state root, and team record.
   */
  private async captainTeamById(agent: Agent, teamId: string): Promise<{
    stateRoot: string
    team: TeamState
  }> {
    const stateRoot = stateRootFor(agent, this.config.stateDir)
    const id = teamId.trim()
    const team = await readTeam(stateRoot, id)
    if (team === undefined) {
      throw /* plain-error: team_id is caller input naming an inactive team, reported like other absent-team errors in this service. */ new Error(`team "${id}" is no longer active`)
    }
    if (team.captainSessionId !== agent.id) {
      throw /* plain-error: non-captain direct service call, reported like other captain authorization errors in this service. */ new Error(`only the captain of team "${team.name}" may perform this operation`)
    }
    return { stateRoot, team }
  }

  /**
   * Read this workspace's archived teams: one team's full record in detail,
   * or a summary row per archived team. Archived records are immutable after
   * {@link PatentTeamsService.delete}; this method only reads them.
   * @param agent - any calling agent in the workspace (the archive is workspace-scoped).
   * @param teamId - optional archived team id to show in detail.
   * @returns the archive listing, or the one team's detail record.
   */
  async archive(agent: Agent, teamId?: string): Promise<PatentTeamsArchive> {
    const stateRoot = stateRootFor(agent, this.config.stateDir)
    if (teamId !== undefined) {
      const team = await readArchivedTeam(stateRoot, teamId)
      if (team === undefined) {
        const available = (await listArchivedTeamIds(stateRoot)).join(', ') || 'none'
        throw new Error(`no archived team "${teamId}" in this workspace — archived teams: ${available}`)
      }
      return {
        mode: 'detail',
        team: {
          team_id: team.id,
          team_name: team.name,
          created_at: team.createdAt,
          ...team.description !== undefined ? { description: team.description } : {},
          members: team.members.map(member => ({
            name: member.name,
            role: member.role ?? '',
          })),
          tasks: team.tasks.map(task => ({
            ...taskBase(task),
            ...task.output !== undefined ? { output: task.output } : {},
          })),
          summary: summarizeTeam(team),
        },
      }
    }
    const teams: PatentTeamsArchiveSummary[] = []
    for (const archivedId of await listArchivedTeamIds(stateRoot)) {
      const team = await readArchivedTeam(stateRoot, archivedId)
      if (team === undefined) continue
      teams.push({
        team_id: team.id,
        team_name: team.name,
        created_at: team.createdAt,
        members: team.members.length,
        tasks: team.tasks.length,
        completed_tasks: team.tasks.filter(task => task.status === 'completed').length,
        summary: summarizeTeam(team),
      })
    }
    return { mode: 'list', teams }
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    patentTeams: PatentTeamsService
  }
}

/** One member row of the status payload. */
export interface PatentTeamsStatusMember {
  name: string
  role: string
  provider: string
  model: string
  reasoning_effort: string
  status: string
  activity: string
  /** Role contract summary (stance + required deliverables) when the member carries a known role. */
  role_contract?: { stance: string; deliverables: string }
}

/** One task row of the status payload. */
export interface PatentTeamsStatusTask {
  id: string
  subject: string
  status: string
  assignee: string
  dependencies: string[]
  attempt: number
  attempt_id: string
  reassigning: boolean
  output?: string
  /** Optional worker contract the task output is validated against. */
  worker?: string
  /** Task-level override of the worker's hard required fields. */
  contract_fields?: string[]
  /** Recorded contract verdict when the task completed with a worker. */
  contract_validation?: { valid: boolean; missing_hard_fields: string[]; degraded: boolean }
  /** Quality-gate verdict when a completion was bounced back for rework. */
  gate_feedback?: { score: number; satisfied: boolean; failures: string[]; feedback: string }
  /** Running count of gate rejections on this task; absent until the first rejection. */
  gate_rejections?: number
}

/** One captain-inbox preview row. */
export interface PatentTeamsStatusMessage {
  from: string
  content: string
  ts: number
}

/** One member-inbox view: a captain preview or the member's own full page. */
export interface PatentTeamsMemberInbox {
  /** Unread messages available for delivery now. */
  count: number
  /** Unread messages whose live-delivery lease has not expired, so they are not in `count`. */
  leased: number
  /** Unread messages not included in this view. */
  omitted: number
  /** Latest-message preview in a captain's cross-member view. */
  latest?: string
  /** Full unread messages, oldest first, in the member's own view. */
  messages?: PatentTeamsStatusMessage[]
}

/** The full status payload returned by {@link PatentTeamsService.status}. */
export interface PatentTeamsStatus {
  team_id: string
  team_name: string
  description: string
  viewer: string
  members: PatentTeamsStatusMember[]
  tasks: PatentTeamsStatusTask[]
  captain_inbox: PatentTeamsStatusMessage[]
  /** Unread captain messages older than the shown page. */
  captain_inbox_omitted: number
  /** Unread captain messages held by an unexpired live-delivery lease. */
  captain_inbox_leased: number
  member_inboxes: Record<string, PatentTeamsMemberInbox>
  mailbox_warnings: string[]
  mailbox_warning_count: number
  /** Tasks that are ready to move but whose lifecycle state hides that (captain-owned claims, pending ready work). */
  lifecycle_warnings: string[]
  /** Run summary when the caller passed `include_summary`; carries a wall-clock duration, so it is opt-in. */
  summary?: TeamRunSummary
}

/** One archived-team summary row. */
export interface PatentTeamsArchiveSummary {
  team_id: string
  team_name: string
  created_at: number
  members: number
  tasks: number
  completed_tasks: number
  /** Reproducible run counters projected from the archived record. */
  summary: TeamRunSummary
}

/** One archived team's detail record (members and tasks as archived). */
export interface PatentTeamsArchiveDetail {
  team_id: string
  team_name: string
  created_at: number
  description?: string
  members: { name: string; role: string }[]
  tasks: { id: string; subject: string; status: string; assignee: string; dependencies: string[]; output?: string }[]
  /** Reproducible run counters projected from the archived record. */
  summary: TeamRunSummary
}

/** The payload returned by {@link PatentTeamsService.archive}: the listing or one team's detail. */
export type PatentTeamsArchive =
  | { mode: 'list'; teams: PatentTeamsArchiveSummary[] }
  | { mode: 'detail'; team: PatentTeamsArchiveDetail }

/**
 * Append the durable message-sent event for one outbound mailbox write.
 * @param ctx - the plugin context carrying the event log.
 * @param team - the team the message belongs to.
 * @param agent - the sending agent.
 * @param message - the persisted message record.
 * @param from - the sender's team key.
 * @param to - the recipient's team key.
 */
function recordMessageSent(
  ctx: Context,
  team: TeamState,
  agent: Agent,
  message: TeamMessage,
  from: string,
  to: string,
): void {
  appendTeamEvent(
    ctx,
    captainSessionOf(ctx, SessionId(team.captainSessionId), agent.session),
    'patent-teams/message-sent',
    {
      teamId: PatentTeamsTeamId(team.id),
      messageId: PatentTeamsMessageId(message.id),
      from,
      to,
      content: message.content,
      ts: message.ts,
    },
  )
}

/**
 * The calling agent from a tool exec, for the tools Consumer.
 * @param exec - the tool run context of the calling agent.
 * @returns the calling agent.
 */
export function callingAgent(exec: ToolRunContext): Agent {
  return requireAgent(exec)
}
