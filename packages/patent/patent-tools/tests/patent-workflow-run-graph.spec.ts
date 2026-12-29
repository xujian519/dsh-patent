import { describe, expect, it } from 'vitest'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { type PatentModelPort, type RuleEvaluator } from '@deepseek-ai/dsh-patent-core'
import { caseWorkflowRunsDir } from '@deepseek-ai/dsh-patent-core-host'
import type { ApprovalRequest } from '@deepseek-ai/dsh-user-approval'
import { PatentToolError } from '../src/error.ts'
import {
  createPatentWorkflowRunTool,
  renderWorkflowRun,
  type PatentWorkflowRunOutput,
} from '../src/tool/patent-workflow-run.ts'
import {
  createTempRoot,
  exec,
  fakeModel,
  fakeSearch,
  noveltyGraphModel,
  stubRuleEvaluator,
  toolExec,
  useSpecLifecycle,
} from './patent-workflow-run-support.ts'

useSpecLifecycle()

describe('patent_workflow_run — graph mode', () => {
  it('returns ok=false for an unknown graph checkpoint', async () => {
    const tool = createPatentWorkflowRunTool({
      model: fakeModel(),
      search: fakeSearch,
      ruleEvaluator: stubRuleEvaluator,
    })
    const value = (await tool.execute(
      { graph: 'novelty', input: 'x', resumeCheckpointId: 'nope' },
      exec,
    )) as PatentWorkflowRunOutput
    expect(value.ok).toBe(false)
    expect(value.mode).toBe('graph')
    expect(value.error).toContain('检查点')
  })

  it('throws setup_required for graph mode without a model', async () => {
    await expect(
      createPatentWorkflowRunTool().execute({ graph: 'novelty', input: 'x' }, exec),
    ).rejects.toThrow('未提供模型客户端')
  })

  it('runs the citation-check graph against priorArt JSON and reports grounding', async () => {
    const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: fakeSearch })
    const value = (await tool.execute(
      { graph: 'citation-check', input: '参见对比文件 D1', priorArt: JSON.stringify([{ title: 'D1' }]) },
      exec,
    )) as PatentWorkflowRunOutput
    expect(value.ok).toBe(true)
    expect(value.mode).toBe('graph')
    expect(value.completed).toBe(true)
    const state = value.graphState as { citation_check_grounded?: unknown; citation_check_report?: unknown }
    expect(state.citation_check_grounded).toBe(true)
    expect(state.citation_check_report).toContain('引用全部接地')
  })

  it('marks a resumed graph run with degraded nodes incomplete, matching the manifest path', async () => {
    const temp = await createTempRoot()
    const failing: PatentModelPort = {
      stream: async function* () { throw new Error('model unavailable') },
    }
    const tool = createPatentWorkflowRunTool({ model: failing, search: fakeSearch, cwd: temp, ruleEvaluator: stubRuleEvaluator })
    const paused = (await tool.execute(
      { graph: 'novelty', input: '技术方案', caseId: 'case-graph' },
      exec,
    )) as PatentWorkflowRunOutput
    expect(paused.interruptNote).toBeDefined()
    // A gate pauses for a decision: the note must name the approving parameter,
    // or the caller resumes straight back into the same gate.
    expect(paused.interruptNote).toContain('approveCheckpointId')
    expect((paused.graphDegraded ?? []).length).toBeGreaterThan(0)
    expect(paused.checkpointId).toBeDefined()

    const resumed = (await tool.execute(
      { graph: 'novelty', input: '技术方案', caseId: 'case-graph', approveCheckpointId: paused.checkpointId },
      exec,
    )) as PatentWorkflowRunOutput
    expect(resumed.interruptNote).toBeUndefined()
    expect((resumed.graphDegraded ?? []).length).toBeGreaterThan(0)
    expect(resumed.completed).toBe(false)
  })

  it('rejects a non-JSON priorArt at the input boundary', async () => {
    const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: fakeSearch })
    await expect(
      tool.execute({ graph: 'citation-check', input: 'x', priorArt: 'not-json' }, exec),
    ).rejects.toThrow(PatentToolError)
    await expect(
      tool.execute({ graph: 'citation-check', input: 'x', priorArt: 'not-json' }, exec),
    ).rejects.toThrow('priorArt 必须是 JSON 数组')
  })

  it('rejects a non-array priorArt at the input boundary', async () => {
    const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: fakeSearch })
    await expect(
      tool.execute({ graph: 'citation-check', input: 'x', priorArt: '{"title": "D1"}' }, exec),
    ).rejects.toThrow('priorArt 必须是 JSON 数组')
  })

  it('confines the graph case id to the configured work root', async () => {
    const temp = await createTempRoot()
    const tool = createPatentWorkflowRunTool({
      model: fakeModel(),
      search: fakeSearch,
      cwd: temp,
      workRoot: join(temp, 'cases'),
      ruleEvaluator: stubRuleEvaluator,
    })
    await expect(tool.execute(
      { graph: 'novelty', input: 'x', caseId: '../escape' },
      exec,
    )).rejects.toThrow(/案号/)
  })

  it('writes a legal case under the configured work root', async () => {
    const temp = await createTempRoot()
    const workRoot = join(temp, 'cases')
    const tool = createPatentWorkflowRunTool({
      model: fakeModel(),
      search: fakeSearch,
      cwd: temp,
      workRoot,
      ruleEvaluator: stubRuleEvaluator,
    })
    const value = (await tool.execute(
      { graph: 'novelty', input: 'x', caseId: 'CASE-1' },
      exec,
    )) as PatentWorkflowRunOutput
    expect(value.ok).toBe(true)
    // 正向对照：合法案号必须落在 <workRoot>/<caseId>，而不是 cwd/data/cases。
    expect(existsSync(join(workRoot, 'CASE-1', 'workflow-runs', 'checkpoints'))).toBe(true)
    expect(existsSync(join(temp, 'data', 'cases'))).toBe(false)
  })

  it('confines manifest persistence to the configured work root', async () => {
    const temp = await createTempRoot()
    const workRoot = join(temp, 'cases')
    const tool = createPatentWorkflowRunTool({
      model: fakeModel(),
      search: fakeSearch,
      cwd: temp,
      workRoot,
    })
    const value = (await tool.execute(
      { manifestId: 'patent_disclosure_v1', input: 'technical disclosure', caseId: 'CASE-2' },
      exec,
    )) as PatentWorkflowRunOutput
    expect(value.ok).toBe(true)
    // manifest 与 graph 共用同一套工作根解析：运行记录必须落在 <workRoot>/<caseId>。
    expect(value.persistNote).toContain(join(workRoot, 'CASE-2', 'workflow-runs'))
    expect(existsSync(join(temp, 'data', 'cases'))).toBe(false)
  })

  it('runs a full graph with persisted checkpoints and approval-gate resume', async () => {
    const temp = await createTempRoot()
    const cwd = temp
    const tool = createPatentWorkflowRunTool({ model: noveltyGraphModel(), search: fakeSearch, cwd, ruleEvaluator: stubRuleEvaluator })
    const value = (await tool.execute(
      { graph: 'novelty', input: 'x', caseId: 'case-1' },
      exec,
    )) as PatentWorkflowRunOutput
    expect(value.ok).toBe(true)
    expect(value.mode).toBe('graph')
    expect(value.checkpointNote).toBeDefined()
    expect(value.interruptNote).toBeDefined()
    expect(value.checkpointId).toBeDefined()

    // approveCheckpointId on an unknown checkpoint → soft error.
    const approve = (await tool.execute(
      { graph: 'novelty', input: 'x', caseId: 'case-1', approveCheckpointId: 'nope' },
      exec,
    )) as PatentWorkflowRunOutput
    expect(approve.ok).toBe(false)
    expect(approve.error).toContain('检查点')

    // Granting the checkpoint the interrupted run left behind resumes past the gate.
    const granted = (await tool.execute(
      { graph: 'novelty', input: 'x', caseId: 'case-1', approveCheckpointId: value.checkpointId ?? '' },
      exec,
    )) as PatentWorkflowRunOutput
    expect(granted.ok).toBe(true)
    expect(granted.completed).toBe(true)
    expect(granted.interruptNote).toBeUndefined()
  })

  it('asks the approval service at a graph approval gate and refuses approveCheckpointId', async () => {
    const temp = await createTempRoot()
    const requests: ApprovalRequest[] = []
    const tool = createPatentWorkflowRunTool({
      model: noveltyGraphModel(),
      search: fakeSearch,
      cwd: temp,
      ruleEvaluator: stubRuleEvaluator,
      approveStageGates: true,
      approval: () => ({
        policyOf: () => 'ask',
        request: async (request) => {
          requests.push(request)
          return 'allowed-once'
        },
      }),
    })
    const liveExec = {
      ...toolExec(true),
      callId: ToolCallId('graph-live-call'),
    } as Parameters<ToolDefinition['execute']>[1]
    await expect(tool.execute(
      { graph: 'novelty', input: 'x', caseId: 'graph-live', approveCheckpointId: 'cp-1' },
      liveExec,
    )).rejects.toMatchObject({ name: 'PatentToolError', code: 'invalid_tool_input' })
    await expect(tool.execute(
      { graph: 'novelty', input: 'x', caseId: 'graph-live', approveCheckpointId: 'cp-1' },
      liveExec,
    )).rejects.toThrow(/approveCheckpointId 不再作为放行依据/)

    const value = (await tool.execute(
      { graph: 'novelty', input: 'x', caseId: 'graph-live' },
      liveExec,
    )) as PatentWorkflowRunOutput
    expect(value.ok).toBe(true)
    expect(value.interruptNote).toBeUndefined()
    expect(value.completed).toBe(true)
    expect(requests).toHaveLength(1)
    expect(requests[0]?.toolName).toBe('patent_workflow_run')
    expect(requests[0]?.callId).toBe(ToolCallId('graph-live-call'))
    expect(requests[0]?.reason).toContain('patent_novelty')
  })

  it('guides a refused live graph gate through resumeCheckpointId instead of the refused approveCheckpointId', async () => {
    const temp = await createTempRoot()
    const tool = createPatentWorkflowRunTool({
      model: noveltyGraphModel(),
      search: fakeSearch,
      cwd: temp,
      ruleEvaluator: stubRuleEvaluator,
      approveStageGates: true,
      approval: () => ({
        policyOf: () => 'ask',
        request: async () => 'rejected',
      }),
    })
    const liveExec = {
      ...toolExec(true),
      callId: ToolCallId('graph-live-rejected'),
    } as Parameters<ToolDefinition['execute']>[1]
    const value = (await tool.execute({ graph: 'novelty', input: 'x', caseId: 'graph-rejected' }, liveExec)) as PatentWorkflowRunOutput
    expect(value.completed).toBe(false)
    expect(value.interruptNote).toContain('审批门未放行（rejected）')
    expect(value.interruptNote).toContain('approveCheckpointId 已被拒绝')
    expect(value.interruptNote).toContain('resumeCheckpointId')
    expect(value.interruptNote).not.toContain('用 approveCheckpointId 授权')
  })

  it('guides an unavailable live graph gate without suggesting the refused approveCheckpointId', async () => {
    const temp = await createTempRoot()
    const tool = createPatentWorkflowRunTool({
      model: noveltyGraphModel(),
      search: fakeSearch,
      cwd: temp,
      ruleEvaluator: stubRuleEvaluator,
      approveStageGates: true,
    })
    const value = (await tool.execute({ graph: 'novelty', input: 'x', caseId: 'graph-unavailable' }, toolExec(true))) as PatentWorkflowRunOutput
    expect(value.completed).toBe(false)
    expect(value.interruptNote).toContain('approveCheckpointId 已被拒绝')
    expect(value.interruptNote).not.toContain('用 approveCheckpointId 授权')
  })

  it('reports a failing graph rule gate in state and rendered prose', async () => {
    const temp = await createTempRoot()
    const failingEvaluator: RuleEvaluator = {
      id: 'test:failing',
      evaluate: () => ({
        verdict: 'needs_revision',
        failures: [{
          ruleId: 'RULE-FAIL',
          ruleName: '测试规则',
          passed: false,
          level: 2,
          severity: 'minor',
          message: '测试失败',
          fixSuggestion: '测试建议',
        }],
        evaluatedRules: 1,
      }),
    }
    const tool = createPatentWorkflowRunTool({
      model: noveltyGraphModel(),
      search: fakeSearch,
      cwd: temp,
      ruleEvaluator: failingEvaluator,
    })
    const paused = (await tool.execute(
      { graph: 'novelty', input: 'x', caseId: 'rule-gate-fail' },
      exec,
    )) as PatentWorkflowRunOutput
    expect(paused.interruptNote).toBeDefined()
    const resumed = (await tool.execute(
      { graph: 'novelty', input: 'x', caseId: 'rule-gate-fail', approveCheckpointId: paused.checkpointId },
      exec,
    )) as PatentWorkflowRunOutput
    expect(resumed.ok).toBe(true)
    const state = resumed.graphState as { rule_gate?: { status?: string; verdict?: string; failures?: Array<{ ruleId?: string }> } }
    expect(state.rule_gate).toMatchObject({ status: 'fail', verdict: 'needs_revision' })
    expect(state.rule_gate?.failures?.[0]?.ruleId).toBe('RULE-FAIL')
    expect(renderWorkflowRun(resumed)).toContain('规则门 status: fail')
  })

  it('rejects a corrupted persisted checkpoint instead of silently resuming from the initial state', async () => {
    const temp = await createTempRoot()
    const cwd = temp
    const tool = createPatentWorkflowRunTool({ model: noveltyGraphModel(), search: fakeSearch, cwd, ruleEvaluator: stubRuleEvaluator })

    // 缺 state 的 checkpoint 正是 issue #601 报告的形状：过去会被当作有效记录，
    // resume 时引擎把 undefined 静默换成初始状态，恢复变成无声重跑。
    const checkpointsDir = join(cwd, caseWorkflowRunsDir('case-1'), 'checkpoints')
    await mkdir(checkpointsDir, { recursive: true })
    const checkpointFile = join(checkpointsDir, 'patent_novelty-0.json')
    await writeFile(checkpointFile, JSON.stringify({ id: 'patent_novelty-0', graphId: 'patent_novelty' }), 'utf8')

    await expect(tool.execute(
      { graph: 'novelty', input: 'x', caseId: 'case-1', resumeCheckpointId: 'patent_novelty-0' },
      exec,
    )).rejects.toThrow(/patent_novelty-0\.json/)
  })

  it('refuses a checkpoint from another graph instead of resuming across graphs', async () => {
    const temp = await createTempRoot()
    const cwd = temp
    const tool = createPatentWorkflowRunTool({ model: noveltyGraphModel(), search: fakeSearch, cwd, ruleEvaluator: stubRuleEvaluator })

    const checkpointsDir = join(cwd, caseWorkflowRunsDir('case-cross'), 'checkpoints')
    await mkdir(checkpointsDir, { recursive: true })
    await writeFile(join(checkpointsDir, 'patent_inventiveness-3.json'), JSON.stringify({
      id: 'patent_inventiveness-3',
      graphId: 'patent_inventiveness',
      stepIndex: 3,
      state: {},
      activeNodes: ['compare'],
      createdAt: Date.now(),
    }), 'utf8')

    await expect(tool.execute(
      { graph: 'novelty', input: 'x', caseId: 'case-cross', resumeCheckpointId: 'patent_inventiveness-3' },
      exec,
    )).rejects.toThrow(/属于图 patent_inventiveness.*不能用于恢复图 patent_novelty/u)
  })

  it('marks a graph run with a handler-returned _error incomplete and keeps internal keys out of state', async () => {
    const temp = await createTempRoot()
    const base = noveltyGraphModel()
    const failingKeywords: PatentModelPort = {
      stream: async function* (request) {
        const prompt = request.messages.map(m => m.content).join('\n')
        if (prompt.includes('检索关键词')) {
          yield { type: 'delta', text: '不是 JSON' }
          yield { type: 'done' }
          return
        }
        yield* base.stream(request)
      },
    }
    const tool = createPatentWorkflowRunTool({ model: failingKeywords, search: fakeSearch, cwd: temp, ruleEvaluator: stubRuleEvaluator })

    const paused = (await tool.execute(
      { graph: 'novelty', input: 'x', caseId: 'case-degraded' },
      exec,
    )) as PatentWorkflowRunOutput
    expect(paused.interruptNote).toBeDefined()
    expect(JSON.stringify(paused.graphDegraded)).toContain('node_failed')
    expect(paused.graphState).not.toHaveProperty('_error')
    expect(paused.graphState).not.toHaveProperty('_retryable')

    const granted = (await tool.execute(
      { graph: 'novelty', input: 'x', caseId: 'case-degraded', approveCheckpointId: paused.checkpointId },
      exec,
    )) as PatentWorkflowRunOutput
    expect(granted.interruptNote).toBeUndefined()
    expect(granted.completed).toBe(false)
    expect(JSON.stringify(granted.graphDegraded)).toContain('node_failed')
  })

})
