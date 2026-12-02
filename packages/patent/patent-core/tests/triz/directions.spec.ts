import { expect, it } from 'vitest'
import {
  applyTrizDirections,
  extractTrizDirections,
  type PatentModelEvent,
  type PatentModelPort,
  type PatentModelRequest,
  type TrizContradictionAnalysis,
} from '@deepseek-ai/dsh-patent-core'
import type { TrizContradiction, TrizPhysicalContradiction } from '../../src/triz/types.ts'

const SOURCE = '本方案中，焊接温度既要足够高以保证熔深，又要足够低以避免热损伤；同时增大预紧力以提升结构稳定性。'

/** 记录调用并回放固定文本的假端口。 */
function fakePort(reply: string): PatentModelPort & { requests: PatentModelRequest[] } {
  const requests: PatentModelRequest[] = []
  return {
    requests,
    async *stream(request: PatentModelRequest): AsyncIterable<PatentModelEvent> {
      requests.push(request)
      yield { type: 'delta', text: reply }
      yield { type: 'done' }
    },
  }
}

/** 直接抛错的假端口（模拟提供方故障）。 */
function failingPort(message: string): PatentModelPort {
  return {
    async *stream(): AsyncIterable<PatentModelEvent> {
      throw new Error(message)
    },
  }
}

const TECHNICAL: TrizContradiction = {
  id: 'C1',
  improving: { number: 3, name: '运动物体长度' },
  worsening: { number: 1, name: '运动物体重量' },
  statement: '增大预紧力提升稳定性但增加装配耗时',
  evidence: '增大预紧力以提升结构稳定性',
  principles: [{ number: 15, name: '动态性' }, { number: 8, name: '重量补偿' }],
  separations: [],
  matrixStatus: 'recommended',
  solutionDirections: [],
}

const GAP: TrizContradiction = {
  id: 'C2',
  improving: { number: 2, name: '静止物体重量' },
  worsening: { number: 3, name: '运动物体长度' },
  statement: '矩阵空缺的矛盾',
  evidence: '预紧力增大后装配耗时明显增加',
  principles: [],
  separations: [],
  matrixStatus: 'gap',
  solutionDirections: [],
}

const PHYSICAL: TrizPhysicalContradiction = {
  id: 'P1',
  parameter: { number: 17, name: '温度' },
  demands: ['焊接温度要高以保证熔深', '焊接温度要低以避免热损伤'],
  statement: '焊接温度既高又低',
  evidence: '焊接温度既要足够高以保证熔深，又要足够低以避免热损伤',
  separations: [
    { id: 'space', name: 'Separation in space', description: 'space description', signals: ['space signal'] },
    { id: 'time', name: 'Separation in time', description: 'time description', signals: ['time signal'] },
  ],
  solutionDirections: [],
}

const ANALYSIS: TrizContradictionAnalysis = {
  contradictions: [TECHNICAL, GAP],
  physicalContradictions: [PHYSICAL],
  parameterGaps: [],
  unmapped: [],
  droppedForEvidence: 0,
}

it('方向生成: 提示包含已核验矛盾、原理与分离 id', async () => {
  const port = fakePort(JSON.stringify({ directions: [] }))
  await extractTrizDirections(port, ANALYSIS, SOURCE, { focus: '节拍' })

  const request = port.requests[0]!
  const content = request.messages[0]!.content
  expect(content).toContain('C1')
  expect(content).toContain('C2')
  expect(content).toContain('P1')
  expect(content).toContain('15 动态性')
  expect(content).toContain('Separation in time')
  expect(content).toContain('交底书原文')
  expect(content).toContain('关注方向：节拍')
  expect(content).toContain('不要写成创造性三步法第二步')
  expect(request.temperature).toBe(0.4)
  expect(request.schema).toBeDefined()
  expect(port.requests).toHaveLength(1)
})

it('方向生成: schema 固定方向字段与分离 id 枚举', async () => {
  const port = fakePort(JSON.stringify({ directions: [] }))
  await extractTrizDirections(port, ANALYSIS, SOURCE)

  const schema = port.requests[0]!.schema as {
    properties: {
      directions: {
        items: {
          required: string[]
          properties: { separation_id: { enum: string[] } }
        }
      }
    }
  }
  const direction = schema.properties.directions.items
  expect(direction.required).toEqual(['contradiction_id', 'text'])
  expect(direction.properties.separation_id.enum)
    .toEqual(['space', 'time', 'condition', 'direction', 'system-level'])
})

