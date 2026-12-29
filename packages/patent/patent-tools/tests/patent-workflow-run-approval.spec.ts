import { describe, expect, it } from 'vitest'
import { type WorkflowStageResult } from '@deepseek-ai/dsh-patent-core'
import type { ApprovalRequest } from '@deepseek-ai/dsh-user-approval'
import { createPatentWorkflowRunTool, type PatentWorkflowRunOutput } from '../src/tool/patent-workflow-run.ts'
import {
  exec,
  fakeJobRegistry,
  fakeModel,
  fakeSearch,
  toolExec,
  useSpecLifecycle,
} from './patent-workflow-run-support.ts'

useSpecLifecycle()

describe('patent_workflow_run — approval gates', () => {
  it('asks the approval service at the gate and continues when allowed', async () => {
    const requests: ApprovalRequest[] = []
    const tool = createPatentWorkflowRunTool({
      model: fakeModel(),
      search: fakeSearch,
      approveStageGates: true,
      approval: () => ({
        policyOf: () => 'ask',
        request: async (request) => {
          requests.push(request)
          return 'allowed-once'
        },
      }),
    })
    const value = (await tool.execute(
      { manifestId: 'patent_disclosure_v1', input: 'technical disclosure', approveStageIds: [] },
      toolExec(true),
    )) as PatentWorkflowRunOutput
    expect(value.interruptNote).toBeUndefined()
    const approval = ((value.stages ?? []) as WorkflowStageResult[]).find(s => s.stageId === 'review_gate')
    expect(approval?.output).toBe('APPROVED')
    expect(requests).toHaveLength(1)
    expect(requests[0]?.toolName).toBe('patent_workflow_run')
    expect(requests[0]?.reason).toContain('patent_disclosure_v1')
  })

  it('keeps the pause contract when the switch is on but no approval lookup is wired', async () => {
    const tool = createPatentWorkflowRunTool({
      model: fakeModel(),
      search: fakeSearch,
      approveStageGates: true,
    })
    const value = (await tool.execute(
      { manifestId: 'patent_disclosure_v1', input: 'technical disclosure' },
      toolExec(true),
    )) as PatentWorkflowRunOutput
    expect(value.interruptNote).toContain('审批门暂停')
    expect(value.interruptNote).not.toContain('未挂载审批服务')
  })

  it('keeps the pause contract when the call carries no agent', async () => {
    const tool = createPatentWorkflowRunTool({
      model: fakeModel(),
      search: fakeSearch,
      approveStageGates: true,
      approval: () => ({ policyOf: () => 'ask', request: async () => 'allowed-once' }),
    })
    const value = (await tool.execute(
      { manifestId: 'patent_disclosure_v1', input: 'technical disclosure' },
      exec,
    )) as PatentWorkflowRunOutput
    expect(value.interruptNote).toContain('审批门暂停')
  })

  it('pauses at the gate when the user rejects the approval', async () => {
    const tool = createPatentWorkflowRunTool({
      model: fakeModel(),
      search: fakeSearch,
      approveStageGates: true,
      approval: () => ({ policyOf: () => 'ask', request: async () => 'rejected' }),
    })
    const value = (await tool.execute(
      { manifestId: 'patent_disclosure_v1', input: 'technical disclosure' },
      toolExec(true),
    )) as PatentWorkflowRunOutput
    expect(value.completed).toBe(false)
    expect(value.interruptNote).toContain('未放行（rejected）')
    expect(value.interruptNote).toContain('review_gate')
  })

  it('keeps the pause contract when the approval service is absent', async () => {
    const tool = createPatentWorkflowRunTool({
      model: fakeModel(),
      search: fakeSearch,
      approveStageGates: true,
      approval: () => undefined,
    })
    const value = (await tool.execute(
      { manifestId: 'patent_disclosure_v1', input: 'technical disclosure' },
      toolExec(true),
    )) as PatentWorkflowRunOutput
    expect(value.interruptNote).toContain('审批门暂停')
    expect(value.interruptNote).not.toContain('未放行')
  })

  it('refuses approveStageIds when the approval service is absent', async () => {
    const tool = createPatentWorkflowRunTool({
      model: fakeModel(),
      search: fakeSearch,
      approveStageGates: true,
      approval: () => undefined,
    })
    await expect(tool.execute(
      { manifestId: 'patent_disclosure_v1', input: 'technical disclosure', approveStageIds: ['review_gate'] },
      toolExec(true),
    )).rejects.toThrow('approveStageIds 不再作为放行依据')
  })

  it('refuses approveStageIds on a background run while gates ask the user', async () => {
    const { jobs } = fakeJobRegistry()
    const tool = createPatentWorkflowRunTool({
      model: fakeModel(),
      search: fakeSearch,
      jobs: () => jobs,
      approveStageGates: true,
      approval: () => ({ policyOf: () => 'ask', request: async () => 'allowed-once' }),
    })
    await expect(tool.execute(
      {
        manifestId: 'patent_disclosure_v1',
        input: 'technical disclosure',
        run_in_background: true,
        approveStageIds: ['review_gate'],
      },
      toolExec(true),
    )).rejects.toThrow('approveStageIds 不再作为放行依据')
  })

  it('refuses approveStageIds while gates run live', async () => {
    const tool = createPatentWorkflowRunTool({
      model: fakeModel(),
      search: fakeSearch,
      approveStageGates: true,
      approval: () => ({ policyOf: () => 'ask', request: async () => 'allowed-once' }),
    })
    await expect(tool.execute(
      { manifestId: 'patent_disclosure_v1', input: 'technical disclosure', approveStageIds: ['review_gate'] },
      toolExec(true),
    )).rejects.toThrow('approveStageIds 不再作为放行依据')
  })

  it('keeps approveStageIds working when live gates are off', async () => {
    const tool = createPatentWorkflowRunTool({
      model: fakeModel(),
      search: fakeSearch,
      approval: () => ({ policyOf: () => 'ask', request: async () => 'rejected' }),
    })
    const value = (await tool.execute(
      { manifestId: 'patent_disclosure_v1', input: 'technical disclosure', approveStageIds: ['review_gate'] },
      toolExec(true),
    )) as PatentWorkflowRunOutput
    expect(value.interruptNote).toBeUndefined()
  })

})
