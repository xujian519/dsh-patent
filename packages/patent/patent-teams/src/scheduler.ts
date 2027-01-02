/**
 * Event-driven shared task scheduler.
 *
 * Claude Code teammates keep polling the shared task list after a turn. DSH
 * continuable agents instead expose explicit idle/running edges, so this
 * scheduler closes the same loop without keeping a polling turn alive: every
 * idle edge and every task-graph mutation attempts one atomic claim and wakes
 * the selected durable member.
 * @module dsh-patent-teams/scheduler
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentStatus } from '@deepseek-ai/dsh-agent'
import type { SubagentRunEndInfo } from '@deepseek-ai/dsh-subagent'
import { roleContract, workerContract } from '@deepseek-ai/dsh-patent-workflow'
import { SessionId } from '@deepseek-ai/dsh-session'
import {
  claimMailboxDelivery,
  readUnreadMailbox,
  settleMailboxDelivery,
} from './mailbox.ts'
import { deliverToMember, interruptMember, spawnMember, type MemberRuntimeConfig } from './members.ts'
import { appendTeamEvent, captainSessionOf } from './events.ts'
import { PatentTeamsTeamId } from './ids.ts'
import {
  beginTaskAttempt,
  findTeamByParticipant,
  readTeam,
  recordRetiredMemberIds,
  unsatisfiedDependencies,
  writeTeam,
} from './state.ts'
import { memberOpenTask } from './team-access.ts'

/**
 * Run a scheduler kick after durable state has already been committed.
 *
 * A dispatch failure must not turn the committed operation into a tool error:
 * the caller would retry and duplicate the entity (or hit "already exists").
 * The durable record is the source of truth; the next idle edge retries the
 * dispatch.
 * @param ctx - plugin context used for the warning.
 * @param operation - what the kick was dispatching, for the warning.
 * @param kick - the scheduler call.
 */
export async function kickAfterPersist(
  ctx: Context,
  operation: string,
  kick: () => Promise<void>,
): Promise<void> {
  try {
    await kick()
  } catch (error) {
    ctx.logger.warn(`patent-teams: ${operation} failed after the change was persisted: ${String(error)}`)
  }
}
import {
  serialize,
  stateRootOf,
  teamLockKey,
  withTeamLock,
} from './team-lock.ts'
import type { TeamActivity } from './team-activity.ts'
import type { TeamMember, TeamState, TeamTask } from './types.ts'

/** Scheduler configuration: where team state lives on disk and how members start. */
interface SchedulerConfig {
  readonly stateDir: string
  /** Waiter registry woken on every member status edge this scheduler mirrors. */
  readonly activity: TeamActivity
  /** Live-delivery lease before a claimed mailbox message is retried. */
  readonly deliveryLeaseMs: number
  /** Provider and delegation knobs the lazy first spawn consumes. */
  readonly memberRuntime: MemberRuntimeConfig
  /** Whether registered-but-unspawned members start on their first work item. */
  readonly lazyMemberStart: boolean
}

/** The team scheduler: serialized, ready-work dispatch to idle members. */
export interface TeamScheduler {
  /**
   * Whether the member's child activation went idle but has not finished
   * settling: the completion notice is still in flight, so a members-idle
   * wait must keep treating the member as busy.
   * @param memberId - the member's session id.
   */
  isSettling(memberId: string): boolean
  /**
   * Try to give every genuinely idle/ready member one unit of ready work.
   * @param workspace - the team's workspace.
   * @param teamId - the team id.
   * @param captain - the live captain, when the caller already has it.
   * @param signal - caller cancellation.
   * @param snapshot - an already-read team record; the scheduler avoids a
   * second read and treats it as a best-effort dispatch hint.
   */
  kickTeam(
    workspace: string,
    teamId: string,
    captain?: Agent,
    signal?: AbortSignal,
    snapshot?: TeamState,
  ): Promise<void>
  /**
   * Try to flush fallback mail or give one member one ready task.
   * @param workspace - the team's workspace.
   * @param teamId - the team id.
   * @param memberName - the member to kick.
   * @param captain - the live captain, when the caller already has it.
   * @param signal - caller cancellation.
   * @param snapshot - an already-read team record; the claim path still
   * re-reads under the team lock before changing state.
   */
  kickMember(
    workspace: string,
    teamId: string,
    memberName: string,
    captain?: Agent,
    signal?: AbortSignal,
    snapshot?: TeamState,
  ): Promise<void>
  /**
   * Record a freshly persisted member so its status events skip the state
   * directory scan (spawning is the only way a live agent becomes a member).
   * @param memberId - the member's durable child session id.
   * @param teamId - the member's team id.
   * @param memberName - the member's display name.
   */
  trackMember(memberId: string, teamId: string, memberName: string): void
  /**
   * Drop a member's observer fast-path entry so its next event rescans.
   * @param memberId - the member's durable child session id.
   */
  untrackMember(memberId: string): void
}

