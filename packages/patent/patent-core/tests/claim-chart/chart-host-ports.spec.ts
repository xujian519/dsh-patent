import { expect, it } from 'vitest'
import { ClaimChartHandler, DEGRADED_CODE_KEY, type ClaimChart, type StageProvider } from '@deepseek-ai/dsh-patent-core'

const CLAIM = '1. 一种过滤装置，包括壳体和滤芯。'

function goodChart(): unknown {
  return {
    elements: [
      { id: '1a', claimNo: 1, text: '包括壳体', kind: 'limitation' },
      { id: '1b', claimNo: 1, text: '和滤芯', kind: 'limitation' },
    ],
    rows: [
      { elementId: '1a', targetId: 'D1', quote: '壳体', pinCite: '', mapping: 'literal' },
      { elementId: '1b', targetId: 'D1', quote: '滤芯', pinCite: '', mapping: 'literal' },
    ],
  }
}

it('sourcePath target without chartSources degrades before calling the model', async () => {
  let calls = 0
  const provider: StageProvider = {
    callLLM: async () => {
      calls += 1
      return JSON.stringify(goodChart())
    },
  }
  const state = await new ClaimChartHandler().execute({
    state: {
      claim: CLAIM,
      chart_targets: JSON.stringify([{ id: 'D1', kind: 'prior-art', sourcePath: 'd1.txt' }]),
      chart_mode: 'invalidity',
    },
    provider,
  })
  expect(calls).toBe(0)
  expect(state._error as string).toContain('部署未提供 chart-source 读取端口')
  expect(state[DEGRADED_CODE_KEY]).toBe('invalid_tool_input')
})

it('non-empty caseId without claimCharts degrades instead of writing through the host', async () => {
  const provider: StageProvider = {
    caseId: 'case-1',
    callLLM: async () => JSON.stringify(goodChart()),
  }
  const state = await new ClaimChartHandler().execute({
    state: {
      claim: CLAIM,
      chart_targets: JSON.stringify([{ id: 'D1', kind: 'prior-art', text: '壳体与滤芯' }]),
      chart_mode: 'invalidity',
    },
    provider,
  })
  expect(state._error as string).toContain('claim-chart 存储端口')
  expect(state.claim_chart_doc).toBeUndefined()
})

it('an empty caseId needs no store port and emits no persistence path', async () => {
  const provider: StageProvider = {
    caseId: '',
    callLLM: async () => JSON.stringify(goodChart()),
  }
  const state = await new ClaimChartHandler().execute({
    state: {
      claim: CLAIM,
      chart_targets: JSON.stringify([{ id: 'D1', kind: 'prior-art', text: '壳体与滤芯' }]),
      chart_mode: 'invalidity',
    },
    provider,
  })
  expect(state._error).toBeUndefined()
  expect(state.claim_chart_paths).toBeUndefined()
  expect((JSON.parse(state.claim_chart_doc as string) as ClaimChart).caseId).toBe('')
})
