import { describe, expect, it } from 'vitest'
import {
  canonicalDigest,
  canonicalizeJson,
  contentDigest,
  projectPatentCase,
  type CandidateProjection,
  type DecisionProjection,
} from '../src/protocol.ts'

const encoder = new TextEncoder()
const producer = {
  kind: 'service',
  id: 'patent-case',
  version: '0.3.0',
  actorName: '测试用户',
  actorId: 'actor_11111111111111111111111111111111',
  deviceId: 'device_22222222222222222222222222222222',
} as const
const resourceId = 'resource_11111111111111111111111111111111'
const otherResourceId = 'resource_22222222222222222222222222222222'
const revisionA = 'revision_11111111111111111111111111111111'
const revisionB = 'revision_22222222222222222222222222222222'
const baseBytes = encoder.encode('base')
const baseDigest = contentDigest(baseBytes)
const nextBytes = encoder.encode('next')
const nextDigest = contentDigest(nextBytes)
const artifactBytes = encoder.encode('artifact')
const artifactDigest = contentDigest(artifactBytes)

let operationSequence = 0
function nextOperationId() {
  operationSequence += 1
  return `operation_${operationSequence.toString(16).padStart(32, '0')}`
}

function record<B extends Record<string, unknown>>(kind: string, body: B, extra: Record<string, unknown> = {}) {
  return { schemaVersion: 1, kind, createdAt: '2026-12-20T00:00:00.000Z', producer, body, ...extra }
}

function stored(value: unknown) {
  return { id: canonicalDigest(value), text: canonicalizeJson(value) }
}

function resource(
  id = resourceId,
  extra: Record<string, unknown> = {},
  domainType = 'patent-writing',
) {
  return record('case.resource', {
    resourceId: id,
    scope: 'shared',
    domainType,
    operationId: nextOperationId(),
  }, extra)
}

function revision(
  revisionId: string,
  snapshotDigest: string,
  parents: string[] = [],
  resourceValue = resourceId,
  extra: Record<string, unknown> = {},
) {
  return record('case.revision', {
    revisionId,
    resourceId: resourceValue,
    parentRevisionIds: parents,
    snapshotDigest,
    mediaType: 'text/plain',
    byteLength: 6,
    domainRecordIds: [],
  }, extra)
}

function commit(
  revisionId: string,
  options: { parents?: string[]; recordRefs?: string[]; operationId?: string; resourceValue?: string } = {},
) {
  return record('case.commit', {
    operationId: options.operationId ?? nextOperationId(),
    parentCommitIds: options.parents ?? [],
    revisions: [{ resourceId: options.resourceValue ?? resourceId, revisionId }],
    recordRefs: options.recordRefs ?? [],
    restrictionGeneration: 0,
  })
}

let candidateSequence = 0
function candidate(options: {
  candidateId?: string
  operationId?: string
  baseRevisionId?: string | null
  artifactDigests?: string[]
  domainRecordIds?: string[]
  restrictionGeneration?: number
  requestDigest?: string
  resourceValue?: string
  extra?: Record<string, unknown>
} = {}) {
  candidateSequence += 1
  return record('case.candidate', {
    candidateId: options.candidateId ?? `candidate_${candidateSequence.toString(16).padStart(32, '0')}`,
    operationId: options.operationId ?? nextOperationId(),
    targets: [{
      resourceId: options.resourceValue ?? resourceId,
      baseRevisionId: options.baseRevisionId === undefined ? revisionA : options.baseRevisionId,
    }],
    artifactDigests: options.artifactDigests ?? [artifactDigest],
    domainRecordIds: options.domainRecordIds ?? [],
    inputRefs: [],
    restrictionGeneration: options.restrictionGeneration ?? 0,
    requestDigest: options.requestDigest ?? artifactDigest,
  }, options.extra)
}

function decision(
  decisionId: string,
  kind: 'accept' | 'reject' | 'select' | 'merge' | 'integrate' | 'clear',
  options: {
    candidateIds?: string[]
    selectedRevisionIds?: string[]
    rejectedRevisionIds?: string[]
    baseDecisionIds?: string[]
  } = {},
) {
  return record('case.decision', {
    decisionId: `decision_${decisionId.repeat(32)}`,
    operationId: nextOperationId(),
    decision: kind,
    candidateIds: options.candidateIds ?? [],
    baseDecisionIds: options.baseDecisionIds ?? [],
    selectedRevisionIds: options.selectedRevisionIds ?? [],
    ...(options.rejectedRevisionIds === undefined ? {} : { rejectedRevisionIds: options.rejectedRevisionIds }),
  })
}

