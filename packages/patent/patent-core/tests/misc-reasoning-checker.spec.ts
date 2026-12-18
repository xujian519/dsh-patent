import { expect, it } from 'vitest'
import { FactBlackboard, RuleEngine } from '@deepseek-ai/dsh-patent-core'
import { runeSlice } from '../src/rule/text-utils.ts'
import { ConfirmedRuleSet } from '../src/reasoning/fact-blackboard.ts'
import { SyllogismBuilder, assertChain } from '../src/reasoning/syllogism.ts'
import { checkAtomic, extractTechnicalProblem } from '../src/problem/atomicChecker.ts'
import { ReasoningChain } from '../src/reasoning/fact-blackboard.ts'
import { Syllogism } from '../src/reasoning/syllogism.ts'

it('extractTechnicalProblem：JSON 转义兜底与平面句式', () => {
  // C:\x 为非法 JSON 转义 → 触发 catch 的替换兜底
  expect(extractTechnicalProblem('"actual_technical_problem": "C:\\x"')).toContain('C:')
  expect(extractTechnicalProblem('实际解决的技术问题是提高效率')).toBe('提高效率')
  expect(extractTechnicalProblem('无问题描述')).toBeUndefined()
})

it('runeSlice：码点截断与省略号', () => {
  expect(runeSlice('abcdef', 3)).toBe('abc')
  expect(runeSlice('中文测试', 2)).toBe('中文')
  expect(runeSlice('abc', 5)).toBe('abc')
  expect(runeSlice('abcdef', 3, true)).toBe('abc…')
})

it('checkAtomic：合规与不合规问题表述', () => {
  expect(checkAtomic('如何在不增加成本的情况下提高散热效率').pass).toBe(true)
  const bound = checkAtomic('通过设置散热鳍片解决散热问题')
  expect(bound.pass).toBe(false)
  expect(bound.diagnostics.length).toBeGreaterThan(0)
})

it('assertChain：全部通过返回 undefined，非 SyllogismError 穿透', () => {
  const bb = new FactBlackboard({ caseId: 'c', caseType: 't' })
  bb.addRuleConstraint({ articleId: 'A', articleName: '法条', requirement: 'must', description: 'd' })
  bb.addFact({ id: 'F1', source: 'user_text', content: 'x', confidence: 1, extractedAt: 'T' })
  const ok = new SyllogismBuilder('s1')
    .major('法条', 'A', '大前提')
    .minor('事实', 'F1', '小前提')
    .conclusionText('结论')
    .build(bb)
  expect(assertChain(bb, [ok])).toBeUndefined()

  const direct: Syllogism = {
    id: 's2',
    majorPremise: { label: '法条', source: 'statute', refId: 'A', content: 'x' },
    minorPremise: { label: '事实', source: 'case_fact', refId: 'F1', content: 'y' },
    conclusion: 'c',
    factRef: 'F1',
    articleRef: 'A',
    confidence: 0.5,
    validated: false,
  }
  const broken = { getFact: (): never => { throw new Error('boom') } } as unknown as FactBlackboard
  expect(() => assertChain(broken, [direct])).toThrow('boom')
})

it('黑板：chains/addReasoningChain/constraints/getConfirmedRules 与序列化边界', () => {
  const bb = new FactBlackboard({ caseId: 'c', caseType: 't', now: () => 'T1' })
  const chain: ReasoningChain = { id: 'r1', nodes: [], conclusion: 'c', confidence: 0.8 }
  bb.addReasoningChain(chain)
  expect(bb.chains()).toEqual([chain])
  bb.addRuleConstraint({ articleId: 'A', articleName: '法条', requirement: 'must', description: 'd' })
  expect(bb.constraints().length).toBe(1)
  expect(bb.getConfirmedRules()).toBeUndefined()

  const confirmed = new ConfirmedRuleSet([
    { rule: { articleId: 'A', articleName: '法条', requirement: 'must', description: 'd' }, status: 'confirmed' },
  ], 'T2')
  bb.setConfirmedRules(confirmed)
  expect(bb.getConfirmedRules()?.confirmedAt).toBe('T2')
  expect(bb.toJSON()).toContain('"confirmedRules"')

  // 缺省时钟与 technicalField
  const plain = new FactBlackboard({ caseId: 'x', caseType: 'y' })
  plain.lock()
  expect(plain.technicalField).toBe('')
  expect(plain.updatedAt.length).toBeGreaterThan(0)

  const restored = FactBlackboard.fromJSON(JSON.stringify({
    caseId: 'c2',
    caseType: 't2',
    createdAt: 'T3',
    updatedAt: 'T4',
    locked: true,
    facts: [{ id: 'F1', source: 'user_text', content: 'x', confidence: 1, extractedAt: 'T' }],
    reasoningChains: [{ id: 'r1', nodes: [], conclusion: 'c', confidence: 0.8 }],
    ruleConstraints: [{ articleId: 'A', articleName: '法条', requirement: 'must', description: 'd' }],
    articleJudgments: [['A', { articleId: 'A', satisfied: true, reasoning: 'r', confidence: 1, judgedAt: 'T5' }]],
    confirmedRules: { entries: [{ rule: { articleId: 'A', articleName: '法条', requirement: 'must', description: 'd' }, status: 'confirmed' }], confirmedAt: 'T6' },
  }), () => 'NOW')
  expect(restored.technicalField).toBe('')
  expect(restored.caseId).toBe('c2')
  expect(restored.caseType).toBe('t2')
  expect(restored.createdAt).toBe('T3')
  expect(restored.updatedAt).toBe('T4')
  expect(restored.getArticleJudgment('A')?.satisfied).toBe(true)
  expect(restored.isLocked()).toBe(true)
  expect(restored.getConfirmedRules()?.confirmedAt).toBe('T6')
  expect(restored.chains().length).toBe(1)
  expect(restored.constraints().length).toBe(1)
  expect(restored.allFacts()).toEqual([
    { id: 'F1', source: 'user_text', content: 'x', confidence: 1, extractedAt: 'T' },
  ])
})

