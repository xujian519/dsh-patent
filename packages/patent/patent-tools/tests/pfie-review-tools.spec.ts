import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import type { PatentModelPort } from '@deepseek-ai/dsh-patent-core'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createPfieCoreSummaryTool } from '../src/tool/pfie-core-summary.ts'
import { runPfieModelRequest } from '../src/tool/internal/pfie-tool.ts'
import { createPfieExploreTool } from '../src/tool/pfie-explore.ts'
import { createPfieRelationReviewTool } from '../src/tool/pfie-relation-review.ts'
import { Config } from '../src/config.ts'
import { disposeTrackedContexts, trackContext } from './context-lifecycle.ts'

afterEach(disposeTrackedContexts)

const signal = new AbortController().signal
const SOURCE = [
  '现有换热夹套受空间限制，换热效率不足。',
  '本方案在夹套内设置螺旋形通道，使换热介质沿螺旋路径流动。',
  '螺旋路径增加了有限空间内的有效换热行程，从而提高换热效率。',
].join('\n')
const TRIPLES = [{
  id: 'T1',
  problem: '有限空间内换热效率不足',
  insight: '用螺旋路径组织换热介质流动',
  features: ['夹套内设置螺旋形通道'],
  effects: ['提高有限空间内的换热效率'],
}]

function jsonModel(json: string, prompts: string[] = []): PatentModelPort {
  return {
    async *stream(request) {
      prompts.push(request.messages.map(message => message.content).join('\n'))
      yield { type: 'delta', text: json }
      yield { type: 'done' }
    },
  }
}

async function ctxWith(tool: ToolDefinition): Promise<Context> {
  const ctx = trackContext(new Context())
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  ctx.tools.register(tool)
  return ctx
}

function execute(ctx: Context, name: string, args: unknown, label: string) {
  return executeToolFixture(ctx, { signal, callId: ToolCallId(label), name, arguments: args })
}

function text(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text ?? '').join('')
}

