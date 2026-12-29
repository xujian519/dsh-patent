import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { type PatentModelPort, type WorkflowStageResult } from '@deepseek-ai/dsh-patent-core'
import { runWorkflow } from '@deepseek-ai/dsh-patent-workflow'
import { PatentToolError } from '../src/error.ts'
import {
  createPatentWorkflowRunTool,
  renderWorkflowRun,
  type PatentWorkflowRunOutput,
} from '../src/tool/patent-workflow-run.ts'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { trackContext } from './context-lifecycle.ts'
import { exec, fakeModel, fakeSearch, toolExec, useSpecLifecycle } from './patent-workflow-run-support.ts'

useSpecLifecycle()

describe('patent_workflow_run', () => {
  it('registers under patent_workflow_run', () => {
    expect(createPatentWorkflowRunTool().name).toBe('patent_workflow_run')
  })

  it('returns ok=false for an unknown manifest with the catalog', async () => {
    const tool = createPatentWorkflowRunTool()
    const value = (await tool.execute({ manifestId: 'nope', input: 'x' }, exec)) as PatentWorkflowRunOutput
    expect(value.ok).toBe(false)
    expect(value.mode).toBe('manifest')
    expect(value.available).toEqual(expect.arrayContaining(['patent_disclosure_v1']))
  })

  it('throws setup_required without a model', async () => {
    const tool = createPatentWorkflowRunTool()
    await expect(
      tool.execute({ manifestId: 'patent_disclosure_v1', input: 'x' }, exec),
    ).rejects.toThrow('未提供模型客户端')
  })

  it('runs the disclosure manifest with injected model + search, pausing at review_gate', async () => {
    const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: fakeSearch })
    const value = (await tool.execute(
      { manifestId: 'patent_disclosure_v1', input: 'technical disclosure' },
      exec,
    )) as PatentWorkflowRunOutput
    expect(value.ok).toBe(true)
    expect(value.mode).toBe('manifest')
    expect(value.manifestId).toBe('patent_disclosure_v1')
    expect(value.interruptNote).toBeDefined()
    expect(value.interruptNote).toContain('review_gate')
    // 配对抽取按新协议接线：问题与发明认知同一次调用产出，三路抽取与 merge 都不降级。
    const stages = (value.stages ?? []) as WorkflowStageResult[]
    for (const stageId of ['extract_problem', 'extract_features', 'extract_effects', 'merge']) {
      expect(stages.find(stage => stage.stageId === stageId)?.degraded, stageId).toBe(false)
    }
    expect(stages.find(stage => stage.stageId === 'extract_problem')?.output).toContain('problem_insight')
  })

  it('附图分析 JSON 不符合 schema 时阶段降级，工作流不判完成', async () => {
    const tool = createPatentWorkflowRunTool({
      model: fakeModel(),
      search: fakeSearch,
      approveStageGates: true,
      approval: () => ({ policyOf: () => 'ask', request: async () => 'allowed-once' }),
    })
    const value = (await tool.execute(
      {
        manifestId: 'patent_disclosure_v1',
        input: 'technical disclosure',
        figureFiles: ['fig1.svg'],
      },
      toolExec(true),
    )) as PatentWorkflowRunOutput
    expect(value.interruptNote).toBeUndefined()
    const stages = (value.stages ?? []) as WorkflowStageResult[]
    const parse = stages.find(stage => stage.stageId === 'figure_analysis_parse')
    expect(parse?.degraded).toBe(true)
    expect(parse?.output).toContain('figure_analysis 不符合 schema')
    expect(value.degradedSteps).toContain('figure_analysis_parse')
    expect(value.completed).toBe(false)
  })

  it('runs the manifest through ctx.patentWorkflow and leaves event appending to it', async () => {
    const calls: string[] = []
    const appended: string[] = []
    const tool = createPatentWorkflowRunTool({
      model: fakeModel(),
      search: fakeSearch,
      workflow: () => ({
        appendPlanCompiledEvent: () => {},
        runWorkflow: async (manifest, ctx, executor, options) => {
          calls.push(manifest.id)
          return await runWorkflow(manifest, ctx, executor, options)
        },
      }),
    })
    const value = (await tool.execute(
      { manifestId: 'patent_disclosure_v1', input: 'technical disclosure' },
      toolExec(true, type => appended.push(type)),
    )) as PatentWorkflowRunOutput
    expect(value.ok).toBe(true)
    expect(calls).toEqual(['patent_disclosure_v1'])
    expect(appended).not.toContain('patent/workflow-run')
  })

  it('renders manifest and graph prose', () => {
    const manifest = renderWorkflowRun({
      ok: true,
      mode: 'manifest',
      manifestId: 'patent_disclosure_v1',
      completed: true,
      summary: '工作流 patent_disclosure_v1（技术交底书披露分析）: 1/1 阶段完成',
      stages: [{ stageId: 'extract', strategy: 'sub_agent', output: 'out', degraded: false, retries: 0, atom: 'extract' }],
      degradedSteps: [],
      persistNote: '持久化: 未启用（未提供 caseId）',
    })
    expect(manifest).toContain('patent_workflow_run(patent_disclosure_v1)')
    expect(manifest).toContain('- ✅ extract [atom:extract]: out')

    const graph = renderWorkflowRun({
      ok: true,
      mode: 'graph',
      manifestId: 'patent_novelty',
      graph: 'novelty',
      steps: 3,
      completed: false,
      summary: '',
      stages: [],
      degradedSteps: [],
      persistNote: '持久化: 未启用（未提供 caseId）',
      graphState: { rule_gate: { status: 'pass' }, novelty_report: 'report text' },
      graphDegraded: [],
      checkpointNote: '检查点: patent_novelty-0',
    })
    expect(graph).toContain('图引擎执行 3 超步')
    expect(graph).toContain('规则门 status: pass')
  })

  it('throws PatentToolError for setup and input failures', async () => {
    await expect(createPatentWorkflowRunTool().execute({ input: 'x' }, exec)).rejects.toThrow(PatentToolError)
  })

  it('hands a stage its declared upstream outputs and the separately supplied claims', async () => {
    const prompts: string[] = []
    const model: PatentModelPort = {
      stream: async function* (request) {
        prompts.push(request.messages.map(m => m.content).join('\n'))
        yield { type: 'delta', text: `产出${prompts.length}` }
        yield { type: 'done' }
      },
    }
    const tool = createPatentWorkflowRunTool({ model, search: async () => [] })
    const value = (await tool.execute(
      { manifestId: 'patent_novelty_v1', input: '交底书正文', claims: '1. 一种装置，其特征在于，包括壳体。' },
      exec,
    )) as PatentWorkflowRunOutput
    expect(value.ok).toBe(true)
    // 逐项对比阶段声明了 dispute-framing-refine/parse/search 等依赖，这些产出与权利要求材料都进提示词。
    const compare = prompts.find(p => p.includes('逐项对比技术特征与现有技术'))
    expect(compare).toBeDefined()
    expect(compare).toContain('## 上游阶段产出: dispute-framing-refine')
    expect(compare).toContain('## 上游阶段产出: parse')
    expect(compare).toContain('## 上游阶段产出: search')
    expect(compare).toContain('产出1')
    expect(compare).toContain('## 权利要求书（本次调用的 claims 参数）')
    expect(compare).toContain('1. 一种装置，其特征在于，包括壳体。')
    // parse 不是首个阶段：粗定位产出作为唯一的首轮上游进入提示词。
    const parse = prompts.find(p => p.includes('解析技术交底书'))
    expect(parse).toContain('## 上游阶段产出: dispute-framing')
    expect(parse).not.toContain('## 上游阶段产出: time_baseline')
  })

  it('renders graph edge cases and manifest prose', () => {
    // 运行期图状态可含 undefined 值，JsonValue 无法表达该键，故在类型合法的对象上挂载。
    const sparseState: Record<string, JsonValue> = {
      rule_gate: { status: 'pass' },
      payload: { a: 1 },
      long: '长'.repeat(90),
    }
    Object.defineProperty(sparseState, 'note', { value: undefined, enumerable: true })
    const sparse = renderWorkflowRun({
      ok: true,
      mode: 'graph',
      manifestId: 'patent_novelty',
      graph: 'novelty',
      completed: true,
      summary: '',
      stages: [],
      degradedSteps: [],
      graphState: sparseState,
      graphDegraded: [
        { severity: 'info', reason: 'no_model', message: '节点降级', stateKeys: ['x'] },
      ],
      checkpointNote: '检查点: patent_novelty-1',
      persistNote: '持久化: x',
      interruptNote: '⏸ 审批门暂停',
    })
    expect(sparse).toContain('完成状态: completed')
    expect(sparse).toContain('⚠️ 降级标记')
    expect(sparse).toContain('(空)')
    expect(sparse).toContain('payload')
    expect(sparse).toContain('长'.repeat(90).slice(0, 80))

    for (const graphState of [{}, { rule_gate: null }, { rule_gate: { status: 42 } }]) {
      const withoutGate = renderWorkflowRun({
        ok: true,
        mode: 'graph',
        manifestId: 'patent_novelty',
        graph: 'novelty',
        completed: true,
        summary: '',
        stages: [],
        degradedSteps: [],
        graphState,
        graphDegraded: [],
        checkpointNote: '检查点: 无',
      })
      expect(withoutGate).toContain('规则门 status: （未启用）')
    }

    const manifestWithInterrupt = renderWorkflowRun({
      ok: true,
      mode: 'manifest',
      manifestId: 'patent_disclosure_v1',
      completed: false,
      summary: 's',
      stages: [],
      degradedSteps: [],
      persistNote: '',
      interruptNote: '⏸ 审批门暂停',
    })
    expect(manifestWithInterrupt).toContain('⏸ 审批门暂停')

    const manifestBare = renderWorkflowRun({
      ok: true,
      mode: 'manifest',
      manifestId: 'patent_disclosure_v1',
      completed: true,
      summary: 's',
      stages: [],
      degradedSteps: [],
    })
    expect(manifestBare).toContain('完成状态: completed')

    const fallbacks = renderWorkflowRun({
      ok: true,
      mode: 'graph',
      manifestId: 'patent_novelty',
      graph: 'novelty',
      summary: '',
      stages: [],
      degradedSteps: [],
    })
    expect(fallbacks).toContain('（未启用）')
    expect(fallbacks).toContain('检查点: 无')
    expect(fallbacks).toContain('✅ 无降级')

    const failed = renderWorkflowRun({ ok: false, mode: 'manifest', manifestId: 'm', error: '坏' })
    expect(failed).toContain('坏')
    const bareFailed = renderWorkflowRun({ ok: false, mode: 'manifest', manifestId: 'm' })
    expect(bareFailed).toContain('失败')
  })

  it('renders through the registered tool', async () => {
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    ctx.tools.register(createPatentWorkflowRunTool())
    const signal = new AbortController().signal
    const result = await executeToolFixture(ctx, {
      signal,
      callId: ToolCallId('wfr-1'),
      name: 'patent_workflow_run',
      arguments: { manifestId: 'nope', input: 'x' },
    })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    const text = result.content.filter(b => b.type === 'text').map(b => b.text ?? '').join('')
    expect(text).toContain('未知 manifest')
  })
})

