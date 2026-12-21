import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import PatentCase from '../src/index.ts'
import { canonicalizeJson, parseCaseJson } from '../src/protocol.ts'

describe('patentCase service', () => {
  it('mounts the pure protocol behind one host service without shared state', async () => {
    const first = new Context()
    const second = new Context()
    await first.plugin(PatentCase)
    await second.plugin(PatentCase)

    expect(first.patentCase.canonicalize({ b: 1, a: 2 })).toBe('{"a":2,"b":1}')
    expect(first.patentCase.parse('{"b":1,"a":2}')).toEqual({ a: 2, b: 1 })
    expect(first.patentCase).not.toBe(second.patentCase)
    expect(first.patentCase.createId('matter')).toMatch(/^matter_[0-9a-f]{32}$/)
    expect(first.patentCase.digestContent(new TextEncoder().encode('{}')))
      .toBe(first.patentCase.digestRecord({}))
    const record = {
      schemaVersion: 1,
      kind: 'case.bootstrap',
      createdAt: '2026-12-20T00:00:00Z',
      producer: {
        kind: 'human',
        id: 'local-user',
        actorName: '测试用户',
        actorId: 'actor_11111111111111111111111111111111',
        deviceId: 'device_22222222222222222222222222222222',
      },
      body: {
        matterId: 'matter_11111111111111111111111111111111',
        source: { kind: 'new' },
        operationId: 'operation_11111111111111111111111111111111',
      },
    }
    expect(first.patentCase.validateRecord(record).kind).toBe('case.bootstrap')
    const projection = first.patentCase.project({ records: [], contents: [], capabilities: [] })
    expect(projection).toEqual({
      records: [],
      contents: [],
      commits: [],
      resources: [],
      candidates: [],
      decisions: [],
      decisionHeads: [],
      restrictions: [],
      restrictionGeneration: 0,
      securityIssues: [],
    })
    const intent = {
      schemaVersion: 1,
      operationId: 'operation_11111111111111111111111111111111',
      requestDigest: `sha256:${'a'.repeat(64)}`,
      principal: {
        actorId: 'actor_11111111111111111111111111111111',
        deviceId: 'device_22222222222222222222222222222222',
      },
      matterId: 'matter_11111111111111111111111111111111',
      projectId: null,
      baseRevisions: [],
      restrictionGeneration: 0,
      action: 'draft.update',
    }
    expect(first.patentCase.validateOperationIntent(intent).action).toBe('draft.update')
    expect(first.patentCase.resolveOperationIntent(intent).status).toBe('start')
    expect(first.patentCase.evaluateRestrictions(projection, { action: 'draft.update' }).status).toBe('allowed')
    expect(canonicalizeJson({ a: 1 })).toBe('{"a":1}')
    expect(parseCaseJson('{"a":1}')).toEqual({ a: 1 })
  })
})