interface DispatchTicket {
  readonly taskId: string
  readonly memberName: string
  readonly memberId: string
  readonly attempt: number
  readonly attemptId: string
  readonly previousAssignee?: string
  readonly subject: string
  readonly description?: string
  readonly worker?: string
  readonly contractFields?: readonly string[]
}

/**
 * Build the ticket for a task whose attempt `beginTaskAttempt` just opened,
 * shared by the lock-claim and lazy-start claim paths so both carry the same
 * capability fields into the member's first prompt.
 * @param task - the claimed task with its fresh attempt already written.
 * @param memberName - the dispatching member.
 * @param memberId - the member's child session id (empty until a lazy spawn lands).
 * @param attemptId - the capability id `beginTaskAttempt` returned.
 * @param previousAssignee - the task's assignee before this claim, when it changes hands.
 * @returns the ticket the kick delivers.
 */
function dispatchTicket(
  task: TeamTask,
  memberName: string,
  memberId: string,
  attemptId: string,
  previousAssignee: string | undefined,
): DispatchTicket {
  return {
    taskId: task.id,
    memberName,
    memberId,
    // v8 ignore next -- beginTaskAttempt always sets attempt before the ticket is built
    attempt: task.attempt ?? 1,
    attemptId,
    ...previousAssignee === undefined ? {} : { previousAssignee },
    subject: task.subject,
    ...task.description === undefined ? {} : { description: task.description },
    ...task.worker === undefined ? {} : { worker: task.worker },
    ...task.contractFields === undefined ? {} : { contractFields: task.contractFields },
  }
}

/**
 * Claim a member's next work item inside the caller's team lock: prefer the
 * member's own open task (a lost turn retries it with a fresh capability),
 * then the next ready task; open the attempt, mark the member working, and
 * persist before the caller spawns or kicks.
 * @param stateRoot - the team state root.
 * @param fresh - the team snapshot re-read under the lock.
 * @param member - the claiming member (`id` may be empty for a lazy first start).
 * @param memberName - the member's durable name.
 * @returns the dispatch ticket, or undefined when neither source has work.
 */
async function claimTaskAttempt(
  stateRoot: string,
  fresh: TeamState,
  member: TeamMember,
  memberName: string,
): Promise<DispatchTicket | undefined> {
  const task = memberOpenTask(fresh, memberName) ?? nextReadyTask(fresh.tasks, memberName)
  if (task === undefined) return undefined
  const previousAssignee = task.assignee
  const attemptId = beginTaskAttempt(task, memberName)
  member.status = 'working'
  await writeTeam(stateRoot, fresh)
  return dispatchTicket(task, memberName, member.id, attemptId, previousAssignee)
}

function liveCaptain(ctx: Context, captainSessionId: string, supplied?: Agent): Agent | undefined {
  if (supplied !== undefined && supplied.id === captainSessionId) return supplied
  return ctx.get('agents')?.get(captainSessionId as SessionId)
}

function isMemberAvailable(ctx: Context, member: TeamMember): boolean {
  const live = ctx.get('agents')?.get(member.id as SessionId)
  return live === undefined || live.status === 'idle'
}

