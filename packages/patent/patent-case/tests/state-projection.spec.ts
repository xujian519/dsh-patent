import { describe, expect, it } from 'vitest'
import {
  canonicalDigest,
  canonicalizeJson,
  contentDigest,
  evaluateRestrictions,
  projectPatentCase,
  type PatentCaseProjectionInput,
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

const matterId = 'matter_11111111111111111111111111111111'
const resourceId = 'resource_11111111111111111111111111111111'
const operationId = 'operation_11111111111111111111111111111111'
const revisionA = 'revision_11111111111111111111111111111111'
const revisionB = 'revision_22222222222222222222222222222222'
const revisionC = 'revision_33333333333333333333333333333333'
let commitSequence = 0

function nextCommitOperationId() {
  commitSequence += 1
  return `operation_${commitSequence.toString(16).padStart(32, '0')}`
}

function record(kind: string, body: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return { schemaVersion: 1, kind, createdAt: '2026-12-20T00:00:00.000Z', producer, body, ...extra }
}

function stored(value: unknown) {
  return { id: canonicalDigest(value), text: canonicalizeJson(value) }
}

function resource(id = resourceId, domainType = 'patent-writing', extra: Record<string, unknown> = {}) {
  return record('case.resource', { resourceId: id, scope: 'shared', domainType, operationId }, extra)
}

function revision(
  revisionId: string,
  parents: string[],
  snapshotDigest: string,
  rid = resourceId,
  extra: Record<string, unknown> = {},
) {
  return record('case.revision', {
    revisionId,
    resourceId: rid,
    parentRevisionIds: parents,
    snapshotDigest,
    mediaType: 'text/plain',
    byteLength: 6,
    domainRecordIds: [],
  }, extra)
}

function commit(
  revisions: { resourceId: string; revisionId: string }[],
  parents: string[] = [],
  recordRefs: string[] = [],
  extra: Record<string, unknown> = {},
) {
  return record('case.commit', {
    operationId: nextCommitOperationId(),
    parentCommitIds: parents,
    revisions,
    recordRefs,
    restrictionGeneration: 0,
  }, extra)
}

function bootstrap() {
  return record('case.bootstrap', { matterId, source: { kind: 'new' }, operationId })
}

function input(records: unknown[], content: [string, Uint8Array][], capabilities: string[] = []): PatentCaseProjectionInput {
  return {
    records: records.map(stored),
    contents: content.map(([digest, bytes]) => ({ digest, bytes })),
    capabilities,
  }
}

function findCommit(projection: ReturnType<typeof projectPatentCase>, index: number) {
  return projection.commits[index]
}

describe('commit arrival and content integrity', () => {
  const bytesA = encoder.encode('claims')
  const digestA = contentDigest(bytesA)

  it('waits for content, then becomes ready regardless of file arrival order', () => {
    const base = bootstrap()
    const res = resource()
    const rev = revision(revisionA, [], digestA)
    const first = commit([{ resourceId, revisionId: revisionA }])
    const records = [base, res, rev, first]

    const waiting = projectPatentCase(input(records, []))
    expect(findCommit(waiting, 0)).toMatchObject({ status: 'waiting' })
    expect(waiting.contents).toEqual([{ digest: digestA, status: 'waiting' }])
    expect(waiting.resources[0]?.heads).toEqual([])

    const ready = projectPatentCase(input([...records].reverse(), [[digestA, bytesA]]))
    const reordered = projectPatentCase(input([rev, first, res, base], [[digestA, bytesA]]))
    expect(ready).toEqual(reordered)
    expect(findCommit(ready, 0)).toMatchObject({ status: 'ready', issues: [] })
    expect(ready.contents).toEqual([{ digest: digestA, status: 'available' }])
    expect(ready.resources).toEqual([expect.objectContaining({
      resourceId,
      heads: [expect.objectContaining({ revisionId: revisionA, status: 'available' })],
      requiresResolution: false,
    })])
  })

  it('keeps a child waiting until its parent commit arrives', () => {
    const res = resource()
    const revA = revision(revisionA, [], digestA)
    const revB = revision(revisionB, [revisionA], digestA)
    const first = commit([{ resourceId, revisionId: revisionA }])
    const second = commit([{ resourceId, revisionId: revisionB }], [canonicalDigest(first)])

    const waiting = projectPatentCase(input([res, revA, revB, second], [[digestA, bytesA]]))
    expect(findCommit(waiting, 0)).toMatchObject({ status: 'waiting' })
    expect(waiting.commits).toHaveLength(1)

    const ready = projectPatentCase(input([res, revA, revB, first, second], [[digestA, bytesA]]))
    expect(ready.commits.every(item => item.status === 'ready')).toBe(true)
  })

  it('blocks corrupt content and never advances a resource from a blocked commit', () => {
    const res = resource()
    const rev = revision(revisionA, [], digestA)
    const first = commit([{ resourceId, revisionId: revisionA }])
    const projection = projectPatentCase(input([bootstrap(), res, rev, first], [[digestA, encoder.encode('wrong')]]))
    expect(findCommit(projection, 0)).toMatchObject({ status: 'blocked' })
    expect(projection.contents).toEqual([{ digest: digestA, status: 'corrupt' }])
    expect(projection.resources[0]?.heads).toEqual([])
  })

  it('uses a valid copy when the same content digest also has a corrupt copy', () => {
    const res = resource()
    const rev = revision(revisionA, [], digestA)
    const first = commit([{ resourceId, revisionId: revisionA }])
    const projection = projectPatentCase(input(
      [res, rev, first],
      [[digestA, encoder.encode('wrong')], [digestA, bytesA]],
    ))
    expect(findCommit(projection, 0)?.status).toBe('ready')
    expect(projection.contents[0]?.status).toBe('available')
  })

  it('waits for a missing referenced record and rejects a record whose filename digest differs', () => {
    const res = resource()
    const rev = revision(revisionA, [], digestA)
    const missing = `sha256:${'f'.repeat(64)}`
    const first = commit([{ resourceId, revisionId: revisionA }], [], [missing])
    expect(findCommit(projectPatentCase(input([res, rev, first], [[digestA, bytesA]])), 0)?.status).toBe('waiting')

    const complete = commit([{ resourceId, revisionId: revisionA }])
    const correct = stored(complete)
    const mismatched = projectPatentCase({
      records: [...[res, rev].map(stored), correct, { id: `sha256:${'0'.repeat(64)}`, text: correct.text }],
      contents: [{ digest: digestA, bytes: bytesA }],
      capabilities: [],
    })
    expect(mismatched.records.find(item => item.id === `sha256:${'0'.repeat(64)}`))
      .toMatchObject({ status: 'invalid', code: 'DIGEST_MISMATCH' })
    expect(mismatched.commits[0]?.status).toBe('ready')
  })

  it('does not advance resource heads from commits sharing one operation id', () => {
    const res = resource()
    const revA = revision(revisionA, [], digestA)
    const revB = revision(revisionB, [revisionA], digestA)
    const first = record('case.commit', {
      operationId,
      parentCommitIds: [],
      revisions: [{ resourceId, revisionId: revisionA }],
      recordRefs: [],
      restrictionGeneration: 0,
    })
    const second = record('case.commit', {
      operationId,
      parentCommitIds: [],
      revisions: [{ resourceId, revisionId: revisionA }],
      recordRefs: [],
      restrictionGeneration: 1,
    })
    const child = commit([{ resourceId, revisionId: revisionB }], [canonicalDigest(first)])
    const projection = projectPatentCase(input([res, revA, revB, first, second, child], [[digestA, bytesA]]))
    expect(projection.commits.filter(item => item.issues.some(issue => issue.code === 'OPERATION_ID_CONFLICT')))
      .toHaveLength(2)
    expect(projection.commits.find(item => item.recordId === canonicalDigest(child))?.status).toBe('invalid')
    expect(projection.resources[0]?.heads).toEqual([])
  })

  it('requires revision domain records before a commit becomes ready', () => {
    const res = resource()
    const missing = `sha256:${'f'.repeat(64)}`
    const invalidDomain = record('case.decision', {})
    const unsupportedDomain = record('patent.writing.analysis', { ok: true }, { requires: ['future.domain.v1'] })
    const validDomain = record('patent.writing.analysis', { ok: true })
    const revisionWithDomain = (domainRecordIds: string[]) => record('case.revision', {
      revisionId: revisionA,
      resourceId,
      parentRevisionIds: [],
      snapshotDigest: digestA,
      mediaType: 'text/plain',
      byteLength: 6,
      domainRecordIds,
    })
    const statusFor = (domainRecordIds: string[], extra: unknown[] = []) => {
      const first = commit([{ resourceId, revisionId: revisionA }])
      const projection = projectPatentCase(input(
        [res, revisionWithDomain(domainRecordIds), first, ...extra],
        [[digestA, bytesA]],
      ))
      return projection.commits.find(item => item.recordId === canonicalDigest(first))?.status
    }
    expect(statusFor([missing])).toBe('waiting')
    expect(statusFor([canonicalDigest(invalidDomain)], [invalidDomain])).toBe('invalid')
    expect(statusFor([canonicalDigest(unsupportedDomain)], [unsupportedDomain])).toBe('unsupported')
    expect(statusFor([canonicalDigest(validDomain)], [validDomain])).toBe('ready')
  })

  it('rejects cyclic revision lineage', () => {
    const res = resource()
    const selfParent = revision(revisionA, [revisionA], digestA)
    const first = commit([{ resourceId, revisionId: revisionA }])
    const selfProjection = projectPatentCase(input([res, selfParent, first], [[digestA, bytesA]]))
    expect(selfProjection.commits[0]).toMatchObject({ status: 'invalid' })
    expect(selfProjection.commits[0]?.issues.some(item => item.code === 'RECORD_INVALID')).toBe(true)
    expect(selfProjection.resources[0]?.heads).toEqual([])
    const cycleA = revision(revisionA, [revisionB], digestA)
    const cycleB = revision(revisionB, [revisionA], digestA)
    const commitA = commit([{ resourceId, revisionId: revisionA }])
    const commitB = commit([{ resourceId, revisionId: revisionB }])
    const cycleProjection = projectPatentCase(input([res, cycleA, cycleB, commitA, commitB], [[digestA, bytesA]]))
    expect(cycleProjection.commits.every(item => item.status === 'invalid')).toBe(true)
    expect(cycleProjection.resources[0]?.heads).toEqual([])
  })

  it('classifies an invalid referenced record instead of waiting for it', () => {
    const res = resource()
    const rev = revision(revisionA, [], digestA)
    const invalidDecision = record('case.decision', {})
    const first = commit([{ resourceId, revisionId: revisionA }], [], [canonicalDigest(invalidDecision)])
    const projection = projectPatentCase(input([res, rev, invalidDecision, first], [[digestA, bytesA]]))
    expect(projection.commits[0]).toMatchObject({ status: 'invalid' })
    expect(projection.commits[0]?.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'RECORD_INVALID', ref: canonicalDigest(invalidDecision) }),
    ]))
  })
})

