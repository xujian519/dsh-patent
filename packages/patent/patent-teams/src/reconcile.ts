/**
 * Cold-recovery reconciliation for persisted teams.
 *
 * A process restart leaves two kinds of state a fresh process cannot infer:
 * a `reassigning` handoff whose quiescence never settled (its `activeHandoffs`
 * entry died with the process), and open tasks owned by members whose records
 * are gone. `patent_teams_status` and `patent_teams_wait` stay read-only, so
 * recovery runs through this module: clean the leftovers under the team lock,
 * then hand the team to the scheduler for one dispatch pass. A handoff still
 * tracked in this process is never touched. Cleanup never opens a new attempt;
 * the scheduler's next claim opens one when a member actually takes the task.
 * @module dsh-patent-teams/reconcile
 */

import { isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentStatus } from '@deepseek-ai/dsh-agent'
import { CAPTAIN_KEY, invalidateTaskAttempt, listTeams, readTeam, writeTeam } from './state.ts'
import { hasActiveHandoff } from './task-ops.ts'
import { stateRootOf, teamLockKey, withTeamLock } from './team-lock.ts'
import type { TeamScheduler } from './scheduler.ts'
import type { TeamMember, TeamState } from './types.ts'

/** Dependencies the reconciliation reads from the owning service. */
export interface ReconcileHost {
  /** Plugin context: agent registry and logger. */
  readonly ctx: Context
  /** State directory name the service is configured with. */
  readonly stateDir: string
  /** The installed scheduler, used for the post-clean dispatch pass. */
  readonly scheduler: TeamScheduler
}

/** What one reconcile pass changed. */
export interface ReconcileResult {
  /** Task ids whose dead-process reassignment flag was cleared. */
  readonly clearedHandoffs: string[]
  /** Task ids returned to the shared pool because their owner is gone. */
  readonly returnedToPool: string[]
}

/** The live member record for an assignee, or undefined for captain/gone members. */
function assigneeMember(team: TeamState, assignee: string | undefined): TeamMember | undefined {
  if (assignee === undefined || assignee === CAPTAIN_KEY) return undefined
  return team.members.find(member => member.name === assignee)
}

/**
 * Clean one team's cold-recovery leftovers and run one dispatch pass. Idempotent:
 * a second pass finds no flags left to clear, and the post-clean kick only
 * dispatches through the scheduler's existing availability and claim checks.
 * @param host - the reconciliation dependencies.
 * @param workspace - the team's workspace (only consulted for a relative stateDir).
 * @param teamId - the team to reconcile.
 * @returns what the cleanup changed; an unknown team reports no changes.
 */
export async function reconcileTeam(host: ReconcileHost, workspace: string, teamId: string): Promise<ReconcileResult> {
  const stateRoot = stateRootOf(workspace, host.stateDir)
  const result = await withTeamLock(teamLockKey(stateRoot, teamId), async (): Promise<ReconcileResult> => {
    const fresh = await readTeam(stateRoot, teamId)
    if (fresh === undefined) return { clearedHandoffs: [], returnedToPool: [] }
    const clearedHandoffs: string[] = []
    const returnedToPool: string[] = []
    for (const task of fresh.tasks) {
      // A handoff this process is still settling keeps its flag; a persisted
      // flag outside the set was left behind when a process died mid-handoff.
      if (task.reassigning === true && (task.handoffId === undefined || !hasActiveHandoff(task.handoffId))) {
        task.reassigning = false
        delete task.handoffId
        task.status = 'pending'
        // Keep a directed assignee only while that member still exists; a gone
        // member's direction returns the task to the shared pool.
        if (assigneeMember(fresh, task.assignee)?.status === 'removed') delete task.assignee
        task.updatedAt = Date.now()
        clearedHandoffs.push(task.id)
        continue
      }
      // A claimed or in-progress task whose owner is gone cannot present its
      // capability; invalidate it back to the pool so a live member claims it.
      const owner = assigneeMember(fresh, task.assignee)
      if ((task.status === 'claimed' || task.status === 'in_progress')
        && task.assignee !== undefined
        && task.assignee !== CAPTAIN_KEY
        && (owner === undefined || owner.status === 'removed')) {
        invalidateTaskAttempt(task)
        delete task.handoffId
        task.updatedAt = Date.now()
        returnedToPool.push(task.id)
      }
    }
    if (clearedHandoffs.length > 0 || returnedToPool.length > 0) await writeTeam(stateRoot, fresh)
    return { clearedHandoffs, returnedToPool }
  })
  // One dispatch pass after the cleanup; a captain that is not live yet skips it.
  await host.scheduler.kickTeam(workspace, teamId)
  return result
}

/** One team a mount sweep cleaned, awaiting its captain's cold resume. */
interface ColdCandidate {
  readonly teamId: string
  readonly captainSessionId: string
}

/**
 * Reconcile every persisted team once at plugin mount, then arm each team for
 * its captain's first live turn: when that session starts running, one more
 * reconcile runs (and kicks) so recovered tasks dispatch without the captain
 * having to mutate anything first. Only an absolute state root can be swept at
 * mount — a relative one has no workspace yet. The sweep never fails the mount.
 * @param ctx - the plugin context (agent registry, logger, event effects).
 * @param host - the reconciliation dependencies.
 */
export function reconcileOnMount(ctx: Context, host: ReconcileHost): void {
  if (!isAbsolute(host.stateDir)) return
  const stateRoot = stateRootOf('', host.stateDir)
  void (async () => {
    const candidates: ColdCandidate[] = []
    for (const team of await listTeams(stateRoot)) {
      try {
        await reconcileTeam(host, '', team.id)
        candidates.push({ teamId: team.id, captainSessionId: team.captainSessionId })
      } catch (error: unknown) {
        ctx.logger.warn(`patent-teams: mount reconcile of team ${team.id} failed: ${String(error)}`)
      }
    }
    if (candidates.length > 0) armColdResumeTrigger(ctx, host, candidates)
  })().catch((error: unknown) => {
    ctx.logger.warn(`patent-teams: mount reconcile sweep failed: ${String(error)}`)
  })
}

/**
 * Fire one reconcile the first time each swept team's captain session goes
 * live in this process. Armed once and disarmed on fire, so steady-state
 * captain turns never trigger recovery kicks.
 * @param ctx - the plugin context the status listener registers on.
 * @param host - the reconciliation dependencies.
 * @param candidates - the teams armed by the mount sweep.
 */
function armColdResumeTrigger(ctx: Context, host: ReconcileHost, candidates: readonly ColdCandidate[]): void {
  const armed = new Map(candidates.map(candidate => [candidate.captainSessionId, candidate.teamId]))
  ctx.on('agent/status', ({ agent, status }: { agent: Agent; status: AgentStatus }) => {
    if (status !== 'running') return
    const teamId = armed.get(agent.id)
    if (teamId === undefined) return
    armed.delete(agent.id)
    // v8 ignore next -- detached test sessions always carry cwd; the fallback serves only live headers without one
    const workspace = agent.session.header.cwd ?? process.cwd()
    void reconcileTeam(host, workspace, teamId).catch((error: unknown) => {
      ctx.logger.warn(`patent-teams: cold-resume reconcile of team ${teamId} failed: ${String(error)}`)
    })
  })
}
