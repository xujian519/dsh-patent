import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import {
  canonicalGateInputRef,
  textGateInputRef,
} from '@deepseek-ai/dsh-patent-case-tools'
import {
  isManagedExecution,
  lawVerifyGateOutcome,
  lawVerifyInputRefs,
  recordManagedGateValidation,
  ruleCheckGateOutcome,
  ruleCheckInputRefs,
  ruleCheckScopeCoversFilingDrafting,
} from '../src/managed-rule-gate.ts'

function execution(name: string, args: unknown, value?: unknown): Parameters<typeof recordManagedGateValidation>[1] {
  return {
    name,
    arguments: args,
    callId: 'call-1',
    rootCallId: 'call-1',
    signal: new AbortController().signal,
    token: Symbol('token'),
    host: undefined,
    agent: value as never,
  } as never
}

describe('managed gate runtime helpers', () => {
  it('builds input tokens for rule_check and law_verify arguments', () => {
    expect(ruleCheckInputRefs({})).toEqual([])
    expect(ruleCheckInputRefs({ text: '正文' })).toEqual([
      textGateInputRef('text', '正文'),
      textGateInputRef('scope', 'patent'),
    ])
    expect(ruleCheckInputRefs({ text: '正文', notice: '通知书' })).toEqual([
      textGateInputRef('text', '正文'),
      textGateInputRef('notice', '通知书'),
      textGateInputRef('scope', 'patent'),
    ])
    expect(ruleCheckInputRefs({ text: '正文', notice: ' ' })).toEqual([
      textGateInputRef('text', '正文'),
      textGateInputRef('scope', 'patent'),
    ])
    expect(ruleCheckInputRefs({ text: '正文', scope: 'patent-drafting', notice: '通知书' })).toEqual([
      textGateInputRef('text', '正文'),
      textGateInputRef('notice', '通知书'),
      textGateInputRef('scope', 'patent-drafting'),
    ])
    const full = ruleCheckInputRefs({ text: '正文', scope: 'patent-full' })
    expect(full).toEqual([
      textGateInputRef('text', '正文'),
      textGateInputRef('scope', 'patent-full'),
      textGateInputRef('scope', 'patent-drafting'),
    ])
    // patent-analysis omits the claim-drafting domains and cannot cover a filing draft.
    expect(ruleCheckInputRefs({ text: '正文', scope: 'patent-analysis' })).toEqual([
      textGateInputRef('text', '正文'),
      textGateInputRef('scope', 'patent-analysis'),
    ])
    // Domain scopes evaluate the full assets plus a domain pack.
    expect(ruleCheckInputRefs({ text: '正文', scope: 'patent-mechanical' })).toEqual([
      textGateInputRef('text', '正文'),
      textGateInputRef('scope', 'patent-mechanical'),
      textGateInputRef('scope', 'patent-drafting'),
    ])
    expect(ruleCheckInputRefs({ text: '正文', scope: 'patent-electrical' })).toEqual([
      textGateInputRef('text', '正文'),
      textGateInputRef('scope', 'patent-electrical'),
      textGateInputRef('scope', 'patent-drafting'),
    ])

    expect(lawVerifyInputRefs({})).toEqual([])
    expect(lawVerifyInputRefs({ text: ' ', proposition: ' ' })).toEqual([])
    expect(lawVerifyInputRefs({
      text: '正文',
      references: ['专利法第22条'],
      proposition: '创造性',
    })).toEqual([
      textGateInputRef('text', '正文'),
      canonicalGateInputRef('references', ['专利法第22条']),
      textGateInputRef('proposition', '创造性'),
    ])
    expect(lawVerifyInputRefs({ references: [1] })).toEqual([])
  })

  it('decides which rule_check scopes cover the filing-drafting rule domains', () => {
    for (const scope of [
      'patent-drafting',
      'patent-full',
      'patent-electrical',
      'patent-mechanical',
      'patent-chemical',
      'patent-software',
      'patent-medical',
      'patent-legal',
      'patent-oa-response',
      'patent-invalidation',
      'patent-invalidation-defense',
      'patent-reexamination',
    ]) {
      expect(ruleCheckScopeCoversFilingDrafting(scope), scope).toBe(true)
    }
    for (const scope of ['patent', 'patent-analysis', 'pack', 'bogus', '', 'toString', 'constructor']) {
      expect(ruleCheckScopeCoversFilingDrafting(scope), scope).toBe(false)
    }
  })

  it('classifies dual-input skips by whether the skipped rule domain applies to drafting', () => {
    // Built-in office-action response dual rules belong to patent_oa_response, outside the drafting domains.
    expect(ruleCheckGateOutcome({
      blocked: false,
      dualInputSkipped: ['PR-OA-008', 'PR-OA-009'],
    }, 'patent-full')).toEqual({ outcome: 'passed', conditions: [] })
    expect(ruleCheckGateOutcome({
      blocked: false,
      dualInputSkipped: ['PR-OA-008'],
      dualInputNoticeIssue: '通知书未识别到驳回理由',
    }, 'patent-electrical')).toEqual({ outcome: 'passed', conditions: [] })
    // A skipped rule whose domain is in the drafting set leaves the check unassessed.
    expect(ruleCheckGateOutcome({
      blocked: false,
      dualInputSkipped: ['PR-CLM-001'],
    }, 'patent-full')).toEqual({ outcome: 'not_assessed', conditions: ['dual-input-unassessed'] })
    // An unknown rule id cannot be shown to be outside the drafting domains, so it fails closed.
    expect(ruleCheckGateOutcome({
      blocked: false,
      dualInputSkipped: ['NO-SUCH-RULE'],
    }, 'patent-drafting')).toEqual({ outcome: 'not_assessed', conditions: ['dual-input-unassessed'] })
    // A notice issue without skipped rule ids cannot be cleared by domain.
    expect(ruleCheckGateOutcome({
      blocked: false,
      dualInputNoticeIssue: '通知书未识别到驳回理由',
    }, 'patent-drafting')).toEqual({ outcome: 'not_assessed', conditions: ['dual-input-unassessed'] })
    // The default patent scope and pack never cover the drafting domains even without dual-input issues.
    expect(ruleCheckGateOutcome({ blocked: false }, 'patent'))
      .toEqual({ outcome: 'not_assessed', conditions: ['insufficient-scope'] })
    expect(ruleCheckGateOutcome({ blocked: false }, 'pack'))
      .toEqual({ outcome: 'not_assessed', conditions: ['insufficient-scope'] })
    expect(ruleCheckGateOutcome({ blocked: true, dualInputSkipped: ['PR-CLM-001'] }, 'patent-full'))
      .toEqual({ outcome: 'failed', conditions: ['blocked'] })
  })

  it('classifies law_verify findings without a valid decision as not assessed', () => {
    expect(lawVerifyGateOutcome({
      blocked: false,
      findings: [{ decision: 'valid' }, { decision: 'valid' }],
      unrecognized: [],
    })).toEqual({ outcome: 'passed', conditions: [] })
    for (const decision of ['unverified', 'not-indexed', 'unmatched', 'mismatch', 'out-of-range']) {
      expect(lawVerifyGateOutcome({
        blocked: false,
        findings: [{ decision: 'valid' }, { decision }],
        unrecognized: [],
      }), decision).toEqual({ outcome: 'not_assessed', conditions: ['non-valid-citations'] })
    }
    expect(lawVerifyGateOutcome({
      blocked: false,
      findings: [{ raw: '专利法第22条' }],
      unrecognized: [],
    })).toEqual({ outcome: 'not_assessed', conditions: ['non-valid-citations'] })
    expect(lawVerifyGateOutcome({ blocked: true })).toEqual({ outcome: 'failed', conditions: ['blocked'] })
    expect(lawVerifyGateOutcome({ blocked: false })).toEqual({
      outcome: 'not_assessed',
      conditions: ['no-verified-citations', 'unrecognized-citations'],
    })
    expect(lawVerifyGateOutcome({
      blocked: false,
      findings: [],
      unrecognized: ['专利法第22条'],
    })).toEqual({
      outcome: 'not_assessed',
      conditions: ['no-verified-citations', 'unrecognized-citations'],
    })
  })

  it('treats only bound managed executions as managed', async () => {
    const ctx = new Context()
    const exec = execution('build_patent_filing', {}, undefined)
    await expect(isManagedExecution(ctx, exec)).resolves.toBe(false)
    await expect(isManagedExecution(ctx, execution('build_patent_filing', {}, { session: {} })))
      .resolves.toBe(false)

    const boundCtx = new Context()
    boundCtx.provide('patentCasePolicy', {
      resolveManagedToolBinding: async () => ({ matterId: 'matter' }),
    } as never)
    await expect(isManagedExecution(boundCtx, execution('build_patent_filing', {}, { session: {} })))
      .resolves.toBe(true)

    const deniedCtx = new Context()
    deniedCtx.provide('patentCasePolicy', {
      resolveManagedToolBinding: async () => { throw new Error('denied') },
    } as never)
    await expect(isManagedExecution(deniedCtx, execution('build_patent_filing', {}, { session: {} })))
      .resolves.toBe(false)
  })

  it('skips unrelated calls and reports missing inputs or services', async () => {
    const ctx = new Context()
    await expect(recordManagedGateValidation(
      ctx,
      execution('other', { text: 'x' }, { blocked: false }),
      { blocked: false },
    )).resolves.toBeUndefined()
    await expect(recordManagedGateValidation(
      ctx,
      execution('rule_check', null, { blocked: false }),
      { blocked: false },
    )).resolves.toBeUndefined()
    await expect(recordManagedGateValidation(
      ctx,
      execution('rule_check', { text: 'x' }, { blocked: false }),
      null,
    )).resolves.toBeUndefined()
    await expect(recordManagedGateValidation(
      ctx,
      execution('rule_check', {}, { blocked: false }),
      { blocked: false },
    )).rejects.toThrow('缺少可绑定的输入')
    await expect(recordManagedGateValidation(
      ctx,
      execution('rule_check', { text: 'x' }, { blocked: false }),
      { blocked: false },
    )).rejects.toThrow('无法登记交付门禁校验')

    const caseOnly = new Context()
    caseOnly.provide('patentCase', {} as never)
    await expect(recordManagedGateValidation(
      caseOnly,
      execution('rule_check', { text: 'x' }, { blocked: false }),
      { blocked: false },
    )).rejects.toThrow('无法登记交付门禁校验')

    const preparedMissing = new Context()
    preparedMissing.provide('patentCase', {} as never)
    preparedMissing.provide('patentCasePolicy', {
      resolveManagedToolOperation: async () => undefined,
    } as never)
    await expect(recordManagedGateValidation(
      preparedMissing,
      execution('rule_check', { text: 'x' }, { blocked: false }),
      { blocked: false },
    )).rejects.toThrow('缺少已绑定的案件操作')
  })
})