describe('pfie_relation_review', () => {
  it('两个 PFIE 旁路工具默认关闭，显式配置后才注册', () => {
    expect(Config({}).pfieRelationReviewEnabled).toBe(false)
    expect(Config({}).pfieCoreSummaryEnabled).toBe(false)
    expect(Config({ pfieRelationReviewEnabled: true, pfieCoreSummaryEnabled: true })).toMatchObject({
      pfieRelationReviewEnabled: true,
      pfieCoreSummaryEnabled: true,
    })
    expect(Config({}).pfieExplorationEnabled).toBe(false)
    expect(Config({ pfieExplorationEnabled: true }).pfieExplorationEnabled).toBe(true)
  })

  it('返回带版本、覆盖与原文支持的只读判断', async () => {
    const prompts: string[] = []
    const model = jsonModel(JSON.stringify({
      findings: [
        {
          unit_id: 'T1',
          relation: 'insight-realizes-solution',
          verdict: 'supported',
          reason: '螺旋路径由螺旋形通道实现。',
          support: ['本方案在夹套内设置螺旋形通道，使换热介质沿螺旋路径流动。'],
        },
        {
          unit_id: 'T1',
          relation: 'solution-addresses-problem',
          verdict: 'uncertain',
          reason: '材料没有直接说明空间限制与该结构之间的定量关系。',
          support: [],
        },
        {
          unit_id: 'T1',
          relation: 'solution-produces-effect',
          verdict: 'supported',
          reason: '螺旋路径延长有效行程。',
          support: ['螺旋路径增加了有限空间内的有效换热行程，从而提高换热效率。'],
        },
      ],
    }), prompts)
    const ctx = await ctxWith(createPfieRelationReviewTool({ model }))
    const result = await execute(ctx, 'pfie_relation_review', {
      text: SOURCE,
      pfe_triples: TRIPLES,
    }, 'pfie-relations')

    if (result.isError) throw new Error(JSON.stringify(result))
    expect(result.isError).toBe(false)
    expect(prompts[0]).toContain('一个 PFIE 节点的 features 数组整体表示 Solution')
    expect(prompts[0]).toContain('T1')
    expect(text(result)).toContain('请求 1/1 个节点，完整审查 1 个')
    expect(text(result)).toContain('solution-addresses-problem · uncertain')
    const value = (result as { value?: { schema_version?: number; coverage?: { reviewedUnits?: number } } }).value
    expect(value?.schema_version).toBe(1)
    expect(value?.coverage?.reviewedUnits).toBe(1)
  })

  it('非法 PFIE 输入在调用模型前失败', async () => {
    const prompts: string[] = []
    const ctx = await ctxWith(createPfieRelationReviewTool({ model: jsonModel('{}', prompts) }))
    const result = await execute(ctx, 'pfie_relation_review', {
      text: SOURCE,
      pfe_triples: [{ id: 'T1', problem: '问题', features: 'not-an-array', effects: [] }],
    }, 'pfie-bad-input')
    expect(result.isError).toBe(true)
    expect(prompts).toHaveLength(0)
  })

  it('调用方取消保留标准 ABORTED 错误身份', async () => {
    let started!: () => void
    const streamStarted = new Promise<void>((resolve) => { started = resolve })
    const model: PatentModelPort = {
      async *stream(_request, signal) {
        started()
        await new Promise<void>((resolve) => {
          signal?.addEventListener('abort', () => { resolve() }, { once: true })
        })
        throw signal?.reason
      },
    }
    const controller = new AbortController()
    const ctx = await ctxWith(createPfieRelationReviewTool({ model }))
    const pending = executeToolFixture(ctx, {
      signal: controller.signal,
      callId: ToolCallId('pfie-relations-abort'),
      name: 'pfie_relation_review',
      arguments: { text: SOURCE, pfe_triples: TRIPLES },
    })
    await streamStarted
    controller.abort(new DOMException('cancelled by test', 'AbortError'))
    await expect(pending).resolves.toMatchObject({
      isError: true,
      error: { info: { name: 'AbortError', code: 'ABORTED' } },
    })
  })

  it('模型端口自行中止时返回可路由的 tool_aborted', async () => {
    const model: PatentModelPort = {
      async *stream() {
        throw new DOMException('provider cancelled', 'AbortError')
      },
    }
    const ctx = await ctxWith(createPfieRelationReviewTool({ model }))
    const result = await execute(ctx, 'pfie_relation_review', {
      text: SOURCE,
      pfe_triples: TRIPLES,
    }, 'pfie-relations-provider-abort')
    expect(result).toMatchObject({
      isError: true,
      error: { info: { code: 'tool_aborted' } },
    })
  })
})

describe('pfie_core_summary', () => {
  it('每个根一份摘要，并由程序绑定 PFIE 版本', async () => {
    const model = jsonModel(JSON.stringify({
      cores: [{
        root_id: 'T1',
        core_problem: {
          status: 'supported',
          text: '有限空间内换热效率不足',
          source_unit_ids: ['T1'],
          support: ['现有换热夹套受空间限制，换热效率不足。'],
        },
        core_insight: {
          status: 'supported',
          text: '用螺旋路径组织流动',
          source_unit_ids: ['T1'],
          support: ['本方案在夹套内设置螺旋形通道，使换热介质沿螺旋路径流动。'],
        },
        core_solution: {
          status: 'supported',
          text: '在夹套内设置螺旋形通道',
          source_unit_ids: ['T1'],
          support: ['本方案在夹套内设置螺旋形通道，使换热介质沿螺旋路径流动。'],
        },
        core_effect: {
          status: 'supported',
          text: '提高换热效率',
          source_unit_ids: ['T1'],
          support: ['螺旋路径增加了有限空间内的有效换热行程，从而提高换热效率。'],
        },
      }],
    }))
    const ctx = await ctxWith(createPfieCoreSummaryTool({ model }))
    const result = await execute(ctx, 'pfie_core_summary', {
      text: SOURCE,
      pfe_triples: TRIPLES,
    }, 'pfie-core')

    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    expect(text(result)).toContain('1 个顶层构思')
    expect(text(result)).toContain('来源节点：T1')
    const value = (result as { value?: { views?: Array<{ pfeDigest?: string }> } }).value
    expect(value?.views?.[0]?.pfeDigest).toMatch(/^[0-9a-f]{64}$/)
  })

  it('没有依据的字段只显示为待确认建议', async () => {
    const quote = '本方案在夹套内设置螺旋形通道，使换热介质沿螺旋路径流动。'
    const field = {
      status: 'supported',
      text: '已确认内容',
      source_unit_ids: ['T1'],
      support: [quote],
    }
    const model = jsonModel(JSON.stringify({
      cores: [{
        root_id: 'T1',
        core_problem: field,
        core_insight: { status: 'uncertain', suggestion: '模型推测的机制' },
        core_solution: field,
        core_effect: field,
      }],
    }))
    const ctx = await ctxWith(createPfieCoreSummaryTool({ model }))
    const result = await execute(ctx, 'pfie_core_summary', {
      text: SOURCE,
      pfe_triples: TRIPLES,
    }, 'pfie-core-uncertain')
    expect(result.isError).toBe(false)
    expect(text(result)).toContain('发明认知：待确认（模型建议：模型推测的机制）')
  })
})

