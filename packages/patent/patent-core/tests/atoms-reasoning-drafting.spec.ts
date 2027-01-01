import { expect, it } from 'vitest'
import { LookupStageHandler, registerBuiltinAtoms } from '@deepseek-ai/dsh-patent-core'
import { DraftClaimsHandler } from '../src/atoms/handlers/builtin/draft.ts'

registerBuiltinAtoms()

it('reasoning：显式 reasoning_input 直传', async () => {
  const h = LookupStageHandler('reasoning')!
  const out = await h.execute({
    state: { reasoning_input: '显式输入', reasoning_prompt: '分析' },
    provider: { callLLM: async () => '结论' },
  })
  expect(out.conclusion).toBe('结论')
  const failing = await h.execute({
    state: { reasoning_prompt: 'p' },
    provider: { callLLM: async () => { throw new Error('x') } },
  })
  expect(String(failing._error)).toMatch(/LLM 调用失败/)
})

it('groundedness：原文缺失与评分响应非数组/空数组降级', async () => {
  const h = LookupStageHandler('groundedness')!
  const noSource = await h.execute({ state: { features: ['F1'] }, provider: { callLLM: async () => '{}' } })
  expect(String(noSource._error)).toMatch(/原文缺失/)

  for (const raw of ['{"feedback":"f"}', '{"scores":"x"}', '{"scores":[]}']) {
    const noScores = await h.execute({
      state: { features: ['F1'], source_text: 'x' },
      provider: { callLLM: async () => raw },
    })
    expect(String(noScores._error)).toContain('评分响应无效')
    expect(noScores._retryable).toBe(true)
  }
})

it('groundedness：缺 feature 或未知 feature 的评分项不再按占位放行（F-PAT-502）', async () => {
  const h = LookupStageHandler('groundedness')!
  const missingFeature = await h.execute({
    state: { features: ['F1'], source_text: 'x' },
    provider: {
      callLLM: async () => JSON.stringify({ scores: [{ score: 0.3 }, { score: 0.8, feature: 'F2' }], feedback: 'f' }),
    },
  })
  expect(String(missingFeature._error)).toContain('评分响应无效')
  expect(String(missingFeature.groundedness_feedback)).not.toContain('全部特征均有充分原文依据')
})

/** 一份可渲染的已复核策略表。 */
function claimStrategy(optionalText = '图像采集模块'): string {
  return JSON.stringify({
    invention_name: '灌溉装置',
    tech_domain: 'mechanical',
    essential_features: [{ id: 'F1', text: '控制模块', anchor: '控制模块', anchor_reason: 'exact' }],
    optional_features: [{ id: 'F2', text: optionalText, anchor: '图像采集模块', anchor_reason: 'exact' }],
    dependent_tree: [{ number: 2, parent: 1, feature_id: 'F2' }],
    prior_art_ref: null,
    prior_art_text: '',
  })
}

it('draft-claims：按策略表确定性渲染独权与多路从权', async () => {
  const h = new DraftClaimsHandler()
  const out = await h.execute({ state: { claim_strategy: claimStrategy() } })
  expect(String(out.claims_draft)).toMatch(/^1\. 一种灌溉装置，其特征在于，包括：控制模块。/)
  expect(String(out.claims_draft)).toContain('2. 根据权利要求1所述的灌溉装置，其特征在于，还包括：图像采集模块。')
  expect(String(out.review_context)).toContain('【权利要求策略表】')
  expect(String(out.draft_claims_result)).toContain('"specialist":"skipped"')
})

it('draft-claims：策略表缺失或不可解析时降级，不写半成品', async () => {
  const h = new DraftClaimsHandler()
  const missing = await h.execute({ state: { merge_result: 'x' } })
  expect(String(missing._error)).toMatch(/claim_strategy 缺失/)
  expect(missing.claims_draft).toBeUndefined()

  const malformed = await h.execute({ state: { claim_strategy: '{"essential_features":[]}' } })
  expect(String(malformed._error)).toMatch(/invention_name|essential_features/)
  expect(malformed.claims_draft).toBeUndefined()
})

it('draft-claims：claim_lint 任一 error 否决本轮草稿', async () => {
  const h = new DraftClaimsHandler()
  const out = await h.execute({ state: { claim_strategy: claimStrategy('所述壳体') } })
  expect(String(out._error)).toMatch(/claim_lint 否决/)
  expect(out.claims_draft).toBeUndefined()
})
