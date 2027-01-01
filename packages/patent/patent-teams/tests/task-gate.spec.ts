// Contract validation and the composite completion gate, including a
// task-level override of the worker's hard fields.
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { runQualityGate, validateTaskContract } from '../src/task-gate.ts'

const COMPLETE = '检索式：A；对比文件：D1；公开日：2024；命名族清单：压榨/挤压/离心；正交维度：IPC A47J。'
  + '检索途径：CNIPA 全文检索，检索日期 2026-08-23，命中 12 篇；逐篇阅读后以 D1 为最接近现有技术，区别特征为螺旋通道。'
const MISSING = '检索式：A'

describe('validateTaskContract', () => {
  it('reports the worker hard fields that the output omits', () => {
    expect(validateTaskContract('patent-search-commander', MISSING)).toMatchObject({
      worker: 'patent-search-commander',
      valid: false,
      missingHardFields: ['对比文件', '公开日', '命名族清单', '正交维度'],
    })
  })

  it('checks only the task-level override when one is given', () => {
    expect(validateTaskContract('patent-search-commander', MISSING, ['检索式'])).toMatchObject({
      valid: true,
      missingHardFields: [],
    })
    expect(validateTaskContract('patent-search-commander', MISSING, ['公开日'])).toMatchObject({
      valid: false,
      missingHardFields: ['公开日'],
    })
  })

  it('rejects an unregistered worker', () => {
    expect(() => validateTaskContract('ghost-worker', COMPLETE)).toThrow(/is not registered/)
  })

  it('applies placeholder-aware field checks to task-level overrides', () => {
    expect(validateTaskContract('patent-search-commander', '公开日：本轮未做', ['公开日'])).toMatchObject({
      valid: false,
      missingHardFields: ['公开日'],
      degraded: true,
    })
    expect(validateTaskContract('patent-search-commander', '公开日：2024', ['公开日'])).toMatchObject({
      valid: true,
      missingHardFields: [],
      degraded: false,
    })
  })
})

describe('runQualityGate', () => {
  it('passes a complete output and reports a task-level override miss', () => {
    const ctx = new Context()
    const passing = runQualityGate(ctx, 'patent-search-commander', COMPLETE, 0.7, ['公开日'])
    expect(passing.failures.join()).not.toContain('契约缺字段')
    const verdict = runQualityGate(ctx, 'patent-search-commander', MISSING, 0.7, ['公开日'])
    expect(verdict.satisfied).toBe(false)
    expect(verdict.failures[0]).toContain('契约缺字段:公开日')
    const placeholder = runQualityGate(ctx, 'patent-search-commander', '公开日：本轮未做', 0.7, ['公开日'])
    expect(placeholder.satisfied).toBe(false)
    expect(placeholder.failures[0]).toContain('契约缺字段:公开日')
  })

  it('bounces when the rule gate reports degraded rule assets (F-PAT-204)', () => {
    const ctx = new Context()
    ctx.provide('patentRuleGate', {
      process: () => ({
        needsApproval: false,
        reviewHits: [],
        blockHits: [],
        assetWarnings: ['规则资产降级：缺少可选规则层'],
      }),
    })
    const verdict = runQualityGate(ctx, 'patent-search-commander', COMPLETE, 0.7)
    expect(verdict.satisfied).toBe(false)
    expect(verdict.failures.join('；')).toContain('规则资产降级')
  })
})