describe('pfie_explore', () => {
  it('按操作符产生待确认候选，明确与事实层隔离', async () => {
    const prompts: string[] = []
    const model = jsonModel(JSON.stringify({
      candidates: [{
        source_unit_id: 'T1',
        operator: 'extend',
        problem: '有限空间内换热效率不足',
        insight: '改变流道组织以延长有效路径',
        features: ['在夹套内设置螺旋导流结构'],
        effects: ['提高换热效率'],
        rationale: '把现有流动路径组织扩展为替代结构。',
        references: ['T1'],
        support: [],
      }],
    }), prompts)
    const ctx = await ctxWith(createPfieExploreTool({ model }))
    const result = await execute(ctx, 'pfie_explore', {
      text: SOURCE,
      pfe_triples: TRIPLES,
      source_unit_id: 'T1',
      operator: 'extend',
    }, 'pfie-explore')

    if (result.isError) throw new Error(JSON.stringify(result))
    expect(result.isError).toBe(false)
    expect(prompts[0]).toContain('WHAT NEXT：')
    expect(text(result)).toContain('pending-inventor-confirmation')
    expect(text(result)).toContain('不得写入 pfe_triples')
    const value = (result as { value?: { candidates?: Array<{ status?: string; id?: string }> } }).value
    expect(value?.candidates?.[0]).toMatchObject({
      id: 'C1',
      status: 'pending-inventor-confirmation',
    })
  })

  it('未知来源在调用模型前失败', async () => {
    const prompts: string[] = []
    const ctx = await ctxWith(createPfieExploreTool({ model: jsonModel('{}', prompts) }))
    const result = await execute(ctx, 'pfie_explore', {
      text: SOURCE,
      pfe_triples: TRIPLES,
      source_unit_id: 'T9',
      operator: 'clarify',
    }, 'pfie-explore-bad-source')
    expect(result.isError).toBe(true)
    expect(prompts).toHaveLength(0)
  })

  it('候选缺省内容字段时只输出给出字段，并保留可定位的原文支持', async () => {
    const model = jsonModel(JSON.stringify({
      candidates: [
        {
          source_unit_id: 'T1',
          operator: 'clarify',
          problem: '只澄清问题',
          rationale: '仅有问题。',
          support: [],
        },
        {
          source_unit_id: 'T1',
          operator: 'decompose',
          features: ['只有候选特征'],
          rationale: '仅有特征。',
          support: ['本方案在夹套内设置螺旋形通道，使换热介质沿螺旋路径流动。'],
        },
        {
          source_unit_id: 'T1',
          operator: 'evaluate',
          effects: ['只有候选效果'],
          rationale: '仅有影响。',
          support: [],
        },
      ],
    }))
    const ctx = await ctxWith(createPfieExploreTool({ model }))
    const result = await execute(ctx, 'pfie_explore', {
      text: SOURCE,
      pfe_triples: TRIPLES,
      source_unit_id: 'T1',
      operator: 'clarify',
    }, 'pfie-explore-minimal-fields')
    expect(result.isError).toBe(false)
    const value = (result as { value?: { candidates?: Array<Record<string, unknown>> } }).value
    expect(value?.candidates?.[0]).not.toHaveProperty('insight')
    expect(value?.candidates?.[0]).not.toHaveProperty('features')
    expect(value?.candidates?.[0]).not.toHaveProperty('effects')
    expect(value?.candidates?.[1]).not.toHaveProperty('problem')
    expect(text(result)).toContain('原文支持：本方案在夹套内设置螺旋形通道')
    expect(text(result)).toContain('原文支持：无（属于模型建议）')
  })
})

