import { expect, it } from 'vitest'
import { ClaimChartHandler, ExtractHandler, InterruptStageError, LookupStageHandler, registerBuiltinAtoms, type ClaimChart, type StageProvider } from '@deepseek-ai/dsh-patent-core'

registerBuiltinAtoms()

it('extract：LLM 失败与缺 features 兜底', async () => {
  const h = new ExtractHandler()
  const failing = await h.execute({ state: { text: 'x' }, provider: { callLLM: async () => { throw new Error('x') } } })
  expect(String(failing._error)).toMatch(/LLM 调用失败/)

  const noFeatures = await h.execute({
    state: { text: 'x' },
    provider: { callLLM: async () => JSON.stringify({ problems: ['P'] }) },
  })
  expect(String(noFeatures._error)).toMatch(/features 不是数组/)

  const wrongTypes = await h.execute({
    state: { text: 'x' },
    provider: { callLLM: async () => JSON.stringify({ features: ['F'], problems: 'x', effects: 42 }) },
  })
  expect(String(wrongTypes._error)).toMatch(/problems 不是数组/)
})

it('merge：问题数多于特征/效果时补空数组', async () => {
  const h = LookupStageHandler('merge')!
  const out = await h.execute({ state: { problems: ['P1', 'P2'], features: ['F1'], effects: [] } })
  const triples = out.pfe_triples as Array<{ features: string[]; effects: string[] }>
  expect(triples[1]!.features).toEqual([])
  expect(triples[1]!.effects).toEqual([])
})

it('approval-gate：缺省 review_context/guardrail_level', async () => {
  const h = LookupStageHandler('approval-gate')!
  await expect(h.execute({ state: {} })).rejects.toSatisfy((err: unknown) => {
    expect(isInterruptError(err)).toBe(true)
    expect((err as InterruptStageError).data.review_context).toBe('该阶段产出需要人工确认')
    expect((err as InterruptStageError).data.guardrail_level).toBe('high')
    return true
  })
})

function isInterruptError(err: unknown): boolean {
  return err instanceof InterruptStageError
}

const CLAIM = '1. 一种过滤装置，包括壳体和滤芯，所述滤芯含有活性炭。'
const ELEMENTS_ONLY = {
  elements: [{ id: '1a', claimNo: 1, text: '包括壳体', kind: 'limitation' }],
  rows: [],
}

it('claim-chart：chart_targets 解析失败与缺省字段', async () => {
  const handler = new ClaimChartHandler()
  const goodProvider: StageProvider = { callLLM: async () => JSON.stringify(ELEMENTS_ONLY) }

  // 空 chart_targets → 元素模式
  const empty = await handler.execute({ state: { claim: CLAIM, chart_targets: '' }, provider: goodProvider })
  expect(typeof empty.claim_chart_doc).toBe('string')

  // 非数组 JSON → 降级
  const notArray = await handler.execute({ state: { claim: CLAIM, chart_targets: '{"x":1}' }, provider: goodProvider })
  expect(String(notArray._error)).toMatch(/不是数组/)

  // 损坏 JSON → 降级
  const broken = await handler.execute({ state: { claim: CLAIM, chart_targets: '{oops' }, provider: goodProvider })
  expect(String(broken._error)).toMatch(/解析失败/)

  // 非法 kind（id 为字符串）→ 降级
  const badKind = await handler.execute({
    state: { claim: CLAIM, chart_targets: JSON.stringify([{ id: 'X', kind: 'foo' }]) },
    provider: goodProvider,
  })
  expect(String(badKind._error)).toMatch(/kind 非法/)
  expect(String(badKind._error)).toContain('"X"')

  // 缺 id → 带下标的降级（id 是行映射的引用键）
  const noId = await handler.execute({
    state: { claim: CLAIM, chart_targets: JSON.stringify([{ kind: 'bogus' }]) },
    provider: goodProvider,
  })
  expect(String(noId._error)).toMatch(/chart_targets\[0\] 缺少 id/)

  // product kind 归一化 + 无 title → 成功且 target 字段缺省
  const product = await handler.execute({
    state: { claim: CLAIM, chart_targets: JSON.stringify([{ id: 'P1', kind: 'product' }]) },
    provider: goodProvider,
  })
  const productDoc = JSON.parse(product.claim_chart_doc as string) as ClaimChart
  expect(productDoc.targets[0]!.kind).toBe('accused-product')
  expect(productDoc.targets[0]!.title).toBeUndefined()

  // 无 id 的 prior-art target → 降级（不能成为行映射目标）
  const unnamed = await handler.execute({
    state: { claim: CLAIM, chart_targets: JSON.stringify([{ kind: 'prior-art' }]) },
    provider: goodProvider,
  })
  expect(String(unnamed._error)).toMatch(/chart_targets\[0\] 缺少 id/)

  // 非法 mode → 降级并列出取值域（不静默回退）
  const badMode = await handler.execute({
    state: { claim: CLAIM, chart_targets: '[]', chart_mode: 'bogus' },
    provider: goodProvider,
  })
  expect(String(badMode._error)).toMatch(/chart_mode 非法/)
  expect(String(badMode._error)).toContain('"bogus"')

  // 无 chart_mode → 缺省 invalidity
  const noMode = await handler.execute({ state: { claim: CLAIM, chart_targets: '[]' }, provider: goodProvider })
  expect((JSON.parse(noMode.claim_chart_doc as string) as { mode: string }).mode).toBe('invalidity')
})

