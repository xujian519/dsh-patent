/**
 * Keep the patent team's role catalog and the shipped team-composition skill in step.
 *
 * `role-contracts.ts` states that the catalog corresponds one-to-one with the
 * role table in `patent-team-composition/SKILL.md`, and the seven scenario packs
 * staff their task tables from that same catalog. Nothing held that
 * correspondence: the catalog, the skill table, and the preset READMEs were kept
 * in step by hand, so a role added to one of them drifts from the others until a
 * reader notices. This gate reads the shipped skill's role table, compares its
 * role ids with `defaultRoleContracts()`, and checks each scenario's `成员：`
 * line and task owners against the registered display names.
 *
 * It judges names, member counts, and the task tables: task ids must be well
 * formed and unique, dependencies must resolve without self-references or
 * cycles, owners must stay inside the scenario's roster, and the member count
 * must match the heading within the plugin's default member cap. The task
 * graph rules come from the plugin's own `validateTaskGraph`, so a rule change
 * in `@deepseek-ai/dsh-patent-teams` applies to the skill tables in the same
 * commit. The manifest stage chains in the same sections are held to the
 * manifests by `verify-patent-team-stages`.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { rootArg } from './gate-root-arg.ts'
import { defaultRoleContracts } from '@deepseek-ai/dsh-patent-workflow'
import { validateTaskGraph } from '../packages/patent/patent-teams/src/task-dag.ts'
import { DEFAULT_MAX_MEMBERS } from '../packages/patent/patent-teams/src/types.ts'

const root = resolve(import.meta.dirname, '..')

/** The shipped team-composition skill owning the role table, relative to the repository root. */
export const ROSTER_SKILL_PATH = 'packages/bundle/web-app/skills/patent/patent-team-composition/SKILL.md'

/** The heading introducing the role table. */
const ROSTER_HEADING = '## 角色总表'

/** One scenario's declared members and the owners its task table names. */
export interface ScenarioRoster {
  /** The scenario's `###` heading text, without the marker. */
  heading: string
  /** Display names on the `成员：` line, in declaration order. */
  members: string[]
  /** Names in the task table's `负责人` column, in row order. */
  assignees: string[]
  /** Members declared before any optional parenthetical; present when the scenario has a `成员：` line. */
  requiredMembers?: string[]
  /** Members added by a `（+ 名字，…）` note on the `成员：` line. */
  optionalMembers?: string[]
  /** Member count the heading declares, when it states one. */
  declaredMembers?: { min: number; max: number }
  /** Task rows parsed from the scenario's table, in row order. */
  tasks?: ScenarioTask[]
  /** Task-id cells that are neither valid ids nor separators, so a malformed table cannot pass silently. */
  invalidTaskIds?: string[]
}

/** One task row parsed from a scenario's table. */
export interface ScenarioTask {
  /** Task id from the table's `任务` column. */
  id: string
  /** Dependency ids parsed from the `依赖` cell, parenthetical notes stripped. */
  dependencies: string[]
  /** Owner from the `负责人` cell, when the row declares one. */
  assignee?: string
}

/** A task id in the scenario tables: `t` + digits, with an optional letter suffix such as `t2a`. */
const TASK_ID_PATTERN = /^t\d+[a-z]*$/iu

/**
 * Collect the role ids from a skill's role table, in table order.
 * @param markdown - the skill file's text.
 * @returns the second-column ids with backticks removed; empty when the heading or table is absent.
 */
export function parseRosterRoleIds(markdown: string): string[] {
  const ids: string[] = []
  let inTable = false
  for (const line of markdown.split('\n')) {
    if (line.startsWith('## ')) {
      if (inTable) break
      inTable = line.startsWith(ROSTER_HEADING)
      continue
    }
    if (!inTable || !line.startsWith('|')) continue
    // '| 制图员 | `illustrator` | … |' splits into ['', '制图员', '`illustrator`', …, ''].
    const cell = line.split('|')[2]?.trim().replaceAll('`', '')
    if (cell === undefined || cell === '' || cell === 'role id' || cell.startsWith('-')) continue
    ids.push(cell)
  }
  return ids
}

