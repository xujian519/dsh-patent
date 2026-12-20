import { describe, expect, it } from 'vitest'
import {
  PatentCaseProtocolError,
  resolveOperationIntent,
  validateOperationIntent,
} from '../src/protocol.ts'

const actorId = 'actor_11111111111111111111111111111111'
const deviceId = 'device_22222222222222222222222222222222'
const operationId = 'operation_11111111111111111111111111111111'
const matterId = 'matter_11111111111111111111111111111111'
const projectId = 'project_11111111111111111111111111111111'
const resourceId = 'resource_11111111111111111111111111111111'
const revisionId = 'revision_11111111111111111111111111111111'
const requestDigest = `sha256:${'a'.repeat(64)}`

function intent(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    operationId,
    requestDigest,
    principal: { actorId, deviceId },
    matterId,
    projectId,
    baseRevisions: [{ resourceId, revisionId }],
    restrictionGeneration: 2,
    action: 'draft.update',
    ...overrides,
  }
}

describe('operation intent', () => {
  it('captures the principal, targets, base revisions, limitation generation and request identity', () => {
    const parsed = validateOperationIntent(intent())
    expect(parsed).toEqual(intent())
    expect(validateOperationIntent(intent({ projectId: null, baseRevisions: [{ resourceId, revisionId: null }] })).projectId)
      .toBeNull()
  })

  it('starts once and replays identical immutable intent regardless of property order', () => {
    const parsed = validateOperationIntent(intent())
    expect(resolveOperationIntent(parsed, undefined)).toEqual({
      status: 'start',
      operationId,
      requestDigest,
    })
    const reordered = Object.fromEntries(Object.entries(parsed).reverse())
    expect(resolveOperationIntent(reordered, parsed)).toEqual({
      status: 'replay',
      operationId,
      requestDigest,
      intent: parsed,
    })
  })

  it('rejects reuse of an operation id for a different request', () => {
    const existing = validateOperationIntent(intent())
    expect(() => resolveOperationIntent(intent({ action: 'draft.delete' }), existing))
      .toThrow(expect.objectContaining({ code: 'OPERATION_ID_CONFLICT' }))
    expect(() => resolveOperationIntent(intent({ requestDigest: `sha256:${'b'.repeat(64)}` }), existing))
      .toThrow(PatentCaseProtocolError)
    expect(() => resolveOperationIntent(
      intent({ operationId: 'operation_22222222222222222222222222222222' }),
      existing,
    )).toThrow(expect.objectContaining({ code: 'OPERATION_ID_CONFLICT' }))
  })

  it('rejects malformed intents and duplicate base targets at the durable boundary', () => {
    expect(() => validateOperationIntent(intent({ extra: true }))).toThrow(/extra/)
    expect(() => validateOperationIntent(intent({ schemaVersion: 2 })))
      .toThrow(expect.objectContaining({ code: 'FORMAT_UNSUPPORTED' }))
    expect(() => validateOperationIntent(intent({ requestDigest: 'sha256:short' }))).toThrow(/requestDigest/)
    expect(() => validateOperationIntent(intent({
      baseRevisions: [{ resourceId, revisionId }, { resourceId, revisionId }],
    }))).toThrow(/baseRevisions/)
    expect(() => validateOperationIntent(intent({ restrictionGeneration: -1 }))).toThrow(/restrictionGeneration/)
    expect(() => validateOperationIntent(intent({ action: '' }))).toThrow(/action/)
    expect(() => validateOperationIntent(null)).toThrow(PatentCaseProtocolError)
  })
})
