import { describe, expect, it } from 'vitest'
import type { Digest } from '@deepseek-ai/dsh-patent-case/protocol'
import { canonicalDigest } from '@deepseek-ai/dsh-patent-case/protocol'
import type { ValidationBody } from '@deepseek-ai/dsh-patent-case/protocol'
import type { SpecDraft } from '@deepseek-ai/dsh-patent-core'
import {
  MANAGED_LAW_VERIFY_VALIDATION,
  MANAGED_RULE_CHECK_VALIDATION,
  textGateInputRef,
} from '@deepseek-ai/dsh-patent-case-tools'
import type { CaseToolScope, CaseValidationView } from '@deepseek-ai/dsh-patent-case-tools'
import { filingTextsFromDraft } from '@deepseek-ai/dsh-patent-filing'
import {
  assertManagedFilingInputChecks,
  managedFilingInputRequirements,
} from '../src/managed-gate.ts'

function digest(seed: string): Digest {
  return `sha256:${seed.repeat(64)}` as Digest
}

function draft(): SpecDraft {
  return {
    meta: {
      caseNumber: 'CN2026-0001',
      title: '一种装置',
      applicant: '示例申请人',
      inventor: '示例发明人',
      agent: '示例代理',
      date: '2026-12-22',
    },
    claims: ['一种装置，其特征在于，包括本体。'],
    abstract: ['摘要正文。'],
    figureFiles: [],
    sections: {
      technicalField: [{ kind: 'paragraph', text: '本发明属于机械领域。' }],
      background: [{ kind: 'paragraph', text: '现有技术存在不足。' }],
      summary: [{ kind: 'paragraph', text: '本发明提供一种装置。' }],
      drawingDescriptions: [],
      embodiment: [{ kind: 'paragraph', text: '下面结合附图说明。' }],
    },
  }
}

function view(body: ValidationBody, index: number): CaseValidationView {
  return {
    recordId: canonicalDigest(body),
    createdAt: `2026-12-22T00:00:0${String(index)}.000Z`,
    body,
  }
}

function validValidation(
  requirement: typeof MANAGED_RULE_CHECK_VALIDATION | typeof MANAGED_LAW_VERIFY_VALIDATION,
  textRef: string,
  index: number,
  overrides: Partial<ValidationBody> = {},
): CaseValidationView {
  return view({
    validationId: `validation_${String(index).repeat(32)}`,
    ...requirement,
    inputRefs: [textRef],
    outputDigests: [],
    outcome: 'passed',
    conditions: [],
    restrictionGeneration: 0,
    ...overrides,
  }, index)
}

function scopeWith(views: readonly CaseValidationView[]): Pick<CaseToolScope, 'restrictionGeneration' | 'readGateValidations'> {
  return {
    restrictionGeneration: 0,
    async readGateValidations() {
      return views
    },
  }
}

async function gateFailure(
  scope: Pick<CaseToolScope, 'restrictionGeneration' | 'readGateValidations'>,
  input: SpecDraft,
): Promise<{ readonly code?: string | undefined; readonly message: string }> {
  try {
    await assertManagedFilingInputChecks(scope, input)
  } catch (error: unknown) {
    if (error instanceof Error) {
      return {
        message: error.message,
        ...('code' in error && typeof error.code === 'string' ? { code: error.code } : {}),
      }
    }
    throw error
  }
  throw new Error('expected gate failure')
}

