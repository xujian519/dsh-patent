import { expect, it } from 'vitest'
import { StageHandlerRegistry, registerBuiltinAtoms, type RuleEvaluator, type StageHandler, type StageProvider } from '@deepseek-ai/dsh-patent-core'
import { buildEnablementGraph, extractEnablementResult } from '../../src/graph/domains/enablement.ts'
import { buildInventivenessGraph, extractInventivenessResult } from '../../src/graph/domains/inventiveness.ts'
import { buildNoveltyGraph } from '../../src/graph/domains/novelty.ts'
import { findNumericRangeExpressions } from '../../src/novelty/numeric-range.ts'

registerBuiltinAtoms()

/** 规则门评估器替身：覆盖图接线与审计键，不加载规则语料。 */
const stubRuleEvaluator: RuleEvaluator = {
  id: 'test:stub-rules',
  evaluate: () => ({ verdict: 'pass', failures: [], evaluatedRules: 1 }),
}

it('findNumericRangeExpressions：空文本返回空数组', () => {
  expect(findNumericRangeExpressions('')).toEqual([])
})

it('novelty：数值范围节点在无 LLM 时降级', async () => {
  const graph = buildNoveltyGraph({ includeApproval: false, ruleGate: false })
  const r = await graph.compile('extract').run({ text: '温度超过100度时失效' })
  expect(String(r.state.numeric_range_result)).toMatch(/需 LLM 专项判定/)
  expect(r.completed).toBe(true)
})

it('novelty：数值范围 LLM 失败（Error 与非 Error）降级', async () => {
  const throwing: StageProvider = {
    callLLM: async () => { throw new Error('timeout') },
  }
  const graph = buildNoveltyGraph({ includeApproval: false, ruleGate: false })
  const r = await graph.compile('extract').run({ text: '温度超过100度时失效' }, { provider: throwing })
  expect(String(r.state.numeric_range_result)).toMatch(/LLM 错误/)
  expect(String((r.state.numeric_range_result__degradation as { message?: unknown })?.message)).toContain('timeout')

  const throwingStr: StageProvider = { callLLM: async () => { throw 'boom' } }
  const r2 = await graph.compile('extract').run({ text: '温度超过100度时失效' }, { provider: throwingStr })
  expect(String((r2.state.numeric_range_result__degradation as { message?: unknown })?.message)).toContain('boom')
})

it('novelty：数值范围空结果时 conclude 兜底文本', async () => {
  // 数值范围返回空串 → 空兜底分支；conclude 回显 prompt 以断言兜底文本。
  const provider: StageProvider = {
    callLLM: async (prompt: string) => (prompt.includes('专项新颖性判定') ? '' : prompt),
  }
  const graph = buildNoveltyGraph({ includeApproval: false, ruleGate: false })
  const r = await graph.compile('extract').run({ text: '温度超过100度时失效' }, { provider })
  expect(String(r.state.novelty_report)).toContain('（无对比结果）')
  expect(String(r.state.novelty_report)).toContain('（无）')
  expect(String(r.state.novelty_report)).toContain('unknown')
})

it('novelty：缺少 extract 内置原子抛错', () => {
  expect(() => buildNoveltyGraph({ handlers: new StageHandlerRegistry() })).toThrow(/缺少内置原子 extract/)
})

it('novelty：注册表缺 keywords/search/novelty 时链路直连', async () => {
  const registry = new StageHandlerRegistry()
  const extract: StageHandler = {
    name: 'extract',
    category: 'extract',
    execute: async () => ({ features: ['F1'], extraction_result: 'x' }),
  }
  registry.register(extract)
  const graph = buildNoveltyGraph({ handlers: registry, includeApproval: false, ruleGate: false }).compile('extract')
  const r = await graph.run({ text: '温度超过100度时失效' }, {
    provider: { callLLM: async () => JSON.stringify({ a: 1 }) },
  })
  expect(r.state.numeric_ranges).toBeDefined()
  expect(r.completed).toBe(true)
})

it('novelty：ruleGate 关闭时尾链直连 END', () => {
  const graph = buildNoveltyGraph({ ruleGate: false })
  expect(graph.compile('extract').describe().nodes).not.toContain('rule_gate')
  // includeApproval=false 且 ruleGate 开启 → else 分支直连 rule_gate
  const graph2 = buildNoveltyGraph({ includeApproval: false, ruleEvaluator: stubRuleEvaluator })
  expect(graph2.compile('extract').describe().nodes).toContain('rule_gate')
})

