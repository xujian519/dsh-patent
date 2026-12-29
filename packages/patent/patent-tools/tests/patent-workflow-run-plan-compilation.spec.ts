import { describe, expect, it } from 'vitest'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { makePlanId, type PlanSelection } from '@deepseek-ai/dsh-patent-core'
import { appendWorkflowRunEvents, runWorkflow } from '@deepseek-ai/dsh-patent-workflow'
import { resolveRunPersistTarget, type ManifestRunner } from '../src/tool/internal/workflow-helpers.ts'
import { isDataRecord, recordText } from '../src/tool/internal/json-read.ts'
import {
  createPatentWorkflowRunTool,
  renderWorkflowRun,
  type PatentWorkflowRunOutput,
} from '../src/tool/patent-workflow-run.ts'
import { createTempRoot, fakeModel, fakeSearch, toolExec, useSpecLifecycle } from './patent-workflow-run-support.ts'

useSpecLifecycle()

describe('patent_workflow_run — plan compilation', () => {
  function planWorkflow(
    mode: 'shadow' | 'enforce',
    onPlan?: (type: string, data: unknown) => void,
  ): {
    config: { planCompilation: 'shadow' | 'enforce' }
    appendPlanCompiledEvent(
      agent: unknown,
      selection: PlanSelection,
      runId?: string,
    ): void
    runWorkflow: ManifestRunner
  } {
    const runner: ManifestRunner = async (manifest, ctx, executor, options, agent) => {
      const result = await runWorkflow(manifest, ctx, executor, options)
      appendWorkflowRunEvents(agent, result, options.runId)
      return result
    }
    return {
      config: { planCompilation: mode },
      appendPlanCompiledEvent: (_agent, selection, runId) => {
        onPlan?.('patent/plan-compiled', {
          ...selection,
          ...(runId !== undefined ? { runId } : {}),
        })
      },
      runWorkflow: runner,
    }
  }

  function planRecord(value: PatentWorkflowRunOutput): Record<string, unknown> {
    return isDataRecord(value.plan) ? value.plan : {}
  }

  function planIds(plan: Record<string, unknown>, key: 'executed' | 'skipped'): string[] {
    const list = plan[key]
    if (!Array.isArray(list)) return []
    return list
      .map(item => typeof item === 'string' ? item : isDataRecord(item) ? recordText(item, 'stageId') : '')
      .filter(item => item !== '')
  }

  function runEventData(events: Array<{ type: string; data: unknown }>): Record<string, unknown> {
    const event = events.find(item => item.type === 'patent/workflow-run')
    return isDataRecord(event?.data) ? event.data : {}
  }

  function runStageIds(events: Array<{ type: string; data: unknown }>): string[] {
    const stages = runEventData(events)['stages']
    if (!Array.isArray(stages)) return []
    return stages
      .map(item => isDataRecord(item) ? recordText(item, 'stageId') : '')
      .filter(item => item !== '')
  }

  function runStageOutput(events: Array<{ type: string; data: unknown }>, stageId: string): string {
    const stages = runEventData(events)['stages']
    if (!Array.isArray(stages)) return ''
    const stage: unknown = stages.find(item => isDataRecord(item) && recordText(item, 'stageId') === stageId)
    return isDataRecord(stage) ? recordText(stage, 'output') : ''
  }

  it('enforce 只主张新颖性时跳过创造性并记录计划', async () => {
    const events: Array<{ type: string; data: unknown }> = []
    const tool = createPatentWorkflowRunTool({
      model: fakeModel(),
      search: fakeSearch,
      workflow: () => planWorkflow('enforce', (type, data) => { events.push({ type, data }) }),
    })

    const value = await tool.execute(
      {
        manifestId: 'patent_invalidation_v1',
        input: '请求人主张权利要求1不具备新颖性（专利法第22条第2款），提交对比文件D1。',
        planMode: 'auto',
      },
      toolExec(true, (type, data) => { events.push({ type, data }) }),
    ) as PatentWorkflowRunOutput

    expect(value.ok).toBe(true)
    const plan = planRecord(value)
    expect(plan['applied']).toBe(true)
    expect(plan['fallback']).toBe('none')
    expect(planIds(plan, 'executed')).toContain('novelty')
    expect(planIds(plan, 'executed')).not.toContain('inventiveness')
    expect(planIds(plan, 'skipped')).toContain('inventiveness')
    expect(events.some(event => event.type === 'patent/plan-compiled')).toBe(true)
    expect(runStageIds(events)).toContain('novelty')
    expect(runStageIds(events)).not.toContain('inventiveness')
    expect(value.planNote).toContain('执行')
    expect(renderWorkflowRun(value)).toContain('计划')
  })

  it('shadow 记录计划但执行基础 manifest', async () => {
    const events: Array<{ type: string; data: unknown }> = []
    const tool = createPatentWorkflowRunTool({
      model: fakeModel(),
      search: fakeSearch,
      workflow: () => planWorkflow('shadow'),
    })

    const value = await tool.execute(
      {
        manifestId: 'patent_invalidation_v1',
        input: '请求人主张权利要求1不具备新颖性（专利法第22条第2款），提交对比文件D1。',
      },
      toolExec(true, (type, data) => { events.push({ type, data }) }),
    ) as PatentWorkflowRunOutput

    expect(value.ok).toBe(true)
    const plan = planRecord(value)
    expect(plan['applied']).toBe(false)
    expect(planIds(plan, 'executed')).not.toContain('inventiveness')
    expect(runStageIds(events)).toContain('inventiveness')
    expect(value.planNote).toContain('影子')
  })

  it('只主张形式理由时跳过两个分析阶段并标记 legal-gaps', async () => {
    const events: Array<{ type: string; data: unknown }> = []
    const tool = createPatentWorkflowRunTool({
      model: fakeModel(),
      search: fakeSearch,
      workflow: () => planWorkflow('enforce'),
    })

    const value = await tool.execute(
      {
        manifestId: 'patent_invalidation_v1',
        input: '请求人主张权利要求1不清楚（专利法第26条第4款），提交对比文件D1。',
        planMode: 'auto',
      },
      toolExec(true, (type, data) => { events.push({ type, data }) }),
    ) as PatentWorkflowRunOutput

    expect(value.ok).toBe(true)
    const plan = planRecord(value)
    expect(planIds(plan, 'executed')).not.toContain('novelty')
    expect(planIds(plan, 'executed')).not.toContain('inventiveness')
    expect(planIds(plan, 'executed')).not.toContain('citation-check')

    const gapEvent = events.find(event => event.type === 'patent/legal-gaps')
    expect(gapEvent).toBeDefined()
    const report = isDataRecord(gapEvent?.data) ? recordText(gapEvent.data, 'report') : ''
    expect(report).toContain('[计划跳过]')
    expect(report).toContain('专利法第22条第3款')
  })

  it('caseId 运行时把计划写入 outputs/plan-selection.json', async () => {
    const temp = await createTempRoot()
    const tool = createPatentWorkflowRunTool({
      model: fakeModel(),
      search: fakeSearch,
      cwd: temp,
      workflow: () => planWorkflow('enforce'),
    })

    const value = await tool.execute(
      {
        manifestId: 'patent_invalidation_v1',
        input: '请求人主张权利要求1不具备新颖性（专利法第22条第2款），提交对比文件D1。',
        caseId: 'case-plan-file',
        planMode: 'auto',
      },
      toolExec(true),
    ) as PatentWorkflowRunOutput

    expect(value.ok).toBe(true)
    expect(value.planId).toBeDefined()
    const written = JSON.parse(
      await readFile(join(temp, 'data/cases/case-plan-file/outputs/plan-selection.json'), 'utf8'),
    ) as Record<string, unknown>
    expect(written['planId']).toBe(value.planId)
    expect(written['applied']).toBe(true)
  })

  it('plan-aware runId 带计划摘要后缀', () => {
    const planId = makePlanId('patent_invalidation_v1', 'abcdef1234567890')

    expect(resolveRunPersistTarget('case-1', 'patent_invalidation_v1', '/tmp')?.runId)
      .toBe('case-1__patent_invalidation_v1')
    expect(resolveRunPersistTarget('case-1', 'patent_invalidation_v1', '/tmp', planId)?.runId)
      .toBe('case-1__patent_invalidation_v1__abcdef123456')
  })

  it('groundsText 与 grounds 阶段共用同一份正文', async () => {
    const events: Array<{ type: string; data: unknown }> = []
    const tool = createPatentWorkflowRunTool({
      model: fakeModel(),
      search: fakeSearch,
      workflow: () => planWorkflow('enforce'),
    })

    const value = await tool.execute(
      {
        manifestId: 'patent_invalidation_v1',
        input: '答复正文：请求人的理由不成立。',
        groundsText: '请求人主张权利要求1不具备新颖性（专利法第22条第2款），提交对比文件D1。',
        planMode: 'auto',
      },
      toolExec(true, (type, data) => { events.push({ type, data }) }),
    ) as PatentWorkflowRunOutput

    expect(value.ok).toBe(true)
    expect(planIds(planRecord(value), 'executed')).toContain('novelty')
    expect(runStageOutput(events, 'grounds')).toContain('新颖性')
  })

  it('没有理由识别阶段的 manifest 不编译计划', async () => {
    const tool = createPatentWorkflowRunTool({
      model: fakeModel(),
      search: fakeSearch,
      workflow: () => planWorkflow('enforce'),
    })

    const value = await tool.execute(
      { manifestId: 'patent_novelty_v1', input: '交底书正文', planMode: 'auto' },
      toolExec(true),
    ) as PatentWorkflowRunOutput

    expect(value.ok).toBe(true)
    expect(value.plan).toBeUndefined()
  })

  it('未识别理由时回退全量并渲染无跳过阶段', async () => {
    const tool = createPatentWorkflowRunTool({
      model: fakeModel(),
      search: fakeSearch,
      workflow: () => planWorkflow('enforce'),
    })

    const value = await tool.execute(
      { manifestId: 'patent_invalidation_v1', input: '请求人请求宣告涉案专利无效。', planMode: 'auto' },
      toolExec(true),
    ) as PatentWorkflowRunOutput

    expect(value.ok).toBe(true)
    const plan = planRecord(value)
    expect(plan['fallback']).toBe('empty-signal')
    expect(planIds(plan, 'skipped')).toEqual([])
    expect(value.planNote).toContain('无跳过阶段')
  })
})
