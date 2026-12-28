import { describe, expect, it } from 'vitest'
import { RuleEngine } from '@deepseek-ai/dsh-patent-core'
import { reasoningPatternRules } from '../src/checker/reasoning-rules.ts'

function evaluate(id: string, text: string) {
  const engine = new RuleEngine()
  engine.registerMany(reasoningPatternRules())
  return engine.evaluate(text, { domain: id.startsWith('REASON-NOVELTY') ? 'patent_novelty' : 'patent_inventiveness' })
    .map(failure => failure.ruleId)
}

describe('F-PAT-209 four-identity elements', () => {
  it('requires all four identity elements in both novelty rules', () => {
    const full = '现有技术D1，采用单独对比原则。技术领域相同、技术问题相同、技术方案相同、技术效果相同。'
    expect(evaluate('REASON-NOVELTY-01A', full)).not.toContain('REASON-NOVELTY-01A')
    expect(evaluate('REASON-NOVELTY-01B', full)).not.toContain('REASON-NOVELTY-01B')
    for (const missing of ['技术领域', '技术问题', '技术方案', '技术效果']) {
      const partial = full.replace(missing, '其他')
      expect(evaluate('REASON-NOVELTY-01A', partial), missing).toContain('REASON-NOVELTY-01A')
      expect(evaluate('REASON-NOVELTY-01B', partial), missing).toContain('REASON-NOVELTY-01B')
    }
  })
})

describe('F-PAT-210 common-knowledge evidence polarity', () => {
  it('fails negated or insufficient evidence, keeps affirmative evidence', () => {
    for (const text of [
      '该区别属于公知常识，但没有证据。',
      '该区别属于公知常识，无任何教科书或文献依据。',
      '该区别属于公知常识，未提供文献。',
      '该区别属于公知常识，证据不足。',
      '该区别属于公知常识，依据不充分。',
      '该区别属于公知常识，无法证明其普遍性。',
      '该区别属于公知常识，没有证据，且依据不充分。',
    ]) {
      expect(evaluate('REASON-CREATIVITY-01B', text), text).toContain('REASON-CREATIVITY-01B')
    }
    for (const text of [
      '该区别属于公知常识，教科书中有明确记载。',
      '该区别属于公知常识，没有证据，但教科书中有明确记载。',
      '该区别属于公知常识，工具书记载了该常规手段并提供了调研依据。',
    ]) {
      expect(evaluate('REASON-CREATIVITY-01B', text), text).not.toContain('REASON-CREATIVITY-01B')
    }
    expect(evaluate('REASON-CREATIVITY-01B', '该区别是常规选择，无需创造性劳动。')).not.toContain('REASON-CREATIVITY-01B')
  })
})