describe('branches, decisions and capabilities', () => {
  const bytesA = encoder.encode('claims')
  const digestA = contentDigest(bytesA)

  it('advances a linear successor and reports unrelated heads of one resource as a branch', () => {
    const res = resource()
    const revA = revision(revisionA, [], digestA)
    const first = commit([{ resourceId, revisionId: revisionA }])
    const revB = revision(revisionB, [revisionA], digestA)
    const second = commit([{ resourceId, revisionId: revisionB }], [canonicalDigest(first)])
    const linear = projectPatentCase(input([res, revA, revB, first, second], [[digestA, bytesA]]))
    expect(linear.resources[0]?.heads.map(head => head.revisionId)).toEqual([revisionB])
    expect(linear.resources[0]?.requiresResolution).toBe(false)

    const revC = revision(revisionC, [revisionA], digestA)
    const third = commit([{ resourceId, revisionId: revisionC }], [canonicalDigest(first)])
    const fork = projectPatentCase(input([res, revA, revB, revC, first, second, third], [[digestA, bytesA]]))
    expect(fork.resources[0]?.heads.map(head => head.revisionId)).toEqual([revisionB, revisionC])
    expect(fork.resources[0]?.requiresResolution).toBe(true)
  })

  it('keeps independent resources linear when each has one head', () => {
    const resA = resource()
    const resB = resource('resource_22222222222222222222222222222222', 'patent-drawing')
    const revB = revision(revisionB, [], digestA, 'resource_22222222222222222222222222222222')
    const baseRev = revision(revisionA, [], digestA)
    const first = commit([{ resourceId, revisionId: revisionA }])
    const second = commit([{ resourceId: 'resource_22222222222222222222222222222222', revisionId: revisionB }])
    const projection = projectPatentCase(input([resA, resB, baseRev, revB, first, second], [[digestA, bytesA]]))
    expect(projection.resources).toHaveLength(2)
    expect(projection.resources.every(item => item.heads.length === 1 && !item.requiresResolution)).toBe(true)
  })

  it('preserves concurrent decisions instead of choosing by arrival or timestamp', () => {
    const decisions = ['1', '2'].map(suffix => record('case.decision', {
      decisionId: `decision_${suffix.repeat(32)}`,
      operationId,
      decision: 'select',
      candidateIds: [],
      baseDecisionIds: [],
      selectedRevisionIds: [revisionA],
    }))
    const forward = projectPatentCase(input(decisions, []))
    const backward = projectPatentCase(input([...decisions].reverse(), []))
    expect(forward.decisions.map(item => item.decisionId).sort()).toEqual([
      `decision_${'1'.repeat(32)}`,
      `decision_${'2'.repeat(32)}`,
    ].sort())
    expect(forward).toEqual(backward)
  })

  it('keeps offline branches, strict restriction union, and clearing final across arrival order', () => {
    const bytesB = encoder.encode('branch')
    const bytesC = encoder.encode('other!')
    const digestB = contentDigest(bytesB)
    const digestC = contentDigest(bytesC)
    const res = resource()
    const revA = revision(revisionA, [], digestA)
    const base = commit([{ resourceId, revisionId: revisionA }])
    const revB = revision(revisionB, [revisionA], digestB)
    const revC = revision(revisionC, [revisionA], digestC)
    const branchB = commit([{ resourceId, revisionId: revisionB }], [canonicalDigest(base)])
    const branchC = commit([{ resourceId, revisionId: revisionC }], [canonicalDigest(base)])
    const restrictions = [
      record('case.restriction', {
        restrictionId: `restriction_${'1'.repeat(32)}`,
        generation: 1,
        parentRestrictionIds: [],
        mode: 'restrict',
        rules: [{ ruleId: 'deny-model', effect: 'deny', action: 'model.call' }],
        operationId,
      }),
      record('case.restriction', {
        restrictionId: `restriction_${'2'.repeat(32)}`,
        generation: 1,
        parentRestrictionIds: [],
        mode: 'restrict',
        rules: [{ ruleId: 'deny-network', effect: 'deny', action: 'network.fetch' }],
        operationId,
      }),
    ]
    const clearing = record('case.clearing', {
      clearingId: `clearing_${'1'.repeat(32)}`,
      operationId,
      objectDigests: [digestB],
      reason: '用户撤回',
      effectiveAt: '2026-12-20T00:00:01.000Z',
      authorizedBy: '案件所有者',
    })
    const records = [res, revA, revB, revC, base, branchB, branchC, ...restrictions, clearing]
    const contents: [string, Uint8Array][] = [
      [digestA, bytesA], [digestB, bytesB], [digestC, bytesC],
    ]
    const forward = projectPatentCase(input(records, contents))
    const reverse = projectPatentCase(input([...records].reverse(), [...contents].reverse()))
    expect(forward).toEqual(reverse)
    expect(forward.resources[0]?.heads.map(head => head.revisionId).sort()).toEqual([revisionB, revisionC].sort())
    expect(forward.resources[0]?.requiresResolution).toBe(true)
    expect(forward.restrictionGeneration).toBe(1)
    expect(forward.restrictions.filter(item => item.active)).toHaveLength(2)
    expect(evaluateRestrictions(forward, { action: 'model.call' }).status).toBe('denied')
    expect(evaluateRestrictions(forward, { action: 'network.fetch' }).status).toBe('denied')
    expect(forward.contents.find(item => item.digest === digestB)?.status).toBe('cleared')
    expect(forward.contents.find(item => item.digest === digestC)?.status).toBe('available')
  })

  it('marks unknown required capabilities unsupported while keeping ordinary domain data', () => {
    const res = resource()
    const rev = revision(revisionA, [], digestA)
    const first = commit([{ resourceId, revisionId: revisionA }], [], [], { requires: ['future.safety.v1'] })
    const domain = record('patent-writing.document.analysis', { text: '保留', extra: { nested: true } })
    const unsupported = projectPatentCase(input([res, rev, domain, first], [[digestA, bytesA]]))
    expect(unsupported.records.find(item => item.kind === 'case.commit')).toMatchObject({
      status: 'unsupported',
      missingCapabilities: ['future.safety.v1'],
    })
    expect(unsupported.commits[0]?.status).toBe('unsupported')
    expect(unsupported.records.find(item => item.kind === 'patent-writing.document.analysis'))
      .toMatchObject({ status: 'valid', record: { body: { text: '保留', extra: { nested: true } } } })

    const supported = projectPatentCase({ ...input([res, rev, first], [[digestA, bytesA]]), capabilities: ['future.safety.v1'] })
    expect(supported.commits[0]?.status).toBe('ready')
  })

  it('treats an authorized clearing as final and allows historical commits to remain usable', () => {
    const res = resource()
    const rev = revision(revisionA, [], digestA)
    const first = commit([{ resourceId, revisionId: revisionA }])
    const clearing = record('case.clearing', {
      clearingId: 'clearing_11111111111111111111111111111111',
      operationId,
      objectDigests: [digestA],
      reason: '用户撤回',
      effectiveAt: '2026-12-20T00:00:01.000Z',
      authorizedBy: '案件所有者',
    })
    const cleared = projectPatentCase(input([res, rev, first, clearing], [[digestA, bytesA]]))
    expect(cleared.contents).toEqual([{ digest: digestA, status: 'cleared' }])
    expect(cleared.commits[0]?.status).toBe('ready')

    const unknownClearing = { ...clearing, requires: ['future.clearing.v1'] }
    const notEffective = projectPatentCase(input([res, rev, first, unknownClearing], []))
    expect(notEffective.contents[0]?.status).toBe('waiting')
    expect(notEffective.commits[0]?.status).toBe('waiting')
  })

  it('does not let an unrelated invalid record poison a complete commit', () => {
    const res = resource()
    const rev = revision(revisionA, [], digestA)
    const first = commit([{ resourceId, revisionId: revisionA }])
    const ready = input([res, rev, first], [[digestA, bytesA]])
    const projection = projectPatentCase({
      ...ready,
      records: ready.records.concat({ id: `sha256:${'0'.repeat(64)}`, text: '{not-json' }),
    })
    expect(projection.commits[0]?.status).toBe('ready')
    expect(projection.records.find(item => item.id === `sha256:${'0'.repeat(64)}`)?.status).toBe('invalid')
  })
})