function nextReadyTask(tasks: readonly TeamTask[], memberName: string): TeamTask | undefined {
  const ready = tasks.filter(task => task.status === 'pending'
    && task.reassigning !== true
    && unsatisfiedDependencies([...tasks], task.dependencies).length === 0)
  return ready.find(task => task.assignee === memberName)
    ?? ready.find(task => task.assignee === undefined)
}

/** Whether a snapshot shows any work the member could claim. */
function hasDispatchCandidate(team: TeamState, memberName: string): boolean {
  return memberOpenTask(team, memberName) !== undefined
    || nextReadyTask(team.tasks, memberName) !== undefined
}

/** The fields one worker output declares; the registry verifies every shipped output has them. */
function declaredFields(output: { readonly requiredFields?: readonly string[] }): readonly string[] {
  /* v8 ignore next -- WorkerRegistry.verify() requires requiredFields on every shipped output */
  return output.requiredFields ?? []
}

function assignmentPrompt(ticket: DispatchTicket, stateDir: string, teamId: string): string {
  const description = ticket.description === undefined ? '' : `\n\n${ticket.description}`
  const contractFields = ticket.contractFields
    ?? (ticket.worker === undefined
      ? undefined
      : workerContract(ticket.worker)?.outputs?.flatMap(declaredFields))
  const contractLine = contractFields === undefined || contractFields.length === 0
    ? ''
    : `\n\nContract gate: the completed output must contain these literal fields: ${contractFields.join('、')}. If this task cannot produce one of them, state under that heading why it is out of scope this round.`
  return `PatentTeams automatic task assignment from the shared task list.

Task: ${ticket.taskId} — ${ticket.subject}${description}${contractLine}
Attempt: ${ticket.attempt}
Attempt id: ${ticket.attemptId}

Call patent_teams_claim_task for ${ticket.taskId}; it will return this same attempt_id. Include attempt_id=${ticket.attemptId} in every patent_teams_update_task call. If it is rejected as stale, stop work because the task was reassigned. Work only this task in this turn, report the result to the captain, then become idle so the scheduler can select your next ready task.

State policy: ${stateDir}/${teamId}/ is read-only diagnostics; mutate team state only through patent_teams_* tools.`
}

function fallbackMailboxPrompt(messages: Awaited<ReturnType<typeof readUnreadMailbox>>): string {
  return [
    'PatentTeams delivered messages that were persisted while live delivery was unavailable. Each message carries its durable id: if the same id was already handled, treat it as a retry and do not act on it twice.',
    ...messages.map(message => `\n[message id=${message.id}]\nFrom ${message.from}:\n${message.content}`),
    '\nHandle these messages in this turn. Task assignments still require patent_teams_claim_task and the current attempt_id.',
  ].join('\n')
}

/**
 * Deliver a member's unread mailbox as its fallback work item. A mailbox-only
 * fallback is real pending work, so it is delivered before a fresh task, and
 * the claim is acknowledged only after the Harness accepts the follow-up. The
 * durable member record is re-read under the team lock so a stale team
 * snapshot cannot deliver to a member removed after the snapshot.
 * @param ctx - registrant context carrying the agent registry.
 * @param args - state root, team id, member, live captain, cancellation signal, and lease duration.
 * @returns whether the mailbox path handled this kick.
 */