it('claim-chart：无 provider / 无 claim / LLM 失败 / 非数组输出', async () => {
  const handler = new ClaimChartHandler()

  const noProvider = await handler.execute({ state: { claim: CLAIM, chart_targets: '[]' }, provider: {} })
  expect(String(noProvider._error)).toMatch(/未配置 LLM/)

  const noClaim = await handler.execute({ state: { chart_targets: '[]' }, provider: { callLLM: async () => '{}' } })
  expect(String(noClaim._error)).toMatch(/权利要求为空/)

  const failing = await handler.execute({
    state: { claim: CLAIM, chart_targets: '[]' },
    provider: { callLLM: async () => { throw new Error('timeout') } },
  })
  expect(String(failing._error)).toMatch(/LLM 调用失败/)

  // LLM 输出非数组 elements/rows → parseLlmJson 兜底 → 空要素列表校验失败 → 重做超限降级
  const nonArray = await handler.execute({
    state: { claim: CLAIM, chart_targets: '[]' },
    provider: { callLLM: async () => JSON.stringify({ foo: 1 }) },
  })
  expect(String(nonArray._error)).toMatch(/校验失败且重做超限/)
})

it('F-PAT-499：多权项只拆部分权项时 ClaimChartHandler 打回重做并列出缺项', async () => {
  const handler = new ClaimChartHandler()
  const prompts: string[] = []
  let calls = 0
  const claimText = '1. 一种过滤装置，包括壳体和滤芯。\n2. 根据权利要求1所述的装置，还包括活性炭。'
  const provider: StageProvider = {
    callLLM: async (prompt: string) => {
      calls += 1
      prompts.push(prompt)
      if (calls === 1) {
        return JSON.stringify({
          elements: [{ id: '1a', claimNo: 1, text: '包括壳体', kind: 'limitation' }],
          rows: [],
        })
      }
      return JSON.stringify({
        elements: [
          { id: '1a', claimNo: 1, text: '包括壳体', kind: 'limitation' },
          { id: '2a', claimNo: 2, text: '还包括活性炭', kind: 'limitation' },
        ],
        rows: [],
      })
    },
  }
  const state = await handler.execute({
    state: { claim: claimText, chart_targets: '[]', chart_mode: 'invalidity' },
    provider,
  })
  expect(calls).toBe(2)
  expect(prompts[1]).toContain('权利要求 2 缺少要素')
  const doc = JSON.parse(state.claim_chart_doc as string) as ClaimChart
  expect(doc.claimNos).toEqual([1, 2])
})

it('claim-chart：字段级 malformed 打回重做；多 claimNo 排序', async () => {
  const handler = new ClaimChartHandler()
  const prompts: string[] = []
  let calls = 0
  const malformed = {
    elements: [{ id: 42, claimNo: 'x', text: 't', kind: null }],
    rows: [{ elementId: 1, targetId: 2, quote: 'q', pinCite: 3, mapping: 4 }],
  }
  const multiClaimText = '1. 一种过滤装置，包括壳体和滤芯。\n2. 根据权利要求1所述的装置，还包括活性炭。'
  const multiClaim = {
    elements: [
      { id: '1a', claimNo: 1, text: '包括壳体', kind: 'limitation' },
      { id: '2a', claimNo: 2, text: '还包括活性炭', kind: 'limitation' },
    ],
    rows: [],
  }
  const provider: StageProvider = {
    callLLM: async (prompt: string) => {
      calls += 1
      prompts.push(prompt)
      return calls === 1 ? JSON.stringify(malformed) : JSON.stringify(multiClaim)
    },
  }
  const state = await handler.execute({
    state: { claim: multiClaimText, chart_targets: '[]', chart_mode: 'invalidity' },
    provider,
  })
  expect(calls).toBe(2)
  expect(prompts[1]!).toMatch(/校验失败/)
  const doc = JSON.parse(state.claim_chart_doc as string) as ClaimChart
  expect(doc.claimNos).toEqual([1, 2])
})