it('方向生成: 没有矛盾时不调用模型', async () => {
  const port = fakePort('{"directions":[]}')
  const outcome = await extractTrizDirections(port, {
    ...ANALYSIS,
    contradictions: [],
    physicalContradictions: [],
  }, SOURCE)

  expect(outcome.ok).toBe(true)
  if (!outcome.ok) return
  expect(outcome.extraction.directions).toEqual([])
  expect(port.requests).toHaveLength(0)
})

it('方向生成: 非 JSON 输出 → 失败结果（不抛错）', async () => {
  const outcome = await extractTrizDirections(fakePort('不是 JSON'), ANALYSIS, SOURCE)

  expect(outcome.ok).toBe(false)
  if (outcome.ok) return
  expect(outcome.message).toContain('JSON')
})

it('方向生成: 端口抛错 → 失败结果并带原因', async () => {
  const outcome = await extractTrizDirections(failingPort('provider down'), ANALYSIS, SOURCE)

  expect(outcome.ok).toBe(false)
  if (outcome.ok) return
  expect(outcome.message).toContain('provider down')
})

it('方向应用: 技术方向按文本附加，物理方向附加合法分离 id', () => {
  const applied = applyTrizDirections(ANALYSIS, {
    directions: [
      { contradiction_id: 'C1', text: '把预紧力改为可调分组' },
      { contradiction_id: 'P1', text: '预热后快速升温', separation_id: 'time' },
    ],
  })

  expect(applied.dropped).toBe(0)
  expect(applied.analysis.contradictions[0]!.solutionDirections).toEqual(['把预紧力改为可调分组'])
  expect(applied.analysis.contradictions[1]!.solutionDirections).toEqual([])
  expect(applied.analysis.physicalContradictions[0]!.solutionDirections).toEqual([
    { text: '预热后快速升温', separationId: 'time' },
  ])
})

it('方向应用: 物理方向未选定或非法分离 id → 保留文本但不带 id', () => {
  const applied = applyTrizDirections(ANALYSIS, {
    directions: [
      { contradiction_id: 'P1', text: '换一种焊接工艺' },
      { contradiction_id: 'P1', text: '局部加热', separation_id: 'bogus' },
    ],
  })

  expect(applied.dropped).toBe(0)
  expect(applied.analysis.physicalContradictions[0]!.solutionDirections).toEqual([
    { text: '换一种焊接工艺' },
    { text: '局部加热' },
  ])
})

it('方向应用: 技术方向即使带 separation_id 也只取文本', () => {
  const applied = applyTrizDirections(ANALYSIS, {
    directions: [{ contradiction_id: 'C1', text: '方向甲', separation_id: 'time' }],
  })

  expect(applied.analysis.contradictions[0]!.solutionDirections).toEqual(['方向甲'])
})

it('方向应用: 未知矛盾 id、缺字段与畸形条目计入 dropped', () => {
  const applied = applyTrizDirections(ANALYSIS, {
    directions: [
      { contradiction_id: 'C9', text: '未知矛盾' },
      { contradiction_id: 'C1' },
      { text: '缺矛盾 id' },
      null,
      'text',
      { contradiction_id: 'C1', text: '有效方向' },
    ],
  })

  expect(applied.dropped).toBe(5)
  expect(applied.analysis.contradictions[0]!.solutionDirections).toEqual(['有效方向'])
})

it('方向应用: 同一矛盾内重复文本只保留一条', () => {
  const applied = applyTrizDirections(ANALYSIS, {
    directions: [
      { contradiction_id: 'C1', text: '重复方向' },
      { contradiction_id: 'C1', text: '重复方向' },
      { contradiction_id: 'C1', text: '另一个方向' },
    ],
  })

  expect(applied.dropped).toBe(1)
  expect(applied.analysis.contradictions[0]!.solutionDirections).toEqual(['重复方向', '另一个方向'])
})

it('方向应用: 非数组 directions → 原分析不变', () => {
  const applied = applyTrizDirections(ANALYSIS, { directions: 'not-an-array' })

  expect(applied.dropped).toBe(0)
  expect(applied.analysis).toEqual(ANALYSIS)
})

it('方向应用: 不修改输入分析', () => {
  applyTrizDirections(ANALYSIS, {
    directions: [{ contradiction_id: 'C1', text: '方向甲' }],
  })

  expect(ANALYSIS.contradictions[0]!.solutionDirections).toEqual([])
  expect(ANALYSIS.physicalContradictions[0]!.solutionDirections).toEqual([])
})
