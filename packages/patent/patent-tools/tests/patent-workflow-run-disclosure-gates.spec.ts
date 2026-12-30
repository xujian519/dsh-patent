import { describe, expect, it } from 'vitest'
import { type PatentModelPort, type WorkflowStageResult } from '@deepseek-ai/dsh-patent-core'
import { createPatentWorkflowRunTool, type PatentWorkflowRunOutput } from '../src/tool/patent-workflow-run.ts'
import { createTempRoot, exec, fakeModel, fakeSearch, useSpecLifecycle } from './patent-workflow-run-support.ts'

useSpecLifecycle()

describe('patent_workflow_run — disclosure gates', () => {
  it('runs the disclosure manifest past approved gates with persistence and reports degraded stages', async () => {
    const temp = await createTempRoot()
    const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: fakeSearch, cwd: temp })
    const value = (await tool.execute(
      {
        manifestId: 'patent_disclosure_v1',
        input: 'technical disclosure',
        caseId: 'case-2',
        approveStageIds: ['review_gate'],
        maxResults: 3,
        chartTargets: '[]',
      },
      exec,
    )) as PatentWorkflowRunOutput
    expect(value.ok).toBe(true)
    // 审批门被放行且在回退范围之外：不中断，继续执行到收口；夹具缺多阶段输入，
    // 因此这次运行必须如实报未完成，而不能把降级阶段读成完成。
    expect(value.interruptNote).toBeUndefined()
    expect(value.persistNote).toContain('持久化:')
    expect(value.runId).toBe('case-2__patent_disclosure_v1')
    expect(value.resumeNote).toBe('续跑: 未找到可恢复的中断记录，本次整次重跑')
    expect((value.degradedSteps ?? []).length).toBeGreaterThan(0)
    expect(value.completed).toBe(false)
  })

  it('disclosure manifest: a failing slop gate reports without rewinding deterministic claims', async () => {
    // 策略表给出可锚定的特征；从权专员固定产出套话条文，交底原文的套话也进入确定性说明书正文。
    // 草案警告里的「权利要求1」是合法证据锚点（evidence 计 7 分），正文套话让 practicality 降到 7，
    // 真实 SlopGateHandler 仍判失败。披露链的 slop_clean 评说明书正文且不声明 retry：
    // 确定性权项重跑不改分，门只报告。
    const strategy = {
      essential_features: [{ id: 'F1', text: 'technical feature', anchor: 'technical' }],
      optional_features: [{ id: 'F2', text: 'disclosure feature', anchor: 'disclosure' }],
      dependent_tree: [{ number: 2, parent: 1, feature_id: 'F2' }],
      prior_art_ref: null,
    }
    const sloppyDependents = [
      '进一步地，此外，值得一提的是，本申请具有显著进步。',
    ]
    const model: PatentModelPort = {
      stream: async function* (request) {
        const prompt = request.messages.map(message => message.content).join('\n')
        const text = prompt.includes('确定特征归属')
          ? JSON.stringify(strategy)
          : prompt.includes('从属权利要求专员')
            ? JSON.stringify({ dependents: [{ number: 2, parent: 1, feature_id: 'F2', text: sloppyDependents[0]! }] })
            : JSON.stringify({ claims: sloppyDependents, notes: '撰写说明' })
        yield { type: 'delta', text }
        yield { type: 'done' }
      },
    }
    const tool = createPatentWorkflowRunTool({ model, search: fakeSearch })
    const value = (await tool.execute(
      { manifestId: 'patent_disclosure_v1', input: 'technical disclosure，进一步地，此外，值得一提的是，本申请具有显著进步。', approveStageIds: ['review_gate'], maxResults: 3 },
      exec,
    )) as PatentWorkflowRunOutput
    // 披露链的权项由确定性渲染产出，回退重跑同一份策略表不会改分：门只报告，不声明回退。
    // stages 在输出类型中是 JsonValue[]，运行值为 WorkflowStageResult[]（单向断言合法）。
    const stages = (value.stages ?? []) as WorkflowStageResult[]
    const slopClean = stages.filter(s => s.stageId === 'slop_clean')
    expect(slopClean).toHaveLength(1)
    expect(slopClean[0]!.output).toContain('需修订')
    expect(slopClean[0]!.degraded).toBe(false)
    const draftClaims = stages.filter(s => s.stageId === 'draft_claims')
    expect(draftClaims).toHaveLength(1)
    expect(draftClaims[0]!.output).toContain('进一步地')
    expect(value.degradedSteps ?? []).not.toContain('slop_clean')
  })

})