async function deliverMailboxFallback(ctx: Context, args: {
  stateRoot: string
  teamId: string
  member: TeamMember
  captain: Agent
  signal: AbortSignal
  deliveryLeaseMs: number
}): Promise<boolean> {
  const { stateRoot, teamId, member, captain, signal, deliveryLeaseMs } = args
  const candidates = (await readUnreadMailbox(
    stateRoot,
    teamId,
    member.name,
    undefined,
    deliveryLeaseMs,
  )).filter(message => message.deliveredAt === undefined)
  const unread: Awaited<ReturnType<typeof readUnreadMailbox>> = []
  for (const message of candidates) {
    if (!await memberSessionHasMessage(ctx, member.id, message.id)) unread.push(message)
  }
  if (unread.length === 0) return false
  // The caller may hold a pre-removal team snapshot. Revalidate membership
  // under the same lock that claims the lease, so a member removed after the
  // snapshot cannot receive fallback mail from a stale kick.
  const claim = await withTeamLock(teamLockKey(stateRoot, teamId), async () => {
    const fresh = await readTeam(stateRoot, teamId)
    const current = fresh?.members.find(candidate => candidate.id === member.id
      && candidate.name === member.name
      && candidate.status !== 'removed')
    if (current === undefined) return undefined
    return claimMailboxDelivery(stateRoot, teamId, member.name, unread.map(message => message.id), deliveryLeaseMs)
  })
  if (claim === undefined || claim.messageIds.length === 0) return true
  // The snapshot may contain messages acknowledged after it was read; deliver
  // only the records the claim actually leased.
  const claimed = new Set(claim.messageIds)
  const messages = unread.filter(message => claimed.has(message.id))
  const accepted = await deliverToMember(
    ctx,
    captain,
    member.id,
    fallbackMailboxPrompt(messages),
    signal,
  )
  await settleMailboxDelivery(stateRoot, teamId, member.name, claim.messageIds, claim.token, accepted)
  return true
}

/** Whether the member's live session already carries the durable message marker. */
async function memberSessionHasMessage(ctx: Context, memberId: string, messageId: string): Promise<boolean> {
  const live = ctx.get('agents')?.get(memberId as SessionId)
  if (live === undefined) return false
  const marker = `[message id=${messageId}]`
  const events = await live.session.readEvents()
  return events.some(event => JSON.stringify(event).includes(marker))
}

/**
 * Claim one dispatch under the team lock, re-reading the team first: an
 * idle/ready member that still owns an open task lost the turn executing it
 * (model stopped early, interrupt settlement, or process restart), so that
 * task is retried with a fresh capability instead of being read as "busy".
 * @param ctx - registrant context carrying the agent registry.
 * @param args - state root, team id, and member name.
 * @returns the ticket, or undefined when no task is ready or the member is gone.
 */
async function claimDispatchTicket(ctx: Context, args: {
  stateRoot: string
  teamId: string
  memberName: string
}): Promise<DispatchTicket | undefined> {
  const { stateRoot, teamId, memberName } = args
  return withTeamLock(teamLockKey(stateRoot, teamId), async (): Promise<DispatchTicket | undefined> => {
    const fresh = await readTeam(stateRoot, teamId)
    if (fresh === undefined) return undefined
    const currentMember = fresh.members.find(candidate => candidate.name === memberName && candidate.status !== 'removed')
    if (currentMember === undefined || currentMember.id === '' || !isMemberAvailable(ctx, currentMember)) return undefined
    const ticket = await claimTaskAttempt(stateRoot, fresh, currentMember, currentMember.name)
    if (ticket === undefined && currentMember.status !== 'idle') {
      currentMember.status = 'idle'
      await writeTeam(stateRoot, fresh)
    }
    return ticket
  })
}

/**
 * Roll back a failed dispatch, and only that one: a concurrent captain handoff
 * has already changed the capability and wins, so the restore compares the
 * ticket's attempt id before touching the task.
 * @param args - state root, team id, and the failed ticket.
 */
