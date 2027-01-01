import { describe, expect, it } from 'vitest'
import { loadPatentFullRuleSet, RuleOutputGate, selectGateRules } from '@deepseek-ai/dsh-patent-rule'

/** 构造规则门禁：keyword_blocklist 子集（含 compliance PAT-*，不含 structural/citation）。 */
function makeRuleGate(): RuleOutputGate {
  return new RuleOutputGate(selectGateRules(loadPatentFullRuleSet().ruleSet))
}

describe('RuleOutputGate', () => {
  it('selectGateRules keeps every keyword_blocklist rule, including compliance PAT-*', () => {
    const gateRules = selectGateRules(loadPatentFullRuleSet().ruleSet)
    // 11 条 nuo 镜像与并入禁令 + 3 条 compliance 关键词规则（PAT-RISK-001 / PAT-APPROVAL-001 / PAT-ABS-001）
    expect(gateRules.rules.length).toBe(14)
    for (const r of gateRules.rules) {
      expect(r.check.type).toBe('keyword_blocklist')
    }
    expect(gateRules.rules.map(r => r.id).filter(id => id.startsWith('PAT-')).sort())
      .toEqual(['PAT-ABS-001', 'PAT-APPROVAL-001', 'PAT-RISK-001'])
  })

  it('hits the compliance rules: approval keyword → needsApproval, absolute phrasing → warn', () => {
    const gate = makeRuleGate()
    const review = gate.process('以下是本次侵权判断的最终建议。')
    expect(review.needsApproval).toBe(true)
    expect(review.reviewHits).toContain('PAT-APPROVAL-001')
    const warn = gate.process('该方案绝对可行。')
    expect(warn.needsApproval).toBe(false)
    expect(warn.warnHits).toContain('PAT-ABS-001')
  })

  it('quote immunity holds on the gate path: quoted-only risky words draw no warn hint', () => {
    const gate = makeRuleGate()
    const quoted = gate.process('审查员认为「该参数一定能够提高效率、该方案构成侵权」，申请人认为该认定缺乏依据。')
    expect(quoted.warnHits).not.toContain('PAT-ABS-001')
    expect(quoted.warnHits).not.toContain('PAT-RISK-001')
    const plain = gate.process('该参数一定能够提高效率，该方案构成侵权。')
    expect(plain.warnHits).toContain('PAT-ABS-001')
    expect(plain.warnHits).toContain('PAT-RISK-001')
  })

  it('block hit (placeholder patent number) → needsApproval + blockHits', () => {
    const gate = makeRuleGate()
    const result = gate.process('现有技术 CNXXXXXX 公开了一种方法。')
    expect(result.needsApproval).toBe(true)
    expect(result.blockHits).toContain('CON-COMP-0101')
  })

  it('warn hit (clarity wording) → appended hint, no approval', () => {
    const gate = makeRuleGate()
    const result = gate.process('该装置大约为 10 厘米。')
    expect(result.needsApproval).toBe(false)
    expect(result.text).toMatch(/合规提示/)
    expect(result.warnHits.length).toBeGreaterThan(0)
  })

  it('clean text → zero violations, text unchanged (no structural noise regression)', () => {
    const gate = makeRuleGate()
    const clean = '本发明提供一种基于深度学习的图像分类方法，有效提高了分类准确率。'
    const result = gate.process(clean)
    expect(result.needsApproval).toBe(false)
    expect(result.assetWarnings).toBeUndefined()
    expect(result.text).toBe(clean)
  })

  it('exposes optional-layer asset warnings on gate results (F-PAT-204)', () => {
    const gate = new RuleOutputGate(selectGateRules(loadPatentFullRuleSet().ruleSet), {
      assetWarnings: ['未找到激活覆盖资产（activation-overrides.yaml）'],
    })
    const result = gate.process('本发明提供一种基于深度学习的图像分类方法。')
    expect(result.assetWarnings).toEqual(['未找到激活覆盖资产（activation-overrides.yaml）'])
  })

  it('empty rule set → constructor rejects instead of silently passing all output', () => {
    expect(() => new RuleOutputGate({ rules: [] })).toThrow(/至少一条规则/)
  })
})
