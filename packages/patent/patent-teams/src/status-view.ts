/**
 * Viewer-scoped status projection for `ctx.patentTeams.status`.
 *
 * The projection lives beside the Service Definition rather than inside it:
 * the service keeps the delegations and this module owns the mailbox paging
 * and task/member shaping. A captain sees a latest-message preview per member
 * and consumes only its own inbox; a member sees whole messages from its own
 * inbox in pages of ten, and only the page it was shown is acknowledged. Status
 * is a read: it never kicks the scheduler or wakes a member.
 * @module dsh-patent-teams/status-view
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { roleContract, workerDeliverables } from '@deepseek-ai/dsh-patent-workflow'
import { acknowledgeMailbox, readMailboxSnapshot, withMailboxLease } from './mailbox.ts'
import { memberActivity } from './members.ts'
import { CAPTAIN_KEY, unsatisfiedDependencies } from './state.ts'
import { taskBase } from './task-view.ts'
import { freshParticipant, participantTeam } from './team-access.ts'
import { teamLockKey, withTeamLock } from './team-lock.ts'
import type { PatentTeamsMemberInbox, PatentTeamsStatus, PatentTeamsStatusTask } from './service.ts'
import { summarizeTeam } from './run-summary.ts'
import type { TeamTask } from './types.ts'

/** Dependencies the status projection reads from the owning service. */
interface StatusViewHost {
  /** Plugin context: agent registry, logger, and event services. */
  readonly ctx: Context
  /** State directory name under the captain's workspace. */
  readonly stateDir: string
  /** Live-delivery lease before a claimed mailbox message is retried. */
  readonly deliveryLeaseMs: number
  /** Age after which a claimed/in-progress task whose member is not running is reported stale. */
  readonly staleTaskWarningMs: number
  /** Rejected quality-gate completions after which an unfinished task is reported. */
  readonly gateRejectionWarningThreshold: number
  /** Payload detail level; `compact` drops repeated static fields and shortens previews. */
  readonly detail: 'full' | 'compact'
  /** Whether the payload carries the run summary; it adds a wall-clock field, so the default read omits it. */
  readonly includeSummary: boolean
}

/**
 * Summarize a member's role contract for the status payload: its stance and
 * the flat list of required deliverable fields across its workers.
 * @param role - the member's SKILL role id.
 * @returns the summary, or undefined when the role is not registered.
 */
function contractSummary(role: string): { stance: string; deliverables: string } | undefined {
  const contract = roleContract(role)
  if (contract === undefined) return undefined
  return { stance: contract.stance, deliverables: workerDeliverables(role) }
}

/** Inputs the lifecycle warning projection reads beside the task list. */
export interface LifecycleWarningOptions {
  /** Age after which a claimed/in-progress task whose member is not running is reported stale. */
  readonly staleTaskWarningMs: number
  /** Rejected quality-gate completions after which an unfinished task is reported. */
  readonly gateRejectionWarningThreshold: number
  /** The projection's clock, injected so tests can pin the stale deadline. */
  readonly now: number
  /** Member name → live activity ('running' | 'idle' | 'ready'); a missing member is not running. */
  readonly activityByName: ReadonlyMap<string, string>
}

/**
 * Collect the tasks transitively blocked by a terminal (failed/cancelled)
 * task: anything whose dependencies cannot complete because an ancestor died.
 * @param tasks - the team's current tasks.
 * @returns the blocked task ids, excluding the terminal tasks themselves.
 */
function blockedDescendants(tasks: readonly TeamTask[]): Set<string> {
  const dead = new Set(tasks.filter(task => task.status === 'failed' || task.status === 'cancelled').map(task => task.id))
  if (dead.size === 0) return new Set()
  const blocked = new Set<string>()
  let grew = true
  while (grew) {
    grew = false
    for (const task of tasks) {
      if (dead.has(task.id) || blocked.has(task.id)) continue
      if (task.dependencies.some(dependency => dead.has(dependency) || blocked.has(dependency))) {
        blocked.add(task.id)
        grew = true
      }
    }
  }
  return blocked
}

/**
 * Tasks whose lifecycle state hides that they can move, plus tasks whose
 * silence hides that they cannot move: a captain-owned claim with complete
 * dependencies blocks its dependents; a ready pending task waits for a
 * scheduler dispatch that may never come; a failed/cancelled task silently
 * pins its whole downstream; a reassigning handoff may be stuck; an
 * assigned task whose member is not running and whose age exceeds the grace
 * is stale; and repeated quality-gate bounces mean the member is going in
 * circles. Pure projection: nothing here mutates state or wakes anyone.
 * @param tasks - the team's current tasks.
 * @param options - grace, threshold, clock, and live member activity.
 * @returns one human-readable warning per notable task.
 */