describe('managed filing input gate', () => {
  const filingScopeRef = textGateInputRef('scope', 'patent-drafting')

  it('binds rule and law requirements to the exact filing text projection and drafting scope', () => {
    const input = draft()
    const textRef = textGateInputRef('text', filingTextsFromDraft(input).text)
    expect(managedFilingInputRequirements(input)).toEqual([
      { ...MANAGED_RULE_CHECK_VALIDATION, inputRefs: [textRef, filingScopeRef] },
      { ...MANAGED_LAW_VERIFY_VALIDATION, inputRefs: [textRef] },
    ])
    expect(textRef).toMatch(/^text:sha256:[0-9a-f]{64}$/u)
    expect(filingScopeRef).toMatch(/^scope:sha256:[0-9a-f]{64}$/u)
  })

  it('passes when both current validations cover the draft text and a full rule scope', async () => {
    const input = draft()
    const textRef = textGateInputRef('text', filingTextsFromDraft(input).text)
    await expect(assertManagedFilingInputChecks(
      scopeWith([
        validValidation(MANAGED_RULE_CHECK_VALIDATION, textRef, 1, {
          inputRefs: [textRef, filingScopeRef],
        }),
        validValidation(MANAGED_LAW_VERIFY_VALIDATION, textRef, 2),
      ]),
      input,
    )).resolves.toBeUndefined()
    await expect(assertManagedFilingInputChecks(
      scopeWith([
        validValidation(MANAGED_RULE_CHECK_VALIDATION, textRef, 1, {
          inputRefs: [textRef, textGateInputRef('scope', 'patent-full'), filingScopeRef],
        }),
        validValidation(MANAGED_LAW_VERIFY_VALIDATION, textRef, 2),
      ]),
      input,
    )).resolves.toBeUndefined()
  })

  it('rejects a default-scope rule_check record that covers only general compliance rules', async () => {
    const input = draft()
    const textRef = textGateInputRef('text', filingTextsFromDraft(input).text)
    const defaultScope = await gateFailure(
      scopeWith([
        validValidation(MANAGED_RULE_CHECK_VALIDATION, textRef, 1, {
          inputRefs: [textRef, textGateInputRef('scope', 'patent')],
        }),
        validValidation(MANAGED_LAW_VERIFY_VALIDATION, textRef, 2),
      ]),
      input,
    )
    expect(defaultScope).toMatchObject({ code: 'DEPENDENCY_STALE' })
    expect(defaultScope.message).toContain('rule_check 记录已失效')
    expect(defaultScope.message).toContain('input-refs')
  })

  it('rejects a not-assessed rule_check record with unassessed dual-input conditions', async () => {
    const input = draft()
    const textRef = textGateInputRef('text', filingTextsFromDraft(input).text)
    const unassessed = await gateFailure(
      scopeWith([
        validValidation(MANAGED_RULE_CHECK_VALIDATION, textRef, 1, {
          inputRefs: [textRef, textGateInputRef('scope', 'patent-full'), filingScopeRef],
          outcome: 'not_assessed',
          conditions: ['dual-input-unassessed'],
        }),
        validValidation(MANAGED_LAW_VERIFY_VALIDATION, textRef, 2),
      ]),
      input,
    )
    expect(unassessed).toMatchObject({ code: 'DEPENDENCY_STALE' })
    expect(unassessed.message).toContain('outcome')
    expect(unassessed.message).toContain('conditions')
  })

  it('reports missing and stale checks for the current draft', async () => {
    const input = draft()
    const textRef = textGateInputRef('text', filingTextsFromDraft(input).text)
    const missing = await gateFailure(scopeWith([]), input)
    expect(missing).toMatchObject({ code: 'DEPENDENCY_STALE' })
    expect(missing.message).toContain('缺少 rule_check')
    const staleLaw = await gateFailure(
      scopeWith([
        validValidation(MANAGED_RULE_CHECK_VALIDATION, textRef, 1, {
          inputRefs: [textRef, filingScopeRef],
        }),
        validValidation(MANAGED_LAW_VERIFY_VALIDATION, textRef, 2, {
          inputRefs: [textGateInputRef('text', '旧稿')],
        }),
      ]),
      input,
    )
    expect(staleLaw).toMatchObject({ code: 'DEPENDENCY_STALE' })
    expect(staleLaw.message).toContain('law_verify 记录已失效')
    const failed = await gateFailure(
      scopeWith([
        validValidation(MANAGED_RULE_CHECK_VALIDATION, textRef, 1, {
          inputRefs: [textRef, filingScopeRef],
          outcome: 'failed',
          conditions: [],
        }),
        validValidation(MANAGED_LAW_VERIFY_VALIDATION, textRef, 2),
      ]),
      input,
    )
    expect(failed).toMatchObject({ code: 'DEPENDENCY_STALE' })
    expect(failed.message).toContain('outcome')
    const unknown = await gateFailure(
      scopeWith([
        { recordId: digest('1'), createdAt: '2026-12-22T00:00:01.000Z', body: {
          validationId: `validation_${'9'.repeat(32)}`,
          capability: 'patent.unknown',
          implementationVersion: '1.0.0',
          ruleVersion: 'rules-1',
          inputRefs: [textRef],
          outputDigests: [],
          outcome: 'passed',
          conditions: [],
          restrictionGeneration: 0,
        } },
      ]),
      input,
    )
    expect(unknown).toMatchObject({ code: 'DEPENDENCY_STALE' })
  })
})
