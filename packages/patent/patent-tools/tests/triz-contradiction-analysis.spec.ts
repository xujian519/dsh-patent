import { describe, expect, it, afterEach } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { PatentModelEvent, PatentModelPort, PatentModelRequest } from '@deepseek-ai/dsh-patent-core'
import { loadMatrix, loadSeparations } from '@deepseek-ai/dsh-methodology'
import { createTrizContradictionAnalysisTool, renderTrizContradictionAnalysis } from '../src/tool/triz-contradiction-analysis.ts'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { disposeTrackedContexts, trackContext } from './context-lifecycle.ts'

afterEach(disposeTrackedContexts)

const signal = new AbortController().signal

const SOURCE = '本方案增大预紧力以提升结构稳定性，但预紧力增大后装配耗时明显增加，产线节拍下降。'
const SOURCE_PHYSICAL = '本方案中，焊接温度既要足够高以保证熔深，又要足够低以避免热损伤。'
const SOURCE_MIXED = `${SOURCE}${SOURCE_PHYSICAL}`
const PHYSICAL_EVIDENCE = '焊接温度既要足够高以保证熔深，又要足够低以避免热损伤'

/** 随包矩阵中 improving=3、worsening=1 有推荐原理（8/15/29/34）；此处只用它的存在性。 */
const RECOMMENDED_CELL = { improving: 3, worsening: 1 }

/** 分离原理的名称与说明取自随包资产，避免在测试里硬编码英文文案。 */
const SEPARATIONS = loadSeparations().map(separation => ({
  id: separation.id,
  name: separation.name,
  description: separation.description,
  signals: [...separation.signals],
}))
const TIME_SEPARATION = SEPARATIONS.find(separation => separation.id === 'time')!

/** 回放固定文本的假端口。 */
function jsonModel(json: string): PatentModelPort {
  return {
    stream: async function* () {
      yield { type: 'delta' as const, text: json }
      yield { type: 'done' as const }
    },
  }
}

/** 按调用顺序回放多段文本的假端口；记录每次请求。 */
function sequenceModel(replies: readonly string[]): PatentModelPort & { requests: PatentModelRequest[] } {
  const requests: PatentModelRequest[] = []
  let index = 0
  return {
    requests,
    async *stream(request: PatentModelRequest): AsyncIterable<PatentModelEvent> {
      requests.push(request)
      const reply = replies[Math.min(index, replies.length - 1)] ?? '{}'
      index += 1
      yield { type: 'delta' as const, text: reply }
      yield { type: 'done' as const }
    },
  }
}

async function ctxWith(...tools: ToolDefinition[]): Promise<Context> {
  const ctx = trackContext(new Context())
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  for (const t of tools) ctx.tools.register(t)
  return ctx
}

function execute(ctx: Context, name: string, args: unknown, label: string) {
  return executeToolFixture(ctx, { signal, callId: ToolCallId(label), name, arguments: args })
}

function text(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(b => b.type === 'text').map(b => b.text ?? '').join('')
}

/** 找一个非对角且矩阵为空缺的格。 */
function findGapCell(): { improving: number; worsening: number } {
  const matrix = loadMatrix()
  for (let worsening = 1; worsening <= 39; worsening += 1) {
    for (let improving = 1; improving <= 39; improving += 1) {
      if (improving === worsening) continue
      if ((matrix[worsening - 1]?.[improving - 1] ?? []).length === 0) return { improving, worsening }
    }
  }
  throw new Error('矩阵中没有非对角空格')
}

/** 阶段一的矛盾 JSON：不带方案方向。 */
function technicalStage(improving: number, worsening: number): string {
  return JSON.stringify({
    contradictions: [{
      improving,
      worsening,
      statement: '提升结构稳定性同时牺牲节拍',
      evidence: '增大预紧力以提升结构稳定性',
    }],
  })
}

function physicalStage(): string {
  return JSON.stringify({
    physical_contradictions: [{
      parameter: 17,
      demand_a: '焊接温度要高以保证熔深',
      demand_b: '焊接温度要低以避免热损伤',
      statement: '焊接温度既高又低',
      evidence: PHYSICAL_EVIDENCE,
    }],
  })
}

