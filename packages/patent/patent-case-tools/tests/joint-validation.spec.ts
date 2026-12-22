import { describe, expect, it } from 'vitest'
import type {
  Digest,
  ResourceId,
  RevisionId,
  ValidationBody,
  ValidationRevisionRef,
} from '@deepseek-ai/dsh-patent-case/protocol'
import { canonicalDigest } from '@deepseek-ai/dsh-patent-case/protocol'
import {
  createJointValidationBody,
  createJointValidationWrite,
  jointValidationStaleReasons,
  putJointValidation,
  queryJointValidations,
  type JointValidationBinding,
  type JointValidationDecision,
} from '../src/index.ts'
import type {
  CaseToolScope,
  CaseValidationRecord,
  CaseValidationView,
  CaseValidationWrite,
} from '../src/types.ts'

function digest(seed: string): Digest {
  return `sha256:${seed.repeat(64)}` as Digest
}

function revision(seed: string): ValidationRevisionRef {
  return {
    resourceId: `resource_${seed.repeat(32)}` as ResourceId,
    revisionId: `revision_${seed.repeat(32)}` as RevisionId,
    snapshotDigest: digest(seed),
  }
}

function binding(overrides: Partial<JointValidationBinding> = {}): JointValidationBinding {
  return {
    capability: 'patent.filing.joint',
    implementationVersion: '1.0.0',
    ruleVersion: 'rules-1',
    inputRefs: ['figure:1', 'draft:claims', 'draft:abstract'],
    revisionRefs: [revision('2'), revision('1'), revision('3')],
    restrictionGeneration: 0,
    ...overrides,
  }
}

function decision(overrides: Partial<JointValidationDecision> = {}): JointValidationDecision {
  return {
    outcome: 'passed',
    conditions: [],
    outputDigests: [digest('b'), digest('a')],
    ...overrides,
  }
}

function memoryScope(initial: readonly CaseValidationView[] = []) {
  const writes: CaseValidationWrite[] = []
  let views = [...initial]
  let nextRecord = 1
  const scope = {
    restrictionGeneration: 0,
    async readValidations(): Promise<readonly CaseValidationView[]> {
      return views
    },
    async putValidation(write: CaseValidationWrite): Promise<CaseValidationRecord> {
      writes.push(write)
      const validationId = write.validationId ?? `validation_${'a'.repeat(32)}`
      const body: ValidationBody = {
        validationId,
        capability: write.capability,
        implementationVersion: write.implementationVersion,
        ruleVersion: write.ruleVersion,
        inputRefs: [...write.inputRefs],
        outputDigests: [...write.outputDigests],
        outcome: write.outcome,
        conditions: [...write.conditions],
        restrictionGeneration: scope.restrictionGeneration,
        ...(write.integration === undefined ? {} : { integration: write.integration }),
      }
      const recordId = canonicalDigest(body)
      const createdAt = `2026-12-21T00:00:0${String(nextRecord)}.000Z`
      nextRecord += 1
      views = [...views, { recordId, createdAt, body }]
      return { recordId, validationId, restrictionGeneration: scope.restrictionGeneration }
    },
  } satisfies Pick<CaseToolScope, 'restrictionGeneration' | 'readValidations' | 'putValidation'>
  return { scope, writes, setViews(next: readonly CaseValidationView[]) { views = [...next] } }
}

function view(
  body: ValidationBody,
  options: { readonly createdAt?: string; readonly recordId?: Digest } = {},
): CaseValidationView {
  return {
    recordId: options.recordId ?? canonicalDigest(body),
    createdAt: options.createdAt ?? '2026-12-21T00:00:00.000Z',
    body,
  }
}

