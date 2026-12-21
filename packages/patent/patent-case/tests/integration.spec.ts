import { describe, expect, it } from 'vitest'
import {
  canonicalDigest,
  canonicalizeJson,
  contentDigest,
  newEntityId,
  projectPatentCase,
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
const writingResource = 'resource_11111111111111111111111111111111'
const drawingResource = 'resource_22222222222222222222222222222222'
const writingRevision = 'revision_11111111111111111111111111111111'
const drawingRevision = 'revision_22222222222222222222222222222222'
const writingBytes = encoder.encode('specification')
const drawingBytes = encoder.encode('drawing')
const writingDigest = contentDigest(writingBytes)
const drawingDigest = contentDigest(drawingBytes)
const outputBytes = encoder.encode('review-deliverable')
const outputDigest = contentDigest(outputBytes)

let sequence = 100
function nextId(prefix: string) {
  sequence += 1
  return `${prefix}_${sequence.toString(16).padStart(32, '0')}`
}

function record<B extends Record<string, unknown>>(kind: string, body: B, extra: Record<string, unknown> = {}) {
  return { schemaVersion: 1, kind, createdAt: '2026-12-20T00:00:00.000Z', producer, body, ...extra }
}

function stored(value: unknown) {
  return { id: canonicalDigest(value), text: canonicalizeJson(value) }
}

function resource(resourceId: string, domainType: string) {
  return record('case.resource', {
    resourceId,
    scope: 'shared',
    domainType,
    operationId: nextId('operation'),
  })
}

function revision(resourceId: string, revisionId: string, digest: string) {
  return record('case.revision', {
    revisionId,
    resourceId,
    parentRevisionIds: [],
    snapshotDigest: digest,
    mediaType: 'application/octet-stream',
    byteLength: 10,
    domainRecordIds: [],
  })
}

function commit(resourceId: string, revisionId: string) {
  return record('case.commit', {
    operationId: nextId('operation'),
    parentCommitIds: [],
    revisions: [{ resourceId, revisionId }],
    recordRefs: [],
    restrictionGeneration: 0,
  })
}

function requirement(overrides: {
  requirementId?: string
  domainTypes?: string[]
  capability?: string
  implementationVersion?: string
  ruleVersion?: string
  extra?: Record<string, unknown>
} = {}) {
  return record('case.requirement', {
    requirementId: overrides.requirementId ?? `requirement_${'1'.repeat(32)}`,
    purpose: 'integration',
    capability: overrides.capability ?? 'patent.integration',
    implementationVersion: overrides.implementationVersion ?? '2.0.0',
    ruleVersion: overrides.ruleVersion ?? '2026.12',
    domainTypes: overrides.domainTypes ?? ['patent-drawing', 'patent-writing'],
    operationId: nextId('operation'),
  }, overrides.extra)
}

function validation(options: {
  validationId?: string
  mode?: 'independent' | 'joint'
  capability?: string
  implementationVersion?: string
  ruleVersion?: string
  outcome?: 'passed' | 'failed' | 'not_assessed'
  conditions?: string[]
  restrictionGeneration?: number
  outputs?: string[]
  revisionRefs?: Record<string, string>[]
  includeIntegration?: boolean
} = {}) {
  const revisionRefs = options.revisionRefs ?? [
    { resourceId: drawingResource, revisionId: drawingRevision, snapshotDigest: drawingDigest },
    { resourceId: writingResource, revisionId: writingRevision, snapshotDigest: writingDigest },
  ]
  return record('case.validation', {
    validationId: options.validationId ?? `validation_${'1'.repeat(32)}`,
    capability: options.capability ?? 'patent.integration',
    implementationVersion: options.implementationVersion ?? '2.0.0',
    ruleVersion: options.ruleVersion ?? '2026.12',
    inputRefs: revisionRefs.map(item => `${item.resourceId}@${item.revisionId}`),
    outputDigests: options.outputs ?? [outputDigest],
    outcome: options.outcome ?? 'passed',
    conditions: options.conditions ?? [],
    restrictionGeneration: options.restrictionGeneration ?? 0,
    ...(options.includeIntegration === false ? {} : {
      integration: { mode: options.mode ?? 'joint', revisionRefs },
    }),
  })
}

function candidate(domainRecordIds: string[], artifacts: string[] = [outputDigest]) {
  return record('case.candidate', {
    candidateId: `candidate_${'1'.repeat(32)}`,
    operationId: nextId('operation'),
    targets: [
      { resourceId: writingResource, baseRevisionId: writingRevision },
      { resourceId: drawingResource, baseRevisionId: drawingRevision },
    ],
    artifactDigests: artifacts,
    domainRecordIds,
    inputRefs: [],
    restrictionGeneration: 0,
    requestDigest: outputDigest,
  })
}

function decision(kind: 'merge' | 'integrate' = 'integrate', candidateIds?: string[]) {
  return record('case.decision', {
    decisionId: `decision_${'1'.repeat(32)}`,
    operationId: nextId('operation'),
    decision: kind,
    candidateIds: candidateIds ?? [`candidate_${'1'.repeat(32)}`],
    baseDecisionIds: [],
    selectedRevisionIds: [writingRevision, drawingRevision],
  })
}

function project(options: {
  req?: unknown
  val?: unknown
  cand?: unknown
  dec?: unknown
  includeRequirement?: boolean
  includeValidation?: boolean
  extra?: unknown[]
} = {}) {
  const requirementRecord = options.req ?? requirement()
  const validationRecord = options.val ?? validation()
  const requirementRecords = options.includeRequirement === false ? [] : [requirementRecord]
  const candidateRecord = options.cand ?? candidate([
    ...(options.includeRequirement === false ? [] : [canonicalDigest(requirementRecord)]),
    ...(options.includeValidation === false ? [] : [canonicalDigest(validationRecord)]),
  ])
  const decisionRecord = options.dec ?? decision()
  return projectPatentCase({
    records: [
      resource(writingResource, 'patent-writing'),
      resource(drawingResource, 'patent-drawing'),
      revision(writingResource, writingRevision, writingDigest),
      revision(drawingResource, drawingRevision, drawingDigest),
      commit(writingResource, writingRevision),
      commit(drawingResource, drawingRevision),
      ...requirementRecords,
      validationRecord,
      candidateRecord,
      decisionRecord,
      ...(options.extra ?? []),
    ].map(stored),
    contents: [
      { digest: writingDigest, bytes: writingBytes },
      { digest: drawingDigest, bytes: drawingBytes },
      { digest: outputDigest, bytes: outputBytes },
    ],
    capabilities: [],
  })
}

describe('professional integration evidence', () => {
  it('accepts joint and independent validation for the exact revisions, versions and domain combination', () => {
    for (const [kind, mode] of [['integrate', 'joint'], ['merge', 'independent']] as const) {
      const result = project({ val: validation({ mode }), dec: decision(kind) })
      expect(result.candidates[0]?.availability).toBe('ready')
      expect(result.decisions[0]).toMatchObject({ decision: kind, status: 'ready', issues: [] })
      expect(result.decisionHeads).toEqual([`decision_${'1'.repeat(32)}`])
    }

    const validationRecord = validation()
    const candidateWithoutRequirementRef = candidate([canonicalDigest(validationRecord)])
    expect(project({ val: validationRecord, cand: candidateWithoutRequirementRef }).decisions[0]?.status)
      .toBe('ready')
  })

  it('propagates a failed integration assessment to dependent decisions', () => {
    const requirementRecord = requirement()
    const candidateRecord = candidate([canonicalDigest(requirementRecord)])
    const childId = `decision_${'2'.repeat(32)}`
    const child = record('case.decision', {
      decisionId: childId,
      operationId: nextId('operation'),
      decision: 'select',
      candidateIds: [candidateRecord.body.candidateId],
      baseDecisionIds: [`decision_${'1'.repeat(32)}`],
      selectedRevisionIds: [writingRevision],
      rejectedRevisionIds: [],
    })
    const result = project({ req: requirementRecord, cand: candidateRecord, extra: [child] })
    expect(result.decisions.find(item => item.decisionId === `decision_${'1'.repeat(32)}`)?.status).toBe('waiting')
    const childProjection = result.decisions.find(item => item.decisionId === childId)
    expect(childProjection?.status).toBe('waiting')
    expect(childProjection?.issues.some(issue => issue.code === 'REFERENCE_MISSING')).toBe(true)
    expect(result.decisionHeads).not.toContain(childId)
    expect(result.candidates[0]?.acceptance).toBe('undecided')
  })

  it('fails closed when a matching case requirement needs an unsupported capability', () => {
    const validRequirement = requirement()
    const validationRecord = validation()
    const candidateRecord = candidate([
      canonicalDigest(validRequirement),
      canonicalDigest(validationRecord),
    ])
    const unsupportedRequirement = requirement({
      requirementId: `requirement_${'2'.repeat(32)}`,
      extra: { requires: ['future.integration.v2'] },
    })
    const result = project({
      req: validRequirement,
      val: validationRecord,
      cand: candidateRecord,
      extra: [unsupportedRequirement],
    })
    expect(result.records.find(item => item.id === canonicalDigest(unsupportedRequirement))?.status).toBe('unsupported')
    expect(result.decisions[0]).toMatchObject({ status: 'unsupported' })
    expect(result.decisions[0]?.issues.some(issue => issue.code === 'FORMAT_UNSUPPORTED')).toBe(true)
  })

  it('fails closed when a case requirement record is invalid', () => {
    const validRequirement = requirement()
    const validationRecord = validation()
    const candidateRecord = candidate([
      canonicalDigest(validRequirement),
      canonicalDigest(validationRecord),
    ])
    const invalidRequirement = record('case.requirement', {})
    const result = project({
      req: validRequirement,
      val: validationRecord,
      cand: candidateRecord,
      extra: [invalidRequirement],
    })
    expect(result.decisions[0]?.status).toBe('invalid')
    expect(result.decisions[0]?.issues.some(issue => issue.code === 'RECORD_INVALID')).toBe(true)
  })

  it('keeps integration waiting until both a matching case requirement and referenced validation exist', () => {
    const noValidation = project({ includeValidation: false })
    expect(noValidation.decisions[0]).toMatchObject({ status: 'waiting' })
    expect(noValidation.decisions[0]?.issues.some(issue => issue.code === 'REFERENCE_MISSING')).toBe(true)

    const noRequirement = project({ includeRequirement: false })
    expect(noRequirement.decisions[0]?.status).toBe('waiting')

    const noIntegration = project({ val: validation({ includeIntegration: false }) })
    expect(noIntegration.decisions[0]?.status).toBe('waiting')

    const wrongDomains = project({ req: requirement({ domainTypes: ['patent-writing'] }) })
    expect(wrongDomains.decisions[0]?.status).toBe('waiting')

    const conditional = project({ val: validation({ conditions: ['requires-human-review'] }) })
    expect(conditional.decisions[0]?.status).toBe('waiting')

    const notAssessed = project({ val: validation({ outcome: 'not_assessed' }) })
    expect(notAssessed.decisions[0]?.status).toBe('waiting')

    const wrongRevisions = project({ val: validation({
      revisionRefs: [{ resourceId: writingResource, revisionId: writingRevision, snapshotDigest: writingDigest }],
    }) })
    expect(wrongRevisions.decisions[0]?.status).toBe('waiting')
  })

  it('distinguishes stale evidence from definite failures and mismatched output claims', () => {
    const wrongImplementation = project({ val: validation({ implementationVersion: '1.0.0' }) })
    expect(wrongImplementation.decisions[0]).toMatchObject({
      status: 'stale', issues: [expect.objectContaining({ code: 'DEPENDENCY_STALE' })],
    })

    const wrongRule = project({ val: validation({ ruleVersion: '2025.01' }) })
    expect(wrongRule.decisions[0]?.issues.some(issue => issue.code === 'DEPENDENCY_STALE')).toBe(true)

    const wrongRestriction = project({ val: validation({ restrictionGeneration: 1 }) })
    expect(wrongRestriction.decisions[0]).toMatchObject({
      status: 'stale', issues: [expect.objectContaining({ code: 'RESTRICTION_CHANGED' })],
    })

    const failed = project({ val: validation({ outcome: 'failed' }) })
    expect(failed.decisions[0]).toMatchObject({
      status: 'invalid', issues: [expect.objectContaining({ code: 'POLICY_DENIED' })],
    })

    const unownedOutput = project({ val: validation({ outputs: [`sha256:${'f'.repeat(64)}`] }) })
    expect(unownedOutput.decisions[0]).toMatchObject({
      status: 'invalid', issues: [expect.objectContaining({ code: 'RECORD_INVALID' })],
    })
  })

  it('does not accept a validation that the candidate did not reference', () => {
    const validationRecord = validation()
    const candidateRecord = candidate([canonicalDigest(requirement())])
    const projection = project({ val: validationRecord, cand: candidateRecord })
    expect(projection.decisions[0]?.status).toBe('waiting')
  })

  it('selects the strongest failure when one validation has several problems', () => {
    const requirementRecord = requirement()
    const failed = validation({
      validationId: `validation_${'2'.repeat(32)}`,
      outcome: 'failed',
      implementationVersion: '1.0.0',
    })
    const failedCandidate = candidate([canonicalDigest(requirementRecord), canonicalDigest(failed)])
    expect(project({
      req: requirementRecord,
      val: failed,
      cand: failedCandidate,
    }).decisions[0]).toMatchObject({
      status: 'invalid', issues: [expect.objectContaining({ code: 'POLICY_DENIED' })],
    })

    const stale = validation({
      validationId: `validation_${'3'.repeat(32)}`,
      restrictionGeneration: 1,
      ruleVersion: '2025.01',
    })
    const staleCandidate = candidate([canonicalDigest(requirementRecord), canonicalDigest(stale)])
    const staleProjection = project({ req: requirementRecord, val: stale, cand: staleCandidate })
    expect(staleProjection.decisions[0]?.status).toBe('stale')
    expect(staleProjection.decisions[0]?.issues).toHaveLength(1)
  })

  it('creates branded requirement identities', () => {
    expect(newEntityId('requirement')).toMatch(/^requirement_[0-9a-f]{32}$/)
  })
})