it('黑板：锁定后调用方持有的旧引用不能改到内部数据', () => {
  const bb = new FactBlackboard({ caseId: 'c', caseType: 't' })
  const fact = {
    id: 'F1',
    source: 'user_text',
    content: '原事实',
    confidence: 1,
    extractedAt: 'T',
    tags: ['原标签'],
  }
  const rule = { articleId: 'A', articleName: '法条', requirement: 'must' as const, description: '原文' }
  const judgment = { articleId: 'A', satisfied: true, reasoning: '原判定', confidence: 1, judgedAt: 'T' }
  const chain: ReasoningChain = { id: 'r1', nodes: [], conclusion: '原结论', confidence: 0.8 }
  const confirmed = new ConfirmedRuleSet([{ rule, status: 'confirmed' }], 'T2')
  bb.addFact(fact)
  bb.addRuleConstraint(rule)
  bb.setArticleJudgment(judgment)
  bb.addReasoningChain(chain)
  bb.setConfirmedRules(confirmed)
  bb.lock()

  // 入参对象、getter 返回值、确认集条目三处引用都改不到黑板。
  fact.content = '被改'
  fact.tags.push('被改')
  rule.description = '被改'
  judgment.reasoning = '被改'
  chain.conclusion = '被改'
  confirmed.entries[0]!.rule.description = '被改'
  bb.getFact('F1')!.content = '被改'
  bb.getFact('F1')!.tags!.push('被改')
  bb.allFacts()[0]!.content = '被改'
  bb.activeFacts()[0]!.content = '被改'
  const returnedRule = bb.confirmedRuleConstraints()[0]!
  returnedRule.description = '被改'
  bb.getArticleJudgment('A')!.reasoning = '被改'
  bb.getConfirmedRules()!.entries[0]!.rule.description = '被改'
  bb.chains()[0]!.conclusion = '被改'

  expect(bb.getFact('F1')?.content).toBe('原事实')
  expect(bb.getFact('F1')?.tags).toEqual(['原标签'])
  expect(bb.allFacts()[0]?.content).toBe('原事实')
  expect(bb.activeFacts()[0]?.content).toBe('原事实')
  expect(bb.constraints()[0]?.description).toBe('原文')
  expect(bb.getArticleJudgment('A')?.reasoning).toBe('原判定')
  expect(bb.chains()[0]?.conclusion).toBe('原结论')
  expect(bb.getConfirmedRules()?.entries[0]?.rule.description).toBe('原文')
  expect(bb.confirmedRuleConstraints()[0]?.description).toBe('原文')
  expect(() => {
    bb.addFact({ id: 'F2', source: 'user_text', content: '新', confidence: 1, extractedAt: 'T' })
  }).toThrow('factBlackboard: attempt to mutate a locked blackboard')
  expect(() => {
    bb.discardFact('F1')
  }).toThrow('factBlackboard: attempt to mutate a locked blackboard')
})

it('FactBlackboard.fromJSON: 损坏记录给出点名错误，而不是原始 TypeError', () => {
  expect(() => FactBlackboard.fromJSON('[]')).toThrow(/顶层不是 JSON 对象/)
  const base = { caseId: 'c', caseType: 't', createdAt: 'T', updatedAt: 'T', locked: false }
  expect(() => FactBlackboard.fromJSON(JSON.stringify({
    ...base, facts: [], reasoningChains: [], ruleConstraints: [],
  }))).toThrow(/articleJudgments 不是数组/)
})

