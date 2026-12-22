import { describe, expect, it } from 'vitest'
import type { Digest, ValidationBody } from '@deepseek-ai/dsh-patent-case/protocol'
import { canonicalDigest } from '@deepseek-ai/dsh-patent-case/protocol'
import {
  canonicalGateInputRef,
  checkGateValidations,
  createGateValidationWrite,
  putGateValidation,
  textGateInputRef,
  type GateValidationRequirement,
} from '../src/gate-validation.ts'
import type {
  CaseToolScope,
  CaseValidationRecord,
  CaseValidationView,
  CaseValidationWrite,
} from '../src/types.ts'

function digest(seed: string): Digest {
  return `sha256:${seed.repeat(64)}` as Digest
}

function view(
  body: ValidationBody,
  options: { readonly createdAt?: string; readonly recordId?: Digest } = {},
): CaseValidationView {
  return {
    recordId: options.recordId ?? canonicalDigest(body),
    createdAt: options.createdAt ?? '2026-12-22T00:00:00.000Z',
    body,
  }
}

function validation(overrides: Partial<ValidationBody> = {}): ValidationBody {
  return {
    validationId: `validation_${'a'.repeat(32)}`,
    capability: 'patent.rule_check',
    implementationVersion: '1.0.0',
    ruleVersion: 'rules-1',
    inputRefs: [textGateInputRef('text', 'draft text')],
    outputDigests: [],
    outcome: 'passed',
    conditions: [],
    restrictionGeneration: 0,
    ...overrides,
  }
}

function requirement(overrides: Partial<GateValidationRequirement> = {}): GateValidationRequirement {
  return {
    capability: 'patent.rule_check',
    implementationVersion: '1.0.0',
    ruleVersion: 'rules-1',
    inputRefs: [textGateInputRef('text', 'draft text')],
    ...overrides,
  }
}

function readScope(views: readonly CaseValidationView[], restrictionGeneration = 0) {
  return {
    restrictionGeneration,
    async readGateValidations() {
      return views
    },
  } satisfies Pick<CaseToolScope, 'restrictionGeneration' | 'readGateValidations'>
}

describe('gate validation model', () => {
  it('builds stable input tokens and rejects blank labels', () => {
    expect(textGateInputRef('text', 'abc')).toBe('text:sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(canonicalGateInputRef('references', ['a', 'b'])).toBe(`references:${canonicalDigest(['a', 'b'])}`)
    expect(() => textGateInputRef(' ', 'abc')).toThrow(expect.objectContaining({ code: 'RECORD_INVALID' }))
    expect(() => canonicalGateInputRef('', ['a'])).toThrow(expect.objectContaining({ code: 'RECORD_INVALID' }))
  })

  it('normalizes gate validation writes and rejects invalid bindings', () => {
    const scope = { restrictionGeneration: 0 }
    const write = createGateValidationWrite(scope, {
      capability: 'patent.rule_check',
      implementationVersion: '1.0.0',
      ruleVersion: 'rules-1',
      inputRefs: ['b', 'a', 'b'],
      outputDigests: [digest('b'), digest('a')],
      outcome: 'passed',
    })
    expect(write).toMatchObject({
      inputRefs: ['a', 'b'],
      outputDigests: [digest('a'), digest('b')],
      outcome: 'passed',
      conditions: [],
    })
    expect(write.integration).toBeUndefined()

    const invalid = (input: Parameters<typeof createGateValidationWrite>[1]) => {
      expect(() => createGateValidationWrite(scope, input)).toThrow(expect.objectContaining({ code: 'RECORD_INVALID' }))
    }
    const base = {
      capability: 'patent.rule_check',
      implementationVersion: '1.0.0',
      ruleVersion: 'rules-1',
      inputRefs: ['a'],
      outcome: 'passed' as const,
    }
    invalid({ ...base, capability: ' ' })
    invalid({ ...base, implementationVersion: ' ' })
    invalid({ ...base, ruleVersion: ' ' })
    invalid({ ...base, inputRefs: [] })
    invalid({ ...base, inputRefs: [' '] })
    invalid({ ...base, conditions: [' '], outcome: 'failed' })
    expect(createGateValidationWrite(scope, {
      ...base,
      outcome: 'failed',
      conditions: ['ok', 'ok'],
    }).conditions).toEqual(['ok'])
    invalid({ ...base, outputDigests: ['bad' as Digest] })
    invalid({ ...base, outputDigests: [digest('a'), digest('a')] })
    invalid({ ...base, conditions: ['unmet'] })
    expect(() => createGateValidationWrite({ restrictionGeneration: -1 }, base))
      .toThrow(expect.objectContaining({ code: 'RECORD_INVALID' }))
  })

  it('writes through the supplied scope', async () => {
    const writes: CaseValidationWrite[] = []
    const scope = {
      restrictionGeneration: 0,
      async putValidation(write: CaseValidationWrite): Promise<CaseValidationRecord> {
        writes.push(write)
        return {
          recordId: digest('1'),
          validationId: `validation_${'a'.repeat(32)}`,
          restrictionGeneration: 0,
        }
      },
    }
    const record = await putGateValidation(scope, {
      ...requirement(),
      outcome: 'passed',
    })
    expect(record.recordId).toBe(digest('1'))
    expect(writes).toHaveLength(1)
    expect(writes[0]?.capability).toBe('patent.rule_check')
  })

  it('classifies missing and every stale reason while accepting a current passed record', async () => {
    const current = view(validation())
    const staleCapability = view(validation({ capability: 'patent.other' }), { recordId: digest('2') })
    const staleImplementation = view(validation({ implementationVersion: '2.0.0' }), { recordId: digest('3') })
    const staleRule = view(validation({ ruleVersion: 'rules-2' }), { recordId: digest('4') })
    const staleInput = view(validation({ inputRefs: ['other'] }), { recordId: digest('5') })
    const staleGeneration = view(validation({ restrictionGeneration: 1 }), { recordId: digest('6') })
    const staleOutcome = view(validation({ outcome: 'failed', conditions: [] }), { recordId: digest('7') })
    const staleConditions = view(validation({ conditions: ['needs-review'] }), { recordId: digest('8') })
    const result = await checkGateValidations(
      readScope([
        staleConditions,
        staleOutcome,
        staleGeneration,
        staleInput,
        staleRule,
        staleImplementation,
        staleCapability,
        current,
      ]),
      [requirement()],
    )
    expect(result.ready).toBe(true)
    expect(result.results[0]).toMatchObject({
      satisfied: true,
      validation: { recordId: current.recordId },
      failures: [],
    })

    const stale = await checkGateValidations(
      readScope([
        staleImplementation,
        staleRule,
        staleInput,
        staleGeneration,
        staleOutcome,
        staleConditions,
      ]),
      [requirement()],
    )
    expect(stale.ready).toBe(false)
    const reasons = stale.results[0]?.failures.map(failure => failure.reasons)
    expect(reasons).toEqual([
      ['implementation-version'],
      ['rule-version'],
      ['input-refs'],
      ['restriction-generation'],
      ['outcome'],
      ['conditions'],
    ])

    const missing = await checkGateValidations(readScope([staleCapability]), [requirement()])
    expect(missing).toMatchObject({
      ready: false,
      results: [{ satisfied: false, failures: [] }],
    })
    for (const override of [
      { capability: ' ' },
      { implementationVersion: ' ' },
      { ruleVersion: ' ' },
      { inputRefs: [] },
    ]) {
      await expect(checkGateValidations(readScope([current]), [{ ...requirement(), ...override }]))
        .rejects.toMatchObject({ code: 'RECORD_INVALID' })
    }
  })
})
