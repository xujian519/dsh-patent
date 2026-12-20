import type {
  CandidateBody,
  CandidateProjection,
  CaseRecord,
  ContentProjection,
  DecisionBody,
  DecisionProjection,
  Digest,
  ProjectionIssue,
  RecordEnvelope,
  RecordProjection,
  RequirementBody,
  ResourceBody,
  ResourceProjection,
  RevisionBody,
  ValidationBody,
} from './types.ts'

/** One usable parsed record supplied to candidate and decision resolution. */
export interface SemanticsRecordSource {
  readonly id: Digest
  readonly record: CaseRecord
  readonly status: 'valid' | 'unsupported'
}

/** Immutable observations needed to resolve candidates and decisions. */
export interface CaseSemanticsInput {
  readonly entries: readonly SemanticsRecordSource[]
  readonly states: readonly RecordProjection[]
  readonly contents: readonly ContentProjection[]
  readonly resources: readonly ResourceProjection[]
  readonly restrictionGeneration: number
  readonly activeRestrictionHeads: number
  readonly securityIssues: readonly ProjectionIssue[]
}

/** Candidate and decision projections resolved from immutable records. */
export interface CaseSemanticsResult {
  readonly candidates: readonly CandidateProjection[]
  readonly decisions: readonly DecisionProjection[]
  readonly decisionHeads: readonly DecisionBody['decisionId'][]
}

type CandidateAvailability = CandidateProjection['availability']
type DecisionStatus = DecisionProjection['status']

interface MutableCandidate extends Omit<CandidateProjection, 'availability' | 'acceptance' | 'issues'> {
  availability: CandidateAvailability
  acceptance: CandidateProjection['acceptance']
  issues: ProjectionIssue[]
}

interface MutableDecision extends Omit<DecisionProjection, 'status' | 'issues'> {
  status: DecisionStatus
  issues: ProjectionIssue[]
}

type ResourceSemanticsSource = SemanticsRecordSource & { readonly record: RecordEnvelope<'case.resource', ResourceBody> }
type RevisionSemanticsSource = SemanticsRecordSource & { readonly record: RecordEnvelope<'case.revision', RevisionBody> }
type CandidateSemanticsSource = SemanticsRecordSource & { readonly record: RecordEnvelope<'case.candidate', CandidateBody> }
type DecisionSemanticsSource = SemanticsRecordSource & { readonly record: RecordEnvelope<'case.decision', DecisionBody> }
type RequirementSemanticsSource = SemanticsRecordSource & { readonly record: RecordEnvelope<'case.requirement', RequirementBody> }