async function rollbackFailedDispatch(args: {
  stateRoot: string
  teamId: string
  ticket: DispatchTicket
}): Promise<void> {
  const { stateRoot, teamId, ticket } = args
  await withTeamLock(teamLockKey(stateRoot, teamId), async () => {
    const fresh = await readTeam(stateRoot, teamId)
    if (fresh === undefined) return
    const task = fresh.tasks.find(candidate => candidate.id === ticket.taskId)
    if (task?.attemptId !== ticket.attemptId) {
      // A newer attempt/handoff won the task. Release this dispatch's working
      // marker only when the member owns no open task; otherwise that newer
      // attempt is the work the member is actually running.
      const currentMember = fresh.members.find(candidate => candidate.name === ticket.memberName)
      if (currentMember?.status === 'working' && memberOpenTask(fresh, currentMember.name) === undefined) {
        currentMember.status = 'idle'
        await writeTeam(stateRoot, fresh)
      }
      return
    }
    task.status = 'pending'
    if (ticket.previousAssignee === undefined) {
      delete task.assignee
    } else {
      task.assignee = ticket.previousAssignee
    }
    delete task.attemptId
    delete task.handoffId
    task.reassigning = false
    task.updatedAt = Date.now()
    const currentMember = fresh.members.find(candidate => candidate.name === ticket.memberName)
    if (currentMember !== undefined && currentMember.status !== 'removed') currentMember.status = 'idle'
    await writeTeam(stateRoot, fresh)
  })
}

/**
 * Start a registered-but-unspawned member on its first work item: claim one
 * ready task or lease its undelivered mailbox under the team lock, spawn the
 * child with that work as the first prompt (upstream's lazy-start contract —
 * no separate idle welcome turn), then persist the child session id. Runs
 * inside the member's serialize queue, so only one first spawn can be in
 * flight; the spawn itself runs outside the team lock.
 * @param workspace - the team's workspace.
 * @param teamId - the team the member belongs to.
 * @param memberName - the member to start.
 * @param captain - the live captain agent (the child's parent).
 * @param signal - caller cancellation, forwarded to the spawn.
 */
