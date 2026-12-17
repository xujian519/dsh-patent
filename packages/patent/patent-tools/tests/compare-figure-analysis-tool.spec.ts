import { describe, expect, it, afterEach } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import type { ToolDefinition, ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { createComparePatentFigureAnalysisTool } from '../src/tool/compare-patent-figure-analysis.ts'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { disposeTrackedContexts, trackContext } from './context-lifecycle.ts'

afterEach(disposeTrackedContexts)

const signal = new AbortController().signal

async function ctxWith(...tools: ToolDefinition[]): Promise<Context> {
  const ctx = trackContext(new Context())
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  for (const tool of tools) ctx.tools.register(tool)
  return ctx
}

function execute(ctx: Context, name: string, args: unknown, label: string) {
  return executeToolFixture(ctx, { signal, callId: ToolCallId(label), name, arguments: args })
}

function text(result: ToolExecutionResult): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text ?? '').join('')
}

/** 断言执行成功并取出规范化输出（spec 内按字面量结构继续断言）。 */
function valueOf(result: ToolExecutionResult): ToolValue {
  if (result.isError) throw new Error(`tool call failed: ${JSON.stringify(result.error)}`)
  return result.value as ToolValue
}

type ToolValue = {
  expectedCount: number
  actualCount: number
  findings: { check: string; ref: string; message: string }[]
  status: 'passed' | 'failed' | 'not_assessed' | 'not_applicable'
  summary: string
}

describe('compare_patent_figure_analysis', () => {
  it('一致时返回通过并渲染结论', async () => {
    const ctx = await ctxWith(createComparePatentFigureAnalysisTool())
    const result = await execute(ctx, 'compare_patent_figure_analysis', {
      expected: { figureType: 'flowchart', components: [{ refNumber: '10', name: '壳体' }] },
      analysis: { figureType: 'flowchart', components: [{ refNumber: '10', name: '壳体' }] },
    }, 'm1')
    const value = valueOf(result)
    expect(value.status).toBe('passed')
    expect(value.expectedCount).toBe(1)
    const rendered = text(result)
    expect(rendered).toContain('图文比对：期望 vs 识图')
    expect(rendered).toContain('图文比对通过')
  })

  it('有发现时逐条渲染，缺省名称按空串处理', async () => {
    const ctx = await ctxWith(createComparePatentFigureAnalysisTool())
    const result = await execute(ctx, 'compare_patent_figure_analysis', {
      expected: { components: [{ refNumber: '10', name: '壳体' }] },
      analysis: { components: [{ refNumber: '20' }, { refNumber: '10', name: '底座' }] },
    }, 'm2')
    const value = valueOf(result)
    expect(value.status).toBe('failed')
    expect(value.findings.map(finding => finding.check)).toEqual(['name-mismatch', 'unexpected-mark'])
    const rendered = text(result)
    expect(rendered).toContain('## 发现的问题')
    expect(rendered).toContain('[name-mismatch]')
    expect(rendered).toContain('[unexpected-mark]')
  })

  it('图型不符进入输出', async () => {
    const ctx = await ctxWith(createComparePatentFigureAnalysisTool())
    const result = await execute(ctx, 'compare_patent_figure_analysis', {
      expected: { figureType: 'flowchart', components: [] },
      analysis: { figureType: 'block_diagram', components: [] },
    }, 'm3')
    const value = valueOf(result)
    expect(value.findings[0]?.check).toBe('figure-type-mismatch')
    expect(value.summary).toContain('图型不符')
  })

  it('接受 analyze_patent_figure 的输出原样粘贴（含 kind 与 description）', async () => {
    // 识图结果的字段是 refNumber/name/kind/description；输入只列前两项时，
    // 原样粘贴会被 additionalProperties 拒绝，闭环在最后一步断掉。
    const ctx = await ctxWith(createComparePatentFigureAnalysisTool())
    const result = await execute(ctx, 'compare_patent_figure_analysis', {
      expected: { figureType: 'structure', components: [{ refNumber: '1', name: '壳体' }] },
      analysis: {
        figureType: 'structure',
        components: [{ refNumber: '1', name: '壳体', kind: 'mechanical', description: '外壳' }],
      },
    }, 'm5')
    expect(valueOf(result).status).toBe('passed')
  })

  it('carries figureNumber and relation fields through comparison', async () => {
    const ctx = await ctxWith(createComparePatentFigureAnalysisTool())
    const relations = [
      { source: '10', target: '20', kind: 'connects', direction: 'undirected' },
      { source: '10', target: '30', kind: 'connects', direction: 'undirected', figureNumber: 2 },
    ]
    const result = await execute(ctx, 'compare_patent_figure_analysis', {
      expected: {
        figureType: 'flowchart',
        figureNumber: 1,
        components: [{ refNumber: '10', name: '壳体' }, { refNumber: '20', name: '盖板' }, { refNumber: '30', name: '底座' }],
        relations,
      },
      analysis: {
        figureType: 'flowchart',
        figureNumber: 1,
        components: [{ refNumber: '10', name: '壳体' }, { refNumber: '20', name: '盖板' }, { refNumber: '30', name: '底座' }],
        relations,
      },
    }, 'm-relations')
    const value = valueOf(result)
    expect(value.status).toBe('passed')
    expect(JSON.stringify(value)).toContain('relationStatus')
  })

  it('两侧都空时返回未评估，不渲染通过结论', async () => {
    const ctx = await ctxWith(createComparePatentFigureAnalysisTool())
    const result = await execute(ctx, 'compare_patent_figure_analysis', {
      expected: { components: [] },
      analysis: { components: [] },
    }, 'm4')
    const value = valueOf(result)
    expect(value.status).toBe('not_assessed')
    expect(value.findings).toEqual([])
    const rendered = text(result)
    expect(rendered).toContain('未评估')
    expect(rendered).not.toContain('图文比对通过')
  })
})