type Lookup<T> = {
  readonly kind: 'missing'
} | {
  readonly kind: 'ambiguous'
} | {
  readonly kind: 'found'
  readonly value: T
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

function issue(code: ProjectionIssue['code'], message: string, ref: string): ProjectionIssue {
  return { code, message, ref }
}

function appendRecordReferenceIssues(
  ids: readonly string[],
  statesById: ReadonlyMap<string, RecordProjection>,
  issues: ProjectionIssue[],
  missingMessage: string,
): void {
  for (const digest of ids) {
    const state = statesById.get(digest)
    if (state === undefined) issues.push(issue('REFERENCE_MISSING', missingMessage, digest))
    else if (state.status === 'invalid') issues.push(issue(state.code, state.message, digest))
    else if (state.status === 'unsupported') issues.push(issue('FORMAT_UNSUPPORTED', state.message, digest))
  }
}

const AVAILABILITY_PRIORITY: Readonly<Record<CandidateAvailability, number>> = {
  ready: 0,
  waiting: 1,
  stale: 2,
  blocked: 3,
  invalid: 4,
  unsupported: 5,
}

const DECISION_PRIORITY: Readonly<Record<DecisionStatus, number>> = AVAILABILITY_PRIORITY

const STATUS_BY_CODE: Readonly<Record<ProjectionIssue['code'], CandidateAvailability>> = {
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
  REVISION_STALE: 'stale',
  DEPENDENCY_STALE: 'stale',
  RESTRICTION_CHANGED: 'stale',
  TOOL_NOT_ADAPTED: 'unsupported',
  CONTENT_WAITING: 'waiting',
  REFERENCE_MISSING: 'waiting',
}

function candidateAvailability(issues: readonly ProjectionIssue[]): CandidateAvailability {
  let status: CandidateAvailability = 'ready'
  for (const item of issues) {
    const current = STATUS_BY_CODE[item.code]
    if (AVAILABILITY_PRIORITY[current] > AVAILABILITY_PRIORITY[status]) status = current
  }
  return status
}

function issueForCandidateStatus(status: Exclude<CandidateAvailability, 'ready'>, id: string, candidate: CandidateProjection): ProjectionIssue {
  if (status === 'blocked' || status === 'invalid') {
    const cause = candidate.issues.find(item => STATUS_BY_CODE[item.code] === status) as ProjectionIssue
    return issue(cause.code, status === 'blocked' ? '候选引用内容不可用' : '候选记录无效', id)
  }
  const fixed: Readonly<Record<'stale' | 'waiting' | 'unsupported', readonly [ProjectionIssue['code'], string]>> = {
    stale: ['REVISION_STALE', '候选基准已经变化'],
    waiting: ['REFERENCE_MISSING', '候选依赖尚未到齐'],
    unsupported: ['FORMAT_UNSUPPORTED', '候选需要未支持的能力'],
  }
  const [code, message] = fixed[status]
  return issue(code, message, id)
}

const DECISION_ISSUES: Readonly<Record<Exclude<DecisionStatus, 'ready'>, readonly [ProjectionIssue['code'], string]>> = {
  stale: ['REVISION_STALE', '基准决定已经过期'],
  waiting: ['REFERENCE_MISSING', '父决定尚未到齐'],
  blocked: ['CONTENT_CORRUPT', '父决定引用内容不可用'],
  invalid: ['RECORD_INVALID', '父决定记录无效'],
  unsupported: ['FORMAT_UNSUPPORTED', '父决定需要未支持的能力'],
}

function issueForDecisionStatus(status: Exclude<DecisionStatus, 'ready'>, id: string): ProjectionIssue {
  const [code, message] = DECISION_ISSUES[status]
  return issue(code, message, id)
}

function strongestDecision(issues: readonly ProjectionIssue[]): DecisionStatus {
  let status: DecisionStatus = 'ready'
  for (const item of issues) {
    const mapped = STATUS_BY_CODE[item.code]
    if (DECISION_PRIORITY[mapped] > DECISION_PRIORITY[status]) status = mapped
  }
  return status
}

function candidateProjectionFromEntry(
  entry: CandidateSemanticsSource,
  body: CandidateBody,
  input: CaseSemanticsInput,
  statesById: ReadonlyMap<string, RecordProjection>,
  resourceProjections: ReadonlyMap<string, ResourceProjection>,
  resourcesBySemantic: ReadonlyMap<string, ResourceSemanticsSource[]>,
  revisionsBySemantic: ReadonlyMap<string, RevisionSemanticsSource[]>,
  contents: ReadonlyMap<string, ContentProjection['status']>,
): MutableCandidate {
  const issues: ProjectionIssue[] = []
  if (entry.status === 'unsupported') {
    issues.push(issue('FORMAT_UNSUPPORTED', '候选记录需要未支持的能力', entry.id))
  } else {
    for (const target of body.targets) {
      const resource = lookup(resourcesBySemantic, target.resourceId)
      if (resource.kind === 'missing') {
        issues.push(issue('REFERENCE_MISSING', '候选目标资源尚未定义', target.resourceId))
        continue
      }
      if (resource.kind === 'ambiguous') {
        issues.push(issue('RECORD_INVALID', '候选目标资源定义不唯一', target.resourceId))
        continue
      }
      if (resource.value.status === 'unsupported') {
        issues.push(issue('FORMAT_UNSUPPORTED', '候选目标资源需要未支持的能力', target.resourceId))
        continue
      }
      const current = resourceProjections.get(target.resourceId) as ResourceProjection
      if (target.baseRevisionId === null) {
        if (current.heads.length > 0) {
          issues.push(issue('REVISION_STALE', '新资源基准上已经存在后续版本', target.resourceId))
        }
        continue
      }
      const base = lookup(revisionsBySemantic, target.baseRevisionId)
      if (base.kind === 'missing') {
        issues.push(issue('REFERENCE_MISSING', '候选基准版本尚未到齐', target.baseRevisionId))
        continue
      }
      if (base.kind === 'ambiguous') {
        issues.push(issue('RECORD_INVALID', '候选基准版本编号不唯一', target.baseRevisionId))
        continue
      }
      if (base.value.status === 'unsupported') {
        issues.push(issue('FORMAT_UNSUPPORTED', '候选基准版本需要未支持的能力', target.baseRevisionId))
        continue
      }
      if (base.value.record.body.resourceId !== target.resourceId) {
        issues.push(issue('RECORD_INVALID', '候选基准版本不属于目标资源', target.baseRevisionId))
        continue
      }
      const baseContent = contents.get(base.value.record.body.snapshotDigest) as ContentProjection['status']
      const currentHead = current.heads.find(head => head.revisionId === target.baseRevisionId)
      if (baseContent === 'cleared') issues.push(issue('CONTENT_CLEARED', '候选基准内容已清除', base.value.record.body.snapshotDigest))
      else if (baseContent === 'corrupt') issues.push(issue('CONTENT_CORRUPT', '候选基准内容损坏', base.value.record.body.snapshotDigest))
      else if (baseContent === 'waiting') issues.push(issue('CONTENT_WAITING', '候选基准内容尚未到齐', base.value.record.body.snapshotDigest))
      else if (currentHead === undefined) issues.push(issue('REVISION_STALE', '候选基准已不是当前工作头部', target.baseRevisionId))
      appendRecordReferenceIssues(base.value.record.body.domainRecordIds, statesById, issues, '资源版本配套记录尚未到齐')
    }
    for (const digest of body.artifactDigests) {
      const status = contents.get(digest) as ContentProjection['status']
      if (status === 'cleared') issues.push(issue('CONTENT_CLEARED', '候选产物已清除', digest))
      else if (status === 'corrupt') issues.push(issue('CONTENT_CORRUPT', '候选产物内容损坏', digest))
      else if (status === 'waiting') issues.push(issue('CONTENT_WAITING', '候选产物内容尚未到齐', digest))
    }
    appendRecordReferenceIssues(body.domainRecordIds, statesById, issues, '候选配套记录尚未到齐')
    for (const securityIssue of input.securityIssues) issues.push(securityIssue)
    if (input.activeRestrictionHeads > 1) {
      issues.push(issue('REFERENCE_MISSING', '并发内容限制尚未合并为单一有效头部', entry.id))
    }
    if (body.restrictionGeneration < input.restrictionGeneration) {
      issues.push(issue('REVISION_STALE', '候选基于旧的内容限制代次', entry.id))
    } else if (body.restrictionGeneration > input.restrictionGeneration) {
      issues.push(issue('REFERENCE_MISSING', '候选所需的限制代次尚未到齐', entry.id))
    }
  }
  return {
    recordId: entry.id,
    candidateId: body.candidateId,
    operationId: body.operationId,
    requestDigest: body.requestDigest,
    availability: candidateAvailability(issues),
    acceptance: 'undecided',
    issues,
  }
}

function decisionsHeadIds(decisions: readonly DecisionProjection[]): DecisionBody['decisionId'][] {
  const ready = decisions.filter(item => item.status === 'ready')
  const inherited = new Set(ready.flatMap(item => item.baseDecisionIds))
  return ready.filter(item => !inherited.has(item.decisionId)).map(item => item.decisionId).sort()
}

interface SemanticsIndexes {
  readonly resourcesBySemantic: Map<string, ResourceSemanticsSource[]>
  readonly revisionsBySemantic: Map<string, RevisionSemanticsSource[]>
  readonly candidatesBySemantic: Map<string, CandidateSemanticsSource[]>
  readonly decisionsBySemantic: Map<string, DecisionSemanticsSource[]>
  readonly candidateEntries: CandidateSemanticsSource[]
  readonly decisionEntries: DecisionSemanticsSource[]
}

function indexSemantics(entries: readonly SemanticsRecordSource[]): SemanticsIndexes {
  const resourcesBySemantic = new Map<string, ResourceSemanticsSource[]>()
  const revisionsBySemantic = new Map<string, RevisionSemanticsSource[]>()
  const candidatesBySemantic = new Map<string, CandidateSemanticsSource[]>()
  const decisionsBySemantic = new Map<string, DecisionSemanticsSource[]>()
  const candidateEntries: CandidateSemanticsSource[] = []
  const decisionEntries: DecisionSemanticsSource[] = []
  for (const entry of entries) {
    if (entry.record.kind === 'case.resource') {
      appendIndex(resourcesBySemantic, entry.record.body.resourceId, { ...entry, record: entry.record })
    } else if (entry.record.kind === 'case.revision') {
      appendIndex(revisionsBySemantic, entry.record.body.revisionId, { ...entry, record: entry.record })
    } else if (entry.record.kind === 'case.candidate') {
      candidateEntries.push({ ...entry, record: entry.record })
      appendIndex(candidatesBySemantic, entry.record.body.candidateId, { ...entry, record: entry.record })
    } else if (entry.record.kind === 'case.decision') {
      appendIndex(decisionsBySemantic, entry.record.body.decisionId, { ...entry, record: entry.record })
      decisionEntries.push({ ...entry, record: entry.record })
    }
  }
  return { resourcesBySemantic, revisionsBySemantic, candidatesBySemantic, decisionsBySemantic, candidateEntries, decisionEntries }
}

function requirementEntries(entries: readonly SemanticsRecordSource[]): RequirementSemanticsSource[] {
  const requirements: RequirementSemanticsSource[] = []
  for (const entry of entries) {
    if (entry.record.kind === 'case.requirement') {
      requirements.push({ ...entry, record: entry.record })
    }
  }
  return requirements
}

function invalidRequirementIssues(states: readonly RecordProjection[]): ProjectionIssue[] {
  const issues: ProjectionIssue[] = []
  for (const state of states) {
    if (state.kind === 'case.requirement' && state.status === 'invalid') {
      issues.push(issue(state.code, state.message, state.id))
    }
  }
  return issues
}

function markCandidateConflicts(candidates: MutableCandidate[]): void {
  const candidateIdGroups = new Map<string, MutableCandidate[]>()
  for (const candidate of candidates) appendIndex(candidateIdGroups, candidate.candidateId, candidate)
  for (const group of candidateIdGroups.values()) {
    if (group.length < 2) continue
    for (const candidate of group) {
      candidate.issues.push(issue('RECORD_INVALID', '同一候选编号对应了多份不可变记录', candidate.candidateId))
      candidate.availability = 'invalid'
    }
  }
  const operationGroups = new Map<string, MutableCandidate[]>()
  for (const candidate of candidates) appendIndex(operationGroups, candidate.operationId, candidate)
  for (const group of operationGroups.values()) {
    if (group.length < 2) continue
    for (const candidate of group) {
      candidate.issues.push(issue('OPERATION_ID_CONFLICT', '同一操作编号产生了多个候选', candidate.operationId))
      candidate.availability = 'invalid'
    }
  }
}

function selectedRevisionIssues(
  revisionId: string,
  revisionsBySemantic: ReadonlyMap<string, RevisionSemanticsSource[]>,
  resourcesBySemantic: ReadonlyMap<string, ResourceSemanticsSource[]>,
  contents: ReadonlyMap<string, ContentProjection['status']>,
  statesById: ReadonlyMap<string, RecordProjection>,
): ProjectionIssue[] {
  const found = lookup(revisionsBySemantic, revisionId)
  if (found.kind === 'missing') return [issue('REFERENCE_MISSING', '决定引用的资源版本尚未到齐', revisionId)]
  if (found.kind === 'ambiguous') return [issue('RECORD_INVALID', '决定引用的资源版本编号不唯一', revisionId)]
  if (found.value.status === 'unsupported') return [issue('FORMAT_UNSUPPORTED', '决定引用的资源版本需要未支持的能力', revisionId)]
  const revision = found.value.record.body
  const resource = lookup(resourcesBySemantic, revision.resourceId)
  if (resource.kind === 'missing') return [issue('REFERENCE_MISSING', '决定引用版本的资源尚未定义', revision.resourceId)]
  if (resource.kind === 'ambiguous') return [issue('RECORD_INVALID', '决定引用版本的资源定义不唯一', revision.resourceId)]
  if (resource.value.status === 'unsupported') return [issue('FORMAT_UNSUPPORTED', '决定引用版本的资源需要未支持的能力', revision.resourceId)]
  const status = contents.get(revision.snapshotDigest) as ContentProjection['status']
  if (status === 'cleared') return [issue('CONTENT_CLEARED', '决定选择的版本已清除', revision.snapshotDigest)]
  if (status === 'corrupt') return [issue('CONTENT_CORRUPT', '决定选择的版本内容损坏', revision.snapshotDigest)]
  if (status === 'waiting') return [issue('CONTENT_WAITING', '决定选择的版本内容尚未到齐', revision.snapshotDigest)]
  const issues: ProjectionIssue[] = []
  appendRecordReferenceIssues(revision.domainRecordIds, statesById, issues, '资源版本配套记录尚未到齐')
  return issues
}

function applyRejectionPolicy(decisions: readonly MutableDecision[]): void {
  const heads = decisionsHeadIds(decisions)
  const rejectionHeads = decisions.filter(item => item.decision === 'reject' && heads.includes(item.decisionId))
  for (const decision of decisions) {
    if (!heads.includes(decision.decisionId)) continue
    if (decision.decision !== 'merge' && decision.decision !== 'integrate') continue
    const rejection = rejectionHeads.find(reject =>
      reject.decisionId !== decision.decisionId
      && (decision.candidateIds.some(id => reject.candidateIds.includes(id))
        || decision.selectedRevisionIds.some(id => reject.rejectedRevisionIds.includes(id))))
    if (rejection !== undefined) {
      decision.status = 'invalid'
      decision.issues.push(issue('POLICY_DENIED', '自动或并发决定不能重新采用已拒绝的候选或分支', rejection.decisionId))
    }
  }
}

interface IntegrationContext {
  readonly candidatesBySemantic: ReadonlyMap<string, CandidateSemanticsSource[]>
  readonly entryById: ReadonlyMap<string, SemanticsRecordSource>
  readonly revisionsBySemantic: ReadonlyMap<string, RevisionSemanticsSource[]>
  readonly resourcesBySemantic: ReadonlyMap<string, ResourceSemanticsSource[]>
  readonly requirements: readonly RequirementSemanticsSource[]
  readonly invalidRequirementIssues: readonly ProjectionIssue[]
  readonly restrictionGeneration: number
}

function normalizedSet(values: readonly string[]): string {
  return [...new Set(values)].sort().join('\u0000')
}

function validationRevisionKey(refs: readonly {
  readonly resourceId: string
  readonly revisionId: string
  readonly snapshotDigest: string
}[]): string {
  return refs
    .map(ref => `${ref.resourceId}\u0000${ref.revisionId}\u0000${ref.snapshotDigest}`)
    .sort()
    .join('\u0001')
}

function strongestIssue(issues: readonly ProjectionIssue[]): ProjectionIssue {
  let strongest = issues[0] as ProjectionIssue
  for (const item of issues) {
    const status = STATUS_BY_CODE[item.code]
    if (DECISION_PRIORITY[status] > DECISION_PRIORITY[STATUS_BY_CODE[strongest.code]]) strongest = item
  }
  return strongest
}

type IntegrationValidationMatch =
  | { readonly kind: 'match' }
  | { readonly kind: 'unrelated' }
  | { readonly kind: 'relevant'; readonly failure: ProjectionIssue }

function checkIntegrationValidation(
  validation: SemanticsRecordSource,
  requirement: RequirementBody,
  revisionKey: string,
  restrictionGeneration: number,
  outputsOwned: (validationRecordId: Digest, outputDigests: readonly Digest[]) => boolean,
): IntegrationValidationMatch {
  const body = validation.record.body as ValidationBody
  if (body.capability !== requirement.capability || body.integration === undefined
    || validationRevisionKey(body.integration.revisionRefs) !== revisionKey) return { kind: 'unrelated' }
  const issues: ProjectionIssue[] = []
  if (body.restrictionGeneration !== restrictionGeneration) {
    issues.push(issue('RESTRICTION_CHANGED', '整合校验基于旧的内容限制代次', validation.id))
  }
  if (body.implementationVersion !== requirement.implementationVersion || body.ruleVersion !== requirement.ruleVersion) {
    issues.push(issue('DEPENDENCY_STALE', '整合校验的专业实现或规则版本不匹配案件要求', validation.id))
  }
  if (body.outcome === 'failed') issues.push(issue('POLICY_DENIED', '专业整合校验未通过', validation.id))
  if (body.outcome === 'not_assessed') issues.push(issue('REFERENCE_MISSING', '专业整合组合尚未评估', validation.id))
  if (body.conditions.length > 0) issues.push(issue('REFERENCE_MISSING', '整合校验仍依赖未满足的条件', validation.id))
  if (!outputsOwned(validation.id, body.outputDigests)) {
    issues.push(issue('RECORD_INVALID', '整合校验的输出摘要不属于引用它的候选', validation.id))
  }
  return issues.length === 0 ? { kind: 'match' } : { kind: 'relevant', failure: strongestIssue(issues) }
}

function assessProfessionalIntegrations(decisions: readonly MutableDecision[], context: IntegrationContext): void {
  for (const decision of decisions) {
    if (decision.status !== 'ready' || (decision.decision !== 'merge' && decision.decision !== 'integrate')) continue
    const candidates = decision.candidateIds.map(candidateId =>
      (context.candidatesBySemantic.get(candidateId) as CandidateSemanticsSource[])[0] as CandidateSemanticsSource)
    const recordIds = new Set(candidates.flatMap(candidate => candidate.record.body.domainRecordIds))
    const records = [...recordIds].map(recordId => context.entryById.get(recordId) as SemanticsRecordSource)
    const validations = records.filter(record => record.record.kind === 'case.validation')
    const selected = decision.selectedRevisionIds.map((revisionId) => {
      const revision = (lookup(context.revisionsBySemantic, revisionId) as { readonly value: RevisionSemanticsSource }).value.record.body
      const resourceLookup = lookup(context.resourcesBySemantic, revision.resourceId)
      const resource = (resourceLookup as { readonly value: ResourceSemanticsSource }).value.record.body
      return {
        ref: {
          resourceId: revision.resourceId,
          revisionId: revision.revisionId,
          snapshotDigest: revision.snapshotDigest,
        },
        domainType: resource.domainType,
      }
    })
    const revisionKey = validationRevisionKey(selected.map(item => item.ref))
    const domainTypes = normalizedSet(selected.map(item => item.domainType))
    const applicable = context.requirements.filter(record => normalizedSet(record.record.body.domainTypes) === domainTypes)
    const issues: ProjectionIssue[] = [...context.invalidRequirementIssues]
    if (applicable.length === 0 && issues.length === 0) {
      decision.status = 'waiting'
      decision.issues.push(issue('REFERENCE_MISSING', '没有匹配当前领域组合的案件整合要求', decision.decisionId))
      continue
    }
    const outputsOwned = (validationRecordId: Digest, outputDigests: readonly Digest[]): boolean => candidates.some(candidate =>
      candidate.record.body.domainRecordIds.includes(validationRecordId)
      && outputDigests.every(digest => candidate.record.body.artifactDigests.includes(digest)))
    for (const requirementRecord of applicable) {
      if (requirementRecord.status === 'unsupported') {
        issues.push(issue('FORMAT_UNSUPPORTED', '案件要求需要未支持的能力', requirementRecord.record.body.requirementId))
        continue
      }
      const requirement = requirementRecord.record.body
      let matched = false
      const failures: ProjectionIssue[] = []
      for (const validation of validations) {
        const match = checkIntegrationValidation(validation, requirement, revisionKey, context.restrictionGeneration, outputsOwned)
        if (match.kind === 'match') {
          matched = true
          break
        }
        if (match.kind === 'relevant') failures.push(match.failure)
      }
      if (!matched) {
        issues.push(failures.length > 0
          ? strongestIssue(failures)
          : issue('REFERENCE_MISSING', `案件要求 ${requirement.requirementId} 尚无匹配的专业整合校验`, requirement.requirementId))
      }
    }
    if (issues.length > 0) {
      decision.status = strongestDecision(issues)
      decision.issues.push(...issues)
    }
  }
}

function propagateDecisionDependencies(decisions: readonly MutableDecision[]): void {
  const byId = new Map<DecisionBody['decisionId'], MutableDecision>()
  for (const decision of decisions) {
    if (!byId.has(decision.decisionId)) byId.set(decision.decisionId, decision)
  }
  let changed = true
  while (changed) {
    changed = false
    for (const decision of decisions) {
      for (const baseId of decision.baseDecisionIds) {
        const parent = byId.get(baseId)
        if (parent === undefined || parent.status === 'ready') continue
        const problem = issueForDecisionStatus(parent.status, baseId)
        if (decision.issues.some(item => item.code === problem.code && item.ref === baseId)) continue
        decision.issues.push(problem)
        const next = strongestDecision(decision.issues)
        if (next !== decision.status) {
          decision.status = next
          changed = true
        }
      }
    }
  }
}

function applyCandidateAcceptance(candidates: readonly MutableCandidate[], heads: readonly DecisionProjection[]): void {
  for (const candidate of candidates) {
    const relevant = heads.filter(item => item.decision !== 'clear' && item.candidateIds.includes(candidate.candidateId))
    const accepts = relevant.some(item => item.decision !== 'reject')
    const rejects = relevant.some(item => item.decision === 'reject')
    candidate.acceptance = accepts && rejects ? 'conflict' : accepts ? 'accepted' : rejects ? 'rejected' : 'undecided'
  }
}

function appendDecisionConstraintIssues(body: DecisionBody, issues: ProjectionIssue[]): void {
  if (body.decision === 'accept' && body.candidateIds.length === 0) {
    issues.push(issue('RECORD_INVALID', 'accept 决定必须引用候选', body.decisionId))
  }
  if (body.decision === 'reject' && body.selectedRevisionIds.length > 0) {
    issues.push(issue('RECORD_INVALID', 'reject 决定不能同时选择版本', body.decisionId))
  }
  if (body.decision === 'reject' && body.candidateIds.length === 0 && (body.rejectedRevisionIds ?? []).length === 0) {
    issues.push(issue('RECORD_INVALID', 'reject 决定必须拒绝候选或版本', body.decisionId))
  }
  if (body.decision === 'select' && body.selectedRevisionIds.length === 0 && (body.rejectedRevisionIds ?? []).length === 0) {
    issues.push(issue('RECORD_INVALID', 'select 决定必须选择或拒绝至少一个版本', body.decisionId))
  }
  if ((body.decision === 'merge' || body.decision === 'integrate') && body.selectedRevisionIds.length === 0) {
    issues.push(issue('RECORD_INVALID', `${body.decision} 决定必须包含结果版本`, body.decisionId))
  }
  if ((body.decision === 'merge' || body.decision === 'integrate') && body.candidateIds.length === 0) {
    issues.push(issue('RECORD_INVALID', `${body.decision} 决定必须引用专业候选`, body.decisionId))
  }
  const rejected = new Set(body.rejectedRevisionIds ?? [])
  if (body.selectedRevisionIds.some(revisionId => rejected.has(revisionId))) {
    issues.push(issue('RECORD_INVALID', '同一次决定不能同时选择和拒绝同一版本', body.decisionId))
  }
}

/**
 * Resolve immutable candidates, decision dependencies, concurrent decision heads, and rejected branches.
 * @param input - Parsed records, resource heads, content states, and effective restriction generation.
 * @returns Candidate availability, accepted/rejected state, decision statuses, and current decision heads.
 */
export function resolveCaseSemantics(input: CaseSemanticsInput): CaseSemanticsResult {
  const statesById = new Map(input.states.map(state => [state.id, state]))
  const contents = new Map(input.contents.map(content => [content.digest, content.status]))
  const {
    resourcesBySemantic,
    revisionsBySemantic,
    candidatesBySemantic,
    decisionsBySemantic,
    candidateEntries,
    decisionEntries,
  } = indexSemantics(input.entries)
  const entryById = new Map(input.entries.map(entry => [entry.id, entry]))
  const requirements = requirementEntries(input.entries)
  const invalidRequirements = invalidRequirementIssues(input.states)
  const resourceProjections = new Map(input.resources.map(resource => [resource.resourceId, resource]))
  const candidates = candidateEntries.map(entry => candidateProjectionFromEntry(
    entry,
    entry.record.body,
    input,
    statesById,
    resourceProjections,
    resourcesBySemantic,
    revisionsBySemantic,
    contents,
  ))
  markCandidateConflicts(candidates)

  const candidateTechnical = new Map<string, MutableCandidate[]>()
  for (const candidate of candidates) appendIndex(candidateTechnical, candidate.candidateId, candidate)
  const cache = new Map<DecisionBody['decisionId'], MutableDecision>()

  const evaluateDecision = (
    entry: DecisionSemanticsSource,
    visiting: Set<DecisionBody['decisionId']>,
  ): MutableDecision => {
    const body = entry.record.body
    const make = (status: DecisionStatus, issues: ProjectionIssue[]): MutableDecision => ({
      recordId: entry.id,
      decisionId: body.decisionId,
      decision: body.decision,
      status,
      candidateIds: body.candidateIds,
      baseDecisionIds: body.baseDecisionIds,
      selectedRevisionIds: body.selectedRevisionIds,
      rejectedRevisionIds: body.rejectedRevisionIds ?? [],
      issues,
    })
    if ((decisionsBySemantic.get(body.decisionId) as DecisionSemanticsSource[]).length > 1) {
      return make('invalid', [issue('RECORD_INVALID', '同一决定编号对应了多份不可变记录', body.decisionId)])
    }
    const cached = cache.get(body.decisionId)
    if (cached !== undefined) return cached
    if (entry.status === 'unsupported') return make('unsupported', [issue('FORMAT_UNSUPPORTED', '决定记录需要未支持的能力', entry.id)])
    if (visiting.has(body.decisionId)) return make('invalid', [issue('RECORD_INVALID', '基准决定关系包含循环', body.decisionId)])
    visiting.add(body.decisionId)
    try {
      const issues: ProjectionIssue[] = []
      for (const baseId of body.baseDecisionIds) {
        const found = lookup(decisionsBySemantic, baseId)
        if (found.kind === 'missing') {
          issues.push(issue('REFERENCE_MISSING', '基准决定尚未到齐', baseId))
        } else if (found.kind === 'ambiguous') {
          issues.push(issue('RECORD_INVALID', '基准决定编号不唯一', baseId))
        } else if (found.value.status === 'unsupported') {
          issues.push(issue('FORMAT_UNSUPPORTED', '基准决定需要未支持的能力', baseId))
        } else {
          const parent = evaluateDecision(found.value, visiting)
          if (parent.status !== 'ready') issues.push(issueForDecisionStatus(parent.status, baseId))
        }
      }
      for (const candidateId of body.candidateIds) {
        const found = lookup(candidateTechnical, candidateId)
        if (found.kind === 'missing') {
          issues.push(issue('REFERENCE_MISSING', '决定引用的候选尚未到齐', candidateId))
        } else if (found.kind === 'ambiguous') {
          issues.push(issue('RECORD_INVALID', '决定的候选编号不唯一', candidateId))
        } else {
          const candidate = found.value
          if (candidate.availability === 'unsupported') {
            issues.push(issue('FORMAT_UNSUPPORTED', '决定引用的候选需要未支持的能力', candidateId))
          } else if (body.decision !== 'reject' && candidate.availability !== 'ready') {
            issues.push(issueForCandidateStatus(candidate.availability, candidateId, candidate))
          }
        }
      }
      for (const revisionId of body.selectedRevisionIds) {
        issues.push(...selectedRevisionIssues(
          revisionId,
          revisionsBySemantic,
          resourcesBySemantic,
          contents,
          statesById,
        ))
      }
      for (const revisionId of body.rejectedRevisionIds ?? []) {
        const found = lookup(revisionsBySemantic, revisionId)
        if (found.kind === 'missing') issues.push(issue('REFERENCE_MISSING', '决定拒绝的资源版本尚未到齐', revisionId))
        else if (found.kind === 'ambiguous') issues.push(issue('RECORD_INVALID', '决定拒绝的资源版本编号不唯一', revisionId))
        else if (found.value.status === 'unsupported') issues.push(issue('FORMAT_UNSUPPORTED', '决定拒绝的资源版本需要未支持的能力', revisionId))
      }
      appendDecisionConstraintIssues(body, issues)
      const result = make(strongestDecision(issues), issues)
      cache.set(body.decisionId, result)
      return result
    } finally {
      visiting.delete(body.decisionId)
    }
  }

  const decisions = decisionEntries.map(entry => evaluateDecision(entry, new Set()))
  applyRejectionPolicy(decisions)
  assessProfessionalIntegrations(decisions, {
    candidatesBySemantic,
    entryById,
    revisionsBySemantic,
    resourcesBySemantic,
    requirements,
    invalidRequirementIssues: invalidRequirements,
    restrictionGeneration: input.restrictionGeneration,
  })
  propagateDecisionDependencies(decisions)
  const finalHeads = decisionsHeadIds(decisions)
  applyCandidateAcceptance(candidates, decisions.filter(item => finalHeads.includes(item.decisionId)))

  return {
    candidates: candidates.sort((left, right) => left.recordId.localeCompare(right.recordId)),
    decisions: decisions.sort((left, right) => left.recordId.localeCompare(right.recordId)),
    decisionHeads: finalHeads,
  }
}