/**
 * Read the display names declared on one scenario's `成员：` line.
 *
 * The line names required members before any parenthetical and may add one
 * optional member as `（+ 技术调查官，…）`; both count as declared members.
 * @param line - the line beginning with `成员：`.
 * @returns display names, without notes such as the value-condition suffix.
 */
export function parseScenarioMemberNames(line: string): string[] {
  const { required, optional } = parseScenarioMemberNamesDetailed(line)
  return [...required, ...optional]
}

/**
 * Split one `成员：` line into required members and the optional member a
 * `（+ 名字，…）` note adds, so the member-count check can hold them apart.
 * @param line - the line beginning with `成员：`.
 * @returns required display names and the optional member's display name.
 */
export function parseScenarioMemberNamesDetailed(line: string): { required: string[]; optional: string[] } {
  const body = line.slice('成员：'.length).split('。')[0] ?? ''
  const [main = '', optional = ''] = body.split('（')
  const required = main.split('、').map(name => name.trim()).filter(name => name !== '')
  const addition = optional.match(/^\+\s*([^，）]+)/u)
  return { required, optional: addition?.[1] === undefined ? [] : [addition[1].trim()] }
}

/**
 * Read the member count a scenario heading declares, as an inclusive range:
 * `（5 成员）` fixes both ends, `（7–8 成员）` spans them.
 * @param heading - the scenario's heading text without the marker.
 * @returns the declared range, or undefined when the heading states no count.
 */
export function parseDeclaredMemberCount(heading: string): { min: number; max: number } | undefined {
  const match = /（(\d+)(?:[–—-](\d+))?\s*成员）/u.exec(heading)
  if (match === null) return undefined
  const min = Number(match[1])
  const max = match[2] === undefined ? min : Number(match[2])
  return { min, max }
}

/**
 * Parse one `依赖` cell into dependency ids: parenthetical notes such as
 * `（与 t4 并行）` are stripped, tokens split on the Chinese and English
 * comma and the enumeration comma, and `—`/`-` placeholders mean no dependency.
 * @param cell - the raw `依赖` cell.
 * @returns dependency ids, in cell order.
 */
export function parseDependencyCell(cell: string | undefined): string[] {
  if (cell === undefined) return []
  const stripped = cell.replace(/[（(][^）)]*[）)]/gu, ' ')
  return stripped
    .split(/[，,、]/u)
    .map(token => token.trim())
    .filter(token => token !== '' && token !== '—' && token !== '-')
}

/**
 * Collect every scenario's declared members and task owners.
 *
 * Within one scenario, the first table row containing a `负责人` cell fixes
 * that column; the row's own value is not an assignee. A scenario without a
 * `成员：` line keeps an empty member list so the drift check can name it.
 * @param markdown - the skill file's text.
 * @returns one entry per `### 场景` section, in document order.
 */