function project(records: unknown[], contents: [string, Uint8Array][] = [[
  baseDigest, baseBytes,
], [artifactDigest, artifactBytes]]) {
  return projectPatentCase({
    records: records.map(stored),
    contents: contents.map(([digest, bytes]) => ({ digest, bytes })),
    capabilities: [],
  })
}

function findCandidate(candidates: readonly CandidateProjection[], id: string) {
  return candidates.find(item => item.candidateId === id)
}

function findDecision(decisions: readonly DecisionProjection[], id: string) {
  return decisions.find(item => item.decisionId === id)
}

describe('candidate applicability', () => {
  it('is ready only while every target base and artifact is current, available and within the same restriction generation', () => {
    const res = resource()
    const revA = revision(revisionA, baseDigest)
    const firstCommit = commit(revisionA)
    const current = candidate()
    const projection = project([res, revA, firstCommit, current])
    expect(projection.candidates).toEqual([expect.objectContaining({
      candidateId: current.body.candidateId,
      availability: 'ready',
      acceptance: 'undecided',
    })])

    const revB = revision(revisionB, nextDigest, [revisionA])
    const secondCommit = commit(revisionB, { parents: [canonicalDigest(firstCommit)] })
    const moved = project(
      [res, revA, revB, firstCommit, secondCommit, current],
      [[baseDigest, baseBytes], [nextDigest, nextBytes], [artifactDigest, artifactBytes]],
    )
    expect(findCandidate(moved.candidates, current.body.candidateId)).toMatchObject({
      availability: 'stale',
      issues: [expect.objectContaining({ code: 'REVISION_STALE' })],
    })

    const noArtifact = project([res, revA, firstCommit, current], [[baseDigest, baseBytes]])
    expect(findCandidate(noArtifact.candidates, current.body.candidateId)?.availability).toBe('waiting')
    const corrupt = project([res, revA, firstCommit, current], [[baseDigest, baseBytes], [artifactDigest, encoder.encode('damaged')]])
    expect(findCandidate(corrupt.candidates, current.body.candidateId)?.availability).toBe('blocked')

    const newResource = candidate({ resourceValue: otherResourceId, baseRevisionId: null })
    const newResourceProjection = project([resource(otherResourceId), revA, firstCommit, newResource])
    expect(findCandidate(newResourceProjection.candidates, newResource.body.candidateId)?.availability).toBe('ready')
    const existingResourceAsNew = candidate({ baseRevisionId: null })
    const existingResourceProjection = project([res, revA, firstCommit, existingResourceAsNew])
    expect(findCandidate(existingResourceProjection.candidates, existingResourceAsNew.body.candidateId)?.availability)
      .toBe('stale')
  })

  it('waits for missing bases or domain records and invalidates mismatched bases, ambiguous identities and duplicate operations', () => {
    const missingBase = candidate({ baseRevisionId: 'revision_ffffffffffffffffffffffffffffffff' })
    expect(findCandidate(project([resource(), missingBase]).candidates, missingBase.body.candidateId)?.availability).toBe('waiting')

    const mismatched = candidate()
    const mismatchedProjection = project([resource(), revision(revisionA, baseDigest, [], otherResourceId), mismatched])
    expect(findCandidate(mismatchedProjection.candidates, mismatched.body.candidateId)?.availability).toBe('invalid')

    const missingDomain = candidate({ domainRecordIds: [`sha256:${'f'.repeat(64)}`] })
    expect(findCandidate(project([resource(), missingDomain]).candidates, missingDomain.body.candidateId)?.availability).toBe('waiting')

    const invalidDomain = record('case.revision', {})
    const withInvalidDomain = candidate({ domainRecordIds: [canonicalDigest(invalidDomain)] })
    const invalidDomainProjection = project([resource(), invalidDomain, withInvalidDomain])
    expect(findCandidate(invalidDomainProjection.candidates, withInvalidDomain.body.candidateId)?.availability)
      .toBe('invalid')

    const unsupportedDomain = record('patent.writing.analysis', { ok: true }, { requires: ['future.analysis.v2'] })
    const withUnsupported = candidate({ domainRecordIds: [canonicalDigest(unsupportedDomain)] })
    const unsupportedDomainProjection = project([resource(), unsupportedDomain, withUnsupported])
    expect(findCandidate(unsupportedDomainProjection.candidates, withUnsupported.body.candidateId)?.availability)
      .toBe('unsupported')

    const sharedCandidateId = 'candidate_11111111111111111111111111111111'
    const duplicateIdentity = project([
      resource(),
      candidate({ candidateId: sharedCandidateId, artifactDigests: [] }),
      candidate({ candidateId: sharedCandidateId, artifactDigests: [artifactDigest] }),
    ])
    expect(duplicateIdentity.candidates.every(item => item.availability === 'invalid')).toBe(true)

    const sharedOperationId = nextOperationId()
    const duplicateOperation = project([
      resource(),
      candidate({ operationId: sharedOperationId, baseRevisionId: null }),
      candidate({ operationId: sharedOperationId, baseRevisionId: null }),
    ])
    expect(duplicateOperation.candidates.every(item => item.issues.some(issue => issue.code === 'OPERATION_ID_CONFLICT'))).toBe(true)
  })

  it('invalidates duplicate commits for one operation and respects the current restriction generation', () => {
    const sharedOperationId = nextOperationId()
    const res = resource()
    const rev = revision(revisionA, baseDigest)
    const first = commit(revisionA, { operationId: sharedOperationId })
    const second = commit(revisionA, { operationId: sharedOperationId, recordRefs: [artifactDigest] })
    const projection = project([res, rev, first, second])
    expect(projection.commits).toHaveLength(2)
    expect(projection.commits.every(item => item.status === 'invalid' && item.issues.some(issue => issue.code === 'OPERATION_ID_CONFLICT')))
      .toBe(true)

    const restrictionRecord = record('case.restriction', {
      restrictionId: 'restriction_11111111111111111111111111111111',
      generation: 1,
      parentRestrictionIds: [],
      mode: 'restrict',
      rules: [{ ruleId: 'r', effect: 'deny', action: 'network.fetch' }],
      operationId: nextOperationId(),
    })
    const oldCandidate = candidate({ baseRevisionId: null, restrictionGeneration: 0 })
    const futureCandidate = candidate({ baseRevisionId: null, restrictionGeneration: 2 })
    const restrictions = project([resource(), restrictionRecord, oldCandidate, futureCandidate])
    expect(findCandidate(restrictions.candidates, oldCandidate.body.candidateId)?.availability).toBe('stale')
    expect(findCandidate(restrictions.candidates, futureCandidate.body.candidateId)?.availability).toBe('waiting')

    const concurrentRestriction = record('case.restriction', {
      restrictionId: 'restriction_22222222222222222222222222222222',
      generation: 1,
      parentRestrictionIds: [],
      mode: 'restrict',
      rules: [{ ruleId: 'r2', effect: 'deny', action: 'model.call' }],
      operationId: nextOperationId(),
    })
    const currentCandidate = candidate({ baseRevisionId: null, restrictionGeneration: 1 })
    const unresolved = project([resource(), restrictionRecord, concurrentRestriction, currentCandidate])
    expect(findCandidate(unresolved.candidates, currentCandidate.body.candidateId)?.availability).toBe('waiting')
  })

  it('fails closed for unsupported or ambiguous resources, revisions, domain records and unavailable base content', () => {
    const unsupportedCandidate = candidate({ extra: { requires: ['future.candidate.v1'] } })
    expect(findCandidate(project([resource(), unsupportedCandidate]).candidates, unsupportedCandidate.body.candidateId)?.availability)
      .toBe('unsupported')

    const missingResourceCandidate = candidate({ resourceValue: otherResourceId, baseRevisionId: null })
    expect(findCandidate(project([missingResourceCandidate]).candidates, missingResourceCandidate.body.candidateId)?.availability)
      .toBe('waiting')

    const ambiguousResourceCandidate = candidate({ resourceValue: otherResourceId, baseRevisionId: null })
    expect(findCandidate(project([
      resource(otherResourceId, {}, 'patent-writing'),
      resource(otherResourceId, {}, 'patent-drawing'),
      ambiguousResourceCandidate,
    ]).candidates, ambiguousResourceCandidate.body.candidateId)?.availability).toBe('invalid')

    const unsupportedResourceCandidate = candidate({ resourceValue: otherResourceId, baseRevisionId: null })
    expect(findCandidate(project([
      resource(otherResourceId, { requires: ['future.resource.v2'] }),
      unsupportedResourceCandidate,
    ]).candidates, unsupportedResourceCandidate.body.candidateId)?.availability).toBe('unsupported')

    const ambiguousBase = candidate()
    expect(findCandidate(project([
      resource(),
      revision(revisionA, baseDigest),
      revision(revisionA, nextDigest),
      ambiguousBase,
    ]).candidates, ambiguousBase.body.candidateId)?.availability).toBe('invalid')

    const unsupportedBase = candidate()
    expect(findCandidate(project([
      resource(),
      revision(revisionA, baseDigest, [], resourceId, { requires: ['future.revision.v2'] }),
      unsupportedBase,
    ]).candidates, unsupportedBase.body.candidateId)?.availability).toBe('unsupported')

    const waitingBase = candidate()
    expect(findCandidate(project(
      [resource(), revision(revisionA, baseDigest), commit(revisionA), waitingBase],
      [[artifactDigest, artifactBytes]],
    ).candidates, waitingBase.body.candidateId)?.availability).toBe('waiting')

    const corruptBase = candidate()
    expect(findCandidate(project(
      [resource(), revision(revisionA, baseDigest), commit(revisionA), corruptBase],
      [[baseDigest, encoder.encode('damaged-base')], [artifactDigest, artifactBytes]],
    ).candidates, corruptBase.body.candidateId)?.availability).toBe('blocked')

    const clearingRecord = (digest: string, suffix: string) => record('case.clearing', {
      clearingId: `clearing_${suffix.repeat(32)}`,
      operationId: nextOperationId(),
      objectDigests: [digest],
      reason: '撤回',
      effectiveAt: '2026-12-20T00:00:01.000Z',
      authorizedBy: '所有者',
    })
    const clearedBase = candidate()
    expect(findCandidate(project(
      [resource(), revision(revisionA, baseDigest), commit(revisionA), clearedBase, clearingRecord(baseDigest, '1')],
      [[artifactDigest, artifactBytes]],
    ).candidates, clearedBase.body.candidateId)?.availability).toBe('blocked')

    const clearedArtifact = candidate()
    expect(findCandidate(project(
      [resource(), revision(revisionA, baseDigest), commit(revisionA), clearedArtifact, clearingRecord(artifactDigest, '2')],
      [[baseDigest, baseBytes]],
    ).candidates, clearedArtifact.body.candidateId)?.availability).toBe('blocked')

    const validDomain = record('patent.writing.analysis', { ok: true })
    const withValidDomain = candidate({ domainRecordIds: [canonicalDigest(validDomain)] })
    const validDomainProjection = project([
      resource(), revision(revisionA, baseDigest), commit(revisionA), validDomain, withValidDomain,
    ])
    expect(findCandidate(validDomainProjection.candidates, withValidDomain.body.candidateId)?.availability).toBe('ready')
  })
})

