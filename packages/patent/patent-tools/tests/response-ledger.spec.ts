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
  // 可选源在场且无冲突：必需源与可选源都已提供。
  office_action: JSON.stringify({ parseConflicts: [] }),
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

  it('部分源缺失时即使无阻断项也不判通过', () => {
    const summary = foldResponseLedger({
      response_check_violations: [],
      response_concision_violations: [],
      // adversary-review 缺失；账本只覆盖了其余三个源。
      amendment_basis_violations: [],
      claim_lint_findings: [],
    })
    expect(summary.blockingOpen).toBe(0)
    expect(summary.sourcesMissing).toEqual(['adversary-review', 'parse-conflict'])
    expect(summary.passed).toBe(false)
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

  it('畸形条目与非对象条目被跳过，不产生假 finding', () => {
    const summary = foldResponseLedger({
      response_check_violations: [null, '文本', { message: '缺 ruleId' }],
      response_concision_violations: [7],
      adversary_review_disputes: ['文本', { relation: 'disagreement' }],
      amendment_basis_violations: [null, {}],
      claim_lint_findings: ['文本', { severity: 'error' }],
      office_action: JSON.stringify({ parseConflicts: [] }),
    })
    expect(summary.entries.some(entry => entry.source === 'response-check')).toBe(false)
    expect(summary.entries.some(entry => entry.source === 'claim-lint')).toBe(false)
    expect(summary.entries.filter(entry => entry.source === 'adversary-review')).toHaveLength(1)
    expect(summary.entries.filter(entry => entry.source === 'amendment-basis')).toHaveLength(1)
    expect(summary.sourcesMissing).toEqual([])
  })

  it('reports required sources with malformed entries as incomplete instead of clean', async () => {
    const out = await handler.execute({
      state: {
        response_check_violations: [{ message: '缺 ruleId' }],
        response_concision_violations: [7],
        adversary_review_disputes: [{ point: '缺 relation' }, '文本'],
        amendment_basis_violations: [null, '文本'],
        claim_lint_findings: [{ severity: 'error' }],
        office_action: JSON.stringify({ parseConflicts: [] }),
      },
    })
    const summary = matrixOf(out)
    expect(summary.sourcesMissing).toEqual([])
    expect(summary.sourcesIncomplete).toEqual([
      'response-check', 'adversary-review', 'amendment-basis', 'claim-lint',
    ])
    expect(summary.blockingOpen).toBe(0)
    expect(summary.passed).toBe(false)
    expect(out.response_ledger_passed).toBe(false)
    const report = String(out.response_ledger_report)
    expect(report).toContain('结构化结果含无法识别条目')
    expect(report).toContain('response-check、adversary-review、amendment-basis、claim-lint')
  })

  it('marks an optional source with malformed entries incomplete without failing the ledger', async () => {
    const summary = foldResponseLedger({
      response_check_violations: [],
      response_concision_violations: [],
      adversary_review_disputes: [],
      amendment_basis_violations: [],
      claim_lint_findings: [],
      office_action: JSON.stringify({ parseConflicts: [{ source: '缺候选' }, null] }),
    })
    expect(summary.sourcesMissing).toEqual([])
    expect(summary.sourcesIncomplete).toEqual(['parse-conflict'])
    expect(summary.passed).toBe(true)
    const out = await handler.execute({
      state: {
        response_check_violations: [],
        response_concision_violations: [],
        adversary_review_disputes: [],
        amendment_basis_violations: [],
        claim_lint_findings: [],
        office_action: JSON.stringify({ parseConflicts: [{ source: '缺候选' }] }),
      },
    })
    expect(String(out.response_ledger_report)).toContain('可选源结构化结果含无法识别条目')
  })

  it('treats a non-array concision channel as an incomplete response-check source', () => {
    const summary = foldResponseLedger({
      ...FULL_STATE,
      response_concision_violations: '文本',
    })
    expect(summary.sourcesMissing).toEqual([])
    expect(summary.sourcesIncomplete).toEqual(['response-check'])
    expect(summary.passed).toBe(false)
  })

  it('keeps valid entries from a partially malformed source and still marks it incomplete', () => {
    const summary = foldResponseLedger({
      ...FULL_STATE,
      claim_lint_findings: [LINT_FINDING, { severity: 'error' }],
    })
    expect(summary.entries.some(entry => entry.source === 'claim-lint')).toBe(true)
    expect(summary.sourcesIncomplete).toEqual(['claim-lint'])
    expect(summary.passed).toBe(false)
  })

  it('缺省可选字段时用稳定兜底：document 标识与默认文案', () => {
    const summary = foldResponseLedger({
      response_check_violations: [{ ruleId: 'PR-X' }],
      adversary_review_disputes: [{ relation: 'disagreement' }],
      amendment_basis_violations: [{}],
      claim_lint_findings: [{ rule: 'loose-claim', claim: '5' }],
    })
    const oa = summary.entries.find(entry => entry.source === 'response-check')
    expect(oa).toMatchObject({ findingId: 'oa:PR-X', detail: 'PR-X 违规', severity: 'block' })
    expect(oa?.provision).toBeUndefined()
    const adversary = summary.entries.find(entry => entry.source === 'adversary-review')
    expect(adversary).toMatchObject({
      findingId: 'adv:unknown@document',
      detail: '对立审查员提出未处理的争点',
      severity: 'warn',
    })
    expect(adversary?.provision).toBeUndefined()
    expect(adversary?.locator).toBeUndefined()
    const amendment = summary.entries.find(entry => entry.source === 'amendment-basis')
    expect(amendment).toMatchObject({
      findingId: 'amend:document',
      provision: '专利法第33条',
      detail: '修改后权项的新增特征未记载于原申请文件',
      severity: 'block',
    })
    expect(amendment?.locator).toBeUndefined()
    const lint = summary.entries.find(entry => entry.source === 'claim-lint')
    expect(lint).toMatchObject({
      findingId: 'lint:loose-claim@document',
      detail: 'loose-claim 形式缺陷',
      severity: 'warn',
    })
    expect(lint?.provision).toBeUndefined()
    expect(lint?.locator).toBeUndefined()
  })

  it('权项号（数字或文本）转成文本进入稳定 id 与 locator', () => {
    const summary = foldResponseLedger({
      response_check_violations: [
        { ruleId: 'PR-OA-007', legalBasis: '专利法第26条第3款', message: '论证不足' },
      ],
      adversary_review_disputes: [
        { statute: 'A22.3', claims: [1, 2], point: '区别特征属公知常识', relation: 'disagreement' },
        { statute: 'A26.4', claims: ['3', 4], point: '权项不清楚', relation: 'missed_by_baseline' },
        { statute: 'A22.3', claims: [5, true, '6'], point: '证据缺口', relation: 'disagreement' },
      ],
    })
    const oa = summary.entries.find(entry => entry.source === 'response-check')
    expect(oa?.provision).toBe('专利法第26条第3款')
    const ids = summary.entries
      .filter(entry => entry.source === 'adversary-review')
      .map(entry => [entry.findingId, entry.locator])
    expect(ids).toEqual([
      ['adv:A22.3@1,2', '权利要求 1、2'],
      ['adv:A26.4@3,4', '权利要求 3、4'],
      ['adv:A22.3@5,6', '权利要求 5、6'],
    ])
  })

  it('四个源全缺时降级，不写入判定', async () => {
    const out = await handler.execute({ state: {} })
    expect(out._error).toBe('[response-ledger] 四个检查源都没有结构化结果；账本无从折叠，本轮不产出判定')
    expect('response_ledger_passed' in out).toBe(false)
    expect('response_ledger_report' in out).toBe(false)
  })

  it('无阻断项时报告通过并给出 warning 计数', async () => {
    const out = await handler.execute({
      state: {
        response_check_violations: [],
        response_concision_violations: [CONCISION_VIOLATION],
        adversary_review_disputes: [],
        amendment_basis_violations: [],
        claim_lint_findings: [],
      },
    })
    expect(out.response_ledger_passed).toBe(true)
    expect(String(out.response_ledger_report)).toContain('答复账本：无阻断项（共 1 条，其中 warning 1 条）')
  })

  it('部分源缺失时判定为不通过，并说明缺了哪些源', async () => {
    const out = await handler.execute({
      state: {
        response_check_violations: [],
        response_concision_violations: [],
        // adversary-review 缺失
        amendment_basis_violations: [],
        claim_lint_findings: [],
      },
    })
    expect(out.response_ledger_passed).toBe(false)
    const report = String(out.response_ledger_report)
    expect(report).toContain('1 个检查源未提供结果，本轮不算通过')
    expect(report).toContain('未提供结构化结果、未参与折叠：adversary-review')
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

describe('parse-conflict 可选源', () => {
  const CONFLICT = {
    source: '引用文献 CN112345678A 的相关性类别',
    candidates: ['X', 'Y'],
    basis: '按首现标注 X',
  }

  const conflictEntries = (summary: ResponseLedgerSummary) =>
    summary.entries.filter(entry => entry.source === 'parse-conflict')

  it('atom 声明 office_action 可读', () => {
    expect(responseLedgerAtom.inputSchema).toContain('office_action')
  })

  it('JSON 字符串里的一条冲突记为 warn，locator 与详情含候选和依据', () => {
    const summary = foldResponseLedger({
      ...FULL_STATE,
      office_action: JSON.stringify({ parseConflicts: [CONFLICT] }),
    })
    expect(conflictEntries(summary)).toHaveLength(1)
    expect(conflictEntries(summary)[0]).toMatchObject({
      findingId: `parse-conflict:${CONFLICT.source}@X,Y`,
      locator: CONFLICT.source,
      severity: 'warn',
    })
    expect(conflictEntries(summary)[0]?.detail).toContain('候选 X、Y')
    expect(conflictEntries(summary)[0]?.detail).toContain('按首现标注 X')
    expect(summary.sourcesMissing).toEqual([])
  })

  it('已解析对象与 JSON 字符串等价', () => {
    const fromString = foldResponseLedger({
      ...FULL_STATE,
      office_action: JSON.stringify({ parseConflicts: [CONFLICT] }),
    })
    const fromObject = foldResponseLedger({
      ...FULL_STATE,
      office_action: { parseConflicts: [CONFLICT] },
    })
    expect(conflictEntries(fromObject)).toEqual(conflictEntries(fromString))
    expect(fromObject.sourcesMissing).toEqual([])
  })

  it('空数组表示可选源已提供且无冲突', () => {
    const summary = foldResponseLedger({ ...FULL_STATE, office_action: JSON.stringify({ parseConflicts: [] }) })
    expect(summary.sourcesMissing).toEqual([])
    expect(conflictEntries(summary)).toEqual([])
  })

  it('无效 JSON、非对象文本与 parseConflicts 非数组都按缺失观测', () => {
    for (const office_action of ['{', '通知书文本', JSON.stringify({ citations: [] })]) {
      const summary = foldResponseLedger({ ...FULL_STATE, office_action })
      expect(summary.sourcesMissing, office_action).toEqual(['parse-conflict'])
      expect(conflictEntries(summary), office_action).toEqual([])
    }
  })

  it('可选源缺失不改变通过判定', () => {
    const summary = foldResponseLedger({
      response_check_violations: [],
      response_concision_violations: [],
      adversary_review_disputes: [],
      amendment_basis_violations: [],
      claim_lint_findings: [],
    })
    expect(summary.blockingOpen).toBe(0)
    expect(summary.sourcesMissing).toEqual(['parse-conflict'])
    expect(summary.passed).toBe(true)
  })

  it('同内容去重，换序不改变 ID，ID 不含数组序号', () => {
    const other = { ...CONFLICT, source: '另一处', candidates: ['Z'] }
    const forward = foldResponseLedger({
      ...FULL_STATE,
      office_action: JSON.stringify({ parseConflicts: [CONFLICT, other, CONFLICT] }),
    })
    const backward = foldResponseLedger({
      ...FULL_STATE,
      office_action: JSON.stringify({ parseConflicts: [other, CONFLICT] }),
    })
    const ids = (summary: ResponseLedgerSummary) => conflictEntries(summary).map(entry => entry.findingId).sort()
    expect(ids(forward)).toEqual(ids(backward))
    expect(ids(forward)).toEqual(['parse-conflict:另一处@Z', `parse-conflict:${CONFLICT.source}@X,Y`])
  })

  it('形状不合法的冲突条目被跳过,不产生假 warning', () => {
    const summary = foldResponseLedger({
      ...FULL_STATE,
      office_action: JSON.stringify({
        parseConflicts: [
          null,
          {},
          { source: '缺候选', candidates: [], basis: 'b' },
          { source: '缺依据', candidates: ['X'], basis: 5 },
        ],
      }),
    })
    expect(summary.sourcesMissing).toEqual([])
    expect(conflictEntries(summary)).toEqual([])
  })

  it('报告分列必需源与可选源的缺失', async () => {
    const out = await handler.execute({
      state: {
        response_check_violations: [],
        response_concision_violations: [],
        amendment_basis_violations: [],
        claim_lint_findings: [],
      },
    })
    const report = String(out.response_ledger_report)
    expect(report).toContain('未提供结构化结果、未参与折叠：adversary-review')
    expect(report).toContain('可选源未提供、未参与折叠（不影响通过判定）：parse-conflict')
  })
})
