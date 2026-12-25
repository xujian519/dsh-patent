import { describe, expect, it } from 'vitest'
import {
  PATENT_CASE_DOMAINS,
  evaluateText,
  loadPatentFullRuleSet,
  patentCaseDomains,
  patentRuleScopeCovers,
  patentRuleScopeDomains,
  patentRuleScopeSpec,
  patentRulesApplyToDomains,
  type PatentCaseScope,
} from '@deepseek-ai/dsh-patent-rule'

/**
 * 作业 scope（各类作业的规则门）：域表覆盖性、越域排除与逐作业命中。
 * 域表语义见 `src/runtime/patent-compliance.ts` 的 `PATENT_CASE_DOMAINS`。
 */
const CASE_SCOPES: readonly PatentCaseScope[] = [
  'patent-drafting',
  'patent-analysis',
  'patent-oa-response',
  'patent-invalidation',
  'patent-invalidation-defense',
  'patent-reexamination',
  'patent-infringement',
]

/**
 * 断言用文本：同时含答复要素、无效理由、侵权比对与两年时效措辞，让越域漏检必然显形。
 * 也含各规则的适用前提词（新颖性/优先权/创造性…）：前提不满足的规则一律不评估，
 * 探针文本缺主题词就会把「前提沉默」误读成「域过滤生效」。
 */
const PROBE_TEXT = [
  '意见陈述书：逐条答复审查意见。权利要求 1 具备创造性，区别技术特征为螺旋通道，现有技术未给出结合启示。',
  '请求宣告权利要求 1 无效：对比文件 1 公开了全部技术特征，权利要求 1 不具备新颖性、其优先权主张不成立，保护范围不清楚。',
  '被控产品落入权利要求 1 的保护范围，三者手段基本相同、功能基本相同、效果基本相同。',
  '侵权诉讼时效为两年，自权利人知道或应当知道之日起算。',
].join('\n')

const full = loadPatentFullRuleSet()
const ruleById = new Map(full.ruleSet.rules.map(rule => [rule.id, rule]))

function evaluateScope(scope: PatentCaseScope, text: string): string[] {
  const domains = patentCaseDomains(scope)
  expect(domains, scope).toBeDefined()
  return evaluateText(text, full.ruleSet, undefined, { domain: domains ?? [] }).violations.map(v => v.ruleId)
}

describe('patent job scopes (PATENT_CASE_DOMAINS)', () => {
  it('names exactly the job scopes', () => {
    expect(Object.keys(PATENT_CASE_DOMAINS).sort()).toEqual([...CASE_SCOPES].sort())
  })

  it('lists only domains that the bundled assets declare', () => {
    const assetDomains = new Set(full.ruleSet.rules.map(rule => rule.domain))
    for (const [scope, domains] of Object.entries(PATENT_CASE_DOMAINS)) {
      expect(domains.length, scope).toBeGreaterThan(0)
      // 拼写错的域不会报警：评估期按域跳过，整条规则静默消失。
      for (const domain of domains) expect(assetDomains.has(domain), `${scope}: ${domain}`).toBe(true)
    }
  })

  it('covers every domain of the full asset set across the job scopes', () => {
    const scoped = new Set(Object.values(PATENT_CASE_DOMAINS).flat())
    const uncovered = [...new Set(full.ruleSet.rules.map(rule => rule.domain))].filter(
      domain => domain !== undefined && !scoped.has(domain),
    )
    expect(uncovered).toEqual([])
  })

  it('never reports a rule from a domain outside the scope', () => {
    for (const scope of CASE_SCOPES) {
      const domains = PATENT_CASE_DOMAINS[scope]
      const outside = evaluateScope(scope, PROBE_TEXT).filter((id) => {
        const domain = ruleById.get(id)?.domain
        return domain !== undefined && !domains.includes(domain)
      })
      expect(outside, scope).toEqual([])
    }
  })

  it('runs rules without a domain in every scope', () => {
    const universal = full.ruleSet.rules.filter(rule => rule.domain === undefined)
    expect(universal.map(rule => rule.id)).toEqual(['CON-102'])
    const text = '本案虚构了对比文件。'
    for (const scope of CASE_SCOPES) expect(evaluateScope(scope, text), scope).toContain('CON-102')
  })

  it('infringement scope keeps the infringement domain and drops the drafting domains', () => {
    const ids = evaluateScope('patent-infringement', PROBE_TEXT)
    expect(ids).toContain('LAW-TIMELIMIT-001')
    expect(ids).toContain('JD-INF-001')
    expect(ids).not.toContain('PR-OA-001')
    expect(ids).not.toContain('CON-103')
  })

  it('infringement scope reaches litigation procedure and evidence rules', () => {
    const ids = evaluateScope(
      'patent-infringement',
      '被告拒不提供销售数据，构成举证妨碍；法院可参考权利人主张确定赔偿数额。技术鉴定并非必经程序。',
    )
    expect(ids).toContain('JD-PRC-004')
    expect(ids).toContain('JD-PRC-005')
  })

  it('drafting and analysis scopes keep their own rule families', () => {
    expect(PATENT_CASE_DOMAINS['patent-drafting']).toContain('patent_claims')
    expect(PATENT_CASE_DOMAINS['patent-drafting']).toContain('patent_disclosure')
    expect(PATENT_CASE_DOMAINS['patent-drafting']).not.toContain('patent_oa_response')
    expect(PATENT_CASE_DOMAINS['patent-analysis']).toContain('patent_novelty')
    expect(PATENT_CASE_DOMAINS['patent-analysis']).not.toContain('patent_claims')
    expect(PATENT_CASE_DOMAINS['patent-analysis']).not.toContain('patent_oa_response')
  })

  it('answer scopes keep the answer-practice domain, the invalidation request does not', () => {
    for (const scope of ['patent-oa-response', 'patent-reexamination', 'patent-invalidation-defense'] as const) {
      const ids = evaluateScope(scope, PROBE_TEXT)
      expect(ids, scope).toContain('CON-702')
      expect(ids, scope).not.toContain('LAW-TIMELIMIT-001')
    }
    const invalidation = evaluateScope('patent-invalidation', PROBE_TEXT)
    expect(invalidation).toContain('P-NOV-001')
    expect(invalidation).toContain('EX-PRC-001')
    expect(invalidation).not.toContain('CON-702')
    expect(invalidation).not.toContain('LAW-TIMELIMIT-001')
  })

  it('the invalidation defense scope adds the answer-practice rules to the request scope', () => {
    // 同一作业的两侧：答辩侧多出答复实践域（逐点回应、禁止计数式论证、重复引证），
    // 因为那些规则的语义是答复对方主张，对请求书会误报。
    const defense = PATENT_CASE_DOMAINS['patent-invalidation-defense']
    const request = PATENT_CASE_DOMAINS['patent-invalidation']
    expect(defense.filter(domain => !request.includes(domain))).toEqual(['patent_oa_response'])
    expect(request.filter(domain => !defense.includes(domain))).toEqual([])
    const ids = evaluateScope('patent-invalidation-defense', PROBE_TEXT)
    expect(ids).toContain('CON-702')
    expect(ids).toContain('P-NOV-001')
    expect(evaluateScope('patent-invalidation', PROBE_TEXT)).toContain('P-NOV-001')
  })

  it('resolves only the job scopes, not every caller string', () => {
    for (const scope of CASE_SCOPES) expect(patentCaseDomains(scope)).toBe(PATENT_CASE_DOMAINS[scope])
    for (const other of ['patent', 'patent-electrical', 'patent-full', 'pack', '', 'bogus', 'toString', 'constructor']) {
      expect(patentCaseDomains(other), other).toBeUndefined()
    }
  })
})