describe('record and content boundary cases', () => {
  const bytesA = encoder.encode('claims')
  const digestA = contentDigest(bytesA)
  const secondResourceId = 'resource_22222222222222222222222222222222'
  const projectId = 'project_11111111111111111111111111111111'

  it('rejects malformed filenames, conflicting duplicate files and schema-invalid records', () => {
    const validFile = stored(resource())
    const duplicate = projectPatentCase({ records: [validFile, validFile] })
    expect(duplicate.records).toHaveLength(1)
    expect(duplicate.records[0]?.status).toBe('valid')

    const conflict = projectPatentCase({
      records: [validFile, { id: validFile.id, text: '{}' }],
    })
    expect(conflict.records).toEqual([
      expect.objectContaining({ id: validFile.id, status: 'invalid', code: 'DIGEST_MISMATCH' }),
    ])

    const invalidShape = stored(record('case.commit', {}))
    const projections = projectPatentCase({
      records: [
        { id: 'not-a-digest', text: '{}' },
        stored([]),
        stored({}),
        invalidShape,
        { id: `sha256:${'1'.repeat(64)}`, text: 'null' },
        { id: `sha256:${'2'.repeat(64)}`, text: '42' },
      ],
    })
    expect(projections.records.find(item => item.id === 'not-a-digest'))
      .toMatchObject({ status: 'invalid', code: 'RECORD_INVALID' })
    expect(projections.records.find(item => item.id === invalidShape.id))
      .toMatchObject({ kind: 'case.commit', status: 'invalid', code: 'RECORD_INVALID' })
    expect(projections.records.filter(item => item.kind === null && item.status === 'invalid'))
      .toHaveLength(5)
  })

  it('checks content referenced by candidate and validation records', () => {
    const artifactBytes = encoder.encode('artifact')
    const artifactDigest = contentDigest(artifactBytes)
    const outputBytes = encoder.encode('validation-output')
    const outputDigest = contentDigest(outputBytes)
    const candidate = record('case.candidate', {
      candidateId: 'candidate_11111111111111111111111111111111',
      operationId,
      targets: [{ resourceId, baseRevisionId: null }],
      artifactDigests: [artifactDigest],
      domainRecordIds: [],
      inputRefs: [],
      restrictionGeneration: 0,
      requestDigest: artifactDigest,
    })
    const validation = record('case.validation', {
      validationId: 'validation_11111111111111111111111111111111',
      capability: 'claims-check',
      implementationVersion: '1.0.0',
      ruleVersion: '2026.12',
      inputRefs: [],
      outputDigests: [outputDigest],
      outcome: 'passed',
      conditions: [],
      restrictionGeneration: 0,
    })
    const commitRecord = commit([], [], [canonicalDigest(candidate), canonicalDigest(validation)])
    const records = [candidate, validation, commitRecord]

    const waiting = projectPatentCase({ records: records.map(stored) })
    expect(waiting.commits[0]?.status).toBe('waiting')
    expect(waiting.contents.map(item => item.status)).toEqual(['waiting', 'waiting'])

    const corrupt = projectPatentCase(input(records, [
      [artifactDigest, encoder.encode('wrong-artifact')],
      [outputDigest, encoder.encode('wrong-output')],
    ]))
    expect(corrupt.commits[0]?.status).toBe('blocked')
    expect(corrupt.contents.map(item => item.status)).toEqual(['corrupt', 'corrupt'])

    const ready = projectPatentCase(input(records, [
      [artifactDigest, artifactBytes],
      [outputDigest, outputBytes],
    ]))
    expect(ready.commits[0]?.status).toBe('ready')
    expect(ready.contents.map(item => item.status)).toEqual(['available', 'available'])
  })

  it('reports a referenced record with an unsupported capability', () => {
    const domain = record('patent.writing.analysis', { value: 1 }, { requires: ['future.analysis.v1'] })
    const commitRecord = commit([], [], [canonicalDigest(domain)])
    const projection = input([domain, commitRecord], [])
    expect(projectPatentCase(projection).commits[0]?.status).toBe('unsupported')
  })

  it('rejects missing, ambiguous, unsupported and mismatched revision dependencies', () => {
    const otherDigest = contentDigest(encoder.encode('other'))
    const withContent = (records: unknown[]) => input(records, [[digestA, bytesA]])
    const status = (records: unknown[]) => projectPatentCase(withContent(records)).commits[0]?.status

    expect(status([commit([{ resourceId, revisionId: revisionA }])])).toBe('waiting')
    expect(status([
      resource(),
      revision(revisionA, [], digestA),
      revision(revisionA, [], otherDigest),
      commit([{ resourceId, revisionId: revisionA }]),
    ])).toBe('invalid')
    expect(status([
      resource(),
      revision(revisionA, [], digestA, resourceId, { requires: ['future.revision.v1'] }),
      commit([{ resourceId, revisionId: revisionA }]),
    ])).toBe('unsupported')
    expect(status([
      revision(revisionA, [], digestA, secondResourceId),
      commit([{ resourceId, revisionId: revisionA }]),
    ])).toBe('invalid')
    expect(status([
      revision(revisionA, [], digestA, secondResourceId),
      commit([{ resourceId: secondResourceId, revisionId: revisionA }]),
    ])).toBe('waiting')
    expect(status([
      resource(resourceId, 'patent-writing'),
      resource(resourceId, 'patent-drawing'),
      revision(revisionA, [], digestA),
      commit([{ resourceId, revisionId: revisionA }]),
    ])).toBe('invalid')
    expect(status([
      resource(resourceId, 'patent-writing', { requires: ['future.resource.v1'] }),
      revision(revisionA, [], digestA),
      commit([{ resourceId, revisionId: revisionA }]),
    ])).toBe('unsupported')
  })

  it('checks parent revision existence, uniqueness, capability and resource ownership', () => {
    const otherDigest = contentDigest(encoder.encode('other'))
    const status = (records: unknown[]) => projectPatentCase(input(records, [[digestA, bytesA]])).commits[0]?.status
    const commitB = () => commit([{ resourceId, revisionId: revisionB }], [], [])

    expect(status([
      resource(),
      revision(revisionB, [revisionA], digestA),
      commitB(),
    ])).toBe('waiting')
    expect(status([
      resource(),
      revision(revisionA, [], digestA),
      revision(revisionA, [], otherDigest),
      revision(revisionB, [revisionA], digestA),
      commitB(),
    ])).toBe('invalid')
    expect(status([
      resource(),
      revision(revisionA, [], digestA, resourceId, { requires: ['future.parent.v1'] }),
      revision(revisionB, [revisionA], digestA),
      commitB(),
    ])).toBe('unsupported')
    expect(status([
      resource(),
      resource(secondResourceId, 'patent-drawing'),
      revision(revisionA, [], digestA, secondResourceId),
      revision(revisionB, [revisionA], digestA),
      commitB(),
    ])).toBe('invalid')
  })

  it('derives every parent-commit failure class and keeps the strongest status', () => {
    const parentBytes = encoder.encode('claims')
    const parentDigest = contentDigest(parentBytes)
    const blocked = commit([{ resourceId, revisionId: revisionA }])
    const unsupportedCommit = commit([], [], [], { requires: ['future.commit.v1'] })
    const invalidRecord = record('case.commit', {})
    const invalidShape = stored(invalidRecord)
    const unsupportedRecord = record('patent.writing.analysis', { value: 1 }, { requires: ['future.domain.v1'] })
    const nonCommit = resource()
    const missing = `sha256:${'f'.repeat(64)}`
    const child = commit([], [
      missing,
      canonicalDigest(unsupportedCommit),
      canonicalDigest(unsupportedRecord),
      canonicalDigest(blocked),
      invalidShape.id,
      canonicalDigest(nonCommit),
    ])
    const projection = projectPatentCase(input(
      [resource(), revision(revisionA, [], parentDigest), blocked, unsupportedCommit, unsupportedRecord, invalidRecord, nonCommit, child],
      [[parentDigest, encoder.encode('damaged')]],
    ))
    const childProjection = projection.commits.find(item => item.recordId === canonicalDigest(child))
    expect(childProjection?.status).toBe('invalid')
    expect(new Set(childProjection?.issues.map(item => item.code))).toEqual(new Set([
      'REFERENCE_MISSING',
      'FORMAT_UNSUPPORTED',
      'CONTENT_CORRUPT',
      'RECORD_INVALID',
    ]))
  })

  it('projects project-scoped resources and ignores ambiguous or unsupported resource definitions', () => {
    const projectResource = record('case.resource', {
      resourceId,
      scope: 'project',
      projectId,
      domainType: 'patent-writing',
      operationId,
    })
    const projectProjection = projectPatentCase({ records: [stored(projectResource)] })
    expect(projectProjection.resources).toEqual([{
      resourceId,
      domainType: 'patent-writing',
      scope: 'project',
      projectId,
      heads: [],
      requiresResolution: false,
    }])

    const ambiguous = projectPatentCase({
      records: [resource(resourceId, 'patent-writing'), resource(resourceId, 'patent-drawing')].map(stored),
    })
    expect(ambiguous.resources).toEqual([])

    const unsupported = projectPatentCase({
      records: [resource(resourceId, 'patent-writing', { requires: ['future.resource.v1'] })].map(stored),
    })
    expect(unsupported.resources).toEqual([])
  })

  it('keeps a child revision as a head when its parent revision has no ready commit', () => {
    const records = [
      resource(),
      revision(revisionA, [], digestA),
      revision(revisionB, [revisionA], digestA),
      commit([{ resourceId, revisionId: revisionB }]),
    ]
    const projection = projectPatentCase(input(records, [[digestA, bytesA]]))
    expect(projection.commits[0]?.status).toBe('ready')
    expect(projection.resources[0]?.heads.map(head => head.revisionId)).toEqual([revisionB])
  })

  it('does not mark a commit ready when a referenced candidate has another restriction generation', () => {
    const candidate = record('case.candidate', {
      candidateId: 'candidate_11111111111111111111111111111111',
      operationId: 'operation_22222222222222222222222222222222',
      targets: [{ resourceId, baseRevisionId: null }],
      artifactDigests: [],
      domainRecordIds: [],
      inputRefs: [],
      restrictionGeneration: 0,
      requestDigest: `sha256:${'1'.repeat(64)}`,
    })
    const restriction = record('case.restriction', {
      restrictionId: 'restriction_11111111111111111111111111111111',
      generation: 1,
      parentRestrictionIds: [],
      mode: 'restrict',
      rules: [{ ruleId: 'after-candidate', effect: 'deny', action: 'case.write' }],
      operationId: 'operation_33333333333333333333333333333333',
    })
    const staleCommit = record('case.commit', {
      operationId: 'operation_44444444444444444444444444444444',
      parentCommitIds: [],
      revisions: [],
      recordRefs: [canonicalDigest(candidate)],
      restrictionGeneration: 1,
    })
    const projection = projectPatentCase(input([
      bootstrap(),
      resource(),
      candidate,
      restriction,
      staleCommit,
    ], []))
    const projectedCommit = projection.commits.find(item => item.recordId === canonicalDigest(staleCommit))
    expect(projectedCommit).toMatchObject({
      status: 'waiting',
      issues: [expect.objectContaining({ code: 'RESTRICTION_CHANGED' })],
    })
  })
})