function physicalJson(
  id: string,
  solutionDirections: Array<{ text: string; separationId?: string }>,
) {
  return {
    id,
    parameter: { number: 17, name: '温度' },
    demands: ['焊接温度要高以保证熔深', '焊接温度要低以避免热损伤'],
    statement: `${id} 的物理矛盾`,
    evidence: PHYSICAL_EVIDENCE,
    separations: SEPARATIONS,
    solutionDirections,
  }
}

describe('triz_contradiction_analysis', () => {
  it('两阶段：先识别矛盾，再按原理生成方向并折出候选', async () => {
    const stage1 = JSON.stringify({
      contradictions: [{
        improving: RECOMMENDED_CELL.improving,
        worsening: RECOMMENDED_CELL.worsening,
        statement: '提升结构稳定性同时牺牲节拍',
        evidence: '增大预紧力以提升结构稳定性',
      }],
      physical_contradictions: [{
        parameter: 17,
        demand_a: '焊接温度要高以保证熔深',
        demand_b: '焊接温度要低以避免热损伤',
        statement: '焊接温度既高又低',
        evidence: PHYSICAL_EVIDENCE,
      }],
      parameter_gaps: [{ parameter: 17, missing: ['target-value', 'unit'], detail: '只写焊接，未给温度范围' }],
      unmapped: [{ statement: '提高客户满意度', reason: '非工程参数' }],
    })
    const stage2 = JSON.stringify({
      directions: [
        { contradiction_id: 'C1', text: '预紧力改为分组可调' },
        { contradiction_id: 'P1', text: '预热后快速升温', separation_id: 'time' },
      ],
    })
    const model = sequenceModel([stage1, stage2])
    const ctx = await ctxWith(createTrizContradictionAnalysisTool({ model }))
    const result = await execute(ctx, 'triz_contradiction_analysis', { text: SOURCE_MIXED }, 'tca-both')

    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    expect(model.requests).toHaveLength(2)
    expect(model.requests[1]!.messages[0]!.content).toContain('C1')
    expect(model.requests[1]!.messages[0]!.content).toContain('P1')

    const out = text(result)
    expect(out).toContain('技术矛盾 1 条')
    expect(out).toContain('物理矛盾 1 条')
    expect(out).toContain('候选 PFIE 单元 2 条（原理支撑 1、分离原理支撑 1）')
    expect(out).toContain('未折出候选 0 条（矩阵空缺 0、未选定分离原理 0）')
    expect(out).toContain('分离原理图例：')
    expect(out).toContain(`预热后快速升温（${TIME_SEPARATION.name}）`)
    expect(out).toContain(`所依分离原理：${TIME_SEPARATION.name}`)
    expect(out).toContain('- K1 ← C1')
    expect(out).toContain('- K2 ← P1')
    expect(out).toContain('温度（17）：缺目标值、缺单位 —— 只写焊接，未给温度范围')
    expect(out).toContain('提高客户满意度 —— 非工程参数')

    const value = (
      result as {
        value?: {
          physical_contradictions?: Array<{ id: string; separations?: unknown[] }>
          parameter_gaps?: unknown[]
          unmapped?: unknown[]
          direction_generation?: { status: string; dropped: number }
          candidate_units?: Array<{
            id: string
            contradictionId: string
            principles?: unknown[]
            separations?: Array<{ id: string }>
            feature: string
            status: string
          }>
          candidate_skips?: unknown[]
        }
      }
    ).value
    expect(value?.direction_generation).toEqual({ status: 'ok', dropped: 0 })
    expect(value?.physical_contradictions).toHaveLength(1)
    expect(value?.parameter_gaps).toHaveLength(1)
    expect(value?.unmapped).toHaveLength(1)
    expect(value?.candidate_skips).toEqual([])
    expect(value?.candidate_units).toHaveLength(2)
    expect(value?.candidate_units?.[0]).toMatchObject({
      id: 'K1',
      contradictionId: 'C1',
      feature: '预紧力改为分组可调',
      status: 'pending-inventor-confirmation',
    })
    expect(value?.candidate_units?.[0]?.principles?.length).toBeGreaterThan(0)
    expect(value?.candidate_units?.[0]?.separations).toEqual([])
    expect(value?.candidate_units?.[1]?.principles).toEqual([])
    expect(value?.candidate_units?.[1]?.separations?.map(separation => separation.id)).toEqual(['time'])
  })

  it('没有矛盾时跳过第二阶段，只调用一次模型', async () => {
    const model = sequenceModel([JSON.stringify({ contradictions: [], physical_contradictions: [] })])
    const ctx = await ctxWith(createTrizContradictionAnalysisTool({ model }))
    const result = await execute(ctx, 'triz_contradiction_analysis', { text: SOURCE }, 'tca-skip')

    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    expect(model.requests).toHaveLength(1)
    expect(text(result)).toContain('技术矛盾 0 条')

    const value = (result as { value?: { direction_generation?: { status: string; dropped: number } } }).value
    expect(value?.direction_generation).toEqual({ status: 'skipped', dropped: 0 })
  })

  it('第二阶段失败时保留矛盾与缺口，候选为空并报告失败', async () => {
    const model = sequenceModel([technicalStage(RECOMMENDED_CELL.improving, RECOMMENDED_CELL.worsening), '不是 JSON'])
    const ctx = await ctxWith(createTrizContradictionAnalysisTool({ model }))
    const result = await execute(ctx, 'triz_contradiction_analysis', { text: SOURCE }, 'tca-direction-fail')

    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    expect(model.requests).toHaveLength(2)
    const out = text(result)
    expect(out).toContain('技术矛盾 1 条')
    expect(out).toContain('方案方向生成失败：模型输出不是可解析的 JSON 对象；矛盾与缺口仍可用。')
    expect(out).toContain('候选 PFIE 单元 0 条')

    const value = (
      result as {
        value?: {
          direction_generation?: { status: string; dropped: number; message?: string }
          candidate_units?: unknown[]
        }
      }
    ).value
    expect(value?.direction_generation?.status).toBe('failed')
    expect(value?.direction_generation?.message).toContain('JSON')
    expect(value?.candidate_units).toEqual([])
  })

  it('第二阶段取消时返回 tool_aborted', async () => {
    const controller = new AbortController()
    let calls = 0
    const model: PatentModelPort = {
      stream: async function* () {
        calls += 1
        if (calls === 1) {
          yield { type: 'delta' as const, text: technicalStage(RECOMMENDED_CELL.improving, RECOMMENDED_CELL.worsening) }
          yield { type: 'done' as const }
          return
        }
        controller.abort()
        yield { type: 'delta' as const, text: '{"directions":[]}' }
        yield { type: 'done' as const }
      },
    }
    const tool = createTrizContradictionAnalysisTool({ model })
    await expect(tool.execute({ text: SOURCE }, { signal: controller.signal } as never))
      .rejects.toMatchObject({ code: 'tool_aborted' })
  })

  it('物理矛盾方向未选定分离原理 → 不折候选，计入 candidate_skips', async () => {
    const stage2 = JSON.stringify({
      directions: [{ contradiction_id: 'P1', text: '换一种焊接工艺' }],
    })
    const model = sequenceModel([physicalStage(), stage2])
    const ctx = await ctxWith(createTrizContradictionAnalysisTool({ model }))
    const result = await execute(ctx, 'triz_contradiction_analysis', { text: SOURCE_PHYSICAL }, 'tca-physical-skip')

    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    const out = text(result)
    expect(out).toContain('- P1：1 条方案方向未选定分离原理，未折出候选')
    expect(out).toContain('换一种焊接工艺（未选定分离原理）')

    const value = (result as { value?: { candidate_units?: unknown[]; candidate_skips?: unknown[] } }).value
    expect(value?.candidate_units).toEqual([])
    expect(value?.candidate_skips).toEqual([{ contradictionId: 'P1', matrixStatus: 'physical', directionCount: 1 }])
  })

  it('旧对角格技术矛盾没有分离选择 → 不折候选，计入 candidate_skips', async () => {
    const stage1 = JSON.stringify({
      contradictions: [{
        improving: 5, worsening: 5,
        statement: '既想要节拍又想要稳定性',
        evidence: '产线节拍下降',
      }],
    })
    const stage2 = JSON.stringify({ directions: [{ contradiction_id: 'C1', text: '分时段切换预紧力档位' }] })
    const model = sequenceModel([stage1, stage2])
    const ctx = await ctxWith(createTrizContradictionAnalysisTool({ model }))
    const result = await execute(ctx, 'triz_contradiction_analysis', { text: SOURCE }, 'tca-diagonal')

    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    expect(text(result)).toContain('- C1：1 条方案方向未选定分离原理，未折出候选')

    const value = (result as { value?: { candidate_units?: unknown[]; candidate_skips?: unknown[] } }).value
    expect(value?.candidate_units).toEqual([])
    expect(value?.candidate_skips).toEqual([{ contradictionId: 'C1', matrixStatus: 'physical', directionCount: 1 }])
  })

  it('矩阵转录空缺仍按无推荐原理记入 candidate_skips', async () => {
    const cell = findGapCell()
    const stage1 = JSON.stringify({
      contradictions: [{
        improving: cell.improving,
        worsening: cell.worsening,
        statement: '矩阵空缺',
        evidence: '增大预紧力',
      }],
    })
    const stage2 = JSON.stringify({ directions: [{ contradiction_id: 'C1', text: '方向甲' }] })
    const model = sequenceModel([stage1, stage2])
    const ctx = await ctxWith(createTrizContradictionAnalysisTool({ model }))
    const result = await execute(ctx, 'triz_contradiction_analysis', { text: SOURCE }, 'tca-gap')

    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    expect(text(result)).toContain('未折出候选 1 条（矩阵空缺 1、未选定分离原理 0）')
    expect(text(result)).toContain('无推荐原理可依（矩阵转录空缺（无推荐原理））')
  })

  it('转交 exec.signal；调用中取消时返回 tool_aborted 而不是失败结果', async () => {
    const controller = new AbortController()
    const seen: (AbortSignal | undefined)[] = []
    const model: PatentModelPort = {
      stream: async function* (_request, signal) {
        seen.push(signal)
        controller.abort()
        yield { type: 'delta' as const, text: '{}' }
        yield { type: 'done' as const }
      },
    }
    const tool = createTrizContradictionAnalysisTool({ model })
    await expect(tool.execute({ text: SOURCE }, { signal: controller.signal } as never))
      .rejects.toMatchObject({ code: 'tool_aborted' })
    expect(seen[0]).toBe(controller.signal)
  })

  it('text 为空 → 输入错误，不调用模型', async () => {
    const ctx = await ctxWith(createTrizContradictionAnalysisTool({ model: jsonModel('{}') }))
    const result = await execute(ctx, 'triz_contradiction_analysis', { text: '   ' }, 'tca-2')

    expect(result.isError).toBe(true)
    expect(text(result)).toContain('text 为空')
  })

  it('未注入模型端口 → setup_required', async () => {
    const ctx = await ctxWith(createTrizContradictionAnalysisTool())
    const result = await execute(ctx, 'triz_contradiction_analysis', { text: SOURCE }, 'tca-3')

    expect(result.isError).toBe(true)
    expect(text(result)).toContain('未配置 LLM')
  })

  it('模型输出不是 JSON → 执行失败并带原因', async () => {
    const ctx = await ctxWith(createTrizContradictionAnalysisTool({ model: jsonModel('不是 JSON') }))
    const result = await execute(ctx, 'triz_contradiction_analysis', { text: SOURCE }, 'tca-4')

    expect(result.isError).toBe(true)
    expect(text(result)).toContain('JSON')
  })

  it('focus 参数同时进入识别与方向生成调用', async () => {
    const model = sequenceModel([
      technicalStage(RECOMMENDED_CELL.improving, RECOMMENDED_CELL.worsening),
      JSON.stringify({ directions: [{ contradiction_id: 'C1', text: '方向甲' }] }),
    ])
    const ctx = await ctxWith(createTrizContradictionAnalysisTool({ model }))
    const result = await execute(ctx, 'triz_contradiction_analysis', { text: SOURCE, focus: '节拍' }, 'tca-5')

    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    expect(text(result)).toContain('技术矛盾 1 条')
    expect(model.requests[0]!.messages[0]!.content).toContain('关注方向：节拍')
    expect(model.requests[1]!.messages[0]!.content).toContain('关注方向：节拍')
  })
})

