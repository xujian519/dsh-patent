import { describe, expect, it } from 'vitest'
import { checkPackagedRuleCitations, exemptionProblems, suggestBasisKind } from './verify-patent-rule-citations.ts'

describe('exemption register', () => {
  const complete = { reason: '随包索引未收录该规范', approvedBy: '专利代理师', expiresOn: '2027-12-31' }

  it('accepts a complete, unexpired exemption', () => {
    expect(exemptionProblems(new Map([['X-1', complete]]), '2026-12-10')).toEqual([])
  })

  it('rejects an exemption without an approver or an expiry date', () => {
    const { approvedBy: _approvedBy, ...withoutApprover } = complete
    const { expiresOn: _expiresOn, ...withoutExpiry } = complete
    expect(exemptionProblems(new Map([['X-1', withoutApprover]]), '2026-12-10').some(problem => problem.includes('approvedBy'))).toBe(true)
    expect(exemptionProblems(new Map([['X-1', withoutExpiry]]), '2026-12-10').some(problem => problem.includes('expiresOn'))).toBe(true)
  })

  it('rejects an exemption without a reason', () => {
    expect(exemptionProblems(new Map([['X-1', { ...complete, reason: '' }]]), '2026-12-10')).toEqual([
      'X-1: 豁免缺少 reason（理由）',
    ])
  })

  it('rejects an expired exemption', () => {
    expect(exemptionProblems(new Map([['X-1', { ...complete, expiresOn: '2026-12-09' }]]), '2026-12-10')).toEqual([
      'X-1: 豁免已于 2026-12-09 过期，需重新审批',
    ])
  })
})

describe('suggestBasisKind', () => {
  it('classifies a statute, a guideline, a judgment, and a practice note', () => {
    expect(suggestBasisKind('专利法第二十二条第三款')).toBe('statute')
    expect(suggestBasisKind('专利审查指南第二部分第四章3.2.1.1')).toBe('guideline')
    expect(suggestBasisKind('（2023）最高法知民终844号')).toBe('judgment')
    expect(suggestBasisKind('执业规范：AI 输出不构成正式法律意见')).toBe('practice-note')
    expect(suggestBasisKind(undefined)).toBe('practice-note')
  })

  it('prefers a statute citation over a case number in the same basis', () => {
    expect(suggestBasisKind('专利法第七十一条第一款；司法实践总结（2022）最高法知民终2920号')).toBe('statute')
  })
})

describe('packaged rule citations', () => {
  it('accepts every shipped rule', () => {
    expect(checkPackagedRuleCitations()).toEqual([])
  })
})