describe('rule scope coverage metadata', () => {
  it('resolves each scope to its rule source', () => {
    expect(patentRuleScopeSpec('patent')).toEqual({ kind: 'compliance' })
    expect(patentRuleScopeSpec('patent-full')).toEqual({ kind: 'full', pack: null })
    expect(patentRuleScopeSpec('patent-electrical')).toEqual({ kind: 'full', pack: { kind: 'electrical' } })
    expect(patentRuleScopeSpec('patent-mechanical')).toEqual({
      kind: 'full',
      pack: { kind: 'directory', directory: 'mechanical' },
    })
    expect(patentRuleScopeSpec('patent-legal')).toEqual({ kind: 'full', pack: { kind: 'directory', directory: 'legal' } })
    for (const scope of CASE_SCOPES) {
      expect(patentRuleScopeSpec(scope), scope).toEqual({ kind: 'case', domains: PATENT_CASE_DOMAINS[scope] })
    }
    for (const other of ['pack', 'bogus', '', 'toString', 'constructor']) {
      expect(patentRuleScopeSpec(other), other).toBeUndefined()
    }
  })

  it('reports static rule domains only for scopes with a known domain set', () => {
    expect(patentRuleScopeDomains('patent-full')).toBe('all')
    expect(patentRuleScopeDomains('patent-electrical')).toBe('all')
    expect(patentRuleScopeDomains('patent-mechanical')).toBe('all')
    expect(patentRuleScopeDomains('patent-drafting')).toEqual(PATENT_CASE_DOMAINS['patent-drafting'])
    expect(patentRuleScopeDomains('patent-invalidation')).toEqual(PATENT_CASE_DOMAINS['patent-invalidation'])
    for (const other of ['patent', 'pack', 'bogus']) expect(patentRuleScopeDomains(other), other).toBeUndefined()
  })

  it('decides scope coverage from domain sets', () => {
    expect(patentRuleScopeCovers('patent-drafting', 'patent-drafting')).toBe(true)
    expect(patentRuleScopeCovers('patent-full', 'patent-drafting')).toBe(true)
    expect(patentRuleScopeCovers('patent-electrical', 'patent-drafting')).toBe(true)
    expect(patentRuleScopeCovers('patent-mechanical', 'patent-drafting')).toBe(true)
    expect(patentRuleScopeCovers('patent-invalidation', 'patent-drafting')).toBe(true)
    expect(patentRuleScopeCovers('patent-oa-response', 'patent-drafting')).toBe(true)
    expect(patentRuleScopeCovers('patent-analysis', 'patent-drafting')).toBe(false)
    expect(patentRuleScopeCovers('patent', 'patent-drafting')).toBe(false)
    expect(patentRuleScopeCovers('pack', 'patent-drafting')).toBe(false)
    expect(patentRuleScopeCovers('bogus', 'patent-drafting')).toBe(false)
  })

  it('classifies rule ids by whether their declared domain applies to the target domains', () => {
    const drafting = PATENT_CASE_DOMAINS['patent-drafting']
    expect(patentRulesApplyToDomains(['PR-OA-008', 'PR-OA-009'], drafting)).toBe(false)
    expect(patentRulesApplyToDomains(['PR-CLM-001'], drafting)).toBe(true)
    expect(patentRulesApplyToDomains(['CON-102'], drafting)).toBe(true)
    expect(patentRulesApplyToDomains(['NO-SUCH-RULE'], drafting)).toBe(true)
    expect(patentRulesApplyToDomains([], drafting)).toBe(false)
    expect(patentRulesApplyToDomains(['PR-OA-008'], PATENT_CASE_DOMAINS['patent-oa-response'])).toBe(true)
  })
})
