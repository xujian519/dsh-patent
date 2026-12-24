/**
 * `matter_log_append` tool: the single writer of a case's `_matter-log.md`, and
 * the point the case audit trail's revision chain is judged at.
 *
 * The audit trail (`_matter-log.md`, the case's source of truth) was append-only
 * by convention: the model wrote it with the generic file tools, so its field
 * set, the appended-only rule, and the revision chain rested on compliance. A
 * version number was a self-declared line in a file header, so nothing recorded
 * which deliverable replaced which, or why, and nothing stopped a round from
 * being written over the previous one or from not being recorded at all.
 *
 * This tool makes the round's archival record a structured entry and the
 * revision chain an explicit relation. The delivery gate requires a successful
 * call before a deliverable may be rendered or built, so a round cannot ship
 * unrecorded.
 *
 * @module @deepseek-ai/dsh-patent-tools/tool/matter-log-append
 */

import { createHash } from 'node:crypto'
import { appendFile, readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import {
  PatentCaseProtocolError,
  resolveWorkspaceRoot,
  workspaceIdentityKey,
  type Digest,
  type PatentCaseProjection,
} from '@deepseek-ai/dsh-patent-case/protocol'
import { APPLICATION_CASE_CAPABILITIES } from '@deepseek-ai/dsh-patent-core'
import { PatentToolError } from '../error.ts'
import type { ResolvedManagedToolAccess } from '../managed-scope.ts'
import { callCwd, type ToolCwdResolver } from './internal/cwd.ts'

/** The case-relative name of the append-only event log this tool owns. */
export const MATTER_LOG_FILE = '_matter-log.md'

/** The closed action vocabulary of a log entry (the skill's 动作 column). */
export const MATTER_ACTIONS = ['建案', '检索', '分析', '撰写', '门禁', '修订', '交付', '归档'] as const

/** One action an entry may record. */
export type MatterAction = (typeof MATTER_ACTIONS)[number]

/** Platform-dependent rules used when comparing declared and logged case paths. */
export interface MatterLogPathOptions {
  /** Case directory whose physical root bounds valid artifact paths. */
  readonly caseDir?: string
  /** Platform identifier; defaults to the current process platform. */
  readonly platform?: NodeJS.Platform
}

interface CasePathContext {
  readonly caseDir?: string
  readonly platform: NodeJS.Platform
}

interface NormalizedCasePath {
  readonly display: string
  readonly identity: string
  readonly inside: boolean
}

/**
 * Actions that produce the artifact they record. A producing round must save a
 * new file, so its artifact paths may not repeat one the log already carries;
 * 门禁/交付/归档 entries name references, whose repetition is normal.
 */
const PRODUCING_ACTIONS: ReadonlySet<string> = new Set(['撰写', '修订'])

/** One round's archival record, as the caller declares it. */
export type MatterLogRequest = {
  /** 本轮动作（`建案`/`检索`/`分析`/`撰写`/`门禁`/`修订`/`交付`/`归档`）。 */
  action: string
  /** 本轮产物文件路径（须已存在；日志记事实，不记计划）。 */
  artifacts: string[]
  /** 本轮改了什么、为什么、是否影响保护点——留档段的正文。 */
  changes: string
  /** 被本轮产物取代的既有产物路径（显式取代链）。 */
  supersedes?: string[]
  /** 审批人（ask_user_question 确认者）。 */
  approver?: string
  /** 附加备注。 */
  note?: string
}

/** One way the declared record contradicts the log or the filesystem. */
export interface MatterLogDefect {
  /** Stable programmatic discriminator. */
  rule: string
  /** Model-facing statement of the defect and the fix. */
  message: string
}

/** One structured entry parsed back out of the log. */
export interface MatterLogEntry {
  /** 1-based line number. */
  line: number
  /** Local-time stamp the entry was written with. */
  localTime: string
  /** 动作. */
  action: string
  /** 产物路径. */
  artifacts: string[]
  /** 取代路径（未声明时为空）. */
  supersedes: string[]
}

/** Result of one append. */
export interface MatterLogAppendResult {
  /** The log file written to. */
  logPath: string
  /** The line appended, without its trailing newline. */
  entry: string
  /** Entries the log carried before this append. */
  priorEntries: number
  /** 本轮取代的路径（声明为空时省略）。 */
  superseded?: string[]
}

/** `产物 a、b` / `取代 a、b` field values, with `—` standing for "none". */
const NONE = '—'

/** Two spaces, one pipe, two spaces: the entry's field separator. */
const FIELD_SEP = ' | '

/** Characters that end the entry line or shift one of its fixed fields. */
const LINE_BREAK = /[\r\n]/u
/** Paths are joined with `、` and the entry's fields with `|`; either would split a path. */
const PATH_SEPARATOR = /[|、\r\n]/u
/** The approver is a fixed field before the free text, so `|` would shift it. */
const APPROVER_SEPARATOR = /[|\r\n]/u

/**
 * The fields an entry line carries, in the order the renderer writes them. Only
 * the fields before the free text are fixed; the change summary runs to the end
 * of the line, so a `|` or a `、` inside it cannot shift a field.
 */
const ENTRY_FIELDS = [
  '^- (?<time>\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}[+-]\\d{2}:\\d{2})',
  ' \\| UTC (?<utc>\\S+)',
  ' \\| (?<action>\\S+)',
  ' \\| 产物 (?<artifacts>.+?)',
  ' \\| 取代 (?<supersedes>.+?)',
  ' \\| (?<approver>[^|]*?)',
  ' \\| (?<changes>.+)$',
].join('')

/** The structured entry's shape. */
const ENTRY_RE = new RegExp(ENTRY_FIELDS, 'u')
/** One whitespace/`|`/`、`-delimited token, the unit the legacy path scan reads. */
const LINE_TOKEN_RE = /[^\s|、]+/gu

/**
 * Local wall-clock and UTC stamps of one instant, both in ISO 8601.
 * @param now - the instant to stamp.
 * @returns the local stamp (with offset) and the UTC stamp.
 */
export function matterStamps(now: Date): { local: string; utc: string } {
  const offsetMinutes = -now.getTimezoneOffset()
  const sign = offsetMinutes < 0 ? '-' : '+'
  const absolute = Math.abs(offsetMinutes)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return {
    local: `${String(now.getFullYear())}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T`
      + `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
      + `${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`,
    utc: now.toISOString(),
  }
}

/** Split one `产物`/`取代` field value into paths (`—` means none). */
function fieldPaths(value: string): string[] {
  if (value === NONE) return []
  return value.split('、').map(path => path.trim()).filter(path => path.length > 0)
}

/**
 * Parse every structured entry the log carries. Lines outside the format are
 * skipped here and accounted for by {@link loggedText} instead.
 * @param existing - the log's current text.
 * @returns the parsed entries, in line order.
 */
export function parseMatterEntries(existing: string): MatterLogEntry[] {
  const entries: MatterLogEntry[] = []
  for (const [index, line] of existing.split('\n').entries()) {
    const match = ENTRY_RE.exec(line)
    if (match?.groups === undefined) continue
    entries.push({
      line: index + 1,
      localTime: match.groups.time as string,
      action: match.groups.action as string,
      artifacts: fieldPaths(match.groups.artifacts as string),
      supersedes: fieldPaths(match.groups.supersedes as string),
    })
  }
  return entries
}

/**
 * Every path the log already carries, from structured entries and from the
 * path-shaped tokens of any line written before this tool existed.
 * @param existing - the log's current text.
 * @returns the recorded paths.
 */
function loggedPaths(existing: string, context: CasePathContext): Set<string> {
  const paths = new Set<string>()
  for (const entry of parseMatterEntries(existing)) {
    for (const path of [...entry.artifacts, ...entry.supersedes]) {
      paths.add(normalizeCasePath(context, path, true).identity)
    }
  }
  for (const line of existing.split('\n')) {
    if (ENTRY_RE.test(line)) continue
    for (const token of line.match(LINE_TOKEN_RE) ?? []) {
      if (token.includes('/') || token.includes('\\')) {
        paths.add(normalizeCasePath(context, token, true).identity)
      }
    }
  }
  return paths
}

/**
 * Judge a round's declared record against the log and the filesystem.
 * @param existing - the log's current text (`''` when the case has no log yet).
 * @param request - the round as declared.
 * @param pathExists - whether a declared path exists on disk.
 * @param options - case root and platform rules for path identity comparison.
 * @returns every defect; empty means the record may be appended.
 */
export function matterLogDefects(
  existing: string,
  request: MatterLogRequest,
  pathExists: (path: string) => boolean,
  options: MatterLogPathOptions = {},
): MatterLogDefect[] {
  const context: CasePathContext = {
    platform: options.platform ?? process.platform,
    ...(options.caseDir === undefined ? {} : { caseDir: options.caseDir }),
  }
  const defects: MatterLogDefect[] = []
  const artifacts = request.artifacts
  const supersedes = request.supersedes ?? []

  if (artifacts.length === 0) {
    defects.push({
      rule: 'no_artifacts',
      message: '未给出本轮产物：留档条目必须点明本轮的产物文件路径。',
    })
  }
  if (request.changes.trim().length === 0) {
    defects.push({
      rule: 'no_changes',
      message: '未给出本轮变更说明：写清改了什么、为什么、是否影响保护点，这是留档段要交代的内容。',
    })
  }
  // 条目按单行解析：自由文本里的换行会另起一行，可能被读成下一条结构化条目；
  // 路径与审批人属于固定字段，分隔符会移动后续字段的边界。
  if (LINE_BREAK.test(request.changes)) {
    defects.push({
      rule: 'multiline_field',
      message: 'changes 含换行：留档条目按单行解析，请把变更说明压成一行。',
    })
  }
  if (request.note !== undefined && LINE_BREAK.test(request.note)) {
    defects.push({
      rule: 'multiline_field',
      message: 'note 含换行：留档条目按单行解析，请把备注压成一行。',
    })
  }
  if (request.approver !== undefined && APPROVER_SEPARATOR.test(request.approver)) {
    defects.push({
      rule: 'ambiguous_approver',
      message: 'approver 含换行或 |：条目固定字段以 | 分隔，审批人请写成一行且不含 |。',
    })
  }
  const normalizedPaths = new Map<string, NormalizedCasePath>()
  for (const path of new Set([...artifacts, ...supersedes])) {
    // 空路径会解析回案件目录本身而「存在」，`—` 是空列表的占位符；两者都不是可留档的产物。
    if (path.trim().length === 0 || path.trim() === NONE) {
      defects.push({
        rule: 'empty_path',
        message: '产物或取代路径为空或为占位符「—」：条目按路径逐项解析，请写真实文件路径。',
      })
      continue
    }
    if (PATH_SEPARATOR.test(path)) {
      defects.push({
        rule: 'ambiguous_path',
        message: `${path} 含条目分隔符（| 或 、）或换行：路径会被拆成多个字段，请改名后再留档。`,
      })
      continue
    }
    const normalized = normalizeCasePath(context, path, context.platform === 'win32')
    normalizedPaths.set(path, normalized)
    if (!normalized.inside) {
      defects.push({
        rule: 'outside_case_dir',
        message: `${path} 不在案件目录内：留档只登记本案件目录中的产物与被取代件，拒绝案件外路径。`,
      })
    }
  }
  for (const path of artifacts) {
    const normalized = normalizedPaths.get(path)
    if (normalized === undefined || !normalized.inside) continue
    if (pathExists(normalized.display)) continue
    defects.push({
      rule: 'artifact_missing',
      message: `${path} 不存在：日志记事实不记计划，先把产物写出来再留档。`,
    })
  }
  const artifactIdentities = new Set<string>()
  for (const path of artifacts) {
    const normalized = normalizedPaths.get(path)
    if (normalized !== undefined && normalized.inside) artifactIdentities.add(normalized.identity)
  }
  for (const path of supersedes) {
    const normalized = normalizedPaths.get(path)
    if (normalized === undefined || !normalized.inside) continue
    if (artifactIdentities.has(normalized.identity)) {
      defects.push({
        rule: 'overwrite_in_place',
        message: `${path} 同时是本轮产物与被取代件：交付物一律另存新文件、禁止覆盖上一轮，请改用新路径并在 supersedes 里写旧路径。`,
      })
    }
  }
  const recorded = loggedPaths(existing, context)
  const supersededBefore = new Set<string>()
  for (const entry of parseMatterEntries(existing)) {
    for (const path of entry.supersedes) {
      supersededBefore.add(normalizeCasePath(context, path, true).identity)
    }
  }
  for (const path of supersedes) {
    const normalized = normalizedPaths.get(path)
    if (normalized === undefined || !normalized.inside) continue
    if (!recorded.has(normalized.identity)) {
      defects.push({
        rule: 'unknown_supersede',
        message: `supersedes 里的 ${path} 在日志中没有先出现的记录：取代链必须指向既有产物，不能凭空引用。`,
      })
    }
    if (supersededBefore.has(normalized.identity)) {
      defects.push({
        rule: 'forked_chain',
        message: `${path} 已被更早的条目取代过：一个旧版只能有一个取代者，取代链不得分叉。`,
      })
    }
  }
  if (PRODUCING_ACTIONS.has(request.action)) {
    for (const path of artifacts) {
      const normalized = normalizedPaths.get(path)
      if (normalized === undefined || !normalized.inside) continue
      if (!recorded.has(normalized.identity)) continue
      defects.push({
        rule: 'reused_artifact_path',
        message: `${request.action} 轮的产物 ${path} 已在日志中登记过：修订必须另存新文件，用新路径重写并把旧路径写进 supersedes。`,
      })
    }
  }
  return defects
}

/**
 * Render one entry line: local time, UTC, action, artifacts, the paths this
 * round replaces, the approver, then the free-text change summary (and an
 * optional note) — free text last, so field parsing never depends on its content.
 * @param request - the round as declared.
 * @param now - the instant to stamp.
 * @returns the entry line, without a trailing newline.
 */
export function renderMatterEntry(request: MatterLogRequest, now: Date): string {
  const stamps = matterStamps(now)
  const artifacts = request.artifacts.join('、')
  const supersedes = (request.supersedes ?? []).join('、')
  const changes = request.note === undefined
    ? request.changes
    : `${request.changes}（备注：${request.note}）`
  return `- ${stamps.local}${FIELD_SEP}UTC ${stamps.utc}${FIELD_SEP}${request.action}`
    + `${FIELD_SEP}产物 ${artifacts}${FIELD_SEP}取代 ${supersedes.length > 0 ? supersedes : NONE}`
    + `${FIELD_SEP}${request.approver ?? NONE}${FIELD_SEP}${changes}`
}

/** Domain record kind storing immutable managed matter events. */
export const MANAGED_MATTER_EVENT_KIND = 'patent.matter.event'

/** Immutable managed event body projected into the rebuildable matter-log view. */
export interface ManagedMatterEventBody {
  /** Event payload schema version. */
  readonly schemaVersion: 1
  /** Deterministic event identity for one matter operation. */
  readonly eventId: string
  /** Case operation that produced the event. */
  readonly operationId: string
  /** Event action. */
  readonly action: MatterAction
  /** Case-relative artifact paths shown in the derived log view. */
  readonly artifacts: readonly string[]
  /** Stable committed revision references for those artifacts. */
  readonly artifactRefs: readonly string[]
  /** Case-relative paths superseded by this event. */
  readonly supersedes: readonly string[]
  /** Change summary recorded for the event. */
  readonly changes: string
  /** Approver, when recorded. */
  readonly approver?: string
  /** Optional note. */
  readonly note?: string
}

/** One valid managed matter event read from a case projection. */
export interface ManagedMatterEventRecord {
  /** Immutable record digest. */
  readonly recordId: Digest
  /** Record creation timestamp. */
  readonly createdAt: string
  /** Parsed event body. */
  readonly body: ManagedMatterEventBody
}

const MANAGED_MATTER_LOG_PRODUCER = {
  id: 'patent-tools',
  version: '0.3.0',
  actorName: 'patent-tools',
} as const

const MATTER_ACTION_SET: ReadonlySet<string> = new Set(MATTER_ACTIONS)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readStringArray(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `受管留档事件 ${field} 必须为字符串数组`)
  }
  return [...value]
}

/**
 * Validate one stored managed matter event body.
 * @param value - Parsed domain record body.
 * @param recordId - Immutable record digest used in diagnostics.
 * @returns Validated managed event body.
 */
export function parseManagedMatterEventBody(value: unknown, recordId: string): ManagedMatterEventBody {
  if (!isRecord(value) || value['schemaVersion'] !== 1) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `受管留档事件 ${recordId} 的正文格式无效`)
  }
  const action = value['action']
  if (typeof action !== 'string' || !MATTER_ACTION_SET.has(action)) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `受管留档事件 ${recordId} 的 action 无效`)
  }
  const eventId = value['eventId']
  const operationId = value['operationId']
  const changes = value['changes']
  if (typeof eventId !== 'string' || typeof operationId !== 'string' || typeof changes !== 'string') {
    throw new PatentCaseProtocolError('RECORD_INVALID', `受管留档事件 ${recordId} 缺少必要字段`)
  }
  const approver = value['approver']
  const note = value['note']
  if ((approver !== undefined && typeof approver !== 'string')
    || (note !== undefined && typeof note !== 'string')) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `受管留档事件 ${recordId} 的可选字段类型无效`)
  }
  return {
    schemaVersion: 1,
    eventId,
    operationId,
    action: action as MatterAction,
    artifacts: readStringArray(value['artifacts'], 'artifacts'),
    artifactRefs: readStringArray(value['artifactRefs'], 'artifactRefs'),
    supersedes: readStringArray(value['supersedes'], 'supersedes'),
    changes,
    ...(approver === undefined ? {} : { approver }),
    ...(note === undefined ? {} : { note }),
  }
}

/**
 * Extract valid managed matter events from one projection in deterministic order.
 * @param projection - Case projection whose valid domain records are read.
 * @returns Managed events sorted by creation time and immutable record digest.
 */
export function managedMatterEvents(projection: PatentCaseProjection): ManagedMatterEventRecord[] {
  const events: ManagedMatterEventRecord[] = []
  for (const state of projection.records) {
    if (state.kind !== MANAGED_MATTER_EVENT_KIND) continue
    if (state.status !== 'valid') {
      throw new PatentCaseProtocolError('RECORD_INVALID', `受管留档事件 ${state.id} 不可用：${state.message}`)
    }
    events.push({
      recordId: state.id as Digest,
      createdAt: state.record.createdAt,
      body: parseManagedMatterEventBody(state.record.body, state.id),
    })
  }
  return events.sort((left, right) =>
    left.createdAt.localeCompare(right.createdAt)
    || String(left.recordId).localeCompare(String(right.recordId)))
}

/**
 * Render managed events as the rebuildable `_matter-log.md` view.
 * @param events - Managed events in deterministic order.
 * @returns Complete log view text.
 */
export function renderManagedMatterLog(events: readonly ManagedMatterEventRecord[]): string {
  return events.map((event) => {
    const { action, artifacts, changes, supersedes, approver, note } = event.body
    return `${renderMatterEntry({
      action,
      artifacts: [...artifacts],
      changes,
      supersedes: [...supersedes],
      ...(approver === undefined ? {} : { approver }),
      ...(note === undefined ? {} : { note }),
    }, new Date(event.createdAt))}\n`
  }).join('')
}

function managedEventId(operationId: string, matterId: string): string {
  const digest = createHash('sha256').update(`${matterId}\u0000${operationId}`, 'utf8').digest('hex')
  return `matter_event_${digest.slice(0, 32)}`
}

function managedCasePath(workspaceRoot: string, path: string): string {
  const normalized = normalizeCasePath({ caseDir: workspaceRoot, platform: process.platform }, path, false)
  if (!normalized.inside) {
    throw new PatentToolError(
      'invalid_tool_input',
      `${path} 不在受管案件工作目录内：受管留档只登记本案件工作区中的已提交文件。`,
      { tool: 'matter_log_append' },
    )
  }
  return normalized.display
}

/** One materialized committed file binding used by managed event validation. */
export interface ManagedMaterializedBinding {
  readonly resourceId: string
  readonly revisionId: string
  readonly relativePath: string
}

function materializedBindings(
  patentCase: ResolvedManagedToolAccess['patentCase'],
  workspaceRoot: string,
  matterId: ResolvedManagedToolAccess['scope']['matterId'],
): Promise<ManagedMaterializedBinding[]> {
  return patentCase.readCaseMaterializations(workspaceRoot, matterId, {
    capabilities: [...APPLICATION_CASE_CAPABILITIES],
  }).then(view => view.bindings
    .filter(binding => binding.state === 'materialized')
    .map(binding => ({
      resourceId: String(binding.binding.resourceId),
      revisionId: String(binding.binding.revisionId),
      relativePath: toCasePath(workspaceRoot, binding.binding.relativePath),
    })))
}

/**
 * Test whether a materialized revision was published in a ready commit that references a candidate.
 * @param projection - Case projection containing commits and candidates.
 * @param binding - Materialized resource revision to match.
 * @returns True when a ready commit references both the revision and a valid candidate.
 */
export function hasCommittedCandidate(
  projection: PatentCaseProjection,
  binding: ManagedMaterializedBinding,
): boolean {
  const readyCommits = new Set(projection.commits
    .filter(commit => commit.status === 'ready')
    .map(commit => String(commit.recordId)))
  const validCandidateRefs = new Set<string>()
  for (const state of projection.records) {
    if (state.status !== 'valid' || state.record.kind !== 'case.candidate') continue
    validCandidateRefs.add(state.id)
  }
  for (const state of projection.records) {
    if (state.status !== 'valid' || state.record.kind !== 'case.commit') continue
    if (!readyCommits.has(state.id)) continue
    const hasCandidate = state.record.body.recordRefs.some(ref => validCandidateRefs.has(ref))
    if (!hasCandidate) continue
    const hasRevision = state.record.body.revisions.some(item =>
      String(item.resourceId) === binding.resourceId && String(item.revisionId) === binding.revisionId)
    if (hasRevision) return true
  }
  return false
}

function managedMatterLogDefects(
  projection: PatentCaseProjection,
  bindings: ReadonlyMap<string, ManagedMaterializedBinding>,
  request: MatterLogRequest,
): MatterLogDefect[] {
  const defects: MatterLogDefect[] = []
  for (const path of request.artifacts) {
    const binding = bindings.get(path)
    if (binding === undefined) {
      defects.push({
        rule: 'artifact_not_committed',
        message: `${path} 不是当前案件已提交且与物化文件一致的内容：受管日志只登记已提交事实。`,
      })
      continue
    }
    if (request.action === '交付' && !hasCommittedCandidate(projection, binding)) {
      defects.push({
        rule: 'delivery_not_committed',
        message: `${path} 对应的资源版本尚未随已就绪候选提交：产物成为已提交事件后才能登记交付。`,
      })
    }
  }
  return defects
}

async function executeManagedMatterLogAppend(
  access: ResolvedManagedToolAccess,
  args: {
    readonly case_dir: string
    readonly action: MatterAction
    readonly artifacts: readonly string[]
    readonly changes: string
    readonly supersedes?: readonly string[]
    readonly approver?: string
    readonly note?: string
  },
): Promise<MatterLogAppendResult> {
  const { patentCase, scope } = access
  const workspaceRoot = scope.workspaceRoot
  const matterId = scope.matterId
  const readOptions = { capabilities: [...APPLICATION_CASE_CAPABILITIES] }
  const artifacts = args.artifacts.map(path => managedCasePath(workspaceRoot, path))
  const supersedes = args.supersedes?.map(path => managedCasePath(workspaceRoot, path))
  const request: MatterLogRequest = {
    action: args.action,
    artifacts,
    changes: args.changes,
    ...(supersedes === undefined ? {} : { supersedes }),
    ...(args.approver === undefined ? {} : { approver: args.approver }),
    ...(args.note === undefined ? {} : { note: args.note }),
  }
  const logPath = join(workspaceRoot, MATTER_LOG_FILE)
  const writer = createCaseHostWriter(patentCase)
  return writer.withCaseWriteTransaction(scope.context, workspaceRoot, async () => {
    await access.ensureCurrent()
    const projection = await patentCase.readCaseProjection(workspaceRoot, matterId, readOptions)
    const existingEvents = managedMatterEvents(projection)
    const replay = existingEvents.find(event => event.body.operationId === String(scope.context.operationId))
    if (replay !== undefined) {
      const superseded = replay.body.supersedes
      return {
        logPath,
        entry: renderMatterEntry({
          action: replay.body.action,
          artifacts: [...replay.body.artifacts],
          changes: replay.body.changes,
          supersedes: [...replay.body.supersedes],
          ...(replay.body.approver === undefined ? {} : { approver: replay.body.approver }),
          ...(replay.body.note === undefined ? {} : { note: replay.body.note }),
        }, new Date(replay.createdAt)),
        priorEntries: existingEvents.findIndex(event => event.recordId === replay.recordId),
        ...(superseded.length === 0 ? {} : { superseded: [...superseded] }),
      }
    }
    const materialized = await materializedBindings(patentCase, workspaceRoot, matterId)
    const byPath = new Map(materialized.map(binding => [binding.relativePath, binding]))
    const existingLog = renderManagedMatterLog(existingEvents)
    const defects = [
      ...matterLogDefects(
        existingLog,
        request,
        path => existsSync(resolve(workspaceRoot, path)),
        { caseDir: workspaceRoot },
      ),
      ...managedMatterLogDefects(projection, byPath, request),
    ]
    if (defects.length > 0) {
      throw new PatentToolError(
        'invalid_tool_input',
        ['留档被拒（条目未写入）：', ...defects.map(defect => `- [${defect.rule}] ${defect.message}`)].join('\n'),
        { tool: 'matter_log_append', defects },
      )
    }
    const artifactRefs = artifacts.map((path) => {
      const binding = byPath.get(path) as ManagedMaterializedBinding
      return `${binding.resourceId}@${binding.revisionId}`
    })
    const createdAt = new Date().toISOString()
    const entry = renderMatterEntry(request, new Date(createdAt))
    await writer.putCaseRecord(scope.context, workspaceRoot, {
      schemaVersion: 1,
      kind: MANAGED_MATTER_EVENT_KIND,
      createdAt,
      producer: {
        kind: 'service',
        id: MANAGED_MATTER_LOG_PRODUCER.id,
        version: MANAGED_MATTER_LOG_PRODUCER.version,
        actorName: MANAGED_MATTER_LOG_PRODUCER.actorName,
        actorId: scope.context.principal.actorId,
        deviceId: scope.context.principal.deviceId,
      },
      body: {
        schemaVersion: 1,
        eventId: managedEventId(String(scope.context.operationId), String(matterId)),
        operationId: String(scope.context.operationId),
        action: request.action,
        artifacts: [...request.artifacts],
        artifactRefs,
        supersedes: [...(request.supersedes ?? [])],
        changes: request.changes,
        ...(request.approver === undefined ? {} : { approver: request.approver }),
        ...(request.note === undefined ? {} : { note: request.note }),
      },
    }, readOptions)
    const after = await patentCase.readCaseProjection(workspaceRoot, matterId, readOptions)
    const view = renderManagedMatterLog(managedMatterEvents(after))
    await writeFileAtomic(logPath, view, { mode: 0o644 })
    return {
      logPath,
      entry,
      priorEntries: existingEvents.length,
      ...(request.supersedes === undefined || request.supersedes.length === 0
        ? {}
        : { superseded: [...request.supersedes] }),
    }
  })
}

/** Render the append result into model-facing prose. */
function renderMatterLogAppend(value: MatterLogAppendResult): string {
  const lines = [
    `已留档：${value.entry}`,
    `日志 ${value.logPath}，本条之前已有 ${String(value.priorEntries)} 条结构化条目。`,
  ]
  if (value.superseded !== undefined && value.superseded.length > 0) {
    lines.push(`取代链：${value.superseded.join('、')} → 本轮产物。`)
  }
  lines.push('日志只追加：发现记录错误时追加更正行，不得改写既有行。')
  return lines.join('\n')
}

const DESCRIPTION = [
  '把本轮作业写进案卷的只追加事件日志 _matter-log.md（案件的唯一事实源），并登记本轮的取代关系。',
  '- 每次撰写、修订、交付、门禁都在这里留档：写清改了什么、为什么、是否影响保护点（changes 字段），并列出本轮产物（artifacts，须已存在）',
  '- 取代关系显式登记：supersedes 列出本轮产物取代的既有文件。交付物一律另存新文件，禁止覆盖上一轮',
  '- 确定性判定，拒绝：产物或取代路径为空或为占位符「—」、产物不存在、产物路径与取代路径相同（原地覆盖）、supersedes 指向日志中没有的路径（凭空的取代链）、同一旧版被取代两次（取代链分叉）、撰写/修订轮复用已有产物路径',
  '- 条目为单行格式：changes 与 note 不得含换行；artifacts 与 supersedes 的路径不得含 | 或 、；approver 不得含 | 或换行',
  '- 条目只追加，既有行不改写；每条同时记本地时间与 UTC',
  '',
  '用法：未接管案件在出件前调用 matter_log_append({case_dir, action, artifacts, changes, supersedes?, approver?})；交付前置门禁要求本会话成功留档过，才允许 render_patent_document / build_patent_filing。',
  '',
  '受管案件改用已提交事实与输入绑定校验记录控制门禁，本工具不再是交付门票：候选被采纳并提交后调用它以登记已核实事件。artifacts 必须对应已提交且物化一致的文件；action=交付 还要求这些版本已随就绪候选提交。工具写入不可变事件记录并重建 _matter-log.md 视图。',
].join('\n')

/**
 * Normalize one declared path to case-relative when it resolves inside the case
 * directory. Entries are compared by physical identity, so dot segments,
 * duplicate separators, symlinks and absolute/relative spellings all map to
 * one display path; a path outside the case stays as declared and is rejected
 * by {@link matterLogDefects}.
 * @param caseDir - the case directory the entry belongs to.
 * @param path - the path as declared.
 * @returns the case-relative path, or the input when it lies outside the case.
 */
export function toCasePath(caseDir: string, path: string): string {
  return normalizeCaseAwarePath(path, caseDir, process.platform, false).display
}

const OUTSIDE_IDENTITY_PREFIX = 'outside:'

function normalizeLexicalCasePath(
  rawPath: string,
  platform: NodeJS.Platform,
  foldSeparators: boolean,
): NormalizedCasePath {
  const trimmed = rawPath.trim()
  const value = foldSeparators || platform === 'win32' ? trimmed.replace(/\\/gu, '/') : trimmed
  if (value.length === 0) return { display: trimmed, identity: '.', inside: true }
  const absolute = value.startsWith('/') || /^[A-Za-z]:\//u.test(value) || value.startsWith('//')
  const segments: string[] = []
  let escaped = false
  for (const segment of value.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      if (segments.length === 0 || segments[segments.length - 1] === '..') {
        segments.push('..')
        escaped = true
      } else {
        segments.pop()
      }
      continue
    }
    segments.push(segment)
  }
  const relativeDisplay = segments.length === 0 ? '.' : segments.join('/')
  if (absolute || escaped) {
    const display = absolute ? value : relativeDisplay
    const identity = `${OUTSIDE_IDENTITY_PREFIX}${platform === 'win32' ? display.toLowerCase() : display}`
    return { display, identity, inside: false }
  }
  const identity = platform === 'win32' ? relativeDisplay.toLowerCase() : relativeDisplay
  return { display: relativeDisplay, identity, inside: true }
}

function normalizeCaseAwarePath(
  rawPath: string,
  caseDir: string,
  platform: NodeJS.Platform,
  foldSeparators: boolean,
): NormalizedCasePath {
  const trimmed = rawPath.trim()
  const input = foldSeparators || platform === 'win32' ? trimmed.replace(/\\/gu, '/') : trimmed
  if (platform === 'win32' && (/^[A-Za-z]:\//u.test(input) || input.startsWith('//'))) {
    const normalized = normalizeLexicalCasePath(input, platform, true)
    return { display: trimmed, identity: `${OUTSIDE_IDENTITY_PREFIX}${normalized.identity}`, inside: false }
  }
  const canonicalCase = resolveWorkspaceRoot(caseDir)
  const absolute = isAbsolute(input) ? resolve(input) : resolve(canonicalCase, input)
  const physical = resolveWorkspaceRoot(absolute)
  const rel = relative(canonicalCase, physical)
  const outside = rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)
  const display = outside ? trimmed : (rel.length === 0 ? trimmed : rel.split(sep).join('/'))
  const identity = workspaceIdentityKey(physical, platform)
  return {
    display,
    identity: outside ? `${OUTSIDE_IDENTITY_PREFIX}${identity}` : identity,
    inside: !outside,
  }
}

function normalizeCasePath(
  context: CasePathContext,
  rawPath: string,
  foldSeparators: boolean,
): NormalizedCasePath {
  return context.caseDir === undefined
    ? normalizeLexicalCasePath(rawPath, context.platform, foldSeparators)
    : normalizeCaseAwarePath(rawPath, context.caseDir, context.platform, foldSeparators)
}

/**
 * Build the `matter_log_append` tool (atomic append; no injected services).
 * @param options - optional cwd resolver for relative case paths.
 * @returns a registry-ready tool definition.
 */
export function createMatterLogAppendTool(options: {
  readonly resolveCwd?: ToolCwdResolver
  readonly resolveManagedAccess?: (
    exec: ToolRunContext,
    args: Omit<MatterLogRequest, 'supersedes'> & { readonly case_dir: string; readonly supersedes?: readonly string[] },
  ) => Promise<ResolvedManagedToolAccess | undefined>
} = {}): ToolDefinition {
  return defineTool({
    name: 'matter_log_append',
    description: DESCRIPTION,
    parameters: {
      case_dir: { type: 'string', required: true, description: '案件目录（内含 _matter-log.md；相对路径按会话工作目录解析，与 read/write 一致；也可给绝对路径）' },
      action: { type: 'string', required: true, enum: [...MATTER_ACTIONS], description: '本轮动作' },
      artifacts: { type: 'array', required: true, items: { type: 'string' }, description: '本轮产物文件路径（须已存在）' },
      changes: { type: 'string', required: true, description: '本轮改了什么、为什么、是否影响保护点（留档段正文）' },
      supersedes: { type: 'array', items: { type: 'string' }, description: '被本轮产物取代的既有产物路径（可选）' },
      approver: { type: 'string', description: '审批人（ask_user_question 确认者，可选）' },
      note: { type: 'string', description: '附加备注（可选）' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          logPath: { type: 'string', required: true },
          entry: { type: 'string', required: true },
          priorEntries: { type: 'integer', required: true },
          superseded: { type: 'array', items: { type: 'string' } },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderMatterLogAppend(value) }],
    },
    async execute(args, exec) {
      const managed = await options.resolveManagedAccess?.(exec, args)
      if (managed !== undefined) return executeManagedMatterLogAppend(managed, args)
      const base = await callCwd(options, exec)
      const caseDir = resolve(base, args.case_dir)
      const logPath = join(caseDir, MATTER_LOG_FILE)
      // 读快照 → 按快照判定 → 追加，是一段读改写：两个并发留档会基于同一份过期日志
      // 各自通过校验，把同一产物登记两次或给同一旧版挂两个后继。跨进程写者锁由
      // atomic-write 提供，锁内重读保证判定看到的是已提交状态。
      return withFileLock(logPath, async () => {
        if (!existsSync(logPath) && args.action !== '建案') {
          throw new PatentToolError(
            'file_not_found',
            `${logPath} 不存在：案件先经「建案」动作初始化日志（动作=建案），后续动作才可追加。`,
            { tool: 'matter_log_append', path: logPath },
          )
        }
        const existing = existsSync(logPath) ? await readFile(logPath, 'utf8') : ''
        const request: MatterLogRequest = {
          action: args.action,
          artifacts: args.artifacts.map(path => toCasePath(caseDir, path)),
          changes: args.changes,
          ...(args.supersedes === undefined
            ? {}
            : { supersedes: args.supersedes.map(path => toCasePath(caseDir, path)) }),
          ...(args.approver === undefined ? {} : { approver: args.approver }),
          ...(args.note === undefined ? {} : { note: args.note }),
        }
        const defects = matterLogDefects(
          existing,
          request,
          path => existsSync(resolve(caseDir, path)),
          { caseDir },
        )
        if (defects.length > 0) {
          throw new PatentToolError(
            'invalid_tool_input',
            ['留档被拒（条目未写入）：', ...defects.map(defect => `- [${defect.rule}] ${defect.message}`)].join('\n'),
            { tool: 'matter_log_append', defects },
          )
        }
        const entry = renderMatterEntry(request, new Date())
        const header = existing.length === 0 || existing.endsWith('\n') ? '' : '\n'
        await appendFile(logPath, `${header}${entry}\n`, 'utf8')
        const superseded = request.supersedes ?? []
        return {
          logPath,
          entry,
          priorEntries: parseMatterEntries(existing).length,
          ...(superseded.length === 0 ? {} : { superseded }),
        }
      })
    },
  })
}
