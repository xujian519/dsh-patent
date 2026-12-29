import { describe, expect, it } from 'vitest'
import { type PatentModelPort, type WorkflowStageResult } from '@deepseek-ai/dsh-patent-core'
import { createPatentWorkflowRunTool, type PatentWorkflowRunOutput } from '../src/tool/patent-workflow-run.ts'
import { exec, fakeModel, useSpecLifecycle } from './patent-workflow-run-support.ts'

useSpecLifecycle()

describe('patent_workflow_run — invalidation, reexamination, and patentability manifests', () => {
  it('invalidation manifest: evidence_check rejects a late exhibit and accepts an in-time one', async () => {
    const runWithEvidence = async (evidence: unknown[]): Promise<WorkflowStageResult | undefined> => {
      const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: async () => [] })
      const value = (await tool.execute(
        {
          manifestId: 'patent_invalidation_v1',
          input: '请求人主张权利要求 1 不具备创造性（专利法第22条第3款）。',
          filingDate: '2024-06-01',
          evidenceDeadline: '2024-07-01',
          evidence: JSON.stringify(evidence),
        },
        exec,
      )) as PatentWorkflowRunOutput
      expect(value.ok).toBe(true)
      return ((value.stages ?? []) as WorkflowStageResult[])
        .find(stage => stage.stageId === 'evidence-check')
    }

    const exhibit = {
      title: 'CN101234567A 阀体伴热夹套结构',
      type: '现有技术',
      sourceUri: 'patent:CN101234567A',
      publicationDate: '2023-01-01',
      grounds: ['创造性'],
    }
    const late = await runWithEvidence([{ ...exhibit, submittedAt: '2024-08-01' }])
    expect(late).toBeDefined()
    expect(late!.degraded).toBe(false)
    expect(late!.output).toContain('未通过')
    expect(late!.output).toContain('EVID-TIME-LATE')

    const inTime = await runWithEvidence([{ ...exhibit, submittedAt: '2024-06-15' }])
    expect(inTime).toBeDefined()
    expect(inTime!.degraded).toBe(false)
    expect(inTime!.output).toContain('通过')
  })

  it('invalidation manifest: admissibility blocks a request repeating the earlier decision and drafts the request text', async () => {
    const runWith = async (prior: unknown): Promise<{
      admissibility: WorkflowStageResult | undefined
      draft: WorkflowStageResult | undefined
    }> => {
      const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: async () => [] })
      const value = (await tool.execute(
        {
          manifestId: 'patent_invalidation_v1',
          input: '请求人主张权利要求 1 不具备新颖性（专利法第22条第2款）。',
          evidence: JSON.stringify([
            { id: 'D1', title: '对比文件1', type: '现有技术', publicationDate: '2023-01-01', grounds: ['新颖性'], claimRefs: ['1'] },
          ]),
          priorInvalidationDecision: JSON.stringify(prior),
        },
        exec,
      )) as PatentWorkflowRunOutput
      expect(value.ok).toBe(true)
      const stages = (value.stages ?? []) as WorkflowStageResult[]
      return {
        admissibility: stages.find(stage => stage.stageId === 'admissibility'),
        draft: stages.find(stage => stage.stageId === 'draft'),
      }
    }

    const repeated = await runWith({ grounds: ['novelty'], evidenceIds: ['D1'] })
    expect(repeated.admissibility).toBeDefined()
    expect(repeated.admissibility!.degraded).toBe(false)
    expect(repeated.admissibility!.output).toContain('ADM-RES-JUDICATA')
    expect(repeated.draft).toBeDefined()
    expect(repeated.draft!.degraded).toBe(false)
    expect(repeated.draft!.output.trim().length).toBeGreaterThan(0)

    const fresh = await runWith({ grounds: ['inventiveness'], evidenceIds: ['D1'] })
    expect(fresh.admissibility!.output).not.toContain('ADM-RES-JUDICATA')

    const withoutIds = await runWith({ grounds: ['novelty'] })
    expect(withoutIds.admissibility!.output).toContain('未载明证据标识')

    // 空串按「未提供」处理，与原子侧一致，不当作非法 JSON 拒绝。
    const blankTool = createPatentWorkflowRunTool({ model: fakeModel(), search: async () => [] })
    const blankValue = (await blankTool.execute(
      {
        manifestId: 'patent_invalidation_v1',
        input: '请求人主张权利要求 1 不具备新颖性（专利法第22条第2款）。',
        evidence: JSON.stringify([{ id: 'D1', title: '对比文件1' }]),
        priorInvalidationDecision: '',
      },
      exec,
    )) as PatentWorkflowRunOutput
    const blank = ((blankValue.stages ?? []) as WorkflowStageResult[])
      .find(stage => stage.stageId === 'admissibility')
    expect(blank!.degraded).toBe(false)
    expect(blank!.output).toContain('未评估（缺在先决定）')

    for (const malformed of ['{坏', '[]', '{"grounds":"x"}', '{"grounds":["a"],"evidenceIds":"D1"}']) {
      await expect(
        blankTool.execute(
          {
            manifestId: 'patent_invalidation_v1',
            input: '请求人主张权利要求 1 不具备新颖性（专利法第22条第2款）。',
            priorInvalidationDecision: malformed,
          },
          exec,
        ),
        malformed,
      ).rejects.toThrow(/priorInvalidationDecision/u)
    }
  })

  it('reexamination manifest: admissibility measures the three-month request period', async () => {
    const runWith = async (requestDate: string): Promise<WorkflowStageResult | undefined> => {
      const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: async () => [] })
      const value = (await tool.execute(
        {
          manifestId: 'patent_reexamination_v1',
          input: '驳回决定认为权利要求 1 不具备创造性（专利法第22条第3款）。',
          rejectionDecisionDeliveryDate: '2026-03-01',
          requestDate,
          requester: '甲公司',
          patentee: '乙公司',
        },
        exec,
      )) as PatentWorkflowRunOutput
      expect(value.ok).toBe(true)
      return ((value.stages ?? []) as WorkflowStageResult[])
        .find(stage => stage.stageId === 'admissibility')
    }

    const inTime = await runWith('2026-06-01')
    expect(inTime).toBeDefined()
    expect(inTime!.degraded).toBe(false)
    expect(inTime!.output).toContain('期限内')
    expect(inTime!.output).not.toContain('ADM-TIME-REQUEST')
    // requester / patentee 传入后主体资格检查才可达。
    expect(inTime!.output).toContain('ADM-PARTY')

    const late = await runWith('2026-06-02')
    expect(late!.output).toContain('ADM-TIME-REQUEST')

    const recoveredTool = createPatentWorkflowRunTool({ model: fakeModel(), search: async () => [] })
    const recoveredValue = (await recoveredTool.execute(
      {
        manifestId: 'patent_reexamination_v1',
        input: '驳回决定认为权利要求 1 不具备创造性（专利法第22条第3款）。',
        rejectionDecisionDeliveryDate: '2026-03-01',
        requestDate: '2026-06-02',
        recoveryRequested: true,
      },
      exec,
    )) as PatentWorkflowRunOutput
    const recovered = ((recoveredValue.stages ?? []) as WorkflowStageResult[])
      .find(stage => stage.stageId === 'admissibility')
    expect(recovered!.output).toContain('已办恢复手续')
  })

  it('invalidation manifest: citation_check grounds D labels from the novelty and inventiveness stages', async () => {
    const runWith = async (conclusion: string, priorArt: unknown[]): Promise<WorkflowStageResult | undefined> => {
      const model: PatentModelPort = {
        stream: async function* () {
          yield { type: 'delta', text: conclusion }
          yield { type: 'done' }
        },
      }
      const tool = createPatentWorkflowRunTool({ model, search: async () => [] })
      const value = (await tool.execute(
        {
          manifestId: 'patent_invalidation_v1',
          input: '请求人主张权利要求 1 不具备新颖性（专利法第22条第2款）。',
          priorArt: JSON.stringify(priorArt),
        },
        exec,
      )) as PatentWorkflowRunOutput
      expect(value.ok).toBe(true)
      return ((value.stages ?? []) as WorkflowStageResult[])
        .find(stage => stage.stageId === 'citation-check')
    }

    const grounded = await runWith('对比文件 1（D1）公开了权利要求 1 的全部技术特征。', [
      { title: 'CN101234567A 阀体伴热夹套结构' },
    ])
    expect(grounded).toBeDefined()
    expect(grounded!.degraded).toBe(false)
    expect(grounded!.output).toContain('引用全部接地')

    const ungrounded = await runWith('US11452699B2 公开了权利要求 1 的全部技术特征。', [
      { title: 'CN101234567A 阀体伴热夹套结构' },
    ])
    expect(ungrounded).toBeDefined()
    expect(ungrounded!.degraded).toBe(false)
    expect(ungrounded!.output).toContain('US11452699B2')
    expect(ungrounded!.output).toContain('未在检索结果中找到对应对比文件')
  })

  it('invalidation manifest: legal_gaps aggregates evidence and ground coverage', async () => {
    const runWithEvidence = async (evidence: unknown[]): Promise<WorkflowStageResult | undefined> => {
      const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: async () => [] })
      const value = (await tool.execute(
        {
          manifestId: 'patent_invalidation_v1',
          input: '请求人主张权利要求 1 不具备创造性（专利法第22条第3款）。',
          filingDate: '2024-06-01',
          evidenceDeadline: '2024-07-01',
          evidence: JSON.stringify(evidence),
        },
        exec,
      )) as PatentWorkflowRunOutput
      expect(value.ok).toBe(true)
      return ((value.stages ?? []) as WorkflowStageResult[])
        .find(stage => stage.stageId === 'legal_gaps')
    }

    const exhibit = {
      title: 'CN101234567A 阀体伴热夹套结构',
      type: '现有技术',
      sourceUri: 'patent:CN101234567A',
      publicationDate: '2023-01-01',
      grounds: ['创造性'],
      submittedAt: '2024-06-15',
    }
    const blocked = await runWithEvidence([{ ...exhibit, submittedAt: '2024-08-01' }])
    expect(blocked).toBeDefined()
    expect(blocked!.degraded).toBe(false)
    expect(blocked!.output).toContain('未通过')
    expect(blocked!.output).toContain('审查指南第四部分第三章4.3.1、4.3.2、4.3.3')

    const passed = await runWithEvidence([exhibit])
    expect(passed).toBeDefined()
    expect(passed!.degraded).toBe(false)
    // 夹具不提供受理条件所需的理由/主体输入：admissibility 记未评估，block 级未评估
    // 不再算通过；证据检查本身必须是通过项。
    expect(passed!.output).toContain('1 项阻断级检查未评估')
    expect(passed!.output).toContain('[通过] 审查指南第四部分第三章')
  })

  it('novelty manifest: legal_gaps summarizes time baseline, conflicting applications, and novelty', async () => {
    const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: async () => [] })
    const value = (await tool.execute(
      {
        manifestId: 'patent_novelty_v1',
        input: '一种阀体伴热夹套结构，包括阀体和设置在阀体外侧的伴热夹套。',
        claims: '1. 一种阀体伴热夹套结构，其特征在于，包括阀体和设置在阀体外侧的伴热夹套。',
        filingDate: '2024-06-01',
        approveStageIds: ['approval'],
      },
      exec,
    )) as PatentWorkflowRunOutput
    expect(value.ok).toBe(true)
    const gaps = ((value.stages ?? []) as WorkflowStageResult[])
      .find(stage => stage.stageId === 'legal_gaps')
    expect(gaps).toBeDefined()
    expect(gaps!.degraded).toBe(false)
    expect(gaps!.output).toContain('法条缺口汇总（新颖性分析）')
    expect(gaps!.output).toContain('专利法第22条第5款')
    expect(gaps!.output).toContain('抵触申请')
  })

  it('patentability manifest: legal_gaps reports eligibility and claim support coverage', async () => {
    const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: async () => [] })
    const value = (await tool.execute(
      {
        manifestId: 'patent_patentability_v1',
        input: '一种阀体伴热夹套结构，包括阀体和设置在阀体外侧的伴热夹套。',
        claims: '1. 一种阀体伴热夹套结构，其特征在于，包括阀体和设置在阀体外侧的伴热夹套。',
        approveStageIds: ['approval'],
      },
      exec,
    )) as PatentWorkflowRunOutput
    expect(value.ok).toBe(true)
    const gaps = ((value.stages ?? []) as WorkflowStageResult[])
      .find(stage => stage.stageId === 'legal_gaps')
    expect(gaps).toBeDefined()
    expect(gaps!.degraded).toBe(false)
    expect(gaps!.output).toContain('法条缺口汇总（可专利性分析）')
    expect(gaps!.output).toContain('专利法第2条第2款')
    expect(gaps!.output).toContain('专利法第26条第4款')
    expect(gaps!.output).toContain('未评估')
  })

  it('patentability manifest: time baseline and atomic search feed the filtered claim chart', async () => {
    const prompts: string[] = []
    const model: PatentModelPort = {
      stream: async function* (request) {
        const prompt = request.messages.map(m => m.content).join('\n')
        prompts.push(prompt)
        const text = prompt.includes('检索关键词')
          ? '{"keywords":["阀体","伴热夹套"]}'
          : prompt.includes('把权利要求拆分为编号要素')
            ? JSON.stringify({ elements: [], rows: [] })
            : '解析结果：包括阀体与设置在阀体外侧的伴热夹套。'
        yield { type: 'delta', text }
        yield { type: 'done' }
      },
    }
    const search = async () => [
      {
        title: 'D1 阀体结构',
        publicationDate: '2023-01-01',
        url: 'https://example.com/d1',
        snippet: '阀体外侧设置伴热夹套',
      },
      {
        title: 'D2 后公开',
        publicationDate: '2024-07-01',
        url: 'https://example.com/d2',
        snippet: '申请日之后公开的伴热夹套',
      },
    ]
    const tool = createPatentWorkflowRunTool({ model, search })
    const value = (await tool.execute(
      {
        manifestId: 'patent_patentability_v1',
        input: '一种阀体伴热夹套结构',
        claims: '1. 一种阀体伴热夹套结构，其特征在于，包括阀体和设置在阀体外侧的伴热夹套。',
        filingDate: '2024-06-01',
        approveStageIds: ['approval'],
      },
      exec,
    )) as PatentWorkflowRunOutput
    expect(value.ok).toBe(true)
    const stages = (value.stages ?? []) as WorkflowStageResult[]
    expect(stages.find(stage => stage.stageId === 'time_baseline')?.degraded).toBe(false)
    const filter = stages.find(stage => stage.stageId === 'prior_art_filter')
    expect(filter?.degraded).toBe(false)
    expect(filter?.output).toContain('保留 1 篇')
    expect(filter?.output).toContain('排除 1 篇')
    const draftSpecification = stages.find(stage => stage.stageId === 'draft_specification')
    expect(draftSpecification?.degraded).toBe(false)
    expect(draftSpecification?.output).toContain('## 技术领域')
    const specCheck = stages.find(stage => stage.stageId === 'spec_check')
    expect(specCheck?.degraded).toBe(false)
    expect(specCheck?.output).toContain('说明书合规检查')
    // claim-chart 未显式收到 chart_targets：目标由过滤后的 prior_art 派生，排除的 D2 不进入映射。
    const chartPrompt = prompts.find(prompt => prompt.includes('把权利要求拆分为编号要素'))
    expect(chartPrompt).toContain('D1（对比文件：D1 阀体结构')
    expect(chartPrompt).not.toContain('D2 后公开')
    const gaps = stages.find(stage => stage.stageId === 'legal_gaps')
    expect(gaps?.output).toContain('[通过] 专利法第22条第5款')
    expect(gaps?.output).toContain('[通过] 专利法第24条')
    expect(gaps?.output).toContain('专利法第26条第3款')
  })

  it('runs the reexamination and invalidation manifests with their own grounds table and chart mode', async () => {
    const prompts: string[] = []
    const model: PatentModelPort = {
      stream: async function* (request) {
        prompts.push(request.messages.map(m => m.content).join('\n'))
        yield { type: 'delta', text: `产出${prompts.length}` }
        yield { type: 'done' }
      },
    }
    const tool = createPatentWorkflowRunTool({ model, search: async () => [] })
    // 同一份驳回决定按两种程序解读：理由表与图表模式都不同。
    const decision =
      '本驳回决定认为权利要求 1 不具备创造性（专利法第22条第3款），且该实用新型专利的修改超出原说明书范围（专利法第33条）。'

    const reexam = (await tool.execute(
      { manifestId: 'patent_reexamination_v1', input: decision },
      exec,
    )) as PatentWorkflowRunOutput
    expect(reexam.ok).toBe(true)
    expect(prompts.some(p => p.includes('场景模式：reexamination'))).toBe(true)
    const reexamNovelty = prompts.find(p => p.includes('新颖性单独对比'))
    expect(reexamNovelty).toContain('## 上游阶段产出: grounds')
    expect(reexamNovelty).toContain('创造性缺陷')
    expect(reexamNovelty).not.toContain('创造性无效')

    prompts.length = 0
    const invalid = (await tool.execute(
      { manifestId: 'patent_invalidation_v1', input: decision },
      exec,
    )) as PatentWorkflowRunOutput
    expect(invalid.ok).toBe(true)
    expect(prompts.some(p => p.includes('场景模式：invalidity'))).toBe(true)
    const invalidNovelty = prompts.find(p => p.includes('新颖性单独对比'))
    expect(invalidNovelty).toContain('创造性无效（不具备创造性）')
    expect(invalidNovelty).not.toContain('创造性缺陷')
  })

})