it('FactBlackboard.fromJSON: locked 不是布尔值时拒绝恢复，不静默解锁', () => {
  const base = {
    caseId: 'c', caseType: 't', createdAt: 'T', updatedAt: 'T',
    facts: [], reasoningChains: [], ruleConstraints: [], articleJudgments: [],
  }
  // 缺失或非布尔会让 locked 变成 falsy，锁定状态被静默丢弃。
  expect(() => FactBlackboard.fromJSON(JSON.stringify({ ...base }))).toThrow(/locked 不是布尔值/)
  expect(() => FactBlackboard.fromJSON(JSON.stringify({ ...base, locked: 'yes' }))).toThrow(/locked 不是布尔值/)
})

it('FactBlackboard.fromJSON: 标量字段缺失时点名，而不是带着 undefined 继续', () => {
  expect(() => FactBlackboard.fromJSON(JSON.stringify({
    caseType: 't', createdAt: 'T', updatedAt: 'T', locked: false,
    facts: [], reasoningChains: [], ruleConstraints: [], articleJudgments: [],
  }))).toThrow(/caseId 不是字符串/)
})

it('checker：claim 分析的未知维度 fail-closed，已知维度照常判定', () => {
  const local = new RuleEngine()
  local.register({
    id: 'CLAIM-X', name: '未知维度', description: 'd', level: 1, severity: 'major', message: 'm',
    checkType: 'patent_claim_analysis', dimensions: ['bogus-dim'], domain: '', fixSuggestion: 's',
  })
  local.register({
    id: 'CLAIM-Y', name: '清楚性', description: 'd', level: 1, severity: 'major', message: 'm',
    checkType: 'patent_claim_analysis', dimensions: ['clarity'], domain: '', fixSuggestion: 's',
  })
  // 未知维度不能当作「无判据」放行：拼错的维度名会变成一条永不失败的门禁。
  const unknownFail = local.evaluate('权利要求清楚、简要', { rules: local.all() })
  expect(unknownFail.map(f => f.ruleId)).toEqual(['CLAIM-X'])
  expect(unknownFail[0]?.message).toContain('bogus-dim')
  expect(local.evaluate('权利要求清楚、简要', { rules: [local.get('CLAIM-Y')!] })).toEqual([])
  const fails = local.evaluate('无维度内容', { rules: [local.get('CLAIM-Y')!] })
  expect(fails.some(f => f.ruleId === 'CLAIM-Y')).toBe(true)
})

it('checker：pathElements 完整性检查通过/失败', () => {
  const local = new RuleEngine()
  local.register({
    id: 'PATH-1', name: '推理路径', description: 'd', level: 0, severity: 'critical', message: 'm',
    checkType: 'patent_inventiveness', pathElements: [['步骤一', '第一步'], ['步骤二']], domain: '', fixSuggestion: 's',
  })
  local.register({
    id: 'PATH-2', name: '稀疏路径', description: 'd', level: 0, severity: 'critical', message: 'm',
    checkType: 'patent_inventiveness', pathElements: new Array<string[]>(2), domain: '', fixSuggestion: 's',
  })
  expect(local.evaluate('步骤一 步骤二', { rules: [local.get('PATH-1')!] })).toEqual([])
  const fails = local.evaluate('仅有步骤一', { rules: [local.get('PATH-1')!] })
  expect(fails.some(f => f.ruleId === 'PATH-1' && f.message.includes('步骤2'))).toBe(true)
  // 稀疏 pathElements → steps[i] 缺位兜底为空数组 → 步骤缺失
  const sparse = local.evaluate('任意文本', { rules: [local.get('PATH-2')!] })
  expect(sparse.some(f => f.ruleId === 'PATH-2' && f.message.includes('步骤1'))).toBe(true)
})

it('checker：未知 CheckType 抛错；customCheck 空 detail 用 rule.message', () => {
  const local = new RuleEngine()
  expect(() => local.evaluate('x', { rules: [{
    id: 'U', name: 'n', description: 'd', level: 0, severity: 'critical', message: 'm',
    checkType: 'bogus' as never, domain: '', fixSuggestion: 's',
  }] })).toThrow(/unreachable variant in check type/)

  local.register({
    id: 'C1', name: '自定义', description: 'd', level: 1, severity: 'major', message: '兜底消息',
    checkType: 'patent_spec', customCheck: () => ({ passed: false, detail: '' }), domain: '', fixSuggestion: 's',
  })
  const fails = local.evaluate('任何文本', { rules: local.all() })
  expect(fails.find(f => f.ruleId === 'C1')?.message).toBe('兜底消息')
})