it('novelty：注册表缺 search 但含 keywords 时链路直连', () => {
  const registry = new StageHandlerRegistry()
  registry.register({ name: 'extract', category: 'extract', execute: async () => ({}) })
  registry.register({ name: 'keywords', category: 'search', execute: async () => ({ keywords: ['k'] }) })
  const graph = buildNoveltyGraph({ handlers: registry, includeApproval: false, ruleGate: false }).compile('extract')
  expect(graph.describe().nodes).toContain('keywords')
  expect(graph.describe().nodes).not.toContain('search')
})

it('inventiveness：无 search/approval 与 extractResult 兜底', async () => {
  const registry = new StageHandlerRegistry()
  const noop: StageHandler = { name: 'search', category: 'search', execute: async () => ({}) }
  registry.register(noop)
  const builder = buildInventivenessGraph({ handlers: registry, includeApproval: false, ruleGate: false })
  const graph = builder.compile('parse')
  // 声明 schema 的结论节点要求结构化输出，夹具返回合法 JSON。
  const provider: StageProvider = { callLLM: async () => '{"inventive":true,"confidence":"low","key_rationale":"区别特征带来技术启示","report":"结果"}' }
  const r = await graph.run({}, { provider })
  expect(r.completed).toBe(true)
  expect(r.state.inventiveness_conclusion).toContain('结果')
  // extractInventivenessResult 解析兜底
  expect(extractInventivenessResult({})).toEqual({})
  expect(extractInventivenessResult({ inventiveness_conclusion: 'not-json' })).toEqual({})
  expect(extractInventivenessResult({ inventiveness_conclusion: '{"inventive": "yes"}' })).toEqual({})
  expect(extractInventivenessResult({
    inventiveness_conclusion: '{"inventive": true, "confidence": "high", "report": "r"}',
  })).toEqual({ inventive: true, confidence: 'high', report: 'r' })
})

it('inventiveness：空注册表直连 closest；ruleGate 关闭', () => {
  const builder = buildInventivenessGraph({ handlers: new StageHandlerRegistry(), ruleGate: false })
  const graph = builder.compile('parse')
  expect(graph.describe().nodes).not.toContain('rule_gate')
  expect(graph.describe().nodes).not.toContain('search')
  // includeApproval=false 且 ruleGate 开启 → else 分支直连 rule_gate
  const graph2 = buildInventivenessGraph({ includeApproval: false, ruleEvaluator: stubRuleEvaluator })
  expect(graph2.compile('parse').describe().nodes).toContain('rule_gate')
})

it('inventiveness：无 prior_art 且含非对象条目时 closest 兜底', async () => {
  const graph = buildInventivenessGraph({ includeApproval: false, ruleGate: false })
  const provider: StageProvider = { callLLM: async () => '结果' }
  const r = await graph.compile('parse').run({}, { provider })
  expect(r.completed).toBe(true)
  const r2 = await graph.compile('parse').run({ prior_art: ['原始条目', { title: '对象' }] }, { provider })
  expect(r2.completed).toBe(true)
})

it('enablement：includeApproval/ruleGate 关闭与 extractResult 兜底', async () => {
  const desc = buildEnablementGraph({ includeApproval: false, ruleGate: false }).compile('load').describe()
  expect(desc.nodes).not.toContain('approval')
  expect(desc.nodes).not.toContain('rule_gate')
  // approval 存在 + ruleGate 关闭 → 审批尾链直连 END
  const desc2 = buildEnablementGraph({ ruleGate: false }).compile('load').describe()
  expect(desc2.nodes).toContain('approval')
  expect(desc2.nodes).not.toContain('rule_gate')
  // includeApproval=false + ruleGate 开启 → else 分支直连 rule_gate
  const desc3 = buildEnablementGraph({ includeApproval: false, ruleEvaluator: stubRuleEvaluator }).compile('load').describe()
  expect(desc3.nodes).toContain('rule_gate')
  expect(extractEnablementResult({})).toEqual({})
  expect(extractEnablementResult({ enablement_conclusion: 'not-json' })).toEqual({})
  expect(extractEnablementResult({ enablement_conclusion: '{"sufficiently_disclosed": "yes"}' })).toEqual({})
  expect(extractEnablementResult({
    enablement_conclusion: '{"sufficiently_disclosed": true, "confidence": "high", "report": "r"}',
  })).toEqual({ sufficientlyDisclosed: true, confidence: 'high', report: 'r' })
})

it('shared：LLM 节点失败降级', async () => {
  const graph = buildEnablementGraph({ includeApproval: false, ruleGate: false })
  const throwing: StageProvider = { callLLM: async () => { throw new Error('llm-down') } }
  const r = await graph.compile('load').run({ text: '化合物制剂' }, { provider: throwing })
  expect(String((r.state.enablement_completeness__degradation as { message?: unknown })?.message)).toContain('llm-down')
})
