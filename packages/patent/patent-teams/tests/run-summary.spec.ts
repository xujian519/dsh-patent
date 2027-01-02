// The run summary is a reproducible projection: every counter must be
// computable from the durable record alone, with the clock injected.
import { describe, expect, it } from 'vitest'
import { summarizeTeam } from '../src/run-summary.ts'
import type { TeamState, TeamTask } from '../src/types.ts'

const NOW = 2_000_000

function task(overrides: Partial<TeamTask> & Pick<TeamTask, 'id' | 'status'>): TeamTask {
  return {
    subject: `subject-${overrides.id}`,
    dependencies: [],
    createdAt: 0,
    updatedAt: NOW,
    ...overrides,
  }
}

function team(tasks: TeamTask[], createdAt = 1_000_000): TeamState {
  return {
    name: 'Alpha',
    id: 'alpha',
    captainSessionId: 'captain-1',
    createdAt,
    members: [],
    tasks,
    taskSeq: tasks.length,
  }
}

describe('summarizeTeam', () => {
  it('counts every status bucket and both completion ratios', () => {
    const summary = summarizeTeam(team([
      task({ id: 't1', status: 'completed', attempt: 2, gateRejections: 3 }),
      task({ id: 't2', status: 'completed', attempt: 1, gateRejections: 1 }),
      task({ id: 't3', status: 'failed', attempt: 2 }),
      task({ id: 't4', status: 'cancelled' }),
      task({ id: 't5', status: 'pending' }),
      task({ id: 't6', status: 'claimed', attempt: 1 }),
      task({ id: 't7', status: 'in_progress', attempt: 3, gateRejections: 2 }),
    ]), { now: NOW })
    expect(summary).toEqual({
      total_tasks: 7,
      completed_tasks: 2,
      failed_tasks: 1,
      cancelled_tasks: 1,
      open_tasks: 3,
      completion_ratio: 2 / 7,
      completion_ratio_excluding_cancelled: 2 / 6,
      total_attempts: 9,
      total_gate_rejections: 6,
      wall_duration_ms: NOW - 1_000_000,
    })
  })

  it('treats an empty team and missing counters as zero without dividing by zero', () => {
    expect(summarizeTeam(team([]), { now: NOW })).toEqual({
      total_tasks: 0,
      completed_tasks: 0,
      failed_tasks: 0,
      cancelled_tasks: 0,
      open_tasks: 0,
      completion_ratio: 0,
      completion_ratio_excluding_cancelled: 0,
      total_attempts: 0,
      total_gate_rejections: 0,
      wall_duration_ms: NOW - 1_000_000,
    })
    const allCancelled = summarizeTeam(team([
      task({ id: 't1', status: 'cancelled' }),
      task({ id: 't2', status: 'cancelled' }),
    ]), { now: NOW })
    expect(allCancelled.completion_ratio_excluding_cancelled).toBe(0)
  })
})
