import { describe, expect, it } from 'vitest'

import { buildPrompt, parseScores } from './judge.ts'
import type { Criterion, JudgeCase } from './judge.ts'

const criteria: Criterion[] = [
  { key: 'G1', name: '事实理解', levels: '1: 正确\n0.5: 部分正确\n0: 错误' },
  { key: 'G3', name: '修改适当', levels: '1: 适当\n0: 不适当', pool: 'amendment' },
]

const item: JudgeCase = {
  caseId: 'case-1',
  materials: '审查意见正文',
  criteria,
}

describe('judge prompt', () => {
  it('numbers every criterion and asks for an ordered score array', () => {
    const prompt = buildPrompt(item, '我的答复正文')
    expect(prompt).toContain('审查意见正文')
    expect(prompt).toContain('我的答复正文')
    expect(prompt).toContain('1. G1')
    expect(prompt).toContain('2. G3')
    expect(prompt).toContain('权重池：amendment')
    expect(prompt).toContain('数组长度必须为 2')
  })
})

describe('judge reply parsing', () => {
  it('accepts every allowed score value in order', () => {
    const scores = parseScores('{"scores":[1,null]}', criteria)
    expect(scores).toEqual({ G1: 1, G3: null })
  })

  it('reads a JSON object wrapped in prose', () => {
    const scores = parseScores('评分如下：\n```json\n{"scores":[0.5,0]}\n```\n以上。', criteria)
    expect(scores).toEqual({ G1: 0.5, G3: 0 })
  })

  it('rejects a reply with the wrong number of scores', () => {
    expect(() => parseScores('{"scores":[1]}', criteria)).toThrow(/expected 2/)
  })

  it('rejects an out-of-range score', () => {
    expect(() => parseScores('{"scores":[0.7,1]}', criteria)).toThrow(/0\.7/)
  })

  it('rejects a reply with no JSON object', () => {
    expect(() => parseScores('无法评分', criteria)).toThrow(/JSON/)
  })
})
