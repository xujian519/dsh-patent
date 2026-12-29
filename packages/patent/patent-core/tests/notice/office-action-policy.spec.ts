import { describe, expect, it } from 'vitest'
import { buildResponsePlan } from '../../src/response/plan.ts'
import {
  detectRejectionType,
  detectRejectionTypes,
  extractCitations,
  formatOfficeActionSummary,
  parseOfficeAction,
  scanCitations,
} from '../../src/notice/office-action.ts'

describe('F-PAT-217 meta-negation', () => {
  it('strips denied rejection types while keeping real double-negative wording', () => {
    const text = '本次审查仅涉及新颖性，不涉及形式缺陷，且并非不具备创造性。'
    expect(detectRejectionTypes(text)).toEqual(['novelty'])
    expect(detectRejectionType(text)).toBe('novelty')
    expect(detectRejectionTypes('权利要求1不具备新颖性，权利要求2不具备创造性')).toEqual([
      'novelty',
      'inventiveness',
    ])
    expect(detectRejectionTypes('审查意见不涉及形式缺陷，申请人认为不存在不清楚问题')).toEqual([])
    expect(detectRejectionTypes('修改超范围的问题已克服，权利要求1仍不具备新颖性')).toEqual(['novelty'])
    expect(detectRejectionTypes('已克服修改超范围，现指出权利要求不具备创造性')).toEqual(['inventiveness'])
    expect(detectRejectionTypes('不涉及创造性，但权利要求1不具备创造性')).toEqual(['inventiveness'])
  })

  it('does not emit response-plan sections or summaries for denied grounds', () => {
    const parsed = parseOfficeAction('本次审查仅涉及新颖性，不涉及形式缺陷，且并非不具备创造性。')
    expect(parsed.rejectionTypes).toEqual(['novelty'])
    expect(formatOfficeActionSummary(parsed)).not.toMatch(/形式缺陷|创造性/)
    const plan = buildResponsePlan(parsed, { independentClaims: [1] })
    expect(JSON.stringify(plan)).not.toMatch(/形式缺陷|创造性/)
  })
})

describe('F-PAT-218 implementation-rule isolation', () => {
  it('does not map implementation-rule articles onto patent-law rejection grounds', () => {
    expect(parseOfficeAction('依据专利法实施细则第22条第3款，说明书附图应满足要求').rejectionTypes).toEqual([])
    expect(parseOfficeAction('依据专利法实施细则第26条第4款').rejectionTypes).toEqual([])
    expect(parseOfficeAction('依据细则第33条').rejectionTypes).toEqual([])
    expect(parseOfficeAction('依据《专利法实施细则》第22条第3款').rejectionTypes).toEqual([])
    expect(parseOfficeAction('依据专利法第22条第3款和专利法实施细则第26条第4款').rejectionTypes).toEqual([
      'inventiveness',
    ])
    expect(parseOfficeAction('依据专利法实施细则第26条第4款和专利法第33条').rejectionTypes).toEqual(['scope'])
  })
})

describe('F-PAT-219 patent-number grammar', () => {
  it('keeps spaced, full-width-spaced, lowercase and multi-code citations canonical', () => {
    for (const [text, number] of [
      ['对比文件 CN 112345678 A（X类）公开了权利要求1', 'CN112345678A'],
      ['对比文件 CN　112345678 A（X类）公开了权利要求1', 'CN112345678A'],
      ['对比文件 CN-112345678-A（X类）公开了权利要求1', 'CN112345678A'],
      ['对比文件 de 102023000001 a1（X类）公开了权利要求1', 'DE102023000001A1'],
      ['对比文件 GB 2580000 A（X类）公开了权利要求1', 'GB2580000A'],
      ['对比文件 FR 3000000 A1（X类）公开了权利要求1', 'FR3000000A1'],
      ['对比文件 TW 202312345 A（X类）公开了权利要求1', 'TW202312345A'],
    ] as const) {
      const citations = extractCitations(text)
      expect(citations, text).toHaveLength(1)
      expect(citations[0]?.documentNumber, text).toBe(number)
      expect(citations[0]?.relevancy, text).toBe('X')
      expect(citations[0]?.claimsAffected, text).toEqual([1])
    }
  })

  it('does not match patent numbers inside larger alphanumeric tokens', () => {
    expect(extractCitations('XCN112345678A 与 CN112345678AB 不是有效引用')).toEqual([])
    expect(scanCitations('无效串 CN 112345678 AB（X类）').citations).toEqual([])
    expect(extractCitations('对比文件 CN 112345678 A（X类）与 CN 112345678 A（Y类）')).toEqual([
      { documentNumber: 'CN112345678A', relevancy: 'X', claimsAffected: [] },
    ])
  })
})
