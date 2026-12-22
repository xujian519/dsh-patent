import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import {
  canonicalGateInputRef,
  textGateInputRef,
} from '@deepseek-ai/dsh-patent-case-tools'
import {
  isManagedExecution,
  lawVerifyInputRefs,
  recordManagedGateValidation,
  ruleCheckInputRefs,
} from '../src/runtime/managed-gate.ts'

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
    expect(ruleCheckInputRefs({ text: '正文' })).toEqual([textGateInputRef('text', '正文')])
    expect(ruleCheckInputRefs({ text: '正文', notice: '通知书' })).toEqual([
      textGateInputRef('text', '正文'),
      textGateInputRef('notice', '通知书'),
    ])
    expect(ruleCheckInputRefs({ text: '正文', notice: ' ' })).toEqual([textGateInputRef('text', '正文')])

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
