// The task-graph validator is the one rule set behind both structured team
// creation and the repository's scenario-table gate, so a rule change here
// changes what authors may declare everywhere; each violation must come back
// named, and a cycle must report the path that closes it.
import { describe, expect, it } from 'vitest'
import { validateTaskGraph, type TaskGraphNode } from '../src/task-dag.ts'

describe('validateTaskGraph', () => {
  it('accepts a well-formed graph and reports nothing', () => {
    const nodes: TaskGraphNode[] = [
      { id: 't1' },
      { id: 't2', dependencies: ['t1'], assignee: '检索员' },
      { id: 't2a', dependencies: ['t2'], assignee: 'captain' },
    ]
    expect(validateTaskGraph(nodes, new Set(['检索员', 'captain']))).toEqual([])
  })

  it('rejects empty and duplicate task ids, naming the duplicate', () => {
    const problems = validateTaskGraph([
      { id: 't1' },
      { id: '  ' },
      { id: 't1', dependencies: [] },
    ])
    expect(problems).toContainEqual({ message: '任务 id 不能为空' })
    expect(problems).toContainEqual({ taskId: 't1', message: '任务 id "t1" 重复' })
  })

  it('rejects unknown and self dependencies without inventing cycle edges from them', () => {
    const problems = validateTaskGraph([
      { id: 't1', dependencies: ['t1', 'ghost'] },
      { id: 't2', dependencies: ['t1'] },
    ])
    expect(problems).toContainEqual({ taskId: 't1', message: '任务 "t1" 依赖自身' })
    expect(problems).toContainEqual({ taskId: 't1', message: '任务 "t1" 的依赖 "ghost" 不存在' })
    expect(problems).not.toContainEqual(expect.objectContaining({ message: expect.stringContaining('成环') }))
  })

  it('reports each dependency cycle once with the closing path', () => {
    const two = validateTaskGraph([
      { id: 't1', dependencies: ['t2'] },
      { id: 't2', dependencies: ['t1'] },
    ])
    expect(two).toHaveLength(1)
    expect(two[0]?.message).toBe('任务依赖成环：t1 → t2 → t1')

    const three = validateTaskGraph([
      { id: 't1', dependencies: ['t3'] },
      { id: 't2', dependencies: ['t1'] },
      { id: 't3', dependencies: ['t2'] },
    ])
    expect(three).toHaveLength(1)
    expect(three[0]?.message).toMatch(/t1 → t3|t2 → t1|t3 → t2/)

    // The same cycle entered from several nodes stays one report.
    const revisited = validateTaskGraph([
      { id: 't1', dependencies: ['t2'] },
      { id: 't2', dependencies: ['t1'] },
      { id: 't3', dependencies: ['t2'] },
    ])
    expect(revisited).toHaveLength(1)
  })

  it('rejects assignees outside the allowed set and skips the check when no set is given', () => {
    const nodes: TaskGraphNode[] = [{ id: 't1', assignee: '幽灵' }]
    const withSet = validateTaskGraph(nodes, new Set(['检索员', 'captain']))
    expect(withSet).toContainEqual({ taskId: 't1', message: '任务 "t1" 的负责人 "幽灵" 不在允许名单中' })
    expect(validateTaskGraph(nodes)).toEqual([])
  })
})
