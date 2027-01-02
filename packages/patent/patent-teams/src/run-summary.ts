/**
 * Reproducible run summary projected from a team record.
 *
 * A pure projection over persisted task fields and the team's creation time:
 * no process timers, no mailbox or session-event counts (acknowledged messages
 * stay in the mailbox JSONL, so a message count would not be reproducible).
 * `wall_duration_ms` is wall-clock time from team creation to `now` — it
 * includes human-approval waits and is never an activity duration.
 * @module dsh-patent-teams/run-summary
 */

import type { TeamState } from './types.ts'

/** Aggregate run counters of one team, computable from the durable record alone. */
export interface TeamRunSummary {
  /** Every task ever created in the team (terminal or open). */
  readonly total_tasks: number
  readonly completed_tasks: number
  readonly failed_tasks: number
  readonly cancelled_tasks: number
  /** Tasks still pending, claimed, or in progress. */
  readonly open_tasks: number
  /** `completed_tasks / total_tasks`; 0 for an empty team. */
  readonly completion_ratio: number
  /** `completed / (total − cancelled)`; 0 when nothing survives cancellation. */
  readonly completion_ratio_excluding_cancelled: number
  /** Sum of every task's attempt generation (absent counts as 0). */
  readonly total_attempts: number
  /** Sum of every task's quality-gate rejection count (absent counts as 0). */
  readonly total_gate_rejections: number
  /** Wall-clock time from team creation to `now` in milliseconds; includes approval waits. */
  readonly wall_duration_ms: number
}

/**
 * Project one team record into its run summary.
 * @param state - the team record (active or archived).
 * @param options - the projection clock; defaults to the current time, injectable for reproducible tests.
 * @returns the aggregate counters.
 */
export function summarizeTeam(state: TeamState, options?: { now?: number }): TeamRunSummary {
  const tasks = state.tasks
  const total = tasks.length
  const completed = tasks.filter(task => task.status === 'completed').length
  const cancelled = tasks.filter(task => task.status === 'cancelled').length
  const divisor = total - cancelled
  return {
    total_tasks: total,
    completed_tasks: completed,
    failed_tasks: tasks.filter(task => task.status === 'failed').length,
    cancelled_tasks: cancelled,
    open_tasks: tasks.filter(task => task.status === 'pending'
      || task.status === 'claimed'
      || task.status === 'in_progress').length,
    completion_ratio: total === 0 ? 0 : completed / total,
    completion_ratio_excluding_cancelled: divisor === 0 ? 0 : completed / divisor,
    total_attempts: tasks.reduce((sum, task) => sum + (task.attempt ?? 0), 0),
    total_gate_rejections: tasks.reduce((sum, task) => sum + (task.gateRejections ?? 0), 0),
    wall_duration_ms: (options?.now ?? Date.now()) - state.createdAt,
  }
}