describe('decision resolution', () => {
  function base(candidateRecord: unknown, extraRecords: unknown[] = []) {
    return [
      resource(),
      revision(revisionA, baseDigest),
      commit(revisionA),
      candidateRecord,
      ...extraRecords,
    ]
  }

  it('accepts and rejects candidates without losing concurrent decision branches', () => {
    const cand = candidate()
    const accept = decision('1', 'accept', { candidateIds: [cand.body.candidateId] })
    const accepted = project(base(cand, [accept]))
    expect(findDecision(accepted.decisions, accept.body.decisionId)).toMatchObject({ status: 'ready' })
    expect(findCandidate(accepted.candidates, cand.body.candidateId)?.acceptance).toBe('accepted')
    expect(accepted.decisionHeads).toEqual([accept.body.decisionId])

    const reject = decision('2', 'reject', { candidateIds: [cand.body.candidateId] })
    const concurrent = project(base(cand, [accept, reject]))
    expect([...concurrent.decisionHeads].sort()).toEqual([accept.body.decisionId, reject.body.decisionId].sort())
    expect(findCandidate(concurrent.candidates, cand.body.candidateId)?.acceptance).toBe('conflict')

    const override = decision('3', 'accept', {
      candidateIds: [cand.body.candidateId], baseDecisionIds: [reject.body.decisionId],
    })
    const explicit = project(base(cand, [reject, override]))
    expect(explicit.decisionHeads).toEqual([override.body.decisionId])
    expect(findCandidate(explicit.candidates, cand.body.candidateId)?.acceptance).toBe('accepted')
  })

  it('blocks automatic reintegration of a rejected branch until a newer explicit decision inherits the rejection', () => {
    const cand = candidate()
    const reject = decision('1', 'reject', {
      candidateIds: [cand.body.candidateId], rejectedRevisionIds: [revisionA],
    })
    const automatic = decision('2', 'integrate', {
      candidateIds: [cand.body.candidateId], selectedRevisionIds: [revisionA],
    })
    const blocked = project(base(cand, [reject, automatic]))
    expect(findDecision(blocked.decisions, automatic.body.decisionId)).toMatchObject({
      status: 'invalid', issues: [expect.objectContaining({ code: 'POLICY_DENIED', ref: reject.body.decisionId })],
    })

    const explicit = decision('3', 'integrate', {
      candidateIds: [cand.body.candidateId],
      selectedRevisionIds: [revisionA],
      baseDecisionIds: [reject.body.decisionId],
    })
    const allowed = project(base(cand, [reject, explicit]))
    const explicitProjection = findDecision(allowed.decisions, explicit.body.decisionId)
    expect(explicitProjection?.status).toBe('waiting')
    expect(explicitProjection?.issues.some(item => item.code === 'REFERENCE_MISSING')).toBe(true)

    const unrelatedCandidate = candidate({ artifactDigests: [] })
    const byRevision = decision('4', 'integrate', {
      candidateIds: [unrelatedCandidate.body.candidateId], selectedRevisionIds: [revisionA],
    })
    const rejectedByRevision = project(base(cand, [unrelatedCandidate, reject, byRevision]))
    expect(findDecision(rejectedByRevision.decisions, byRevision.body.decisionId))
      .toMatchObject({ status: 'invalid', issues: [expect.objectContaining({ code: 'POLICY_DENIED' })] })

    const otherRevision = revision(revisionB, nextDigest)
    const unrelated = decision('4', 'integrate', {
      candidateIds: [unrelatedCandidate.body.candidateId], selectedRevisionIds: [revisionB],
    })
    const nonIntersecting = project(
      [...base(cand, [unrelatedCandidate, reject, unrelated]), otherRevision],
      [[baseDigest, baseBytes], [artifactDigest, artifactBytes], [nextDigest, nextBytes]],
    )
    const unrelatedProjection = findDecision(nonIntersecting.decisions, unrelated.body.decisionId)
    expect(unrelatedProjection?.status).toBe('waiting')
    expect(unrelatedProjection?.issues.some(item => item.code === 'POLICY_DENIED')).toBe(false)
  })

  it('keeps stale acceptance visible but prevents a decision from adopting stale or missing candidate evidence', () => {
    const cand = candidate()
    const accept = decision('1', 'accept', { candidateIds: [cand.body.candidateId] })
    const res = resource()
    const revA = revision(revisionA, baseDigest)
    const revB = revision(revisionB, nextDigest, [revisionA])
    const first = commit(revisionA)
    const second = commit(revisionB, { parents: [canonicalDigest(first)] })
    const stale = project([res, revA, revB, first, second, cand, accept], [
      [baseDigest, baseBytes], [nextDigest, nextBytes], [artifactDigest, artifactBytes],
    ])
    expect(findCandidate(stale.candidates, cand.body.candidateId)?.acceptance).toBe('undecided')
    expect(findCandidate(stale.candidates, cand.body.candidateId)?.availability).toBe('stale')
    expect(findDecision(stale.decisions, accept.body.decisionId)?.status).toBe('stale')
  })

  it('validates decision shape, dependency arrival, content and decision cycles', () => {
    const cand = candidate()
    const missing = project(base(cand, [decision('1', 'accept', { candidateIds: ['candidate_ffffffffffffffffffffffffffffffff'] })]))
    expect(missing.decisions[0]).toMatchObject({ status: 'waiting' })

    const noCandidate = project(base(cand, [decision('2', 'accept')]))
    expect(noCandidate.decisions[0]?.status).toBe('invalid')
    const rejectingSelected = project(base(cand, [decision('3', 'reject', {
      candidateIds: [cand.body.candidateId], selectedRevisionIds: [revisionA],
    })]))
    expect(rejectingSelected.decisions[0]?.status).toBe('invalid')
    const emptySelect = project(base(cand, [decision('4', 'select')]))
    expect(emptySelect.decisions[0]?.status).toBe('invalid')
    const emptyIntegrate = project(base(cand, [decision('5', 'integrate')]))
    expect(emptyIntegrate.decisions[0]?.status).toBe('invalid')

    const first = decision('6', 'select', { selectedRevisionIds: [revisionA], baseDecisionIds: ['decision_77777777777777777777777777777777'] })
    const second = decision('7', 'select', { selectedRevisionIds: [revisionA], baseDecisionIds: [first.body.decisionId] })
    const cycle = project(base(cand, [first, second]))
    expect(cycle.decisions.every(item => item.status === 'invalid' && item.issues.some(issue => issue.code === 'RECORD_INVALID')))
      .toBe(true)

    const missingBase = decision('8', 'select', {
      selectedRevisionIds: [revisionA], baseDecisionIds: ['decision_99999999999999999999999999999999'],
    })
    expect(project(base(cand, [missingBase])).decisions[0]?.status).toBe('waiting')

    const clearing = record('case.clearing', {
      clearingId: 'clearing_11111111111111111111111111111111',
      operationId: nextOperationId(),
      objectDigests: [baseDigest],
      reason: '撤回',
      effectiveAt: '2026-12-20T00:00:01.000Z',
      authorizedBy: '所有者',
    })
    const cleared = decision('a', 'select', { selectedRevisionIds: [revisionA] })
    expect(project(base(cand, [clearing, cleared])).decisions[0]).toMatchObject({ status: 'blocked' })
  })

  it('rejects duplicate semantic decision ids and simultaneous selection and rejection of one revision', () => {
    const cand = candidate()
    const duplicateId = 'decision_11111111111111111111111111111111'
    const first = decision('1', 'select', { selectedRevisionIds: [revisionA] })
    const second = record('case.decision', {
      ...first.body,
      operationId: nextOperationId(),
      selectedRevisionIds: [revisionB],
    })
    const duplicates = project(base(cand, [first, second, revision(revisionB, nextDigest)]))
    expect(duplicates.decisions.every(item => item.status === 'invalid')).toBe(true)
    expect(duplicates.decisions.map(item => item.decisionId)).toEqual([duplicateId, duplicateId])

    const overlap = decision('b', 'select', {
      selectedRevisionIds: [revisionA], rejectedRevisionIds: [revisionA],
    })
    expect(project(base(cand, [overlap])).decisions[0]?.status).toBe('invalid')
  })

  it('propagates waiting, blocked, invalid and unsupported candidate evidence into decisions', () => {
    const waitingCandidate = candidate({ artifactDigests: [] })
    const waitingDecision = decision('1', 'accept', { candidateIds: [waitingCandidate.body.candidateId] })
    expect(project(base(waitingCandidate, [waitingDecision]), [[baseDigest, baseBytes]]).decisions[0]?.status).toBe('ready')

    const missingArtifact = candidate()
    const missingDecision = decision('2', 'accept', { candidateIds: [missingArtifact.body.candidateId] })
    expect(project(base(missingArtifact, [missingDecision]), [[baseDigest, baseBytes]]).decisions[0]?.status).toBe('waiting')

    const corruptCandidate = candidate()
    const corruptDecision = decision('3', 'accept', { candidateIds: [corruptCandidate.body.candidateId] })
    expect(project(base(corruptCandidate, [corruptDecision]), [
      [baseDigest, baseBytes], [artifactDigest, encoder.encode('damaged')],
    ]).decisions[0]?.status).toBe('blocked')

    const unsupportedCandidate = candidate({ extra: { requires: ['future.candidate.v2'] } })
    const unsupportedDecision = decision('4', 'accept', { candidateIds: [unsupportedCandidate.body.candidateId] })
    expect(project(base(unsupportedCandidate, [unsupportedDecision])).decisions[0]?.status).toBe('unsupported')

    const sharedOperationId = nextOperationId()
    const conflictedCandidate = candidate({ operationId: sharedOperationId, baseRevisionId: null })
    const duplicateOperation = candidate({ operationId: sharedOperationId, baseRevisionId: null })
    const conflictedDecision = decision('5', 'accept', { candidateIds: [conflictedCandidate.body.candidateId] })
    expect(project(base(conflictedCandidate, [duplicateOperation, conflictedDecision])).decisions[0]?.status).toBe('invalid')

    const sharedId = 'candidate_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    const firstIdentity = candidate({ candidateId: sharedId, artifactDigests: [] })
    const secondIdentity = candidate({ candidateId: sharedId, artifactDigests: [artifactDigest] })
    const ambiguousDecision = decision('6', 'accept', { candidateIds: [sharedId] })
    expect(project(base(firstIdentity, [secondIdentity, ambiguousDecision])).decisions[0]?.status).toBe('invalid')
  })

  it('keeps multiple issues at their strongest priority and resolves ambiguous or unsupported base decisions', () => {
    const cand = candidate()
    const staleWithMissingRevision = decision('1', 'accept', {
      candidateIds: [cand.body.candidateId], selectedRevisionIds: ['revision_ffffffffffffffffffffffffffffffff'],
    })
    const res = resource()
    const revA = revision(revisionA, baseDigest)
    const revB = revision(revisionB, nextDigest, [revisionA])
    const first = commit(revisionA)
    const second = commit(revisionB, { parents: [canonicalDigest(first)] })
    const mixed = project([res, revA, revB, first, second, cand, staleWithMissingRevision], [
      [baseDigest, baseBytes], [nextDigest, nextBytes], [artifactDigest, artifactBytes],
    ])
    expect(mixed.decisions[0]?.status).toBe('stale')

    const firstDuplicate = decision('2', 'select', { selectedRevisionIds: [revisionA] })
    const secondDuplicate = decision('2', 'select', { selectedRevisionIds: [revisionA] })
    const childOfAmbiguous = decision('3', 'select', {
      selectedRevisionIds: [revisionA], baseDecisionIds: [firstDuplicate.body.decisionId],
    })
    expect(project(base(cand, [firstDuplicate, secondDuplicate, childOfAmbiguous])).decisions
      .find(item => item.decisionId === childOfAmbiguous.body.decisionId)?.status).toBe('invalid')

    const unsupportedParent = record('case.decision', {
      ...decision('4', 'select', { selectedRevisionIds: [revisionA] }).body,
    }, { requires: ['future.decision.v2'] })
    const childOfUnsupported = decision('5', 'select', {
      selectedRevisionIds: [revisionA], baseDecisionIds: [unsupportedParent.body.decisionId],
    })
    const unsupported = project(base(cand, [unsupportedParent, childOfUnsupported]))
    expect(unsupported.decisions.find(item => item.decisionId === childOfUnsupported.body.decisionId)?.status).toBe('unsupported')

    const waitingParent = decision('6', 'integrate', {
      candidateIds: [cand.body.candidateId],
      selectedRevisionIds: [revisionA],
    })
    const alreadyInvalid = decision('7', 'reject', {
      baseDecisionIds: [waitingParent.body.decisionId],
    })
    const stronger = project(base(cand, [waitingParent, alreadyInvalid]))
    expect(stronger.decisions.find(item => item.decisionId === waitingParent.body.decisionId)?.status).toBe('waiting')
    expect(stronger.decisions.find(item => item.decisionId === alreadyInvalid.body.decisionId)?.status).toBe('invalid')
  })

  it('checks rejected revisions independently from their content state', () => {
    const cand = candidate()
    const missing = decision('1', 'reject', {
      rejectedRevisionIds: ['revision_ffffffffffffffffffffffffffffffff'],
    })
    expect(project(base(cand, [missing])).decisions[0]?.status).toBe('waiting')

    const ambiguous = decision('2', 'reject', { rejectedRevisionIds: [revisionA] })
    expect(project(base(cand, [ambiguous, revision(revisionA, nextDigest)])).decisions[0]?.status).toBe('invalid')

    const unsupportedRevision = revision(revisionA, baseDigest, [], resourceId, { requires: ['future.revision.v2'] })
    const unsupported = decision('3', 'reject', { rejectedRevisionIds: [revisionA] })
    expect(project([resource(), unsupportedRevision, cand, unsupported]).decisions[0]?.status).toBe('unsupported')

    const empty = decision('4', 'reject')
    expect(project(base(cand, [empty])).decisions[0]?.status).toBe('invalid')
  })

  it('checks selected revision identity, resource ownership and content state', () => {
    const cand = candidate()
    const ambiguous = decision('1', 'select', { selectedRevisionIds: [revisionA] })
    expect(project(base(cand, [ambiguous, revision(revisionA, nextDigest)])).decisions[0]?.status).toBe('invalid')

    const unsupportedRevision = revision(revisionA, baseDigest, [], resourceId, { requires: ['future.revision.v2'] })
    const unsupported = decision('2', 'select', { selectedRevisionIds: [revisionA] })
    expect(project([resource(), unsupportedRevision, cand, unsupported]).decisions[0]?.status).toBe('unsupported')

    const missingResourceRevision = revision(revisionA, baseDigest, [], otherResourceId)
    const missingResource = decision('3', 'select', { selectedRevisionIds: [revisionA] })
    expect(project([missingResourceRevision, missingResource]).decisions[0]?.status).toBe('waiting')

    const ambiguousResource = decision('4', 'select', { selectedRevisionIds: [revisionA] })
    expect(project([
      resource(resourceId, {}, 'patent-writing'),
      resource(resourceId, {}, 'patent-drawing'),
      revision(revisionA, baseDigest),
      ambiguousResource,
    ]).decisions[0]?.status).toBe('invalid')

    const unsupportedResource = decision('5', 'select', { selectedRevisionIds: [revisionA] })
    expect(project([
      resource(resourceId, { requires: ['future.resource.v2'] }),
      revision(revisionA, baseDigest),
      unsupportedResource,
    ]).decisions[0]?.status).toBe('unsupported')

    const corrupt = decision('6', 'select', { selectedRevisionIds: [revisionA] })
    expect(project(
      [resource(), revision(revisionA, baseDigest), corrupt],
      [[baseDigest, encoder.encode('damaged')]],
    ).decisions[0]?.status).toBe('blocked')

    const waiting = decision('7', 'select', { selectedRevisionIds: [revisionA] })
    expect(project([resource(), revision(revisionA, baseDigest), waiting], []).decisions[0]?.status).toBe('waiting')

    const missingDomain = decision('8', 'select', { selectedRevisionIds: [revisionA] })
    const revisionWithMissingDomain = record('case.revision', {
      revisionId: revisionA,
      resourceId,
      parentRevisionIds: [],
      snapshotDigest: baseDigest,
      mediaType: 'text/plain',
      byteLength: 4,
      domainRecordIds: [`sha256:${'f'.repeat(64)}`],
    })
    expect(project([resource(), revisionWithMissingDomain, missingDomain]).decisions[0]?.status).toBe('waiting')
  })

  it('propagates unsupported security records into candidate availability', () => {
    const restrictionRecord = record('case.restriction', {
      restrictionId: 'restriction_11111111111111111111111111111111',
      generation: 1,
      parentRestrictionIds: [],
      mode: 'restrict',
      rules: [{ ruleId: 'r', effect: 'deny', action: 'model.call' }],
      operationId: nextOperationId(),
    }, { requires: ['future.security.v2'] })
    const cand = candidate()
    const projection = project([resource(), restrictionRecord, cand])
    const candidateProjection = findCandidate(projection.candidates, cand.body.candidateId)
    expect(candidateProjection?.availability).toBe('unsupported')
    expect(candidateProjection?.issues.some(issue => issue.code === 'FORMAT_UNSUPPORTED')).toBe(true)
  })
})