async function lazyStartMember(
  ctx: Context,
  config: SchedulerConfig,
  trackMember: (memberId: string, teamId: string, memberName: string) => void,
  workspace: string,
  teamId: string,
  memberName: string,
  captain: Agent,
  signal?: AbortSignal,
): Promise<void> {
  const stateRoot = stateRootOf(workspace, config.stateDir)
  const abort = signal ?? new AbortController().signal
  // Claim the first work item under the team lock, tolerating the member's
  // empty id: a task attempt opened now is the one the first prompt carries.
  const prepared = await withTeamLock(teamLockKey(stateRoot, teamId), async () => {
    const fresh = await readTeam(stateRoot, teamId)
    if (fresh === undefined) return undefined
    const member = fresh.members.find(candidate => candidate.name === memberName && candidate.status !== 'removed')
    if (member === undefined || member.id !== '') return undefined
    const ticket = await claimTaskAttempt(stateRoot, fresh, member, memberName)
    if (ticket !== undefined) {
      return { kind: 'task' as const, member: { ...member }, team: fresh, ticket }
    }
    const candidates = (await readUnreadMailbox(stateRoot, teamId, memberName, undefined, config.deliveryLeaseMs))
      .filter(message => message.deliveredAt === undefined)
    if (candidates.length === 0) return undefined
    const claim = await claimMailboxDelivery(stateRoot, teamId, memberName, candidates.map(message => message.id), config.deliveryLeaseMs)
    // v8 ignore next -- a serialized kick cannot lose the claim race locally; only a concurrent writer in another process can empty it
    if (claim.messageIds.length === 0) return undefined
    return {
      kind: 'mail' as const,
      member: { ...member },
      team: fresh,
      messages: candidates.filter(message => claim.messageIds.includes(message.id)),
      claimToken: claim.token,
    }
  })
  if (prepared === undefined) return
  const releaseClaim = (): Promise<void> => {
    if (prepared.kind !== 'task') {
      return settleMailboxDelivery(stateRoot, teamId, memberName, prepared.messages.map(message => message.id), prepared.claimToken, false)
        .catch((settleError: unknown) => {
          ctx.logger.warn(`patent-teams: failed to release mail lease for ${memberName}: ${String(settleError)}`)
        })
    }
    return rollbackFailedDispatch({ stateRoot, teamId, ticket: prepared.ticket })
      .catch((rollbackError: unknown) => {
        ctx.logger.warn(`patent-teams: failed to roll back the lazy dispatch for ${memberName}: ${String(rollbackError)}`)
      })
  }
  const prompt = prepared.kind === 'task'
    ? assignmentPrompt(prepared.ticket, config.stateDir, teamId)
    : fallbackMailboxPrompt(prepared.messages)
  // The draft copy receives the child session id; the durable record is
  // written only after the spawn wins its own revalidation below.
  const draft: TeamMember = { ...prepared.member, id: '' }
  try {
    await spawnMember(
      ctx,
      config.memberRuntime,
      {
        provider: prepared.member.provider ?? config.memberRuntime.provider,
        model: prepared.member.model ?? '',
        ...prepared.member.reasoningEffort === undefined ? {} : { reasoningEffort: prepared.member.reasoningEffort },
      },
      captain,
      prepared.team,
      draft,
      config.stateDir,
      abort,
      prepared.member.role === undefined ? undefined : roleContract(prepared.member.role),
      prompt,
    )
  } catch (error: unknown) {
    await releaseClaim()
    throw error
  }
  const retireOrphanChild = async (): Promise<void> => {
    // The child is live but the durable record never saw it: retire the
    // orphan and interrupt it so the session never answers a prompt.
    await recordRetiredMemberIds(stateRoot, [draft.id]).catch((retireError: unknown) => {
      ctx.logger.warn(`patent-teams: failed to retire orphan member ${draft.id}: ${String(retireError)}`)
    })
    interruptMember(ctx, captain, draft.id)
  }
  let settled: { fresh: TeamState; member: TeamMember } | undefined
  try {
    settled = await withTeamLock(teamLockKey(stateRoot, teamId), async () => {
      const fresh = await readTeam(stateRoot, teamId)
      const member = fresh?.members.find(candidate => candidate.name === memberName && candidate.status !== 'removed')
      if (fresh === undefined || member === undefined || member.id !== '') return undefined
      member.id = draft.id
      await writeTeam(stateRoot, fresh)
      return { fresh, member }
    })
  } catch (error: unknown) {
    await retireOrphanChild()
    await releaseClaim()
    throw error
  }
  if (settled === undefined) {
    // The member was removed, or another writer filled its id, while the
    // child spawned: retire the orphan instead of overwriting the winner.
    await retireOrphanChild()
    await releaseClaim()
    return
  }
  trackMember(draft.id, teamId, memberName)
  // member-added rides the first spawn: the event carries a real child
  // session id, and unspawned members stay invisible to session-event readers.
  appendTeamEvent(ctx, captainSessionOf(ctx, SessionId(settled.fresh.captainSessionId), captain.session), 'patent-teams/member-added', {
    teamId: PatentTeamsTeamId(settled.fresh.id),
    memberId: SessionId(draft.id),
    name: memberName,
    ...settled.member.role !== undefined ? { role: settled.member.role } : {},
  })
  if (prepared.kind === 'mail') {
    await settleMailboxDelivery(stateRoot, teamId, memberName, prepared.messages.map(message => message.id), prepared.claimToken, true)
  }
}

/**
 * Install one scheduler and its member activity observer.
 * @param ctx - registrant context carrying the agent registry.
 * @param config - the scheduler's state-directory configuration.
 * @returns the installed scheduler runtime.
 */
/**
 * Resolve a kick's target under its snapshot-or-re-read rule and hand it to
 * the caller's kick body.
 * @param ctx - registrant context carrying the agent registry.
 * @param config - the scheduler's state-directory configuration.
 * @param workspace - the captain's workspace.
 * @param teamId - the team to resolve.
 * @param suppliedCaptain - the caller-supplied captain agent, preferred when live.
 * @param snapshot - the caller's team snapshot, taken instead of a re-read when present.
 * @param run - the kick body receiving the resolved state root, team, and captain.
 * @returns the body's result, or undefined when the team or live captain is gone.
 */
async function withKickTarget<T>(
  ctx: Context,
  config: SchedulerConfig,
  workspace: string,
  teamId: string,
  suppliedCaptain: Agent | undefined,
  snapshot: TeamState | undefined,
  run: (target: { stateRoot: string; team: TeamState; captain: Agent }) => Promise<T>,
): Promise<T | undefined> {
  const stateRoot = stateRootOf(workspace, config.stateDir)
  const team = snapshot ?? await readTeam(stateRoot, teamId)
  if (team === undefined) return undefined
  const captain = liveCaptain(ctx, team.captainSessionId, suppliedCaptain)
  if (captain === undefined) return undefined
  return run({ stateRoot, team, captain })
}

