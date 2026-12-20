import { describe, expect, it } from 'vitest'
import {
  PatentCaseProtocolError,
  canonicalDigest,
  newEntityId,
  recordDigest,
  validateRecord,
  type PatentCaseEntityKind,
} from '../src/protocol.ts'

const actorId = 'actor_11111111111111111111111111111111'
const deviceId = 'device_22222222222222222222222222222222'
const operationId = 'operation_33333333333333333333333333333333'
const producer = {
  kind: 'service',
  id: 'patent-case',
  version: '0.3.0',
  actorName: '测试用户',
  actorId,
  deviceId,
} as const

function envelope(kind: string, body: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return { schemaVersion: 1, kind, createdAt: '2026-12-20T00:00:00.000Z', producer, body, ...extra }
}

describe('portable case records', () => {
  it('validates every defined common record kind', () => {
    const records = [
      envelope('case.bootstrap', {
        matterId: 'matter_11111111111111111111111111111111',
        source: { kind: 'new' },
        operationId,
      }),
      envelope('case.resource', {
        resourceId: 'resource_11111111111111111111111111111111',
        scope: 'project',
        projectId: 'project_11111111111111111111111111111111',
        domainType: 'patent-writing',
        operationId,
      }),
      envelope('case.revision', {
        revisionId: 'revision_11111111111111111111111111111111',
        resourceId: 'resource_11111111111111111111111111111111',
        parentRevisionIds: [],
        snapshotDigest: `sha256:${'a'.repeat(64)}`,
        mediaType: 'text/plain',
        byteLength: 3,
        domainRecordIds: [],
      }),
      envelope('case.candidate', {
        candidateId: 'candidate_11111111111111111111111111111111',
        operationId,
        targets: [{ resourceId: 'resource_11111111111111111111111111111111', baseRevisionId: null }],
        artifactDigests: [],
        domainRecordIds: [],
        inputRefs: [],
        restrictionGeneration: 0,
        requestDigest: `sha256:${'b'.repeat(64)}`,
      }),
      envelope('case.decision', {
        decisionId: 'decision_11111111111111111111111111111111',
        operationId,
        decision: 'select',
        candidateIds: [],
        baseDecisionIds: [],
        selectedRevisionIds: ['revision_11111111111111111111111111111111'],
      }),
      envelope('case.validation', {
        validationId: 'validation_11111111111111111111111111111111',
        capability: 'figure-acceptance',
        implementationVersion: '1.0.0',
        ruleVersion: '2026.12',
        inputRefs: [],
        outputDigests: [],
        outcome: 'passed',
        conditions: [],
        restrictionGeneration: 0,
        integration: {
          mode: 'joint',
          revisionRefs: [{
            resourceId: 'resource_11111111111111111111111111111111',
            revisionId: 'revision_11111111111111111111111111111111',
            snapshotDigest: `sha256:${'a'.repeat(64)}`,
          }],
        },
      }),
      envelope('case.requirement', {
        requirementId: 'requirement_11111111111111111111111111111111',
        purpose: 'integration',
        capability: 'patent.integration',
        implementationVersion: '2.0.0',
        ruleVersion: '2026.12',
        domainTypes: ['patent-drawing', 'patent-writing'],
        operationId,
      }),
      envelope('case.restriction', {
        restrictionId: 'restriction_11111111111111111111111111111111',
        generation: 1,
        parentRestrictionIds: [],
        mode: 'restrict',
        rules: [{ ruleId: 'r1', effect: 'deny', action: 'network.fetch' }],
        operationId,
      }),
      envelope('case.clearing', {
        clearingId: 'clearing_11111111111111111111111111111111',
        operationId,
        objectDigests: [`sha256:${'c'.repeat(64)}`],
        reason: '用户撤回',
        effectiveAt: '2026-12-20T00:00:01.000Z',
        authorizedBy: '案件所有者',
      }),
      envelope('case.commit', {
        operationId,
        parentCommitIds: [],
        revisions: [],
        recordRefs: [],
        restrictionGeneration: 0,
      }),
    ]

    for (const record of records) expect(validateRecord(record).kind).toBe(record.kind)
  })

  it('keeps unknown domain body data intact and rejects malformed domain kinds', () => {
    const body = { feature: { text: '特征', weight: 2, enabled: true, empty: null }, values: [1, false] }
    const domain = validateRecord({
      ...envelope('patent-writing.document.analysis', body),
      requires: ['patent-writing.analysis.v1'],
    })
    expect(domain.kind).toBe('patent-writing.document.analysis')
    expect(domain.body).toEqual(body)

    expect(() => validateRecord(envelope('patent-writing', {}))).toThrow(/kind/)
    expect(() => validateRecord(envelope('case.unknown', {}))).toThrow(/kind/)
  })

  it('rejects unsupported schema versions with a separate stable code', () => {
    expect(() => validateRecord({ ...envelope('case.commit', {}), schemaVersion: 2 }))
      .toThrow(expect.objectContaining({ code: 'FORMAT_UNSUPPORTED' }))
  })

  it('rejects missing fields, invalid identifiers and unknown properties', () => {
    const base = envelope('case.bootstrap', {
      matterId: 'matter_11111111111111111111111111111111',
      source: { kind: 'new' },
      operationId,
    })
    expect(() => validateRecord({ ...base, extra: true })).toThrow(/extra/)
    expect(() => validateRecord({ ...base, body: { ...base.body, matterId: 'case-number-1' } })).toThrow(/matter_/)
    expect(() => validateRecord({ ...base, createdAt: '2026-02-30T00:00:00Z' })).toThrow(/createdAt/)
    expect(() => validateRecord({ ...base, createdAt: 'not-a-timestamp' })).toThrow(/createdAt/)
    expect(() => validateRecord({ ...base, producer: { ...producer, version: undefined } })).toThrow(/version/)
    expect(() => validateRecord({ ...base, requires: ['a', 'a'] })).toThrow(/requires/)
    expect(() => validateRecord({})).toThrow(/kind/)
    expect(() => validateRecord(null)).toThrow(/kind/)
    expect(() => validateRecord({ ...base, schemaVersion: '1' })).toThrow(/格式版本/)
    expect(validateRecord({ ...base, createdAt: '2026-12-20T00:00:00Z' }).kind).toBe('case.bootstrap')
  })

  it('generates random 128-bit branded identifiers for each entity kind', () => {
    const prefixes: Record<PatentCaseEntityKind, string> = {
      matter: 'matter_',
      project: 'project_',
      resource: 'resource_',
      revision: 'revision_',
      candidate: 'candidate_',
      decision: 'decision_',
      requirement: 'requirement_',
      operation: 'operation_',
      device: 'device_',
      actor: 'actor_',
    }
    for (const [kind, prefix] of Object.entries(prefixes) as [PatentCaseEntityKind, string][]) {
      const first = newEntityId(kind)
      const second = newEntityId(kind)
      expect(first).toMatch(new RegExp(`^${prefix}[0-9a-f]{32}$`))
      expect(first).not.toBe(second)
    }
  })

  it('derives a record identifier from canonical bytes', () => {
    const record = validateRecord(envelope('case.bootstrap', {
      matterId: 'matter_11111111111111111111111111111111',
      source: { kind: 'new' },
      operationId,
    }))
    expect(recordDigest(record)).toBe(canonicalDigest(record))
    expect(recordDigest(record)).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(new PatentCaseProtocolError('RECORD_INVALID', '示例')).toMatchObject({
      code: 'RECORD_INVALID',
      message: '示例',
    })
  })
})