describe('renderTrizContradictionAnalysis', () => {
  it('空产物渲染出明确的零结果说明', () => {
    const out = renderTrizContradictionAnalysis({
      contradictions: [],
      physical_contradictions: [],
      parameter_gaps: [],
      unmapped: [],
      dropped_for_evidence: 0,
      direction_generation: { status: 'skipped', dropped: 0 },
    })

    expect(out).toContain('技术矛盾 0 条')
    expect(out).toContain('物理矛盾 0 条')
    expect(out).toContain('候选 PFIE 单元 0 条（原理支撑 0、分离原理支撑 0）')
    expect(out).not.toContain('## 物理矛盾')
    expect(out).not.toContain('方案方向生成失败')
  })

  it('方向生成失败与未采纳方向渲染为摘要行', () => {
    const failed = renderTrizContradictionAnalysis({
      contradictions: [],
      physical_contradictions: [],
      parameter_gaps: [],
      unmapped: [],
      dropped_for_evidence: 0,
      direction_generation: { status: 'failed', dropped: 0, message: 'provider down' },
    })
    expect(failed).toContain('方案方向生成失败：provider down；矛盾与缺口仍可用。')

    const dropped = renderTrizContradictionAnalysis({
      contradictions: [],
      physical_contradictions: [],
      parameter_gaps: [],
      unmapped: [],
      dropped_for_evidence: 0,
      direction_generation: { status: 'ok', dropped: 2 },
    })
    expect(dropped).toContain('方案方向：已生成；未采纳 2 条。')

    const noMessage = renderTrizContradictionAnalysis({
      contradictions: [],
      physical_contradictions: [],
      parameter_gaps: [],
      unmapped: [],
      dropped_for_evidence: 0,
      direction_generation: { status: 'failed' },
    })
    expect(noMessage).toContain('方案方向生成失败：未知原因；矛盾与缺口仍可用。')

    const noDropped = renderTrizContradictionAnalysis({
      contradictions: [],
      physical_contradictions: [],
      parameter_gaps: [],
      unmapped: [],
      dropped_for_evidence: 0,
      direction_generation: { status: 'ok' },
    })
    expect(noDropped).not.toContain('方案方向：已生成')
  })

  it('非对象输入不抛错', () => {
    expect(renderTrizContradictionAnalysis(undefined)).toBe('triz_contradiction_analysis: 无结果')
  })

  it('矩阵空缺与旧对角格不给推荐原理', () => {
    const out = renderTrizContradictionAnalysis({
      contradictions: [
        { id: 'C1', improving: { number: 1, name: '运动物体重量' }, worsening: { number: 1, name: '运动物体重量' }, statement: 's', evidence: 'e', principles: [], separations: [TIME_SEPARATION], matrixStatus: 'physical', solutionDirections: [] },
        { id: 'C2', improving: { number: 2, name: '静止物体重量' }, worsening: { number: 3, name: '运动物体长度' }, statement: 's', evidence: 'e', principles: [], separations: [], matrixStatus: 'gap', solutionDirections: [] },
      ],
      physical_contradictions: [],
      parameter_gaps: [],
      unmapped: [],
      dropped_for_evidence: 0,
    })

    expect(out).toContain('对角格（经典矩阵无条目）')
    expect(out).toContain(`分离原理：${TIME_SEPARATION.name}`)
    expect(out).toContain('矩阵转录空缺（无推荐原理）')
    expect(out.match(/推荐原理：无（矩阵无条目或转录空缺）/g)).toHaveLength(2)
  })

  it('物理段图例只渲染一次，方向标注选中的分离原理', () => {
    const out = renderTrizContradictionAnalysis({
      contradictions: [],
      physical_contradictions: [
        physicalJson('P1', [
          { text: '预热后快速升温', separationId: 'time' },
          { text: '换一种焊接工艺' },
        ]),
        physicalJson('P2', [{ text: '局部加热', separationId: 'space' }]),
      ],
      parameter_gaps: [],
      unmapped: [],
      dropped_for_evidence: 0,
    })

    expect(out.match(/分离原理图例：/g)).toHaveLength(1)
    expect(out.match(new RegExp(TIME_SEPARATION.description, 'g'))).toHaveLength(1)
    expect(out).toContain(`预热后快速升温（${TIME_SEPARATION.name}）`)
    expect(out).toContain('换一种焊接工艺（未选定分离原理）')
    expect(out).toContain('- P1 参数「温度（17）」')
    expect(out).toContain('- P2 参数「温度（17）」')
    expect(out.indexOf('## 物理矛盾')).toBeLessThan(out.indexOf('## 候选 PFIE 单元'))
  })

  it('候选段按支撑类型渲染，兼容旧值没有 separations', () => {
    const out = renderTrizContradictionAnalysis({
      contradictions: [],
      physical_contradictions: [],
      parameter_gaps: [],
      unmapped: [],
      dropped_for_evidence: 0,
      candidate_units: [
        {
          id: 'K1', contradictionId: 'C1', problem: 'p', insight: 'i', feature: 'f', effect: 'e',
          principles: [{ number: 15, name: '动态性' }], separations: [],
          contradictionEvidence: 'ev', status: 'pending-inventor-confirmation',
        },
        {
          id: 'K2', contradictionId: 'P1', problem: 'p', insight: 'i', feature: 'f', effect: 'e',
          principles: [], separations: [TIME_SEPARATION],
          contradictionEvidence: 'ev', status: 'pending-inventor-confirmation',
        },
        {
          id: 'K3', contradictionId: 'P2', problem: 'p', insight: 'i', feature: 'f', effect: 'e',
          principles: [], separations: [],
          contradictionEvidence: 'ev', status: 'pending-inventor-confirmation',
        },
        {
          id: 'K4', contradictionId: 'P3', problem: 'p', insight: 'i', feature: 'f', effect: 'e',
          principles: [{ number: 1, name: '分割' }], separations: [TIME_SEPARATION],
          contradictionEvidence: 'ev', status: 'pending-inventor-confirmation',
        },
      ],
    })

    expect(out).toContain('所依原理：15 动态性')
    expect(out).toContain(`所依分离原理：${TIME_SEPARATION.name}`)
    const k3 = out.slice(out.indexOf('- K3'), out.indexOf('- K4'))
    expect(k3).not.toContain('所依')
    expect(out.match(/所依原理：/g)).toHaveLength(2)
    expect(out.match(/所依分离原理：/g)).toHaveLength(2)
  })

  it('旧候选值没有 separations 时只渲染原理行', () => {
    const out = renderTrizContradictionAnalysis({
      contradictions: [],
      physical_contradictions: [],
      parameter_gaps: [],
      unmapped: [],
      dropped_for_evidence: 0,
      candidate_units: [{
        id: 'K1', contradictionId: 'C1', problem: 'p', insight: 'i', feature: 'f', effect: 'e',
        principles: [{ number: 15, name: '动态性' }],
        contradictionEvidence: 'ev', status: 'pending-inventor-confirmation',
      }],
    })

    expect(out).toContain('所依原理：15 动态性')
    expect(out).not.toContain('所依分离原理')
  })

  it('摘要按支撑类型与 skip 来源计数', () => {
    const out = renderTrizContradictionAnalysis({
      contradictions: [
        { id: 'C1', improving: { number: 1, name: '运动物体重量' }, worsening: { number: 2, name: '静止物体重量' }, statement: 's', evidence: 'e', principles: [], separations: [], matrixStatus: 'gap', solutionDirections: [] },
      ],
      physical_contradictions: [],
      parameter_gaps: [],
      unmapped: [],
      dropped_for_evidence: 0,
      candidate_units: [
        { id: 'K1', contradictionId: 'C2', problem: 'p', insight: 'i', feature: 'f', effect: 'e', principles: [{ number: 15, name: '动态性' }], separations: [], contradictionEvidence: 'ev', status: 'pending-inventor-confirmation' },
        { id: 'K2', contradictionId: 'P1', problem: 'p', insight: 'i', feature: 'f', effect: 'e', principles: [], separations: [TIME_SEPARATION], contradictionEvidence: 'ev', status: 'pending-inventor-confirmation' },
      ],
      candidate_skips: [
        { contradictionId: 'C1', matrixStatus: 'gap', directionCount: 1 },
        { contradictionId: 'P2', matrixStatus: 'physical', directionCount: 1 },
      ],
    })

    expect(out).toContain('候选 PFIE 单元 2 条（原理支撑 1、分离原理支撑 1）')
    expect(out).toContain('未折出候选 2 条（矩阵空缺 1、未选定分离原理 1）')
    expect(out).toContain('- P2：1 条方案方向未选定分离原理，未折出候选')
  })

  it('物理段对缺失文案的分离原理与方向防御性渲染', () => {
    const out = renderTrizContradictionAnalysis({
      contradictions: [],
      physical_contradictions: [{
        id: 'P1',
        parameter: { number: 17, name: '温度' },
        demands: [],
        statement: 's',
        evidence: 'e',
        separations: [
          null,
          { id: '', name: '' },
          { id: 'x' },
          { id: 'y', name: 'Y', description: 'D', signals: ['s', ''] },
        ],
        solutionDirections: [
          { text: '用 x', separationId: 'x' },
          { text: '用 y', separationId: 'y' },
          { text: '', separationId: 'y' },
          '',
          null,
        ],
      }],
      parameter_gaps: [],
      unmapped: [],
      dropped_for_evidence: 0,
    })

    expect(out).toContain('两个相反要求未给出')
    expect(out).toContain('- x')
    expect(out).toContain('- Y — D Signals: s')
    expect(out).toContain('用 x（x）')
    expect(out).toContain('用 y（Y）')
    expect(out).not.toContain('未折出候选的方向：')
  })

  it('物理段对畸形条目防御性渲染，不抛错', () => {
    const out = renderTrizContradictionAnalysis({
      contradictions: [],
      physical_contradictions: [
        null,
        {
          id: 5,
          parameter: null,
          demands: ['只有一个要求'],
          statement: 7,
          evidence: 8,
          separations: null,
          solutionDirections: ['裸方向', null, { text: '' }, { text: '有id但不在表', separationId: 'missing' }],
        },
      ],
      parameter_gaps: [],
      unmapped: [],
      dropped_for_evidence: 0,
    })

    expect(out).toContain('参数「未命名参数」')
    expect(out).toContain('要求「只有一个要求」')
    expect(out).toContain('未折出候选的方向：')
    expect(out).toContain('裸方向（未选定分离原理）')
    expect(out).toContain('有id但不在表（未选定分离原理）')
  })

  it('renders malformed entries defensively without throwing', () => {
    const out = renderTrizContradictionAnalysis({
      contradictions: [
        null,
        {
          id: 5,
          improving: null,
          worsening: { name: '恶化参数' },
          statement: 7,
          evidence: 8,
          principles: [null, { number: 3 }, { name: '局部质量' }],
          matrixStatus: 'unknown-status',
          solutionDirections: ['候选方向', ''],
        },
      ],
      physical_contradictions: null,
      parameter_gaps: [null, { parameter: 7, missing: ['unknown-kind', ''], detail: '' }],
      unmapped: [null, { statement: '', reason: 'r' }, { statement: '模型自报', reason: '非工程参数' }],
      dropped_for_evidence: 'not-a-number',
      candidate_units: [
        null,
        {
          id: '',
          contradictionId: 9,
          problem: null,
          insight: 11,
          feature: 12,
          effect: 13,
          principles: [null, { number: 3 }, { name: '局部质量' }],
          separations: [null, { id: 'time' }],
          contradictionEvidence: 14,
          status: 'confirmed',
        },
      ],
      candidate_skips: [null, { contradictionId: 'C7', matrixStatus: 'unknown-status', directionCount: 'x' }],
    })

    expect(out).toContain('C2 改善「未命名参数」↔ 恶化「恶化参数」｜unknown-status')
    expect(out).toContain('推荐原理：3；局部质量')
    expect(out).toContain('候选方案方向：')
    expect(out).toContain('- 未命名参数：unknown-kind')
    expect(out).toContain('证据未定位丢弃 0 条')
    expect(out).toContain('## 未采纳')
    expect(out).toContain('模型自报 —— 非工程参数')
    expect(out).toContain('- K2 ← ')
    expect(out).toContain('  - 所依原理：3；局部质量')
    expect(out).toContain('  - 所依分离原理：time')
    expect(out).toContain('- C7：0 条方案方向无推荐原理可依（unknown-status），未折出候选')
  })
})
