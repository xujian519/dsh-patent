// lifecycle_warnings is the captain's only signal that a team is quietly stuck
// (failed upstream, stale claims, gate circles), so each warning class needs a
// pinned-clock test and each non-warning class a silence test.
import { describe, expect, it } from 'vitest'
import { lifecycleWarningsFor, type LifecycleWarningOptions } from '../src/status-view.ts'
import type { TeamTask } from '../src/types.ts'

const NOW = 1_000_000

function task(overrides: Partial<TeamTask> & Pick<TeamTask, 'id' | 'status'>): TeamTask {
  return {
    subject: `subject-${overrides.id}`,
    dependencies: [],
    createdAt: 0,
    updatedAt: NOW,
    ...overrides,
  }
}

function options(overrides: Partial<LifecycleWarningOptions> = {}): LifecycleWarningOptions {
  return {
    staleTaskWarningMs: 60_000,
    gateRejectionWarningThreshold: 3,
    now: NOW,
    activityByName: new Map([['A', 'idle']]),
    ...overrides,
  }
}

describe('lifecycleWarningsFor', () => {
  it('names a failed or cancelled task and points at reassignment', () => {
    const warnings = lifecycleWarningsFor([
      task({ id: 't1', status: 'failed' }),
      task({ id: 't2', status: 'cancelled' }),
    ], options())
    expect(warnings.some(warning => warning.startsWith('t1 ') && warning.includes('is failed'))).toBe(true)
    expect(warnings.some(warning => warning.startsWith('t2 ') && warning.includes('is cancelled'))).toBe(true)
    expect(warnings.every(warning => warning.includes('patent_teams_reassign_task'))).toBe(true)
  })

  it('warns the whole transitive downstream of a dead task, once per task', () => {
    const warnings = lifecycleWarningsFor([
      task({ id: 't1', status: 'failed' }),
      task({ id: 't2', status: 'pending', dependencies: ['t1'] }),
      task({ id: 't3', status: 'pending', dependencies: ['t2'] }),
      task({ id: 't4', status: 'pending', dependencies: ['t1'] }),
    ], options())
    const blocked = warnings.filter(warning => warning.includes('blocked by a failed or cancelled dependency'))
    expect(blocked.map(warning => warning.slice(0, 2)).sort()).toEqual(['t2', 't3', 't4'])
    // The dead task itself gets the terminal warning, not the blocked one.
    expect(warnings.filter(warning => warning.startsWith('t1 ')).every(warning => warning.includes('is failed'))).toBe(true)
  })

  it('stays silent on a pending or captain-claimed task whose dependencies are not complete', () => {
    const warnings = lifecycleWarningsFor([
      task({ id: 't1', status: 'in_progress' }),
      task({ id: 't2', status: 'pending', dependencies: ['t1'] }),
      task({ id: 't3', status: 'claimed', assignee: 'captain', dependencies: ['t2'] }),
    ], options())
    expect(warnings).toEqual([])
  })

  it('warns a ready pending task and a captain claim with complete dependencies', () => {
    const warnings = lifecycleWarningsFor([
      task({ id: 't1', status: 'completed' }),
      task({ id: 't2', status: 'pending', dependencies: ['t1'] }),
      task({ id: 't3', status: 'claimed', assignee: 'captain', dependencies: ['t1'] }),
    ], options())
    expect(warnings).toContainEqual(expect.stringContaining('t2 (subject-t2) is ready but still pending.'))
    expect(warnings).toContainEqual(expect.stringContaining('t3 (subject-t3) is claimed by captain'))
  })

  it('warns an unfinished reassignment instead of any status-specific warning', () => {
    const warnings = lifecycleWarningsFor([
      task({ id: 't1', status: 'claimed', assignee: 'A', reassigning: true, updatedAt: NOW - 10 * 60_000 }),
    ], options())
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('has an unfinished reassignment')
    // The stale branch must not also fire for the same task.
    expect(warnings[0]).not.toContain('has not been running')
  })

  it('reports a stale claim only after the grace passes and only when the member is not running', () => {
    const stale = task({ id: 't1', status: 'claimed', assignee: 'A', updatedAt: NOW - 60_001 })
    const fresh = task({ id: 't2', status: 'claimed', assignee: 'A', updatedAt: NOW - 59_999 })
    const warnings = lifecycleWarningsFor([stale, fresh], options())
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('t1 (subject-t1) is claimed but its member has not been running')
    // The grace boundary itself is not stale (strictly older than the grace warns).
    expect(lifecycleWarningsFor([
      task({ id: 't1', status: 'claimed', assignee: 'A', updatedAt: NOW - 60_000 }),
    ], options())).toEqual([])
    // A member whose activity says running is never stale.
    const running = task({ id: 't3', status: 'in_progress', assignee: 'A', updatedAt: NOW - 10 * 60_000 })
    expect(lifecycleWarningsFor([running], options({
      activityByName: new Map([['A', 'running']]),
    }))).toEqual([])
    // An unknown member is not running, so it can go stale.
    const stranger = task({ id: 't4', status: 'in_progress', assignee: 'ghost', updatedAt: NOW - 60_001 })
    expect(lifecycleWarningsFor([stranger], options())).toHaveLength(1)
  })

  it('stays silent on a blocked-deadbranch task whose own dependencies are complete', () => {
    // A dead branch must not flag a task whose dependencies all completed: the
    // some() false path only runs when the dead set is non-empty.
    const warnings = lifecycleWarningsFor([
      task({ id: 't0', status: 'completed' }),
      task({ id: 't1', status: 'failed' }),
      task({ id: 't2', status: 'pending', dependencies: ['t0'] }),
    ], options())
    expect(warnings.some(warning => warning.includes('blocked by a failed or cancelled dependency'))).toBe(false)
  })

  it('reports gate rejections at the threshold with the recorded feedback', () => {
    const atThreshold = task({
      id: 't1',
      status: 'in_progress',
      assignee: 'A',
      gateRejections: 3,
      gateFeedback: { score: 0.4, satisfied: false, failures: ['missing 图面说明'], feedback: '补全附图' },
    })
    const below = task({ id: 't2', status: 'claimed', assignee: 'A', gateRejections: 2 })
    const noFeedback = task({ id: 't3', status: 'claimed', assignee: 'A', gateRejections: 3 })
    const warnings = lifecycleWarningsFor([atThreshold, below, noFeedback], options())
    expect(warnings.some(warning => warning.startsWith('t1 ') && warning.includes('rejected by the quality gate 3 times') && warning.includes('missing 图面说明'))).toBe(true)
    expect(warnings.some(warning => warning.startsWith('t3 ') && warning.includes('rejected by the quality gate 3 times') && !warning.includes('Last gate feedback'))).toBe(true)
    expect(warnings.some(warning => warning.startsWith('t2 '))).toBe(false)
    // A completed task keeps its rejection history but is done: no warning.
    const done = task({ id: 't4', status: 'completed', gateRejections: 5 })
    expect(lifecycleWarningsFor([done], options())).toEqual([])
  })

  it('falls back to the gate feedback text when the failure list is empty', () => {
    const emptyFailures = task({
      id: 't1',
      status: 'in_progress',
      assignee: 'A',
      gateRejections: 3,
      gateFeedback: { score: 0.4, satisfied: false, failures: [], feedback: '补全附图' },
    })
    const warnings = lifecycleWarningsFor([emptyFailures], options())
    expect(warnings.some(warning => warning.startsWith('t1 ') && warning.includes('补全附图'))).toBe(true)
  })

  it('never warns completed tasks', () => {
    const warnings = lifecycleWarningsFor([
      task({ id: 't1', status: 'completed', assignee: 'A', updatedAt: NOW - 10 * 60_000 }),
    ], options())
    expect(warnings).toEqual([])
  })
})
