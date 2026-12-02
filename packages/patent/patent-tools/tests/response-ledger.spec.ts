import { describe, expect, it } from 'vitest'
import {
  ResponseLedgerHandler,
  foldResponseLedger,
  responseLedgerAtom,
} from '../src/atoms/response-ledger.ts'
import type { ResponseLedgerSummary } from '../src/atoms/response-ledger.ts'

const handler = new ResponseLedgerHandler()

const COMPLIANCE_VIOLATION = {
  ruleId: 'PR-OA-007',
  ruleName: '26.3 判准落位',
  severity: 'error',
  action: 'block',
  message: '答复未按 26.3 判准组织论证',
  evidence: ['实验数据'],
}

const CONCISION_VIOLATION = {
  ruleId: 'PR-OA-005',
  ruleName: '计数式论证',
  severity: 'warning',
  action: 'warn',
  message: '出现计数式论证',
  evidence: ['三个理由'],
}

const DISPUTE = {
  statute: 'A22.3',
  claims: [1, 2],
  point: '对立审查员认为区别特征属公知常识',
  relation: 'disagreement',
  confidence: 0.7,
  tag: 'heuristic',
}

const AMENDMENT_VIOLATION = {
  claimNo: '1',
  addedSpan: '弹性件',
  detail: '权项 1 新增的「弹性件」未见于原申请文件',
}

const LINT_FINDING = {
  rule: 'multiple-dependent',
  claim: 5,
  severity: 'error',
  message: '多项从属以另一项多项从属为引用基础',
  evidence: '根据权利要求 3 或 4 所述',
  basis: '《专利审查指南》第二部分第二章 3.3.2',
}

const FULL_STATE = {
  response_check_violations: [COMPLIANCE_VIOLATION],
  response_concision_violations: [CONCISION_VIOLATION],
  adversary_review_disputes: [DISPUTE],
  amendment_basis_violations: [AMENDMENT_VIOLATION],
  claim_lint_findings: [LINT_FINDING],
}

const matrixOf = (out: Record<string, unknown>): ResponseLedgerSummary =>
  out.response_ledger_matrix as ResponseLedgerSummary

describe('response-ledger atom', () => {
  it('声明以报告为主输出，分类为 gate', () => {
    expect(responseLedgerAtom.name).toBe('response-ledger')
    expect(responseLedgerAtom.category).toBe('gate')
    expect(responseLedgerAtom.outputSchema[0]).toBe('response_ledger_report')
    expect(responseLedgerAtom.inputSchema).toContain('claim_lint_findings')
  })

  it('单轮折叠四个源，blockingOpen 只数 block 级', () => {
    const summary = foldResponseLedger(FULL_STATE)
    expect(summary.roundCount).toBe(1)
    expect(summary.introduced).toBe(5)
    expect(summary.entries).toHaveLength(5)
    // 合规 1 + 修改依据 1 + 权项形式 error 1；表达质量与换位审查是 warn
    expect(summary.blockingOpen).toBe(3)
    expect(summary.passed).toBe(false)
    expect(summary.sourcesMissing).toEqual([])
  })

  it('合规通道的 finding 定级 block，表达质量通道定级 warn', () => {
    const summary = foldResponseLedger(FULL_STATE)
    expect(summary.entries.find(entry => entry.findingId === 'oa:PR-OA-007')?.severity).toBe('block')
    expect(summary.entries.find(entry => entry.findingId === 'oa:PR-OA-005')?.severity).toBe('warn')
  })

  it('换位审查只收分歧与基线遗漏，agreement 不计为缺陷', () => {
    const summary = foldResponseLedger({
      ...FULL_STATE,
      adversary_review_disputes: [
        DISPUTE,
        { ...DISPUTE, relation: 'agreement', point: '认可答复的处理' },
        { ...DISPUTE, relation: 'missed_by_baseline' },
      ],
    })
    expect(summary.entries.filter(entry => entry.source === 'adversary-review')).toHaveLength(2)
  })

  it('权项形式检查的空数组不产生条目也不报错', () => {
    const summary = foldResponseLedger({ ...FULL_STATE, claim_lint_findings: [] })
    expect(summary.entries.some(entry => entry.source === 'claim-lint')).toBe(false)
    expect(summary.sourcesMissing).toEqual([])
    expect(summary.introduced).toBe(4)
  })

  it('源不是数组时记为未提供结构化结果，不静默漏算', () => {
    const summary = foldResponseLedger({
      ...FULL_STATE,
      adversary_review_disputes: '论证强度：充分',
    })
    expect(summary.sourcesMissing).toEqual(['adversary-review'])
    expect(summary.entries.some(entry => entry.source === 'adversary-review')).toBe(false)
  })

  it('blockingOpen 为 0 时判定通过', () => {
    const summary = foldResponseLedger({
      response_check_violations: [],
      response_concision_violations: [CONCISION_VIOLATION],
      adversary_review_disputes: [],
      amendment_basis_violations: [],
      claim_lint_findings: [{ ...LINT_FINDING, severity: 'warning' }],
    })
    expect(summary.blockingOpen).toBe(0)
    expect(summary.passed).toBe(true)
  })

  it('四个源全缺时降级，不写入判定', async () => {
    const out = await handler.execute({ state: {} })
    expect(out._error).toBe('[response-ledger] 四个检查源都没有结构化结果；账本无从折叠，本轮不产出判定')
    expect('response_ledger_passed' in out).toBe(false)
    expect('response_ledger_report' in out).toBe(false)
  })

  it('报告逐条列出 finding 并说明未参与的源', async () => {
    const out = await handler.execute({
      state: { ...FULL_STATE, adversary_review_disputes: '文本' },
    })
    const report = String(out.response_ledger_report)
    expect(report).toContain('3 条阻断项未销账')
    expect(report).toContain('oa:PR-OA-007')
    expect(report).toContain('未提供结构化结果、未参与折叠：adversary-review')
    expect(matrixOf(out).blockingOpen).toBe(3)
  })
})