export function lifecycleWarningsFor(tasks: readonly TeamTask[], options: LifecycleWarningOptions): string[] {
  const warnings: string[] = []
  const blocked = blockedDescendants(tasks)
  for (const task of tasks) {
    if (task.status === 'failed' || task.status === 'cancelled') {
      warnings.push(`${task.id} (${task.subject}) is ${task.status}; its downstream work cannot proceed. Reassign it (patent_teams_reassign_task) to retry or cancel its dependents.`)
      continue
    }
    if (blocked.has(task.id)) {
      warnings.push(`${task.id} (${task.subject}) is blocked by a failed or cancelled dependency. Retry or cancel the upstream task first.`)
      continue
    }
    if (task.reassigning === true) {
      warnings.push(`${task.id} (${task.subject}) has an unfinished reassignment. Retry patent_teams_reassign_task to complete the handoff.`)
      continue
    }
    const depsReady = unsatisfiedDependencies([...tasks], task.dependencies).length === 0
    if (task.status === 'claimed' && task.assignee === 'captain' && depsReady) {
      warnings.push(`${task.id} (${task.subject}) is claimed by captain with its dependencies complete; complete it or reassign it.`)
      continue
    }
    if (task.status === 'pending' && depsReady) {
      warnings.push(`${task.id} (${task.subject}) is ready but still pending.`)
      continue
    }
    if (task.status === 'claimed' || task.status === 'in_progress') {
      const activity = task.assignee === undefined ? undefined : options.activityByName.get(task.assignee)
      if (activity !== 'running' && options.now - task.updatedAt > options.staleTaskWarningMs) {
        warnings.push(`${task.id} (${task.subject}) is ${task.status} but its member has not been running for a while; re-read status, wait for the scheduler, or reassign it.`)
      }
      const rejections = task.gateRejections ?? 0
      if (rejections >= options.gateRejectionWarningThreshold) {
        const feedback = task.gateFeedback === undefined ? '' : ` Last gate feedback: ${task.gateFeedback.failures.join('、') || task.gateFeedback.feedback}.`
        warnings.push(`${task.id} (${task.subject}) has been rejected by the quality gate ${rejections} times.${feedback}`)
      }
    }
  }
  return warnings
}

/**
 * The task's output entry: compact truncates the preview to 120 characters,
 * full to 300; absent output contributes no field.
 * @param output - the task's latest output text, when any.
 * @param detail - the payload detail level.
 * @returns the spreadable `output` field entry.
 */
function outputEntry(output: string | undefined, detail: 'full' | 'compact'): { output?: string } {
  if (output === undefined) return {}
  return { output: output.slice(0, detail === 'compact' ? 120 : 300) }
}

/**
 * Shape persisted tasks for the status payload: the base view plus attempt
 * bookkeeping and the optional contract, gate, and truncated-output projections.
 * @param tasks - the team's persisted tasks.
 * @returns the task rows of the status payload.
 */
function statusTaskEntries(tasks: readonly TeamTask[], detail: 'full' | 'compact'): PatentTeamsStatusTask[] {
  return tasks.map(task => ({
    ...taskBase(task),
    attempt: task.attempt ?? 0,
    attempt_id: task.attemptId ?? '',
    reassigning: task.reassigning === true,
    ...outputEntry(task.output, detail),
    ...task.worker !== undefined ? { worker: task.worker } : {},
    // The field list is static per worker contract; compact keeps only the verdict.
    ...(detail === 'compact' || task.contractFields === undefined) ? {} : { contract_fields: task.contractFields },
    ...task.contractValidation !== undefined
      ? {
        contract_validation: {
          valid: task.contractValidation.valid,
          missing_hard_fields: task.contractValidation.missingHardFields,
          degraded: task.contractValidation.degraded,
        },
      }
      : {},
    ...task.gateFeedback !== undefined
      ? { gate_feedback: task.gateFeedback }
      : {},
    ...task.gateRejections !== undefined
      ? { gate_rejections: task.gateRejections }
      : {},
  }))
}

/**
 * Build the viewer-scoped team snapshot.
 * @param host - the owning service's context, state directory, and lease.
 * @param agent - the calling captain or member.
 * @param signal - caller cancellation, checked before reading and before acknowledgement.
 * @returns the full status payload.
 */