export function installTeamScheduler(ctx: Context, config: SchedulerConfig): TeamScheduler {
  /**
   * Observer fast path: agent session id → the team it works for. `null`
   * marks an agent already proven to captain or lie outside every team, so
   * its status events stop rescanning the whole state directory; only
   * `addMember` turns a live agent into a member, and it tracks itself.
   * Null entries insert only when no entry exists: a scan that started
   * before `addMember` persisted must resolve without clobbering the
   * positive entry the spawn path recorded, while the positive set always
   * overwrites a transient null.
   */
  const memberIndex = new Map<string, { teamId: string; memberName: string } | null>()
  // Member session ids whose turn ended but whose child activation has not
  // finished settling: the completion notice is still in flight.
  const settling = new Set<string>()

  const runtime: TeamScheduler = {
    isSettling: memberId => settling.has(memberId),
    async kickTeam(workspace, teamId, suppliedCaptain, signal, snapshot) {
      return withKickTarget(ctx, config, workspace, teamId, suppliedCaptain, snapshot, async ({ team, captain }) => {
        // Cross-member kicks are safe in parallel: every member's kick serializes
        // on its own queue, and candidate claims run inside the team lock. One
        // member's failure must not drop the others' dispatches.
        const members = team.members.filter(member => member.status !== 'removed')
        const results = await Promise.allSettled(members
          .map(member => runtime.kickMember(workspace, teamId, member.name, captain, signal, team)))
        for (const [index, result] of results.entries()) {
          if (result.status === 'rejected') {
            // v8 ignore next -- results is 1:1 with members, so the index always resolves
            const memberName = members[index]?.name ?? 'unknown'
            ctx.logger.warn(`patent-teams: kick of team ${teamId} member ${memberName} failed: ${String(result.reason)}`)
          }
        }
      })
    },

    async kickMember(workspace, teamId, memberName, suppliedCaptain, signal, snapshot) {
      return withKickTarget(ctx, config, workspace, teamId, suppliedCaptain, snapshot, async ({ stateRoot, team, captain }) => {
        const queueKey = `${stateRoot}\u0000${teamId}\u0000${memberName}`
        await serialize(queueKey, async () => {
          const member = team.members.find(candidate => candidate.name === memberName && candidate.status !== 'removed')
          if (member === undefined || !isMemberAvailable(ctx, member)) return
          // A registered-but-unspawned member starts here, inside its serialize
          // queue, so concurrent kicks produce exactly one first spawn; the
          // first prompt is the work that justified starting it.
          if (member.id === '') {
            if (!config.lazyMemberStart) return
            await lazyStartMember(ctx, config, runtime.trackMember.bind(runtime), workspace, teamId, memberName, captain, signal)
            return
          }

          if (await deliverMailboxFallback(ctx, {
            stateRoot,
            teamId: team.id,
            member,
            captain,
            signal: signal ?? new AbortController().signal,
            deliveryLeaseMs: config.deliveryLeaseMs,
          })) return

          // The snapshot is enough to skip an idle member with no candidate;
          // the claim path re-reads under the team lock before changing state.
          if (member.status === 'idle' && !hasDispatchCandidate(team, memberName)) return

          const ticket = await claimDispatchTicket(ctx, { stateRoot, teamId: team.id, memberName })
          if (ticket === undefined) return

          const accepted = await deliverToMember(
            ctx,
            captain,
            ticket.memberId,
            assignmentPrompt(ticket, config.stateDir, team.id),
            signal ?? new AbortController().signal,
          )
          if (accepted) return

          await rollbackFailedDispatch({ stateRoot, teamId: team.id, ticket })
        })
      })
    },

    trackMember(memberId, teamId, memberName) {
      memberIndex.set(memberId, { teamId, memberName })
    },

    untrackMember(memberId) {
      memberIndex.delete(memberId)
    },
  }


  installMemberStatusObserver(ctx, config, memberIndex, settling, runtime)
  return runtime
}

