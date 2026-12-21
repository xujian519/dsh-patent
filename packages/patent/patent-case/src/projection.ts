import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { canonicalDigest, contentDigest, parseCaseJson } from './canonical-json.ts'
import { resolveCaseSemantics } from './case-semantics.ts'
import { PatentCaseProtocolError } from './error.ts'
import { projectRestrictions, type RestrictionProjectionSource } from './policy-projection.ts'
import type {
  CaseRecord,
  CommitBody,
  CommitProjection,
  ContentProjection,
  Digest,
  PatentCaseProjection,
  PatentCaseProjectionInput,
  ProjectionIssue,
  RecordEnvelope,
  RecordProjection,
  ResourceBody,
  ResourceHead,
  ResourceProjection,
  RestrictionBody,
  RevisionBody,
  RevisionId,
} from './types.ts'
import { validateRecord } from './validate.ts'

const DIGEST_TEXT = /^sha256:[0-9a-f]{64}$/

interface ParsedEntry {
  readonly id: Digest
  readonly record: CaseRecord
  readonly state: Extract<RecordProjection, { readonly status: 'valid' | 'unsupported' }>
}

type ResourceEntry = ParsedEntry & { readonly record: RecordEnvelope<'case.resource', ResourceBody> }
type RevisionEntry = ParsedEntry & { readonly record: RecordEnvelope<'case.revision', RevisionBody> }
type CommitEntry = ParsedEntry & { readonly record: RecordEnvelope<'case.commit', CommitBody> }
type RestrictionEntry = ParsedEntry & { readonly record: RecordEnvelope<'case.restriction', RestrictionBody> }

type Lookup<T> =
  | { readonly kind: 'found'; readonly value: T }
  | { readonly kind: 'missing' }
  | { readonly kind: 'ambiguous' }

function isDigest(value: string): value is Digest {
  return DIGEST_TEXT.test(value)
}

function kindOf(value: JsonValue): string | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  return typeof value.kind === 'string' ? value.kind : null
}

function issue(code: ProjectionIssue['code'], message: string, ref: string): ProjectionIssue {
  return { code, message, ref }
}

function lookup<T>(index: ReadonlyMap<string, T[]>, id: string): Lookup<T> {
  const values = index.get(id)
  if (values === undefined) return { kind: 'missing' }
  if (values.length !== 1) return { kind: 'ambiguous' }
  return { kind: 'found', value: values[0] as T }
}

function appendIndex<T>(index: Map<string, T[]>, id: string, value: T): void {
  const values = index.get(id)
  if (values === undefined) index.set(id, [value])
  else values.push(value)
}

