/**
 * Shared task-graph validation for a team's task set.
 *
 * Two consumers enforce the same rules and must not drift: structured team
 * creation (one `create` call carrying members and tasks, which can declare
 * the whole graph at once) and the repository's scenario-table gate
 * (`scripts/verify-patent-team-roster.ts`, which holds the shipped skill's
 * task tables to the same rules). The validator is a pure function over
 * already-parsed nodes and reports every violation, so each caller decides
 * how to surface the problems.
 */

/** One task node as the validator sees it. */
export interface TaskGraphNode {
  /** Task id, non-empty and unique within the graph. */
  id: string
  /** Ids this task waits on; each must name another node in the graph. */
  dependencies?: readonly string[]
  /** Member name the task is directed at, or a captain alias the caller allows. */
  assignee?: string
}

/** One rule violation, naming the task that triggered it when there is one. */
export interface TaskGraphProblem {
  /** Id of the offending node; absent when no single node is at fault. */
  taskId?: string
  /** The violated rule, phrased for a reader of the source list. */
  message: string
}

/**
 * Validate one task graph: ids present and unique, every dependency declared
 * by another node, no self-dependency, no dependency cycle, and every
 * assignee inside `allowedAssignees` when that set is given. Dependencies
 * that name an unknown node do not enter the cycle graph, so a missing
 * dependency is reported once instead of also corrupting cycle detection.
 * @param nodes - the tasks to validate, in declaration order.
 * @param allowedAssignees - assignee names the graph may use, captain alias included by the caller; omit to skip assignee checks.
 * @returns one entry per violation; empty when the graph is valid.
 */
export function validateTaskGraph(
  nodes: readonly TaskGraphNode[],
  allowedAssignees?: ReadonlySet<string>,
): TaskGraphProblem[] {
  const problems: TaskGraphProblem[] = []
  const ids = new Set<string>()
  for (const node of nodes) {
    const id = node.id.trim()
    if (id === '') {
      problems.push({ message: '任务 id 不能为空' })
      continue
    }
    if (ids.has(id)) {
      problems.push({ taskId: id, message: `任务 id "${id}" 重复` })
      continue
    }
    ids.add(id)
  }

  const edges = new Map<string, readonly string[]>()
  for (const node of nodes) {
    const id = node.id.trim()
    if (id === '' || !ids.has(id)) continue
    const resolvable: string[] = []
    for (const dependency of node.dependencies ?? []) {
      if (dependency === id) {
        problems.push({ taskId: id, message: `任务 "${id}" 依赖自身` })
        continue
      }
      if (!ids.has(dependency)) {
        problems.push({ taskId: id, message: `任务 "${id}" 的依赖 "${dependency}" 不存在` })
        continue
      }
      resolvable.push(dependency)
    }
    edges.set(id, resolvable)
    if (allowedAssignees !== undefined && node.assignee !== undefined && !allowedAssignees.has(node.assignee)) {
      problems.push({ taskId: id, message: `任务 "${id}" 的负责人 "${node.assignee}" 不在允许名单中` })
    }
  }
  problems.push(...dependencyCycles(edges))
  return problems
}

/**
 * Find dependency cycles among resolvable edges, reporting each cycle once
 * with its member path (`a → b → a`) so the author can see where to cut.
 * @param edges - task id to its resolvable dependencies.
 * @returns one entry per distinct cycle; empty when the graph is acyclic.
 */
function dependencyCycles(edges: ReadonlyMap<string, readonly string[]>): TaskGraphProblem[] {
  const problems = new Map<string, TaskGraphProblem>()
  const state = new Map<string, 'visiting' | 'done'>()
  const path: string[] = []
  const visit = (id: string): void => {
    const mark = state.get(id)
    if (mark === 'done') return
    if (mark === 'visiting') {
      const start = path.indexOf(id)
      // v8 ignore next -- a visiting node is always on the path; the 0 fallback only satisfies the slice bound
      const cycle = path.slice(start === -1 ? 0 : start).concat(id)
      problems.set(cycle.join(' → '), { taskId: id, message: `任务依赖成环：${cycle.join(' → ')}` })
      return
    }
    state.set(id, 'visiting')
    path.push(id)
    // v8 ignore next -- every node gets an edges entry (empty for leaves); the fallback only satisfies the type
    for (const dependency of edges.get(id) ?? []) visit(dependency)
    path.pop()
    state.set(id, 'done')
  }
  for (const id of edges.keys()) visit(id)
  return [...problems.values()]
}