export function parseScenarioRosters(markdown: string): ScenarioRoster[] {
  const scenarios: ScenarioRoster[] = []
  let current: ScenarioRoster | undefined
  let ownerColumn: number | undefined
  let idColumn: number | undefined
  let dependencyColumn: number | undefined
  // Per-scenario accumulators, rebound with `current`; the parsed scenario
  // object holds the same arrays the row loop pushes into.
  let tasks: ScenarioTask[] = []
  let invalidTaskIds: string[] = []
  for (const line of markdown.split('\n')) {
    if (line.startsWith('### ')) {
      const heading = line.slice(4).trim()
      if (!heading.startsWith('场景')) {
        current = undefined
        ownerColumn = undefined
        idColumn = undefined
        dependencyColumn = undefined
        continue
      }
      tasks = []
      invalidTaskIds = []
      const declared = parseDeclaredMemberCount(heading)
      current = {
        heading,
        members: [],
        assignees: [],
        ...(declared === undefined ? {} : { declaredMembers: declared }),
        tasks,
        invalidTaskIds,
      }
      scenarios.push(current)
      ownerColumn = undefined
      idColumn = undefined
      dependencyColumn = undefined
      continue
    }
    if (line.startsWith('## ')) {
      current = undefined
      ownerColumn = undefined
      idColumn = undefined
      dependencyColumn = undefined
      continue
    }
    if (current === undefined) continue
    if (line.startsWith('成员：')) {
      const detailed = parseScenarioMemberNamesDetailed(line)
      current.requiredMembers = detailed.required
      current.optionalMembers = detailed.optional
      current.members = [...detailed.required, ...detailed.optional]
      continue
    }
    if (!line.startsWith('|')) continue
    const cells = line.split('|').map(cell => cell.trim())
    const headerIndex = cells.indexOf('负责人')
    if (headerIndex !== -1) {
      ownerColumn = headerIndex
      idColumn = cells.indexOf('任务')
      dependencyColumn = cells.indexOf('依赖')
      continue
    }
    if (idColumn !== undefined) {
      const id = cells[idColumn]
      if (id !== undefined && id !== '' && !id.startsWith('-') && !TASK_ID_PATTERN.test(id)) {
        invalidTaskIds.push(id)
      }
      if (id !== undefined && TASK_ID_PATTERN.test(id)) {
        const owner = ownerColumn === undefined ? undefined : cells[ownerColumn]
        tasks.push({
          id,
          dependencies: parseDependencyCell(dependencyColumn === undefined ? undefined : cells[dependencyColumn]),
          ...(owner === undefined || owner === '' || owner.startsWith('-') ? {} : { assignee: owner }),
        })
      }
    }
    if (ownerColumn === undefined) continue
    const owner = cells[ownerColumn]
    if (owner === undefined || owner === '' || owner.startsWith('-')) continue
    current.assignees.push(owner)
  }
  return scenarios
}

/**
 * Map scenario display names to role ids, including slash aliases such as
 * `合议组/裁判` (both spellings name the `adjudicator` role).
 * @param contracts - the registered role contracts.
 * @returns one entry per display alias.
 */
export function roleIdsByDisplayName(
  contracts: readonly { role: string; name: string }[],
): Map<string, string> {
  const byName = new Map<string, string>()
  for (const contract of contracts) {
    for (const alias of contract.name.split('/')) byName.set(alias.trim(), contract.role)
  }
  return byName
}

/**
 * Compare the registered roles with the ones the role table lists.
 * @param catalog - role ids from the worker/role catalog.
 * @param table - role ids parsed from the skill.
 * @returns one message per divergence; empty when the two agree.
 */
export function rosterDrift(catalog: readonly string[], table: readonly string[]): string[] {
  const problems: string[] = []
  for (const role of catalog) {
    if (!table.includes(role)) problems.push(`角色总表缺少 "${role}"（role-contracts.ts 已注册）`)
  }
  for (const role of table) {
    if (!catalog.includes(role)) problems.push(`角色总表多出 "${role}"（role-contracts.ts 未注册）`)
  }
  return problems
}

/**
 * Compare one scenario's members and task owners with the registered roles.
 *
 * A task owner may be `captain`, who leads the team without joining it. Every
 * other owner must appear on the same scenario's member line, so a renamed or
 * dropped member cannot leave an orphaned task row.
 * @param scenario - one parsed scenario.
 * @param roleIdByName - registered display names, including slash aliases.
 * @returns one message per divergence; empty when the scenario agrees.
 */
export function scenarioRosterDrift(
  scenario: ScenarioRoster,
  roleIdByName: ReadonlyMap<string, string>,
): string[] {
  const problems: string[] = []
  if (scenario.members.length === 0) {
    problems.push(`"${scenario.heading}" 缺少“成员：”行`)
  }
  const members = new Set(scenario.members)
  for (const name of scenario.members) {
    if (!roleIdByName.has(name)) {
      problems.push(`"${scenario.heading}" 的成员 "${name}" 不是已注册角色名（role-contracts.ts）`)
    }
  }
  for (const name of scenario.assignees) {
    if (name === 'captain' || members.has(name)) continue
    problems.push(`"${scenario.heading}" 的任务负责人 "${name}" 不在该场景的成员行中`)
  }
  return problems
}