describe('joint validation model', () => {
  it('builds a normalized joint body with sorted inputs, revisions, outputs, and conditions', () => {
    const body = createJointValidationBody(
      `validation_${'a'.repeat(32)}`,
      binding(),
      decision({ conditions: ['needs-signature'], outcome: 'failed' }),
    )
    expect(body).toMatchObject({
      validationId: `validation_${'a'.repeat(32)}`,
      capability: 'patent.filing.joint',
      implementationVersion: '1.0.0',
      ruleVersion: 'rules-1',
      inputRefs: ['draft:abstract', 'draft:claims', 'figure:1'],
      outputDigests: [digest('a'), digest('b')],
      outcome: 'failed',
      conditions: ['needs-signature'],
      restrictionGeneration: 0,
      integration: {
        mode: 'joint',
        revisionRefs: [revision('1'), revision('2'), revision('3')],
      },
    })
    expect(createJointValidationBody(
      `validation_${'a'.repeat(32)}`,
      binding({ inputRefs: ['one', 'one'] }),
      { outcome: 'passed', outputDigests: decision().outputDigests },
    ).inputRefs).toEqual(['one'])
  })

  it('rejects malformed bindings, identifiers, decisions, and unmet passed conditions', () => {
    const invalidBody = (overrides: Partial<JointValidationBinding>, next = decision()) => {
      expect(() => createJointValidationBody(`validation_${'a'.repeat(32)}`, binding(overrides), next))
        .toThrow(expect.objectContaining({ code: 'RECORD_INVALID' }))
    }
    expect(() => createJointValidationBody('bad', binding(), decision()))
      .toThrow(expect.objectContaining({ code: 'RECORD_INVALID' }))
    invalidBody({ capability: ' ' })
    invalidBody({ implementationVersion: ' ' })
    invalidBody({ ruleVersion: ' ' })
    invalidBody({ restrictionGeneration: -1 })
    invalidBody({ restrictionGeneration: 1.5 })
    invalidBody({ inputRefs: [] })
    invalidBody({ inputRefs: [''] })
    invalidBody({ revisionRefs: [] })
    invalidBody({ revisionRefs: [{ ...revision('1'), resourceId: ' ' as ResourceId }] })
    invalidBody({ revisionRefs: [{ ...revision('1'), revisionId: ' ' as RevisionId }] })
    invalidBody({ revisionRefs: [{ ...revision('1'), snapshotDigest: 'bad' as Digest }] })
    invalidBody({ revisionRefs: [revision('1'), revision('1')] })
    invalidBody({}, decision({ outputDigests: ['bad' as Digest] }))
    invalidBody({}, decision({ outputDigests: [digest('a'), digest('a')] }))
    invalidBody({}, decision({ outcome: 'failed', conditions: [' '] }))
    expect(() => createJointValidationBody(
      `validation_${'a'.repeat(32)}`,
      binding(),
      decision({ conditions: ['unresolved'] }),
    )).toThrow(expect.objectContaining({ code: 'RECORD_INVALID' }))
  })

  it('writes joint validations through the scope and rejects a stale restriction generation', async () => {
    const { scope, writes } = memoryScope()
    const record = await putJointValidation(
      scope,
      binding(),
      decision(),
      `validation_${'b'.repeat(32)}`,
    )
    expect(record.validationId).toBe(`validation_${'b'.repeat(32)}`)
    expect(writes).toEqual([{
      validationId: `validation_${'b'.repeat(32)}`,
      capability: 'patent.filing.joint',
      implementationVersion: '1.0.0',
      ruleVersion: 'rules-1',
      inputRefs: ['draft:abstract', 'draft:claims', 'figure:1'],
      outputDigests: [digest('a'), digest('b')],
      outcome: 'passed',
      conditions: [],
      integration: {
        mode: 'joint',
        revisionRefs: [revision('1'), revision('2'), revision('3')],
      },
    }])
    expect(() => createJointValidationWrite(scope, binding(), decision(), undefined)).not.toThrow()
    expect(() => createJointValidationWrite(scope, binding(), decision(), 'bad'))
      .toThrow(expect.objectContaining({ code: 'RECORD_INVALID' }))
    expect(() => createJointValidationWrite(scope, binding({ restrictionGeneration: 1 }), decision()))
      .toThrow(expect.objectContaining({ code: 'RESTRICTION_CHANGED' }))
  })

  it('reports every stale dimension of a stored joint validation', () => {
    const current = binding()
    const stored = createJointValidationBody(`validation_${'a'.repeat(32)}`, current, decision())
    expect(jointValidationStaleReasons(stored, current, { outputDigests: decision().outputDigests })).toEqual([])
    expect(jointValidationStaleReasons(stored, current)).toEqual([])

    expect(jointValidationStaleReasons(stored, binding({ capability: 'other' }))).toEqual(['capability'])
    expect(jointValidationStaleReasons(stored, binding({ implementationVersion: '2.0.0' })))
      .toEqual(['implementation-version'])
    expect(jointValidationStaleReasons(stored, binding({ ruleVersion: 'rules-2' }))).toEqual(['rule-version'])
    expect(jointValidationStaleReasons(stored, binding({ inputRefs: ['changed'] }))).toEqual(['input-refs'])
    expect(jointValidationStaleReasons(stored, binding({ revisionRefs: [revision('4')] }))).toEqual(['revision-refs'])
    expect(jointValidationStaleReasons(stored, binding({ restrictionGeneration: 1 })))
      .toEqual(['restriction-generation'])
    expect(jointValidationStaleReasons(stored, current, { outputDigests: [digest('c')] }))
      .toEqual(['output-digests'])

    const independent = { ...stored, integration: { ...stored.integration!, mode: 'independent' as const } }
    expect(jointValidationStaleReasons(independent, current)).toEqual(['integration-mode'])
    const independentWrongRefs = {
      ...stored,
      integration: { mode: 'independent' as const, revisionRefs: [revision('4')] },
    }
    expect(jointValidationStaleReasons(independentWrongRefs, current))
      .toEqual(['integration-mode', 'revision-refs'])
    const { integration: _integration, ...withoutIntegration } = stored
    expect(jointValidationStaleReasons(withoutIntegration, current))
      .toEqual(['integration-mode', 'revision-refs'])

    const failed = createJointValidationBody(
      `validation_${'a'.repeat(32)}`,
      current,
      decision({ outcome: 'failed', conditions: ['blocked'] }),
    )
    expect(jointValidationStaleReasons(failed, current)).toEqual(['outcome', 'conditions'])
  })

  it('queries current and stale records deterministically and ignores other capabilities', async () => {
    const current = binding()
    const base = createJointValidationBody(`validation_${'a'.repeat(32)}`, current, decision())
    const currentA = view(base, {
      createdAt: '2026-12-21T00:00:00.000Z',
      recordId: digest('a'),
    })
    const currentB = view(createJointValidationBody(
      `validation_${'b'.repeat(32)}`,
      current,
      decision(),
    ), {
      createdAt: '2026-12-21T00:00:00.000Z',
      recordId: digest('b'),
    })
    const stale = view(createJointValidationBody(
      `validation_${'c'.repeat(32)}`,
      binding({ ruleVersion: 'rules-old' }),
      decision(),
    ), { createdAt: '2026-12-20T00:00:00.000Z' })
    const staleGeneration = view(createJointValidationBody(
      `validation_${'e'.repeat(32)}`,
      binding({ restrictionGeneration: 1 }),
      decision(),
    ), { createdAt: '2026-12-19T00:00:00.000Z' })
    const unrelated = view(createJointValidationBody(
      `validation_${'d'.repeat(32)}`,
      binding({ capability: 'other.check' }),
      decision(),
    ), { createdAt: '2026-12-22T00:00:00.000Z' })
    const { scope } = memoryScope([currentB, unrelated, stale, staleGeneration, currentA])
    const result = await queryJointValidations(scope, current, { outputDigests: decision().outputDigests })
    expect(result.current.map(item => item.recordId)).toEqual([digest('a'), digest('b')])
    expect(result.stale).toEqual([
      { record: staleGeneration, reasons: ['restriction-generation'] },
      { record: stale, reasons: ['rule-version'] },
    ])
    const withoutOutputs = await queryJointValidations(scope, current)
    expect(withoutOutputs.current).toHaveLength(2)
    await expect(queryJointValidations(memoryScope().scope, current, { outputDigests: ['bad' as Digest] }))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
  })
})
