/**
 * Team-side member lifecycle: admit a member and retire one.
 *
 * A member is a durable continuable subagent whose session id is recorded in
 * the team file. Both operations run their slow half (route resolution, child
 * spawn, interrupt, quiescence) outside the team lock so one member operation
 * never stalls the team's other tools, and revalidate admission and persistence
 * inside the lock so a concurrent race loses cleanly.
 * @module dsh-patent-teams/member-runtime
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import { appendTeamEvent, captainSessionOf } from './events.ts'
import { PatentTeamsTeamId } from './ids.ts'
import {
  interruptMember,
  resolveMemberLlmSelection,
  waitForMemberIdle,
} from './members.ts'
import { kickAfterPersist, type TeamScheduler } from './scheduler.ts'
import type { RoleModelRoute } from './service.ts'
import { CAPTAIN_KEY, invalidateTaskAttempt, recordRetiredMemberIds, writeTeam } from './state.ts'
import { captainTeam, freshCaptainTeam, requireAddableMember, requireMember } from './team-access.ts'
import type { TeamActivity } from './team-activity.ts'
import { sanitizeKey, teamLockKey, withTeamLock } from './team-lock.ts'
import type { TeamMember, TeamState } from './types.ts'

/**
 * The service-side dependencies the member lifecycle operations run against.
 *
 * The owning service projects its resolved configuration into these fields, so
 * this module reads only the knobs a member operation actually consults.
 */
export interface MemberOpsHost {
  /** Plugin context: event records, the agent registry, and the subagent provider. */
  readonly ctx: Context
  /** State directory name under the captain's workspace. */
  readonly stateDir: string
  /**
   * Optional deployment-wide member model override, applied at registration when
   * the member call names no model of its own; the lazy spawn replays the
   * persisted route.
   */
  readonly memberModel?: string
  /** Per-role default routes consulted when the member call names no route of its own. */
  readonly roleModelRoutes: Record<string, RoleModelRoute>
  /** Team size cap (members). */
  readonly maxMembers: number
  /** Scheduler that dispatches work the roster change leaves ready. */
  readonly scheduler: TeamScheduler
  /** Waiter registry woken after each committed roster change. */
  readonly activity: TeamActivity
}

/** Arguments of one `patent_teams_add_member` call. */
export interface AddMemberArgs {
  name: string
  role?: string
  provider?: string
  model?: string
  reasoning_effort?: string
}

/** The registered member's identity and its resolved route. */
export interface AddMemberResult {
  member_name: string
  /** The child session id; empty until the member's first lazy dispatch spawns it. */
  member_id: string
  provider: string
  model: string
  reasoning_effort?: string
  status: string
}

/** The outcome of removing one member. */
export interface RemoveMemberResult {
  member_name: string
  status: string
  requeued_tasks: string[]
}

/** The admission one spawn must prove again before its roster write lands. */
interface MemberAdmission {
  /** Caller-supplied name, for error text. */
  rawName: string
  /** Sanitized member key. */
  memberKey: string
  /** Configured team size cap. */
  maxMembers: number
  /** Role id the member will carry, when the captain supplied one. */
  role?: string
}

/**
 * Re-read fresh team state and re-validate that this name may still be added.
 *
 * Admission runs before the spawn and again before the persist, so a
 * concurrent winner is still rejected after its loser has already spawned.
 * @param stateRoot - the workspace's team-state root.
 * @param teamId - the team being mutated.
 * @param captainId - the calling captain's session id.
 * @param admission - the name and cap this add must satisfy.
 * @returns the fresh team record.
 */
async function freshAdmitted(
  stateRoot: string,
  teamId: string,
  captainId: string,
  admission: MemberAdmission,
): Promise<TeamState> {
  const fresh = await freshCaptainTeam(stateRoot, teamId, captainId)
  requireAddableMember(fresh, admission.rawName, admission.memberKey, admission.maxMembers, admission.role)
  return fresh
}

/**
 * Register a durable member without spawning it (lazy start). By default it
 * snapshots the captain's current LLM route and effort onto the record; supply
 * provider/model only for an explicitly requested role-specific route. The
 * member persists with an empty session id and spawns when the scheduler first
 * has work for it (a ready task or undelivered mail), so an idle member never
 * burns a welcome turn. The `member-added` event rides that first spawn,
 * because only then does the member have a real child session id to carry.
 * @param host - the owning service's member-lifecycle dependencies.
 * @param agent - the calling captain.
 * @param args - member name, role, optional route/effort.
 * @param signal - caller cancellation, forwarded to route resolution.
 * @returns the registered member's identity; `member_id` is empty until the first dispatch starts the member.
 */
