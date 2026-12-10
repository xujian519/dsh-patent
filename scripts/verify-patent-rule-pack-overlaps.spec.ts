/**
 * base 层与 patent 层的重复规则必须保持同一载荷：副本可以存在，但不能各写各的。
 */
import { describe, expect, it } from 'vitest'

import { compareOverlaps, rulePackOverlapProblems } from './verify-patent-rule-pack-overlaps.ts'

const shared = { id: 'PAT-RISK-001', name: '风险', action: 'warn', check: { type: 'keyword_blocklist' } }
const citation = {
  id: 'BASE-CITE-001',
  name: '法条引用范围核验',
  severity: 'major',
  check: { type: 'citation_analysis', statutes: { 专利法: {}, 专利法实施细则: {} } },
}

describe('rule pack overlaps', () => {
  it('passes on the packaged assets', () => {
    expect(rulePackOverlapProblems()).toEqual([])
  })

  it('passes when the same-id copies agree', () => {
    expect(compareOverlaps(
      { shared },
      { shared: { ...shared }, renamed: { ...citation, id: 'PAT-CITE-001' } },
      { citation },
    )).toEqual([])
  })

  it('rejects a same-id copy whose payload drifted', () => {
    expect(compareOverlaps(
      { shared },
      { shared: { ...shared, action: 'block' }, renamed: { ...citation, id: 'PAT-CITE-001' } },
      { citation },
    ).some(problem => problem.includes('PAT-RISK-001'))).toBe(true)
  })

  it('rejects a renamed counterpart whose payload drifted', () => {
    expect(compareOverlaps(
      { shared },
      {
        shared,
        renamed: {
          ...citation,
          id: 'PAT-CITE-001',
          check: { type: 'citation_analysis', statutes: { 专利法: {}, 专利法实施细则: {}, 民法典: {} } },
        },
      },
      { citation },
    ).some(problem => problem.includes('BASE-CITE-001'))).toBe(true)
  })

  it('rejects a renamed counterpart with one side missing', () => {
    expect(compareOverlaps({ shared }, { shared }, {})).toEqual([
      expect.stringContaining('BASE-CITE-001'),
    ])
  })
})