describe('patent_workflow_run — run records', () => {
  it('returns the run evidence ledger and appends run, ledger, and legal-gaps events', async () => {
    const events: Array<{ type: string; data: unknown }> = []
    const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: async () => [] })
    const value = (await tool.execute(
      {
        manifestId: 'patent_novelty_v1',
        input: '交底书正文',
        filingDate: '2024-06-01',
        priorArt: JSON.stringify([
          { title: '对比文件 1', url: 'https://example.test/D1', publicationDate: '2020-01-01' },
        ]),
      },
      toolExec(true, (type, data) => { events.push({ type, data }) }),
    )) as PatentWorkflowRunOutput

    expect(value.ok).toBe(true)
    const ledger = value.evidenceLedger as { receipts: Array<{ citationId: string; source: string }> }
    expect(ledger.receipts.map(receipt => [receipt.citationId, receipt.source])).toEqual([
      ['MATERIAL', 'material'],
      ['D1', 'prior-art'],
    ])
    const runEvents = events.filter(event => event.type === 'patent/workflow-run')
    expect(runEvents).toHaveLength(1)
    expect(runEvents[0]!.data).toMatchObject({ manifestId: 'patent_novelty_v1' })

    const ledgerEvents = events.filter(event => event.type === 'patent/evidence-ledger')
    expect(ledgerEvents).toHaveLength(1)
    expect(ledgerEvents[0]!.data).toMatchObject({ manifestId: 'patent_novelty_v1' })

    const gapEvents = events.filter(event => event.type === 'patent/legal-gaps')
    expect(gapEvents).toHaveLength(1)
    expect(gapEvents[0]!.data).toMatchObject({ manifestId: 'patent_novelty_v1' })
    expect((gapEvents[0]!.data as { report: string }).report).toContain('法条缺口汇总')
  })
})