export async function buildTeamStatus(
  host: StatusViewHost,
  agent: Agent,
  signal?: AbortSignal,
): Promise<PatentTeamsStatus> {
  signal?.throwIfAborted()
  const { stateRoot, team } = await participantTeam(agent, host.stateDir)
  signal?.throwIfAborted()
  const { team: fresh, identity } = await withTeamLock(
    teamLockKey(stateRoot, team.id),
    () => freshParticipant(stateRoot, team.id, agent.id),
  )
  const activity = await memberActivity(host.ctx, fresh.captainSessionId)
  const members = fresh.members
    .filter(member => member.status !== 'removed')
    .map((member) => {
      // The role contract is static per role, so the compact payload omits it.
      const summary = host.detail === 'compact' || member.role === undefined || member.role === ''
        ? undefined
        : contractSummary(member.role)
      return {
        name: member.name,
        role: member.role ?? '',
        provider: member.provider ?? '',
        model: member.model ?? '',
        reasoning_effort: member.reasoningEffort ?? '',
        status: member.status,
        // An empty id is the registered-but-not-yet-spawned lazy-start state.
        activity: member.id !== '' ? (activity.get(member.id) ?? 'unknown') : 'unspawned',
        ...summary !== undefined ? { role_contract: summary } : {},
      }
    })
  const tasks = statusTaskEntries(fresh.tasks, host.detail)
  const activityByName = new Map(fresh.members.map(member => [member.name, activity.get(member.id) ?? 'unknown']))
  const lifecycleWarnings = lifecycleWarningsFor(fresh.tasks, {
    staleTaskWarningMs: host.staleTaskWarningMs,
    gateRejectionWarningThreshold: host.gateRejectionWarningThreshold,
    now: Date.now(),
    activityByName,
  })
  const mailboxWarnings: string[] = []
  let mailboxWarningCount = 0
  const reportMalformed = (agentKey: string) => (lineNumber: number): void => {
    mailboxWarningCount += 1
    if (mailboxWarnings.length < 10) {
      mailboxWarnings.push(`${agentKey} mailbox line ${lineNumber}`)
    }
  }
  const captainSnapshot = identity.kind === 'captain'
    ? await readMailboxSnapshot(
      stateRoot,
      team.id,
      CAPTAIN_KEY,
      reportMalformed(CAPTAIN_KEY),
      host.deliveryLeaseMs,
    )
    : { unread: [], leased: [] }
  const captainInbox = captainSnapshot.unread
  const visibleCaptainInbox = captainInbox.slice(-10)
  const memberInboxes: Record<string, PatentTeamsMemberInbox> = {}
  let memberAcknowledged: string[] = []
  const visibleMembers = identity.kind === 'captain'
    ? members
    : members.filter(member => member.name === identity.name)
  for (const member of visibleMembers) {
    const { unread: messages, leased } = await readMailboxSnapshot(
      stateRoot,
      team.id,
      member.name,
      reportMalformed(member.name),
      host.deliveryLeaseMs,
    )
    if (messages.length === 0 && leased.length === 0) continue
    if (identity.kind === 'captain') {
      // The captain only previews a member's inbox; that member consumes it.
      const latest = messages[messages.length - 1]
      memberInboxes[member.name] = {
        count: messages.length,
        leased: leased.length,
        omitted: Math.max(messages.length - 1, 0),
        ...latest === undefined ? {} : { latest: latest.content.slice(0, 200) },
      }
      continue
    }
    // A member sees whole messages oldest-first and acknowledges exactly
    // those; any older page stays unread for the next status call.
    const visible = messages.slice(0, 10)
    memberAcknowledged = visible.map(message => message.id)
    memberInboxes[member.name] = {
      count: messages.length,
      leased: leased.length,
      omitted: messages.length - visible.length,
      messages: visible.map(message => ({
        from: message.from,
        content: message.content,
        ts: message.ts,
      })),
    }
  }
  const result = {
    team_id: team.id,
    team_name: team.name,
    description: team.description ?? '',
    viewer: identity.name,
    members,
    tasks,
    captain_inbox: visibleCaptainInbox.map(message => ({
      from: message.from,
      content: message.content,
      ts: message.ts,
    })),
    captain_inbox_omitted: captainInbox.length - visibleCaptainInbox.length,
    captain_inbox_leased: captainSnapshot.leased.length,
    member_inboxes: memberInboxes,
    mailbox_warnings: mailboxWarnings,
    mailbox_warning_count: mailboxWarningCount,
    lifecycle_warnings: lifecycleWarnings,
    // The summary is computed from the same locked snapshot as the task list,
    // and its wall-clock field keeps it opt-in so a plain read stays byte-stable.
    ...host.includeSummary ? { summary: summarizeTeam(fresh) } : {},
  }
  const acknowledged = identity.kind === 'captain'
    ? visibleCaptainInbox.map(message => message.id)
    : memberAcknowledged
  if (acknowledged.length > 0) {
    signal?.throwIfAborted()
    await withMailboxLease(
      stateRoot,
      team.id,
      identity.kind === 'captain' ? CAPTAIN_KEY : identity.name,
      key => acknowledgeMailbox(stateRoot, team.id, key, acknowledged),
    )
  }
  return result
}
