import { describe, expect, it } from 'vitest'
import {
  ClaimDraftError,
  claimCountViolations,
  draftClaims,
  inferClaimSubjects,
  validateClaims,
  type DraftedClaim,
} from '../src/claim-draft/index.ts'

describe('draftClaims domain and input edges', () => {
  it('renders each domain template', () => {
    const cases = [
      ['electrical', '壳体', '一种装置，其特征在于，包括：壳体。'],
      ['chemical', '壳体', '一种装置，其特征在于，包含：壳体。'],
      ['software', '壳体', '一种装置的实现方法，其特征在于，包括以下步骤：壳体。'],
      ['general', '连接关系', '一种装置，其特征在于，包括：连接关系。'],
    ] as const
    for (const [domain, feature, expected] of cases) {
      const out = draftClaims({
        invention_name: '装置',
        tech_domain: domain,
        technical_features: [feature],
        optional_features: ['过滤网'],
      })
      expect(out.tech_domain, domain).toBe(domain)
      expect(out.claims[0]?.text, domain).toBe(expected)
      expect(out.claims[1]?.text, domain).toBe(
        '根据权利要求1所述的装置，其特征在于，还包括：过滤网。',
      )
    }
  })

  it('warns when essential features are absent or only whitespace', () => {
    const missing = draftClaims({ invention_name: '装置' })
    expect(missing.warnings).toContain('未提供必要技术特征，独立权利要求无法生成完整技术方案')
    expect(missing.claims[0]?.text).toContain('（缺少必要技术特征）')

    const blank = draftClaims({
      invention_name: '装置',
      technical_features: ['   '],
      optional_features: ['过滤网', '  '],
    })
    expect(blank.claims).toHaveLength(2)
    expect(blank.claims[1]?.text).toContain('过滤网')
  })

  it('warns for names over 25 characters and multi-subject titles', () => {
    const longName = '一'.repeat(26)
    const long = draftClaims({ invention_name: longName, technical_features: ['壳体'] })
    expect(long.warnings).toContain('发明名称 26 字，超过 25 字限制')

    const multi = draftClaims({ invention_name: '一种装置及其制造方法', technical_features: ['壳体'] })
    expect(multi.warnings.some(warning => warning.includes('多类保护客体'))).toBe(true)
  })

  it('rejects dependent_tree combined with optional_features', () => {
    expect(() => draftClaims({
      invention_name: '装置',
      technical_features: ['壳体'],
      optional_features: ['过滤网'],
      dependent_tree: [{ number: 2, parent: 1, text: '附加特征' }],
    })).toThrow(ClaimDraftError)
  })

  it('renders an explicit tree node without feature_id', () => {
    const out = draftClaims({
      invention_name: '装置',
      technical_features: ['壳体'],
      dependent_tree: [{ number: 2, parent: 1, text: '附加特征' }],
    })
    expect(out.claims).toHaveLength(2)
    expect(out.claims[1]?.featureId).toBeUndefined()
  })

  it('keeps the original name when stripping 一种 leaves it empty', () => {
    const out = draftClaims({ invention_name: '一种', technical_features: ['壳体'] })
    expect(out.invention_name).toBe('一种')
    expect(out.claims[0]?.text).toContain('一种一种')
  })
})

describe('inferClaimSubjects edges', () => {
  it('returns no subjects for a blank name', () => {
    expect(inferClaimSubjects('   ')).toEqual([])
  })

  it('infers method, product, system and use combinations', () => {
    expect(inferClaimSubjects('一种制造方法')).toEqual(['method'])
    expect(inferClaimSubjects('一种装置及其制造方法')).toEqual(['product', 'method'])
    expect(inferClaimSubjects('一种系统')).toEqual(['product', 'system'])
    expect(inferClaimSubjects('一种系统的应用')).toEqual(['system', 'use'])
  })
})

