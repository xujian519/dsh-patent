import { describe, expect, it } from 'vitest'
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import { type WorkflowStageResult } from '@deepseek-ai/dsh-patent-core'
import { createPatentWorkflowRunTool, type PatentWorkflowRunOutput } from '../src/tool/patent-workflow-run.ts'
import { exec, fakeModel, useSpecLifecycle } from './patent-workflow-run-support.ts'

useSpecLifecycle()

describe('patent_workflow_run — argument boundaries', () => {
  it('accepts structured conflictingApplications, priorArt, evidence and priorInvalidationDecision', async () => {
    const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: async () => [] })
    const novelty = (await tool.execute(
      {
        manifestId: 'patent_novelty_v1',
        input: '交底书正文',
        filingDate: '2024-06-01',
        conflictingApplications: [{
          applicationNumber: 'CN202310000001',
          publicationNumber: 'CN123456A',
          title: '在先申请',
          filingDate: '2023-01-01',
          publicationDate: '2024-07-01',
          sameInvention: true,
        }],
        priorArt: [{ title: 'D1', snippet: 'D1 公开温度为 60-90℃。' }],
      },
      exec,
    )) as PatentWorkflowRunOutput
    expect(novelty.ok).toBe(true)
    const noveltyStages = (novelty.stages ?? []) as WorkflowStageResult[]
    expect(noveltyStages.find(stage => stage.stageId === 'conflicting_application')?.output).toContain('确认 1 件')

    const invalidation = (await tool.execute(
      {
        manifestId: 'patent_invalidation_v1',
        input: '请求人主张权利要求 1 不具备新颖性（专利法第22条第2款）。',
        evidence: [
          { id: 'D1', title: '对比文件1', type: '现有技术', publicationDate: '2023-01-01', grounds: ['新颖性'], claimRefs: ['1'] },
        ],
        priorInvalidationDecision: { grounds: ['novelty'], evidenceIds: ['D1'] },
      },
      exec,
    )) as PatentWorkflowRunOutput
    expect(invalidation.ok).toBe(true)
    const invalidationStages = (invalidation.stages ?? []) as WorkflowStageResult[]
    expect(invalidationStages.find(stage => stage.stageId === 'admissibility')?.output).toContain('ADM-RES-JUDICATA')
  })

  it('rejects malformed structured arguments at the schema boundary', async () => {
    const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: async () => [] })
    await expect(
      tool.execute(
        { manifestId: 'patent_disclosure_v1', input: 'x', figureAnalysis: [{ usable: 'yes', components: [] }] },
        exec,
      ),
    ).rejects.toThrow(ToolArgsError)
    await expect(
      tool.execute({ manifestId: 'patent_novelty_v1', input: 'x', priorArt: [1] }, exec),
    ).rejects.toThrow(ToolArgsError)
    await expect(
      tool.execute({ manifestId: 'patent_novelty_v1', input: 'x', conflictingApplications: [1] }, exec),
    ).rejects.toThrow(ToolArgsError)
    await expect(
      tool.execute({ manifestId: 'patent_invalidation_v1', input: 'x', evidence: [1] }, exec),
    ).rejects.toThrow(ToolArgsError)
    await expect(
      tool.execute({ manifestId: 'patent_disclosure_v1', input: 'x', chartTargets: [1] }, exec),
    ).rejects.toThrow(ToolArgsError)
    await expect(
      tool.execute(
        { manifestId: 'patent_invalidation_v1', input: 'x', priorInvalidationDecision: { grounds: 'novelty' } },
        exec,
      ),
    ).rejects.toThrow(ToolArgsError)
  })

  it('rejects malformed JSON-text arguments at the tool input boundary', async () => {
    const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: async () => [] })
    for (const args of [
      { manifestId: 'patent_novelty_v1', input: 'x', priorArt: '[1]' },
      { manifestId: 'patent_novelty_v1', input: 'x', conflictingApplications: '[1]' },
      { manifestId: 'patent_invalidation_v1', input: 'x', evidence: '[1]' },
      { manifestId: 'patent_disclosure_v1', input: 'x', chartTargets: '[1]' },
      { manifestId: 'patent_disclosure_v1', input: 'x', figureAnalysis: '[1]' },
    ]) {
      await expect(tool.execute(args, exec)).rejects.toThrow(/必须是对象/u)
    }
  })

  it('rejects a non-array conflictingApplications at the tool input boundary', async () => {
    const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: async () => [] })
    await expect(
      tool.execute(
        { manifestId: 'patent_novelty_v1', input: 'x', conflictingApplications: '{"title":"E1"}' },
        exec,
      ),
    ).rejects.toThrow('conflictingApplications 必须是 JSON 数组')
  })

  it('rejects a non-array evidence list and an unparseable evidence deadline at the input boundary', async () => {
    const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: async () => [] })
    await expect(
      tool.execute(
        { manifestId: 'patent_invalidation_v1', input: 'x', evidence: '{"title":"E1"}' },
        exec,
      ),
    ).rejects.toThrow('evidence 必须是 JSON 数组')
    await expect(
      tool.execute(
        { manifestId: 'patent_invalidation_v1', input: 'x', evidenceDeadline: 'not-a-date' },
        exec,
      ),
    ).rejects.toThrow('evidenceDeadline 不是可识别的日期')
  })

})