export async function addMember(
  host: MemberOpsHost,
  agent: Agent,
  args: AddMemberArgs,
  signal: AbortSignal,
): Promise<AddMemberResult> {
  const { workspace, stateRoot, team } = await captainTeam(agent, host.stateDir)
  const memberName = args.name.trim()
  if (memberName === '') throw new Error('member name must not be empty')
  const memberKey = sanitizeKey(memberName)
  if (memberKey === CAPTAIN_KEY) {
    throw new Error(`member name "${args.name}" is reserved for the captain`)
  }
  const admission: MemberAdmission = {
    rawName: args.name,
    memberKey,
    maxMembers: host.maxMembers,
    ...args.role === undefined ? {} : { role: args.role },
  }
  // Route priority: the member call's explicit route wins, then the role's
  // configured default, then the deployment-wide member model, then the
  // captain's current route (resolved inside resolveMemberLlmSelection).
  const roleRoute = args.role === undefined ? undefined : host.roleModelRoutes[args.role]
  const routeProvider = args.provider ?? roleRoute?.provider
  const routeModel = args.model ?? roleRoute?.model
  const routeEffort = args.reasoning_effort ?? roleRoute?.reasoningEffort
  const selection = await resolveMemberLlmSelection(host.ctx, agent, {
    ...routeProvider !== undefined ? { provider: routeProvider } : {},
    ...routeModel !== undefined ? { model: routeModel } : {},
    ...host.memberModel === undefined ? {} : { defaultModel: host.memberModel },
    ...routeEffort !== undefined ? { reasoningEffort: routeEffort } : {},
  }, signal)
  const member: TeamMember = {
    id: '',
    name: memberName,
    ...args.role === undefined ? {} : { role: args.role },
    provider: selection.provider,
    model: selection.model,
    ...selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort },
    joinedAt: Date.now(),
    status: 'idle',
  }
  const created = await withTeamLock(teamLockKey(stateRoot, team.id), async () => {
    const fresh = await freshAdmitted(stateRoot, team.id, agent.id, admission)
    fresh.members.push(member)
    await writeTeam(stateRoot, fresh)
    host.activity.notify(fresh.id)
    return {
      member_name: member.name,
      member_id: member.id,
      provider: selection.provider,
      model: selection.model,
      ...selection.reasoningEffort === undefined
        ? {}
        : { reasoning_effort: selection.reasoningEffort },
      status: member.status,
    }
  })
  // The kick decides whether work already exists for this member; if so the
  // lazy start runs right away, otherwise no child is spawned at all.
  await kickAfterPersist(host.ctx, `dispatch after adding member ${created.member_name}`, () =>
    host.scheduler.kickMember(workspace, team.id, created.member_name, agent, signal))
  return created
}

/**
 * Remove a member safely: revoke its current attempts, return all unfinished
 * owned tasks to the shared pending pool, interrupt its live turn, and mark
 * it removed.
 * @param host - the owning service's member-lifecycle dependencies.
 * @param agent - the calling captain.
 * @param name - member name to remove.
 * @param signal - caller cancellation, forwarded to quiescence waits.
 * @returns the removed member and requeued task ids.
 */
export async function removeMember(
  host: MemberOpsHost,
  agent: Agent,
  name: string,
  signal: AbortSignal,
): Promise<RemoveMemberResult> {
  const { workspace, stateRoot, team } = await captainTeam(agent, host.stateDir)
  const revoked = await withTeamLock(teamLockKey(stateRoot, team.id), async () => {
    const fresh = await freshCaptainTeam(stateRoot, team.id, agent.id)
    const member = requireMember(fresh, name)
    const requeued: string[] = []
    for (const task of fresh.tasks) {
      if (task.assignee !== member.name) continue
      // 终态任务不再复活：cancelled/failed 在状态机里没有出边，把成员移除当成重开
      // 会静默撤销队长的取消决定并让任务被重新派发。
      if (task.status === 'completed' || task.status === 'failed' || task.status === 'cancelled') continue
      invalidateTaskAttempt(task)
      task.reassigning = false
      requeued.push(task.id)
    }
    member.status = 'removed'
    await writeTeam(stateRoot, fresh)
    // The event carries a real child session id; a member that never spawned
    // has none, and its removal leaves no session-event trace to fold.
    if (member.id !== '') {
      appendTeamEvent(host.ctx, captainSessionOf(host.ctx, SessionId(fresh.captainSessionId), agent.session), 'patent-teams/member-removed', {
        teamId: PatentTeamsTeamId(fresh.id),
        memberId: SessionId(member.id),
      })
    }
    host.activity.notify(fresh.id)
    return { member: { ...member }, requeued }
  })
  if (revoked.member.id !== '') {
    host.scheduler.untrackMember(revoked.member.id)
    try {
      await recordRetiredMemberIds(stateRoot, [revoked.member.id])
    } catch (error: unknown) {
      host.ctx.logger.warn(`patent-teams: failed to retire member ${revoked.member.id} after removal: ${String(error)}`)
    }
    interruptMember(host.ctx, agent, revoked.member.id)
    try {
      await waitForMemberIdle(host.ctx, revoked.member, signal)
    } catch (error: unknown) {
      // The removal is already durable and cannot be undone by a retry; surface
      // the wait failure as a warning so the caller does not get a misleading
      // second error ("no active member") on retry.
      host.ctx.logger.warn(`patent-teams: member ${revoked.member.name} did not quiesce cleanly after removal: ${String(error)}`)
    }
  }
  await kickAfterPersist(host.ctx, `dispatch after removing member ${revoked.member.name}`, () =>
    host.scheduler.kickTeam(workspace, team.id, agent, signal))
  return {
    member_name: revoked.member.name,
    status: revoked.member.status,
    requeued_tasks: revoked.requeued,
  }
}