describe('validateClaims formal rules and claimCountViolations', () => {
  const claim = (number: number, type: DraftedClaim['type'], text: string, refersTo?: number | number[]): DraftedClaim => ({
    number,
    type,
    text,
    ...(refersTo === undefined ? {} : { refersTo }),
  })

  it('reports numbering and missing trailing periods', () => {
    const numbering = validateClaims([claim(2, 'independent', '一种装置。')])
    expect(numbering.map(violation => violation.rule)).toContain('numbering')

    const period = validateClaims([claim(1, 'independent', '一种装置')])
    expect(period.map(violation => violation.rule)).toContain('period')
  })

  it('reports vague wording and illustration references', () => {
    const vague = validateClaims([claim(1, 'independent', '一种约装置。')])
    expect(vague.map(violation => violation.rule)).toContain('clarity')

    const illustration = validateClaims([claim(1, 'independent', '一种如图1所示的装置。')])
    expect(illustration.map(violation => violation.rule)).toContain('no_illustration')
  })

  it('reports missing, circular and duplicate dependent references', () => {
    const missing = validateClaims([
      claim(1, 'independent', '一种装置。'),
      claim(2, 'dependent', '根据权利要求1所述的装置。', []),
    ])
    expect(missing.map(violation => violation.rule)).toContain('missing_reference')

    const circular = validateClaims([
      claim(1, 'independent', '一种装置。'),
      claim(2, 'dependent', '根据权利要求2所述的装置。', 2),
    ])
    expect(circular.map(violation => violation.rule)).toContain('circular_reference')

    const duplicate = validateClaims([
      claim(1, 'independent', '一种装置。'),
      claim(2, 'dependent', '根据权利要求1或1所述的装置。', [1, 1]),
    ])
    expect(duplicate.map(violation => violation.rule)).toContain('duplicate_reference')
  })

  it('reports the additional-fee threshold above ten claims', () => {
    const violations = claimCountViolations(11)
    expect(violations.map(violation => violation.rule)).toContain('additional_fee')

    const both = claimCountViolations(12, 10)
    expect(both.map(violation => violation.rule)).toEqual(['claim_count_cap', 'additional_fee'])
  })
})

describe('draftClaims subject group validation and rendering', () => {
  const draftGroup = (
    group: Partial<{
      claim_name: string
      technical_features: string[]
      optional_features: string[]
      dependent_tree: Array<{ number: number; parent: number | number[]; text: string; feature_id?: string }>
    }>,
  ) => draftClaims({
    invention_name: '装置',
    subject_groups: [{
      subject: 'product',
      claim_name: '装置',
      technical_features: ['壳体'],
      ...group,
    }],
  })

  it('sorts a group tree, supports array parents and omits absent feature_id', () => {
    const out = draftGroup({
      dependent_tree: [
        { number: 3, parent: [1], text: '第三特征' },
        { number: 2, parent: 1, text: '第二特征' },
      ],
    })
    expect(out.claims.map(claim => claim.number)).toEqual([1, 2, 3])
    expect(out.claims[2]?.refersTo).toEqual([1])
    expect(out.claims[2]?.featureId).toBeUndefined()
  })

  it('rejects duplicate local claim numbers', () => {
    expect(() => draftGroup({
      dependent_tree: [
        { number: 2, parent: 1, text: '特征一' },
        { number: 2, parent: 1, text: '特征二' },
      ],
    })).toThrow(/局部编号 2 重复/)
  })

  it('rejects empty, duplicated and invalid parent references', () => {
    expect(() => draftGroup({
      dependent_tree: [{ number: 2, parent: [], text: '特征' }],
    })).toThrow(/未引用任何在先权利要求/)

    expect(() => draftGroup({
      dependent_tree: [{ number: 2, parent: [1, 1], text: '特征' }],
    })).toThrow(/重复引用了同一在先权利要求/)

    for (const parent of [0, 3, 1.5]) {
      expect(() => draftGroup({
        dependent_tree: [{ number: 2, parent, text: '特征' }],
      }), String(parent)).toThrow(/的父项 .* 非法/)
    }
    expect(() => draftGroup({
      dependent_tree: [{ number: 3, parent: 2, text: '特征' }],
    })).toThrow(/的父项 2 非法/)
  })

  it('warns on a group without essential features and renders the placeholder', () => {
    const out = draftGroup({ technical_features: [] })
    expect(out.warnings).toContain('第 1 组（product）未提供必要技术特征，独立权利要求无法生成完整技术方案')
    expect(out.claims[0]?.text).toContain('缺少必要技术特征')
  })

  it('rejects conflicting dependent sources inside a group', () => {
    expect(() => draftGroup({
      optional_features: ['过滤网'],
      dependent_tree: [{ number: 2, parent: 1, text: '特征' }],
    })).toThrow(/第 1 组/)
  })

  it('rejects a blank group claim name', () => {
    expect(() => draftGroup({ claim_name: '   ' })).toThrow(/第 1 组权利要求缺少 claim_name/)
  })
})