/**
 * Validate one scenario's declared member count and task table: the heading's
 * count against the required members (optional members against the upper end),
 * the total against the plugin's default member cap, malformed task ids, and
 * the task graph itself through the plugin's `validateTaskGraph` with the
 * scenario's members plus `captain` as the allowed owners.
 * @param scenario - one parsed scenario.
 * @returns one message per divergence; empty when the scenario agrees.
 */
export function scenarioTaskTableDrift(scenario: ScenarioRoster): string[] {
  const problems: string[] = []
  if (scenario.requiredMembers !== undefined && scenario.declaredMembers !== undefined) {
    const required = scenario.requiredMembers.length
    const { min, max } = scenario.declaredMembers
    if (required < min || required > max) {
      problems.push(`"${scenario.heading}" 标题声明 ${min}${min === max ? '' : `–${max}`} 名成员，成员行必填成员为 ${required} 名`)
    }
    const total = required + (scenario.optionalMembers?.length ?? 0)
    if (total > max) {
      problems.push(`"${scenario.heading}" 含可选成员共 ${total} 名，超过标题声明上限 ${max}`)
    }
    if (total > DEFAULT_MAX_MEMBERS) {
      problems.push(`"${scenario.heading}" 成员共 ${total} 名，超过插件默认 maxMembers ${DEFAULT_MAX_MEMBERS}（部署调小上限时须自行确保场景适配）`)
    }
  }
  for (const id of scenario.invalidTaskIds ?? []) {
    problems.push(`"${scenario.heading}" 的任务 id "${id}" 不是合法任务标识（应为 t<数字>[字母后缀]，如 t2a）`)
  }
  const tasks = scenario.tasks ?? []
  if (tasks.length === 0) {
    problems.push(`"${scenario.heading}" 没有可解析的任务行（任务表可能缺失或表头被改写）`)
    return problems
  }
  const allowed = new Set([...scenario.members, 'captain'])
  for (const problem of validateTaskGraph(tasks, allowed)) {
    const prefix = problem.taskId === undefined ? '' : `[${problem.taskId}] `
    problems.push(`"${scenario.heading}"：${prefix}${problem.message}`)
  }
  return problems
}

/**
 * Run the gate: report every drift and set a non-zero exit code.
 * @param repositoryRoot - repository root to read the skill from.
 */
export function main(repositoryRoot: string = root): void {
  const markdown = readFileSync(resolve(repositoryRoot, ROSTER_SKILL_PATH), 'utf8')
  const catalog = defaultRoleContracts()
  const table = parseRosterRoleIds(markdown)
  const scenarios = parseScenarioRosters(markdown)
  const roleIdByName = roleIdsByDisplayName(catalog)
  const problems = rosterDrift(catalog.map(contract => contract.role), table)
  if (scenarios.length === 0) problems.push('找不到任何场景（`### 场景…`）段落')
  for (const scenario of scenarios) {
    problems.push(...scenarioRosterDrift(scenario, roleIdByName))
    problems.push(...scenarioTaskTableDrift(scenario))
  }
  if (problems.length > 0) {
    console.error('verify-patent-team-roster failed:\n')
    for (const problem of problems) console.error(`  ${problem}`)
    console.error(`\nUpdate ${ROSTER_SKILL_PATH} and packages/patent/patent-workflow/src/role-contracts.ts together.`)
    process.exitCode = 1
    return
  }
  const owners = scenarios.reduce((total, scenario) => total + scenario.assignees.length, 0)
  const taskRows = scenarios.reduce((total, scenario) => total + (scenario.tasks?.length ?? 0), 0)
  console.log(`verify-patent-team-roster: ${catalog.length} roles agree between role-contracts.ts and the skill table; ${scenarios.length} scenario rosters agree across ${owners} task owner(s); ${taskRows} task row(s) pass the DAG, owner, and member-count checks.`)
}

if (import.meta.main) main(rootArg(process.argv.slice(2), root))