describe('PFIE 工具输入边界与渲染回退', () => {
  function renderText(blocks: Array<{ type: string; text?: string }>): string {
    return blocks.filter(block => block.type === 'text').map(block => block.text ?? '').join('')
  }

  it('显式节点列表与上限传入关系审查', async () => {
    const model = jsonModel(JSON.stringify({ findings: [] }))
    const ctx = await ctxWith(createPfieRelationReviewTool({ model }))
    const result = await execute(ctx, 'pfie_relation_review', {
      text: SOURCE,
      pfe_triples: TRIPLES,
      unit_ids: ['T1'],
      max_units: 1,
    }, 'pfie-relations-scoped')
    expect(result.isError).toBe(false)
    const value = (result as { value?: { coverage?: { requestedUnits?: number } } }).value
    expect(value?.coverage?.requestedUnits).toBe(1)
  })

  it('空原文与未配置模型时在调用模型前失败', async () => {
    const ctx = await ctxWith(createPfieCoreSummaryTool())
    const emptyText = await execute(ctx, 'pfie_core_summary', {
      text: '   ',
      pfe_triples: TRIPLES,
    }, 'pfie-core-empty-text')
    expect(emptyText).toMatchObject({ isError: true, error: { info: { code: 'invalid_tool_input' } } })
    const missingModel = await execute(ctx, 'pfie_core_summary', {
      text: SOURCE,
      pfe_triples: TRIPLES,
    }, 'pfie-core-no-model')
    expect(missingModel).toMatchObject({ isError: true, error: { info: { code: 'setup_required' } } })
  })

  it('模型抛出非取消错误时保留原始失败', async () => {
    const model: PatentModelPort = {
      async *stream() {
        throw new Error('provider boom')
      },
    }
    const ctx = await ctxWith(createPfieCoreSummaryTool({ model }))
    const result = await execute(ctx, 'pfie_core_summary', {
      text: SOURCE,
      pfe_triples: TRIPLES,
    }, 'pfie-core-provider-error')
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result)).toContain('provider boom')
  })

  it('核心摘要中不确定且无建议的字段回退为待确认', async () => {
    const model = jsonModel(JSON.stringify({
      cores: [{
        root_id: 'T1',
        core_problem: {
          status: 'supported',
          text: '问题',
          source_unit_ids: ['T1'],
          support: ['现有换热夹套受空间限制，换热效率不足。'],
        },
        core_insight: { status: 'uncertain' },
        core_solution: {
          status: 'supported',
          text: '方案',
          source_unit_ids: ['T1'],
          support: ['本方案在夹套内设置螺旋形通道，使换热介质沿螺旋路径流动。'],
        },
        core_effect: {
          status: 'supported',
          text: '效果',
          source_unit_ids: ['T1'],
          support: ['螺旋路径增加了有限空间内的有效换热行程，从而提高换热效率。'],
        },
      }],
    }))
    const ctx = await ctxWith(createPfieCoreSummaryTool({ model }))
    const result = await execute(ctx, 'pfie_core_summary', {
      text: SOURCE,
      pfe_triples: TRIPLES,
    }, 'pfie-core-uncertain-no-suggestion')
    expect(result.isError).toBe(false)
    expect(text(result)).toContain('发明认知：待确认')
    const value = (result as { value?: { views?: Array<{ coreInsight?: Record<string, unknown> }> } }).value
    expect(value?.views?.[0]?.coreInsight).toEqual({ status: 'uncertain' })
  })

  it('核心摘要渲染缺省字段与引用时回退为空文本', () => {
    const tool = createPfieCoreSummaryTool()
    const rendered = renderText(tool.output.render({}, {
      schema_version: 1,
      views: [
        'not-a-view',
        {
          rootId: 123,
          derivedFromUnitIds: 'not-an-array',
          coreProblem: 'not-a-field',
          coreInsight: { status: 'uncertain' },
          coreSolutionPrinciple: { status: 'supported', text: 5, sourceUnitIds: 'bad', support: [null, {}] },
          coreEffect: { status: 'supported', text: '效果', sourceUnitIds: ['T1'], support: [{ quote: '原文' }] },
        },
      ],
    }))
    expect(rendered).toContain('- 问题：待确认')
    expect(rendered).toContain('- 发明认知：待确认')
    expect(rendered).toContain('- 方案原理：')
    expect(rendered).toContain('- 依据节点：')
    expect(rendered).toContain('- 原文支持：原文')
  })

  it('探索候选渲染缺省字段并区分有无原文支持', () => {
    const tool = createPfieExploreTool()
    const rendered = renderText(tool.output.render({}, {
      schema_version: 1,
      candidates: [
        'not-a-candidate',
        { id: 1, operator: null, sourceUnitId: [], rationale: false },
        {
          id: 'C2',
          operator: 'extend',
          sourceUnitId: 'T1',
          rationale: '扩展',
          problem: '问题',
          insight: '认知',
          features: ['特征'],
          effects: ['效果'],
          support: [{ quote: '原文' }],
        },
      ],
    }))
    expect(rendered).toContain('##  ·  · 来源 ')
    expect(rendered).toContain('- 理由：')
    expect(rendered).toContain('- 原文支持：无（属于模型建议）')
    expect(rendered).toContain('- 问题：问题')
    expect(rendered).toContain('- 发明认知：认知')
    expect(rendered).toContain('- 候选特征：特征')
    expect(rendered).toContain('- 候选效果：效果')
    expect(rendered).toContain('- 原文支持：原文')
  })

  it('关系审查渲染缺省覆盖与判断字段时回退', () => {
    const tool = createPfieRelationReviewTool()
    const rendered = renderText(tool.output.render({}, {
      schema_version: 1,
      pfe_digest: 'a',
      source_digest: 'b',
      findings: [
        'not-a-finding',
        { unitId: 5, relation: null, verdict: false, reason: 7, support: [null, {}] },
        {
          unitId: 'T1',
          relation: 'solution-addresses-problem',
          verdict: 'gap',
          reason: '缺口',
          support: [{ quote: '原文' }],
        },
      ],
    }))
    expect(rendered).toContain('支持 0，缺口 1，无法判断 2')
    expect(rendered).toContain('覆盖：请求 0/0 个节点，完整审查 0 个；无效支持 0 条')
    expect(rendered).toContain('-  ·  · uncertain：')
    expect(rendered).toContain('- T1 · solution-addresses-problem · gap：缺口')
    expect(rendered).toContain('  - 原文支持：原文')

    const noUncertain = renderText(tool.output.render({}, {
      schema_version: 1,
      pfe_digest: 'a',
      source_digest: 'b',
      findings: [{ unitId: 'T1', relation: 'r', verdict: 'supported', reason: 'x', support: [] }],
      coverage: {},
    }))
    expect(noUncertain).toContain('无法判断 0')
  })

  it('模型请求闭包抛出意外异常时原样传播', async () => {
    const signal = new AbortController().signal
    await expect(runPfieModelRequest({ signal }, 'pfie_explore', async () => {
      throw new Error('unexpected failure')
    })).rejects.toThrow('unexpected failure')
  })
})