/**
 * Mirror agent status edges into member records and arm the settlement-aware
 * members-idle wakes: the idle edge opens the member's settling window, the
 * running edge closes it, and subagent/end — which the manager orders after
 * the settled completion notice — closes it and wakes the waiters.
 * @param ctx - registrant context carrying the agent registry listeners.
 * @param config - the scheduler's activity configuration.
 * @param memberIndex - the observed member-session index shared with kicks.
 * @param settling - the member ids mid-settlement, read through isSettling.
 * @param runtime - the scheduler runtime whose kickMember follows an idle edge.
 */
function installMemberStatusObserver(
  ctx: Context,
  config: SchedulerConfig,
  memberIndex: Map<string, { teamId: string; memberName: string } | null>,
  settling: Set<string>,
  runtime: TeamScheduler,
): void {
  /** Mirror one agent status edge into its member record and kick it idle. */
  const syncKnownMember = async (
    agent: Agent,
    status: AgentStatus,
    member: { teamId: string; memberName: string },
  ): Promise<void> => {
    const workspace = agent.session.header.cwd ?? process.cwd()
    const stateRoot = stateRootOf(workspace, config.stateDir)
    await withTeamLock(teamLockKey(stateRoot, member.teamId), async () => {
      const fresh = await readTeam(stateRoot, member.teamId)
      const current = fresh?.members.find(candidate => candidate.id === agent.id && candidate.status !== 'removed')
      if (fresh === undefined || current === undefined) return
      const next = status === 'running' ? 'working' : 'idle'
      if (current.status === next) return
      if (next === 'idle') settling.add(agent.id)
      else settling.delete(agent.id)
      current.status = next
      await writeTeam(stateRoot, fresh)
      config.activity.notify(fresh.id)
    })
    if (status === 'idle') await runtime.kickMember(workspace, member.teamId, member.memberName)
  }

  const syncMemberStatus = async (agent: Agent, status: AgentStatus): Promise<void> => {
    const cached = memberIndex.get(agent.id)
    if (cached !== undefined) {
      if (cached !== null) await syncKnownMember(agent, status, cached)
      return
    }
    const workspace = agent.session.header.cwd ?? process.cwd()
    const stateRoot = stateRootOf(workspace, config.stateDir)
    const located = await findTeamByParticipant(stateRoot, agent.id)
    if (located === undefined || located.captainSessionId === agent.id) {
      /* v8 ignore next -- a cached undefined entry only exists when the key is absent */
      if (!memberIndex.has(agent.id)) memberIndex.set(agent.id, null)
      return
    }
    /* v8 ignore start -- findTeamByParticipant only matches surviving members, so this guard and its return are defensive */
    const member = located.members.find(candidate => candidate.id === agent.id && candidate.status !== 'removed')
    if (member === undefined) {
      if (!memberIndex.has(agent.id)) memberIndex.set(agent.id, null)
      return
    }
    /* v8 ignore stop */
    const entry = { teamId: located.id, memberName: member.name }
    memberIndex.set(agent.id, entry)
    await syncKnownMember(agent, status, entry)
  }

  ctx.on('agent/status', ({ agent, status }) => {
    void syncMemberStatus(agent, status).catch((error: unknown) => {
      ctx.logger.warn(`patent-teams: member status scheduling failed for ${agent.id}: ${String(error)}`)
    })
  })

  // The completion notice splices into the captain's inbox before the manager
  // publishes subagent/end, so this edge is the earliest settlement-aware wake
  // the members-idle wait can trust.
  ctx.on('subagent/end', (info: SubagentRunEndInfo) => {
    const entry = memberIndex.get(info.id)
    if (entry === undefined || entry === null) return
    settling.delete(info.id)
    config.activity.notify(entry.teamId)
  })
}
