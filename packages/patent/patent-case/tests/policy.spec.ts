import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  canonicalDigest,
  canonicalizeJson,
  evaluateRestrictions,
  projectPatentCase,
  validateRecord,
  type RestrictionRequest,
  type ResourceId,
} from '../src/protocol.ts'

const producer = {
  kind: 'service',
  id: 'patent-case',
  version: '0.3.0',
  actorName: '测试用户',
  actorId: 'actor_11111111111111111111111111111111',
  deviceId: 'device_22222222222222222222222222222222',
} as const
const operationId = 'operation_11111111111111111111111111111111'
const resourceId = brandString<ResourceId>('resource_11111111111111111111111111111111')
const otherResourceId = brandString<ResourceId>('resource_22222222222222222222222222222222')

function record<B extends Record<string, unknown>>(kind: string, body: B, extra: Record<string, unknown> = {}) {
  return { schemaVersion: 1, kind, createdAt: '2026-12-20T00:00:00.000Z', producer, body, ...extra }
}

function stored(value: unknown) {
  return { id: canonicalDigest(value), text: canonicalizeJson(value) }
}

const denyModel = {
  ruleId: 'no-external-model',
  effect: 'deny',
  action: 'model.call',
  selectors: { resourceIds: [resourceId] },
} as const
const denyNetwork = {
  ruleId: 'no-network',
  effect: 'deny',
  action: 'network.fetch',
  selectors: { purposes: ['search'] },
} as const

function restriction(
  restrictionId: string,
  generation: number,
  rules: readonly Record<string, unknown>[],
  options: {
    mode?: 'restrict' | 'relax'
    parents?: readonly string[]
    replacedRuleIds?: readonly string[]
    authorizationRef?: string
    requires?: readonly string[]
  } = {},
) {
  return record('case.restriction', {
    restrictionId: `restriction_${restrictionId.repeat(32)}`,
    generation,
    parentRestrictionIds: options.parents ?? [],
    mode: options.mode ?? 'restrict',
    rules,
    operationId,
    ...(options.replacedRuleIds === undefined ? {} : { replacedRuleIds: options.replacedRuleIds }),
    ...(options.authorizationRef === undefined ? {} : { authorizationRef: options.authorizationRef }),
  }, options.requires === undefined ? {} : { requires: options.requires })
}

function request(overrides: Partial<RestrictionRequest> = {}): RestrictionRequest {
  return { action: 'model.call', resourceIds: [resourceId], ...overrides }
}

