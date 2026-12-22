import { describe, expect, it } from 'vitest'
import { LookupStageHandler, registerBuiltinAtoms } from '@deepseek-ai/dsh-patent-core'
import { applyTargetedFacts, parseTargetedFacts } from '../src/pfie/targeted-facts.ts'
import type { PFETriple } from '../src/pfie/types.ts'
import type { StageProvider } from '../src/types.ts'

registerBuiltinAtoms()

const TRIPLES: PFETriple[] = [
  { id: 'T1', problem: '问题一', features: [], effects: [] },
  { id: 'T2', problem: '问题二', features: [], effects: [] },
]

describe('目标 id 严格配对', () => {
  it('按目标 id 装配且允许一个节点接收多条事实', () => {
    expect(parseTargetedFacts([
      { target_id: 'T2', value: '特征二' },
      { target_id: 'T1', value: '特征一' },
      { target_id: 'T1', value: '特征一补充' },
    ], ['T1', 'T2'], 'targeted_features')).toEqual({
      ok: true,
      values: [
        { targetId: 'T2', value: '特征二' },
        { targetId: 'T1', value: '特征一' },
        { targetId: 'T1', value: '特征一补充' },
      ],
    })

    const bound = applyTargetedFacts(TRIPLES, {
      features: [
        { targetId: 'T2', value: '特征二' },
        { targetId: 'T1', value: '特征一' },
      ],
    })
    expect(bound.ok).toBe(true)
    if (!bound.ok) return
    expect(bound.triples.map(item => item.features)).toEqual([['特征一'], ['特征二']])
  })

  it('未知或悬空目标明确失败，不静默退回位置配对', () => {
    expect(parseTargetedFacts([
      { target_id: 'T9', value: '无主特征' },
    ], ['T1', 'T2'], 'targeted_features')).toEqual({
      ok: false,
      reason: 'targeted_features 第 1 项引用了未知目标节点 T9',
    })
  })

  it('merge 识别目标 id 路径，不再按数组位置分配', async () => {
    const handler = LookupStageHandler('merge')!
    const state = await handler.execute({
      state: {
        problem_insight: [
          { id: 'P1', problem: '问题一' },
          { id: 'P2', problem: '问题二' },
        ],
        targeted_features: [
          { targetId: 'P2', value: '特征二' },
          { targetId: 'P1', value: '特征一' },
        ],
        targeted_effects: [
          { targetId: 'P1', value: '效果一' },
        ],
      },
    })
    expect(state._error).toBeUndefined()
    const triples = state.pfe_triples as PFETriple[]
    expect(triples.map(item => item.features)).toEqual([['特征一'], ['特征二']])
    expect(triples.map(item => item.effects)).toEqual([['效果一'], []])
    expect(state.pfe_merge_report).toMatchObject({ pairing: 'targeted' })
  })

  it('严格配对同时要求特征和效果都携带目标 id', async () => {
    const handler = LookupStageHandler('merge')!
    const state = await handler.execute({
      state: {
        problem_insight: [
          { id: 'P1', problem: '问题一' },
          { id: 'P2', problem: '问题二' },
        ],
        targeted_features: [{ targetId: 'P2', value: '特征二' }],
        effects: ['按位置的效果一', '按位置的效果二'],
      },
    })
    expect(typeof state._error).toBe('string')
    expect(state._error).toContain('targeted_effects')
  })

  it('extract 可选模式输出带目标 id 的特征，异常目标使阶段降级', async () => {
    const handler = LookupStageHandler('extract')!
    const provider: StageProvider = {
      callLLM: async () => JSON.stringify({
        targeted_features: [
          { target_id: 'P2', value: '特征二' },
          { target_id: 'P1', value: '特征一' },
        ],
      }),
    }
    const state = await handler.execute({
      state: {
        text: '问题一与问题二的特征。',
        output_mode: 'targeted_features',
        target_unit_ids: ['P1', 'P2'],
        problem_insight: [
          { id: 'P1', problem: '问题一' },
          { id: 'P2', problem: '问题二' },
        ],
      },
      provider,
    })
    expect(state._error).toBeUndefined()
    expect(state.targeted_features).toEqual([
      { targetId: 'P2', value: '特征二' },
      { targetId: 'P1', value: '特征一' },
    ])

    const bad = await handler.execute({
      state: {
        text: '问题一的特征。',
        output_mode: 'targeted_features',
        target_unit_ids: ['P1'],
      },
      provider: { callLLM: async () => JSON.stringify({ targeted_features: [{ target_id: 'P9', value: '错误目标' }] }) },
    })
    expect(typeof bad._error).toBe('string')
    expect(bad.targeted_features).toBeUndefined()
  })

  it('定向抽取提示词提供 id 对应的问题、认知和层级', async () => {
    let prompt = ''
    const handler = LookupStageHandler('extract')!
    await handler.execute({
      state: {
        text: '问题一与问题二的特征。',
        output_mode: 'targeted_features',
        target_unit_ids: ['P1', 'P2'],
        problem_insight: [
          { id: 'P1', problem: '换热问题', insight: '螺旋路径', parent: null },
          { id: 'P2', problem: '密封问题', parent: 'P1' },
        ],
      },
      provider: {
        callLLM: async (value) => {
          prompt = value
          return JSON.stringify({ targeted_features: [] })
        },
      },
    })
    expect(prompt).toContain('换热问题')
    expect(prompt).toContain('螺旋路径')
    expect(prompt).toContain('密封问题')
    expect(prompt).toMatch(/parent[^\n]*P1/)
  })

  it('目标 id 不在当前 problem_insight 中时在调用模型前降级', async () => {
    let calls = 0
    const handler = LookupStageHandler('extract')!
    const state = await handler.execute({
      state: {
        text: '原文。',
        output_mode: 'targeted_effects',
        target_unit_ids: ['P9'],
        problem_insight: [{ id: 'P1', problem: '问题一' }],
      },
      provider: {
        callLLM: async () => {
          calls += 1
          return JSON.stringify({ targeted_effects: [] })
        },
      },
    })
    expect(typeof state._error).toBe('string')
    expect(calls).toBe(0)
  })
})