function parseRecords(input: PatentCaseProjectionInput, capabilities: ReadonlySet<string>): {
  states: RecordProjection[]
  entries: ParsedEntry[]
  byId: Map<string, ParsedEntry>
} {
  const textsById = new Map<string, Set<string>>()
  for (const file of input.records) {
    const texts = textsById.get(file.id)
    if (texts === undefined) textsById.set(file.id, new Set([file.text]))
    else texts.add(file.text)
  }

  const states: RecordProjection[] = []
  const entries: ParsedEntry[] = []
  const byId = new Map<string, ParsedEntry>()
  for (const [id, texts] of [...textsById.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    if (!isDigest(id)) {
      states.push({ id, kind: null, status: 'invalid', code: 'RECORD_INVALID', message: '记录文件名不是 sha256:<64 位小写十六进制>' })
      continue
    }
    if (texts.size !== 1) {
      states.push({ id, kind: null, status: 'invalid', code: 'DIGEST_MISMATCH', message: '同一记录摘要对应了不同规范内容' })
      continue
    }
    const text = texts.values().next().value as string
    let parsed: JsonValue
    try {
      parsed = parseCaseJson(text)
    } catch (error) {
      const protocol = error as PatentCaseProtocolError
      states.push({ id, kind: null, status: 'invalid', code: protocol.code, message: protocol.message })
      continue
    }
    if (canonicalDigest(parsed) !== id) {
      states.push({ id, kind: kindOf(parsed), status: 'invalid', code: 'DIGEST_MISMATCH', message: '记录内容摘要与文件名不一致' })
      continue
    }
    let record: CaseRecord
    try {
      record = validateRecord(parsed)
    } catch (error) {
      const protocol = error as PatentCaseProtocolError
      states.push({ id, kind: kindOf(parsed), status: 'invalid', code: protocol.code, message: protocol.message })
      continue
    }
    const missingCapabilities = (record.requires ?? []).filter(capability => !capabilities.has(capability))
    const state: RecordProjection = missingCapabilities.length === 0
      ? { id, kind: record.kind, status: 'valid', record }
      : { id, kind: record.kind, status: 'unsupported', record, code: 'FORMAT_UNSUPPORTED', message: '记录需要本读取器不认识的能力', missingCapabilities }
    states.push(state)
    const entry: ParsedEntry = { id, record, state }
    entries.push(entry)
    byId.set(id, entry)
  }
  return { states, entries, byId }
}

function contentDigestsInRecord(record: CaseRecord): Digest[] {
  switch (record.kind) {
    case 'case.revision':
      return [record.body.snapshotDigest]
    case 'case.candidate':
      return [...record.body.artifactDigests]
    case 'case.validation':
      return [...record.body.outputDigests]
    case 'case.clearing':
      return [...record.body.objectDigests]
    default:
      return []
  }
}

function statusPriority(status: CommitProjection['status']): number {
  switch (status) {
    case 'ready': return 0
    case 'waiting': return 1
    case 'blocked': return 2
    case 'unsupported': return 3
    case 'invalid': return 4
  }
}

const COMMIT_STATUS_BY_CODE: Readonly<Record<ProjectionIssue['code'], CommitProjection['status']>> = {
  AUTHENTICATION_REQUIRED: 'invalid',
  AUTHORIZATION_DENIED: 'invalid',
  CASE_NOT_ADOPTED: 'waiting',
  CASE_READ_ONLY: 'invalid',
  WORKSPACE_CONFLICT: 'invalid',
  FORMAT_UNSUPPORTED: 'unsupported',
  RECORD_INVALID: 'invalid',
  DIGEST_MISMATCH: 'invalid',
  POLICY_DENIED: 'invalid',
  CONCURRENT_WRITE: 'waiting',
  SERVICE_UNAVAILABLE: 'unsupported',
  BACKUP_INCOMPLETE: 'invalid',
  RESTORE_CONFLICT: 'invalid',
  OPERATION_ID_CONFLICT: 'invalid',
  OPERATION_OUTCOME_UNKNOWN: 'invalid',
  CONTENT_CORRUPT: 'blocked',
  CONTENT_CLEARED: 'blocked',
  REVISION_STALE: 'waiting',
  DEPENDENCY_STALE: 'waiting',
  RESTRICTION_CHANGED: 'waiting',
  TOOL_NOT_ADAPTED: 'unsupported',
  CONTENT_WAITING: 'waiting',
  REFERENCE_MISSING: 'waiting',
}

function statusFromIssues(issues: readonly ProjectionIssue[]): CommitProjection['status'] {
  let status: CommitProjection['status'] = 'ready'
  for (const item of issues) {
    const current = COMMIT_STATUS_BY_CODE[item.code]
    if (statusPriority(current) > statusPriority(status)) status = current
  }
  return status
}

/**
 * Select the issue that determines a non-ready commit's status.
 * @param commit - Commit projection with at least one recorded issue.
 * @returns The issue whose mapped status has the highest priority.
 */
export function strongestCommitIssue(commit: CommitProjection): ProjectionIssue {
  let strongest = commit.issues[0] as ProjectionIssue
  for (const item of commit.issues) {
    if (statusPriority(COMMIT_STATUS_BY_CODE[item.code]) > statusPriority(COMMIT_STATUS_BY_CODE[strongest.code])) {
      strongest = item
    }
  }
  return strongest
}

function issueForStatus(status: Exclude<CommitProjection['status'], 'ready'>, ref: string): ProjectionIssue {
  switch (status) {
    case 'invalid': return issue('RECORD_INVALID', '父提交记录无效', ref)
    case 'unsupported': return issue('FORMAT_UNSUPPORTED', '父提交需要未支持的能力', ref)
    case 'blocked': return issue('CONTENT_CORRUPT', '父提交仍有损坏内容', ref)
    case 'waiting': return issue('REFERENCE_MISSING', '父提交尚未到齐', ref)
  }
}

class CommitResolver {
  private readonly cache = new Map<string, CommitProjection>()
  private readonly revisionCycleCache = new Map<string, boolean>()

  constructor(
    private readonly commitsById: ReadonlyMap<string, CommitEntry>,
    private readonly stateById: ReadonlyMap<string, RecordProjection>,
    private readonly byId: ReadonlyMap<string, ParsedEntry>,
    private readonly resourcesById: ReadonlyMap<string, ResourceEntry[]>,
    private readonly revisionsById: ReadonlyMap<string, RevisionEntry[]>,
    private readonly contentStatus: (digest: string) => ContentProjection['status'],
    private readonly conflictingCommitIds: ReadonlySet<string>,
    private readonly currentRestrictionGeneration: number,
  ) {}

  projectCommits(): CommitProjection[] {
    return [...this.commitsById.values()]
      .sort((left, right) => left.id.localeCompare(right.id))
      .map(entry => this.evaluate(entry.id))
  }

  isReady(recordId: Digest): boolean {
    return this.evaluate(recordId).status === 'ready'
  }

  private resolveRecordDependency(
    id: Digest,
    issues: ProjectionIssue[],
    missingMessage = '提交引用的记录尚未到齐',
  ): ParsedEntry | undefined {
    const dependency = this.byId.get(id)
    if (dependency !== undefined) {
      if (dependency.state.status === 'unsupported') {
        issues.push(issue('FORMAT_UNSUPPORTED', dependency.state.message, id))
        return undefined
      }
      return dependency
    }
    const state = this.stateById.get(id)
    if (state?.status === 'invalid') {
      issues.push(issue(state.code, state.message, id))
    } else {
      issues.push(issue('REFERENCE_MISSING', missingMessage, id))
    }
    return undefined
  }

  private hasRevisionCycle(revisionId: RevisionId, visiting = new Set<string>()): boolean {
    const cached = this.revisionCycleCache.get(revisionId)
    if (cached !== undefined) return cached
    if (visiting.has(revisionId)) return true
    const found = lookup(this.revisionsById, revisionId)
    if (found.kind !== 'found' || found.value.state.status !== 'valid') return false
    visiting.add(revisionId)
    try {
      for (const parentId of found.value.record.body.parentRevisionIds) {
        if (this.hasRevisionCycle(parentId, visiting)) {
          this.revisionCycleCache.set(revisionId, true)
          return true
        }
      }
    } finally {
      visiting.delete(revisionId)
    }
    this.revisionCycleCache.set(revisionId, false)
    return false
  }

  private checkRevision(revisionId: RevisionId, expectedResourceId: string, issues: ProjectionIssue[]): RevisionBody | undefined {
    const found = lookup(this.revisionsById, revisionId)
    if (found.kind === 'missing') {
      issues.push(issue('REFERENCE_MISSING', '提交引用的资源版本尚未到齐', revisionId))
      return undefined
    }
    if (found.kind === 'ambiguous') {
      issues.push(issue('RECORD_INVALID', '同一资源版本编号对应了多份记录', revisionId))
      return undefined
    }
    if (found.value.state.status === 'unsupported') {
      issues.push(issue('FORMAT_UNSUPPORTED', '资源版本需要未支持的能力', revisionId))
      return undefined
    }
    const body = found.value.record.body
    if (body.resourceId !== expectedResourceId) {
      issues.push(issue('RECORD_INVALID', '资源版本归属与提交声明不一致', revisionId))
      return undefined
    }
    const resource = lookup(this.resourcesById, body.resourceId)
    if (resource.kind === 'missing') {
      issues.push(issue('REFERENCE_MISSING', '资源定义尚未到齐', body.resourceId))
      return undefined
    }
    if (resource.kind === 'ambiguous') {
      issues.push(issue('RECORD_INVALID', '同一资源编号对应了多份定义', body.resourceId))
      return undefined
    }
    if (resource.value.state.status === 'unsupported') {
      issues.push(issue('FORMAT_UNSUPPORTED', '资源定义需要未支持的能力', body.resourceId))
      return undefined
    }
    if (this.hasRevisionCycle(revisionId)) {
      issues.push(issue('RECORD_INVALID', '资源版本谱系包含循环', revisionId))
    }
    for (const domainRecordId of body.domainRecordIds) {
      this.resolveRecordDependency(domainRecordId, issues, '资源版本配套记录尚未到齐')
    }
    for (const parentId of body.parentRevisionIds) {
      const parent = lookup(this.revisionsById, parentId)
      if (parent.kind === 'missing') {
        issues.push(issue('REFERENCE_MISSING', '父资源版本尚未到齐', parentId))
      } else if (parent.kind === 'ambiguous') {
        issues.push(issue('RECORD_INVALID', '父资源版本编号不唯一', parentId))
      } else if (parent.value.state.status === 'unsupported') {
        issues.push(issue('FORMAT_UNSUPPORTED', '父资源版本需要未支持的能力', parentId))
      } else if (parent.value.record.body.resourceId !== body.resourceId) {
        issues.push(issue('RECORD_INVALID', '父资源版本不属于同一资源', parentId))
      }
    }
    return body
  }

  private evaluate(recordId: Digest): CommitProjection {
    const cached = this.cache.get(recordId)
    if (cached !== undefined) return cached
    const entry = this.commitsById.get(recordId)
    if (entry === undefined) {
      const state = this.stateById.get(recordId)
      if (state === undefined) return { recordId, status: 'waiting', issues: [issue('REFERENCE_MISSING', '父提交尚未到齐', recordId)] }
      if (state.status === 'unsupported') {
        return { recordId, status: 'unsupported', issues: [issue('FORMAT_UNSUPPORTED', '提交需要未支持的能力', recordId)] }
      }
      if (state.status === 'invalid') {
        return { recordId, status: 'invalid', issues: [issue(state.code, state.message, recordId)] }
      }
      return { recordId, status: 'invalid', issues: [issue('RECORD_INVALID', '父提交引用指向了非提交记录', recordId)] }
    }
    const issues: ProjectionIssue[] = []
    if (entry.state.status === 'unsupported') {
      issues.push(issue('FORMAT_UNSUPPORTED', '提交需要未支持的能力', entry.id))
    } else {
      const body = entry.record.body
      for (const parentId of body.parentCommitIds) {
        const parent = this.evaluate(parentId)
        if (parent.status !== 'ready') issues.push(issueForStatus(parent.status, parentId))
      }
      for (const recordRef of body.recordRefs) {
        const dependent = this.resolveRecordDependency(recordRef, issues)
        if (dependent !== undefined) {
          if ((dependent.record.kind === 'case.candidate' || dependent.record.kind === 'case.validation')
            && dependent.record.body.restrictionGeneration !== body.restrictionGeneration) {
            issues.push(issue('RESTRICTION_CHANGED', '提交与其引用记录的限制代次不一致', dependent.id))
          }
          for (const digest of contentDigestsInRecord(dependent.record)) {
            const status = this.contentStatus(digest)
            if (status === 'waiting') issues.push(issue('CONTENT_WAITING', '提交引用的内容尚未到齐', digest))
            else if (status === 'corrupt') issues.push(issue('CONTENT_CORRUPT', '提交引用的内容摘要不匹配', digest))
          }
        }
      }
      const commitContent = new Set<Digest>()
      for (const pair of body.revisions) {
        const revision = this.checkRevision(pair.revisionId, pair.resourceId, issues)
        if (revision !== undefined) commitContent.add(revision.snapshotDigest)
      }
      for (const digest of commitContent) {
        const status = this.contentStatus(digest)
        if (status === 'waiting') issues.push(issue('CONTENT_WAITING', '提交引用的快照内容尚未到齐', digest))
        else if (status === 'corrupt') issues.push(issue('CONTENT_CORRUPT', '提交引用的快照内容摘要不匹配', digest))
      }
      if (body.restrictionGeneration > this.currentRestrictionGeneration) {
        issues.push(issue('REFERENCE_MISSING', '提交所需的限制代次尚未到齐', entry.id))
      }
    }
    if (this.conflictingCommitIds.has(entry.id)) {
      issues.push(issue('OPERATION_ID_CONFLICT', '同一操作编号产生了多个提交', entry.id))
    }
    const result: CommitProjection = { recordId: entry.id, status: statusFromIssues(issues), issues }
    this.cache.set(recordId, result)
    return result
  }
}

function duplicateOperationCommitIds(commits: readonly CommitEntry[]): ReadonlySet<string> {
  const groups = new Map<string, string[]>()
  for (const entry of commits) appendIndex(groups, entry.record.body.operationId, entry.id)
  const conflicting = new Set<string>()
  for (const ids of groups.values()) {
    if (ids.length > 1) for (const id of ids) conflicting.add(id)
  }
  return conflicting
}

/**
 * Derive record, content, commit, branch, and decision state without filesystem access.
 * @param input - Immutable record files, observed content bytes, and supported capabilities.
 * @returns A deterministic projection that is independent of input order.
 */
export function projectPatentCase(input: PatentCaseProjectionInput): PatentCaseProjection {
  const capabilities = new Set(input.capabilities ?? [])
  const { states, entries, byId } = parseRecords(input, capabilities)
  const stateById = new Map(states.map(state => [state.id, state]))

  const resourcesById = new Map<string, ResourceEntry[]>()
  const revisionsById = new Map<string, RevisionEntry[]>()
  const commits: CommitEntry[] = []
  const restrictionSources: RestrictionProjectionSource[] = []
  const clearDigests = new Set<string>()
  const contentDigests = new Set<Digest>()

  for (const entry of entries) {
    if (entry.record.kind === 'case.resource') {
      appendIndex(resourcesById, entry.record.body.resourceId, { ...entry, record: entry.record })
    } else if (entry.record.kind === 'case.revision') {
      appendIndex(revisionsById, entry.record.body.revisionId, { ...entry, record: entry.record })
    } else if (entry.record.kind === 'case.commit') {
      commits.push({ ...entry, record: entry.record })
    } else if (entry.record.kind === 'case.restriction') {
      const restriction = { ...entry, record: entry.record } as RestrictionEntry
      restrictionSources.push({ id: restriction.id, record: restriction.record, status: entry.state.status })
    }
    if (entry.state.status === 'valid') {
      for (const digest of contentDigestsInRecord(entry.record)) contentDigests.add(digest)
      if (entry.record.kind === 'case.clearing') {
        for (const digest of entry.record.body.objectDigests) clearDigests.add(digest)
      }
    }
  }

  const contentByDigest = new Map<string, Uint8Array[]>()
  for (const item of input.contents ?? []) {
    const values = contentByDigest.get(item.digest)
    if (values === undefined) contentByDigest.set(item.digest, [item.bytes])
    else values.push(item.bytes)
  }
  const contentCache = new Map<string, ContentProjection['status']>()

  const contentStatus = (text: string): ContentProjection['status'] => {
    const cached = contentCache.get(text)
    if (cached !== undefined) return cached
    let status: ContentProjection['status']
    if (clearDigests.has(text)) status = 'cleared'
    else {
      const copies = contentByDigest.get(text)
      if (copies === undefined || copies.length === 0) status = 'waiting'
      else status = copies.some(bytes => contentDigest(bytes) === text) ? 'available' : 'corrupt'
    }
    contentCache.set(text, status)
    return status
  }

  const contentStates: ContentProjection[] = [...contentDigests]
    .sort()
    .map(digest => ({ digest, status: contentStatus(digest) }))

  const { restrictions, restrictionGeneration, securityIssues } = projectRestrictions(restrictionSources, states)

  const commitById = new Map(commits.map(entry => [entry.id, entry]))
  const commitResolver = new CommitResolver(
    commitById,
    stateById,
    byId,
    resourcesById,
    revisionsById,
    contentStatus,
    duplicateOperationCommitIds(commits),
    restrictionGeneration,
  )
  const commitProjections = commitResolver.projectCommits()

  const activeRevisionsByResource = new Map<string, Map<string, RevisionBody>>()
  for (const entry of commits) {
    if (!commitResolver.isReady(entry.id)) continue
    for (const pair of entry.record.body.revisions) {
      const revision = (lookup(revisionsById, pair.revisionId) as { readonly kind: 'found'; readonly value: RevisionEntry }).value
      let resourceMap = activeRevisionsByResource.get(pair.resourceId)
      if (resourceMap === undefined) {
        resourceMap = new Map()
        activeRevisionsByResource.set(pair.resourceId, resourceMap)
      }
      resourceMap.set(pair.revisionId, revision.record.body)
    }
  }

  const resourceProjections: ResourceProjection[] = []
  for (const [resourceId, resourceEntries] of resourcesById) {
    if (resourceEntries.length !== 1) continue
    const resourceEntry = resourceEntries[0] as ResourceEntry
    if (resourceEntry.state.status !== 'valid') continue
    const body = resourceEntry.record.body
    const active = activeRevisionsByResource.get(resourceId) ?? new Map<string, RevisionBody>()
    const parentRevisions = new Set<string>()
    for (const revision of active.values()) {
      for (const parentId of revision.parentRevisionIds) {
        if (active.has(parentId)) parentRevisions.add(parentId)
      }
    }
    const heads: ResourceHead[] = [...active.entries()]
      .filter(([revisionId]) => !parentRevisions.has(revisionId))
      .map(([, revision]) => ({
        revisionId: revision.revisionId,
        snapshotDigest: revision.snapshotDigest,
        status: contentStatus(revision.snapshotDigest),
      }))
      .sort((left, right) => left.revisionId.localeCompare(right.revisionId))
    resourceProjections.push({
      resourceId: body.resourceId,
      domainType: body.domainType,
      scope: body.scope,
      ...(body.scope === 'project' ? { projectId: body.projectId } : {}),
      heads,
      requiresResolution: heads.length > 1,
    })
  }
  resourceProjections.sort((left, right) => left.resourceId.localeCompare(right.resourceId))

  const { candidates, decisions, decisionHeads } = resolveCaseSemantics({
    entries: entries.map(entry => ({ id: entry.id, record: entry.record, status: entry.state.status })),
    states,
    contents: contentStates,
    resources: resourceProjections,
    restrictionGeneration,
    activeRestrictionHeads: restrictions.filter(restriction => restriction.active).length,
    securityIssues,
  })

  return {
    records: states,
    contents: contentStates,
    commits: commitProjections,
    resources: resourceProjections,
    candidates,
    decisions,
    decisionHeads,
    restrictions,
    restrictionGeneration,
    securityIssues,
  }
}