describe('content restriction semantics', () => {
  it('denies a matching governed action and allows actions outside its selectors', () => {
    const rule = restriction('1', 1, [denyModel])
    const projection = projectPatentCase({ records: [stored(rule)] })
    expect(projection.restrictionGeneration).toBe(1)
    expect(projection.securityIssues).toEqual([])
    expect(projection.restrictions).toEqual([expect.objectContaining({
      restrictionId: 'restriction_11111111111111111111111111111111',
      status: 'valid',
      active: true,
      generation: 1,
      effectiveRules: [denyModel],
    })])

    expect(evaluateRestrictions(projection, request())).toMatchObject({
      status: 'denied',
      matchedRuleIds: ['no-external-model'],
    })
    expect(evaluateRestrictions(projection, request({ resourceIds: [otherResourceId] })).status).toBe('allowed')
    expect(evaluateRestrictions(projection, request({ action: 'draft.update' })).status).toBe('allowed')
    const missingContext = evaluateRestrictions(projection, request({ resourceIds: undefined }))
    expect(missingContext.status).toBe('blocked')
    expect(missingContext.issues[0]).toMatchObject({ code: 'POLICY_DENIED' })
    expect(missingContext.issues[0]?.message).toContain('resourceIds')
  })

  it('unions concurrent heads and inherits every remaining rule through a restriction successor', () => {
    const first = restriction('1', 1, [denyModel])
    const second = restriction('2', 1, [denyNetwork])
    const concurrent = projectPatentCase({ records: [first, second].map(stored) })
    expect(concurrent.restrictions.filter(item => item.active)).toHaveLength(2)
    expect(concurrent.restrictionGeneration).toBe(1)
    expect(evaluateRestrictions(concurrent, request({ action: 'network.fetch', purposes: ['search'] })).status)
      .toBe('denied')

    const successor = restriction('3', 2, [{
      ruleId: 'no-local-write', effect: 'deny', action: 'draft.write', selectors: { recipients: ['external'] },
    }], { parents: [canonicalDigest(first), canonicalDigest(second)] })
    const inherited = projectPatentCase({ records: [first, second, successor].map(stored) })
    const inheritedHead = inherited.restrictions.find(item => item.restrictionId.endsWith('3'.repeat(32)))
    expect(inheritedHead).toMatchObject({ status: 'valid', active: true })
    expect(inheritedHead?.effectiveRules).toHaveLength(3)
    expect(inheritedHead?.effectiveRules).toEqual(expect.arrayContaining([denyModel, denyNetwork]))
    expect(inherited.restrictions.filter(item => item.active)).toHaveLength(1)
    expect(evaluateRestrictions(inherited, request())).toMatchObject({ status: 'denied' })
  })

  it('requires a relax record to inherit current heads and name every replaced rule', () => {
    const base = restriction('1', 1, [denyModel, denyNetwork])
    const relax = restriction('2', 2, [{
      ruleId: 'model-local-only', effect: 'deny', action: 'model.call', selectors: { recipients: ['remote'] },
    }], {
      mode: 'relax',
      parents: [canonicalDigest(base)],
      replacedRuleIds: ['no-external-model'],
      authorizationRef: 'local-auth:owner-request',
    })
    const projection = projectPatentCase({ records: [base, relax].map(stored) })
    expect(projection.restrictions.filter(item => item.active)).toHaveLength(1)
    expect(projection.restrictions.find(item => item.mode === 'relax')).toMatchObject({
      status: 'valid',
      active: true,
      effectiveRules: [{
        ruleId: 'model-local-only', effect: 'deny', action: 'model.call', selectors: { recipients: ['remote'] },
      }, denyNetwork],
    })
    expect(evaluateRestrictions(projection, request({ recipients: ['local'] })).status).toBe('allowed')
    expect(evaluateRestrictions(projection, request({ recipients: ['remote'] })).status).toBe('denied')
  })

  it('fails closed for concurrent relaxations of the same restriction head', () => {
    const base = restriction('1', 1, [denyModel, denyNetwork])
    const first = restriction('2', 2, [], {
      mode: 'relax',
      parents: [canonicalDigest(base)],
      replacedRuleIds: ['no-external-model'],
      authorizationRef: 'local-auth:first',
    })
    const second = restriction('3', 2, [], {
      mode: 'relax',
      parents: [canonicalDigest(base)],
      replacedRuleIds: ['no-network'],
      authorizationRef: 'local-auth:second',
    })
    const projection = projectPatentCase({ records: [base, first, second].map(stored) })
    expect(projection.restrictions.filter(item => item.mode === 'relax').every(item => item.status === 'invalid' && !item.active))
      .toBe(true)
    expect(projection.restrictionGeneration).toBe(1)
    expect(evaluateRestrictions(projection, request())).toMatchObject({ status: 'blocked' })
  })

  it('fails closed on cross-branch relaxations, missing replacements and non-increasing generations', () => {
    const base = restriction('1', 1, [denyModel])
    const stricter = restriction('2', 2, [denyNetwork], { parents: [canonicalDigest(base)] })
    const crossBranch = restriction('3', 3, [], {
      mode: 'relax',
      parents: [canonicalDigest(base)],
      replacedRuleIds: ['no-external-model'],
      authorizationRef: 'local-auth:cannot-skip',
    })
    const crossed = projectPatentCase({ records: [base, stricter, crossBranch].map(stored) })
    expect(crossed.restrictions.find(item => item.restrictionId.endsWith('3'.repeat(32))))
      .toMatchObject({ status: 'invalid', active: false, issues: [expect.objectContaining({ code: 'POLICY_DENIED' })] })
    expect(crossed.securityIssues).not.toEqual([])
    expect(evaluateRestrictions(crossed, request({ recipients: ['local'] })).status).toBe('blocked')

    const wrongReplacement = restriction('4', 3, [], {
      mode: 'relax',
      parents: [canonicalDigest(stricter)],
      replacedRuleIds: ['not-inherited'],
      authorizationRef: 'local-auth:owner',
    })
    const wrong = projectPatentCase({ records: [base, stricter, wrongReplacement].map(stored) })
    expect(wrong.restrictions.find(item => item.restrictionId.endsWith('4'.repeat(32)))?.status).toBe('invalid')

    const staleGeneration = restriction('5', 1, [denyModel], { parents: [canonicalDigest(base)] })
    const generation = projectPatentCase({ records: [base, staleGeneration].map(stored) })
    expect(generation.restrictions.find(item => item.restrictionId.endsWith('5'.repeat(32)))?.status).toBe('invalid')
  })

  it('waits for a missing parent and rejects a relax record without authorization', () => {
    const missing = `sha256:${'f'.repeat(64)}`
    const waiting = restriction('1', 1, [], {
      mode: 'relax',
      parents: [missing],
      replacedRuleIds: ['rule'],
      authorizationRef: 'local-auth:owner',
    })
    const projection = projectPatentCase({ records: [stored(waiting)] })
    expect(projection.restrictions[0]).toMatchObject({
      status: 'waiting',
      active: false,
      issues: [expect.objectContaining({ code: 'REFERENCE_MISSING' })],
    })
    expect(evaluateRestrictions(projection, request()).status).toBe('blocked')

    expect(() => validateRecord(restriction('2', 1, [], {
      mode: 'relax',
      parents: [canonicalDigest(waiting)],
      replacedRuleIds: ['rule'],
    }))).toThrow(/authorizationRef/)
  })

  it('rejects unknown selector semantics and fail-closes unsupported security records', () => {
    expect(() => validateRecord(restriction('1', 1, [{
      ruleId: 'bad', effect: 'deny', action: 'model.call', selectors: { unknownDimension: ['x'] },
    }]))).toThrow(/unknownDimension/)
    expect(() => validateRecord(restriction('2', 1, [{
      ruleId: 'bad', effect: 'deny', action: 'model.call', extra: true,
    }]))).toThrow(/extra/)

    const unsupported = restriction('3', 1, [denyModel], { requires: ['future.security.v2'] })
    const projection = projectPatentCase({ records: [stored(unsupported)] })
    expect(projection.restrictions[0]).toMatchObject({ status: 'unsupported', active: false })
    expect(projection.securityIssues).toEqual([expect.objectContaining({ code: 'FORMAT_UNSUPPORTED' })])
    expect(evaluateRestrictions(projection, request({ resourceIds: [otherResourceId] }))).toMatchObject({
      status: 'blocked',
      issues: [expect.objectContaining({ code: 'FORMAT_UNSUPPORTED' })],
    })
  })

  it('matches wildcard actions and rejects malformed restriction record combinations', () => {
    const wildcard = restriction('4', 1, [{ ruleId: 'all', effect: 'deny', action: '*' }])
    const projection = projectPatentCase({ records: [stored(wildcard)] })
    expect(evaluateRestrictions(projection, request({ action: 'any.action', resourceIds: undefined })))
      .toMatchObject({ status: 'denied', matchedRuleIds: ['all'] })

    const base = restriction('5', 1, [denyModel])
    const cases = [
      { value: restriction('6', 1, []), pattern: /至少需要一条/ },
      { value: restriction('6', 1, [denyModel], { replacedRuleIds: ['x'] }), pattern: /不能声明被替代规则/ },
      { value: restriction('6', 1, [denyModel], { authorizationRef: 'local-auth:x' }), pattern: /不能声明放宽授权/ },
      { value: restriction('6', 1, [denyModel, denyModel]), pattern: /不能重复使用/ },
      { value: restriction('6', 1, [], {
        mode: 'relax', replacedRuleIds: ['x'], authorizationRef: 'local-auth:x',
      }), pattern: /必须继承至少一份限制/ },
      { value: restriction('6', 2, [], {
        mode: 'relax', parents: [canonicalDigest(base)], authorizationRef: 'local-auth:x',
      }), pattern: /必须列出被替代的规则/ },
      { value: restriction('6', 2, [denyModel], {
        mode: 'relax',
        parents: [canonicalDigest(base)],
        replacedRuleIds: ['no-external-model'],
        authorizationRef: 'local-auth:x',
      }), pattern: /不能同时替代并重定义/ },
    ]
    for (const item of cases) expect(() => validateRecord(item.value)).toThrow(item.pattern)
  })

  it('blocks evaluation when incompatible definitions reuse one rule id across concurrent heads', () => {
    const left = restriction('1', 1, [denyModel])
    const right = restriction('2', 1, [{ ...denyModel, action: 'draft.export' }])
    const projection = projectPatentCase({ records: [left, right].map(stored) })
    expect(evaluateRestrictions(projection, request({ resourceIds: [otherResourceId] })))
      .toMatchObject({
        status: 'blocked',
        issues: [expect.objectContaining({ code: 'POLICY_DENIED', ref: 'no-external-model' })],
      })
  })

  it('treats an unknown clearing capability as a security issue without advancing commit readiness', () => {
    const digest = `sha256:${'a'.repeat(64)}`
    const clearing = record('case.clearing', {
      clearingId: 'clearing_11111111111111111111111111111111',
      operationId,
      objectDigests: [digest],
      reason: '撤回',
      effectiveAt: '2026-12-20T00:00:01.000Z',
      authorizedBy: '案件所有者',
    }, { requires: ['future.clearing.v2'] })
    const projection = projectPatentCase({ records: [stored(clearing)] })
    expect(projection.securityIssues).toEqual([expect.objectContaining({ code: 'FORMAT_UNSUPPORTED' })])
    expect(evaluateRestrictions(projection, request())).toMatchObject({ status: 'blocked' })
  })

  it('fails closed on conflicting inheritance, invalid parents and broken descendant chains', () => {
    const left = restriction('1', 1, [{ ruleId: 'shared', effect: 'deny', action: 'model.call' }])
    const right = restriction('2', 1, [{ ruleId: 'shared', effect: 'deny', action: 'network.fetch' }])
    const merged = restriction('3', 2, [denyNetwork], {
      parents: [canonicalDigest(left), canonicalDigest(right)],
    })
    const conflict = projectPatentCase({ records: [left, right, merged].map(stored) })
    expect(conflict.restrictions.find(item => item.restrictionId.endsWith('3'.repeat(32))))
      .toMatchObject({ status: 'invalid', issues: [expect.objectContaining({ code: 'POLICY_DENIED', ref: 'shared' })] })
    expect(conflict.securityIssues).not.toEqual([])

    const unsupported = restriction('4', 1, [denyModel], { requires: ['future.restriction.v3'] })
    const unsupportedChild = restriction('5', 2, [denyNetwork], { parents: [canonicalDigest(unsupported)] })
    const unsupportedChain = projectPatentCase({ records: [unsupported, unsupportedChild].map(stored) })
    expect(unsupportedChain.restrictions.find(item => item.restrictionId.endsWith('5'.repeat(32)))).toMatchObject({
      status: 'unsupported',
      issues: [expect.objectContaining({ code: 'FORMAT_UNSUPPORTED' })],
    })

    const invalidParent = record('case.restriction', {})
    const invalidChild = restriction('6', 1, [denyModel], { parents: [canonicalDigest(invalidParent)] })
    const invalidChain = projectPatentCase({ records: [invalidParent, invalidChild].map(stored) })
    expect(invalidChain.restrictions[0]).toMatchObject({
      status: 'invalid',
      issues: [expect.objectContaining({ code: 'RECORD_INVALID' })],
    })
    expect(invalidChain.securityIssues.some(item => item.ref === canonicalDigest(invalidParent))).toBe(true)

    const base = restriction('7', 1, [denyModel])
    const stricter = restriction('8', 2, [denyNetwork], { parents: [canonicalDigest(base)] })
    const crossBranch = restriction('9', 3, [], {
      mode: 'relax',
      parents: [canonicalDigest(base)],
      replacedRuleIds: ['no-external-model'],
      authorizationRef: 'local-auth:cross-branch',
    })
    const descendant = restriction('a', 4, [denyNetwork], { parents: [canonicalDigest(crossBranch)] })
    const broken = projectPatentCase({ records: [base, stricter, crossBranch, descendant].map(stored) })
    expect(broken.restrictions.find(item => item.restrictionId.endsWith('a'.repeat(32)))).toMatchObject({
      status: 'invalid',
      issues: [expect.objectContaining({ code: 'POLICY_DENIED', ref: canonicalDigest(crossBranch) })],
    })

    const ownConflict = restriction('b', 2, [{
      ...denyModel, action: 'draft.export',
    }], { parents: [canonicalDigest(base)] })
    expect(projectPatentCase({ records: [base, ownConflict].map(stored) }).restrictions
      .find(item => item.restrictionId.endsWith('b'.repeat(32)))?.status).toBe('invalid')

    const relaxBase = restriction('c', 1, [denyModel, denyNetwork])
    const relaxConflict = restriction('d', 2, [{
      ...denyNetwork, action: 'draft.export',
    }], {
      mode: 'relax',
      parents: [canonicalDigest(relaxBase)],
      replacedRuleIds: ['no-external-model'],
      authorizationRef: 'local-auth:x',
    })
    expect(projectPatentCase({ records: [relaxBase, relaxConflict].map(stored) }).restrictions
      .find(item => item.restrictionId.endsWith('d'.repeat(32)))?.status).toBe('invalid')
  })
})
