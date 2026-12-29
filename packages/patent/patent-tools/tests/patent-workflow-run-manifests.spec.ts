import { describe, expect, it } from 'vitest'
import { type PatentModelPort, type WorkflowStageResult } from '@deepseek-ai/dsh-patent-core'
import { createPatentWorkflowRunTool, type PatentWorkflowRunOutput } from '../src/tool/patent-workflow-run.ts'
import { exec, fakeModel, useSpecLifecycle } from './patent-workflow-run-support.ts'

useSpecLifecycle()

describe('patent_workflow_run — novelty, inventiveness, and OA-response manifests', () => {
  it('disclosure manifest: prior-art filtering drops post-cutoff hits before novelty', async () => {
    const prompts: string[] = []
    const model: PatentModelPort = {
      stream: async function* (request) {
        const prompt = request.messages.map(m => m.content).join('\n')
        prompts.push(prompt)
        yield {
          type: 'delta',
          text: prompt.includes('检索关键词')
            ? '{"keywords":["壳体"]}'
            : '{"features":["f1"],"problems":["p1"],"effects":["e1"]}',
        }
        yield { type: 'done' }
      },
    }
    const search = async () => [
      { title: 'D1 申请日前', publicationDate: '2023-01-01', url: 'https://example.com/d1' },
      { title: 'D2 申请日后', publicationDate: '2024-07-01', url: 'https://example.com/d2' },
    ]
    const tool = createPatentWorkflowRunTool({ model, search })
    const value = (await tool.execute(
      { manifestId: 'patent_disclosure_v1', input: 'technical disclosure', filingDate: '2024-06-01' },
      exec,
    )) as PatentWorkflowRunOutput
    expect(value.ok).toBe(true)
    expect(prompts.some(prompt => prompt.includes('检索关键词'))).toBe(true)
    const stages = (value.stages ?? []) as WorkflowStageResult[]
    expect(stages.find(s => s.stageId === 'time_baseline')?.degraded).toBe(false)
    expect(stages.find(s => s.stageId === 'generate_keywords')?.degraded).toBe(false)
    const filter = stages.find(s => s.stageId === 'prior_art_filter')
    expect(filter?.degraded).toBe(false)
    expect(filter?.output).toContain('保留 1 篇')
    expect(filter?.output).toContain('排除 1 篇')
  })

  it('novelty manifest: filingDate/priorityDate establish the prior-art cutoff', async () => {
    const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: async () => [] })
    const value = (await tool.execute(
      {
        manifestId: 'patent_novelty_v1',
        input: '交底书正文',
        filingDate: '2024-06-01',
        priorityDate: '2023-06-01',
      },
      exec,
    )) as PatentWorkflowRunOutput
    expect(value.ok).toBe(true)
    const stages = (value.stages ?? []) as WorkflowStageResult[]
    const baseline = stages.find(s => s.stageId === 'time_baseline')
    expect(baseline).toBeDefined()
    expect(baseline!.output).toContain('2023-06-01')
    expect(baseline!.output).toContain('优先权日')
    expect(baseline!.degraded).toBe(false)
    expect(value.degradedSteps ?? []).not.toContain('time_baseline')
  })

  it('rejects an unparseable filingDate at the tool input boundary', async () => {
    const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: async () => [] })
    await expect(
      tool.execute({ manifestId: 'patent_novelty_v1', input: 'x', filingDate: '2024-13-01' }, exec),
    ).rejects.toThrow(/filingDate/)
  })

  it('novelty manifest: conflictingApplications runs the A22.2 second-sentence check', async () => {
    const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: async () => [] })
    const value = (await tool.execute(
      {
        manifestId: 'patent_novelty_v1',
        input: '交底书正文',
        filingDate: '2024-06-01',
        conflictingApplications: JSON.stringify([
          {
            applicationNumber: 'CN202310000001',
            publicationNumber: 'CN123456A',
            title: '在先申请',
            filingDate: '2023-01-01',
            publicationDate: '2024-07-01',
            sameInvention: true,
          },
        ]),
      },
      exec,
    )) as PatentWorkflowRunOutput
    expect(value.ok).toBe(true)
    const stages = (value.stages ?? []) as WorkflowStageResult[]
    const check = stages.find(s => s.stageId === 'conflicting_application')
    expect(check).toBeDefined()
    expect(check!.degraded).toBe(false)
    expect(check!.output).toContain('确认 1 件')
    expect(check!.output).toContain('仅用于新颖性判断')
  })

  it('novelty manifest: numeric_range compares claim numbers with supplied priorArt', async () => {
    const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: async () => [] })
    const value = (await tool.execute(
      {
        manifestId: 'patent_novelty_v1',
        input: '交底书正文',
        claims: '1. 一种装置，其特征在于，温度为 50-80℃。',
        priorArt: JSON.stringify([{ title: 'D1', snippet: 'D1 公开温度为 60-90℃。' }]),
      },
      exec,
    )) as PatentWorkflowRunOutput
    expect(value.ok).toBe(true)
    const stages = (value.stages ?? []) as WorkflowStageResult[]
    const check = stages.find(s => s.stageId === 'numeric_range')
    expect(check).toBeDefined()
    expect(check!.degraded).toBe(false)
    expect(check!.output).toContain('破坏新颖性')
    expect(check!.output).toContain('[claim × D1]')
  })

  it('novelty manifest: atomic search feeds prior-art filtering and citation grounding', async () => {
    const prompts: string[] = []
    const model: PatentModelPort = {
      stream: async function* (request) {
        const prompt = request.messages.map(m => m.content).join('\n')
        prompts.push(prompt)
        const text = prompt.includes('检索关键词')
          ? '{"keywords":["阀体","伴热夹套"]}'
          : prompt.includes('生成新颖性分析结论')
            ? '对比文件 D1 公开了全部技术特征，不具备新颖性。'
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
      { title: 'D2 后公开', publicationDate: '2024-07-01', url: 'https://example.com/d2' },
    ]
    const tool = createPatentWorkflowRunTool({ model, search })
    const value = (await tool.execute(
      {
        manifestId: 'patent_novelty_v1',
        input: '一种阀体伴热夹套结构',
        filingDate: '2024-06-01',
        approveStageIds: ['approval'],
      },
      exec,
    )) as PatentWorkflowRunOutput
    expect(value.ok).toBe(true)
    expect(value.completed).toBe(true)
    expect(value.degradedSteps ?? []).toEqual([])
    const stages = (value.stages ?? []) as WorkflowStageResult[]
    const searchStage = stages.find(s => s.stageId === 'search')
    expect(searchStage?.atom).toBe('search')
    expect(searchStage?.output).toContain('检索到 2 篇相关文献')
    expect(searchStage?.output).toContain('D1 阀体结构')
    expect(searchStage?.output).toContain('阀体外侧设置伴热夹套')
    const filter = stages.find(s => s.stageId === 'prior_art_filter')
    expect(filter?.degraded).toBe(false)
    expect(filter?.output).toContain('保留 1 篇')
    expect(filter?.output).toContain('排除 1 篇')
    const citation = stages.find(s => s.stageId === 'citation_check')
    expect(citation?.degraded).toBe(false)
    expect(citation?.output).toContain('引用全部接地')
    expect(citation?.output).toContain('D1')
    // 收口阶段只能读到阶段产出文本：检索摘要必须携带命中详情，过滤结论必须可消费。
    const compare = prompts.find(p => p.includes('逐项对比技术特征与现有技术'))
    expect(compare).toContain('D1 阀体结构')
    expect(compare).toContain('## 上游阶段产出: prior_art_filter')
  })

  it('novelty manifest: citation-check rejects a citation to a filtered-out document', async () => {
    const prompts: string[] = []
    const model: PatentModelPort = {
      stream: async function* (request) {
        const prompt = request.messages.map(m => m.content).join('\n')
        prompts.push(prompt)
        const text = prompt.includes('检索关键词')
          ? '{"keywords":["阀体"]}'
          : prompt.includes('生成新颖性分析结论')
            ? '对比文件 D2 公开了全部技术特征。'
            : '解析结果：阀体。'
        yield { type: 'delta', text }
        yield { type: 'done' }
      },
    }
    const search = async () => [
      { title: 'D1 早公开', publicationDate: '2023-01-01', url: 'https://example.com/d1' },
      { title: 'D2 截止日后公开', publicationDate: '2024-07-01', url: 'https://example.com/d2' },
    ]
    const tool = createPatentWorkflowRunTool({ model, search })
    const value = (await tool.execute(
      {
        manifestId: 'patent_novelty_v1',
        input: '一种阀体',
        filingDate: '2024-06-01',
        approveStageIds: ['approval'],
      },
      exec,
    )) as PatentWorkflowRunOutput
    expect(prompts.some(prompt => prompt.includes('检索关键词'))).toBe(true)
    expect(prompts.some(prompt => prompt.includes('生成新颖性分析结论'))).toBe(true)
    const citation = ((value.stages ?? []) as WorkflowStageResult[])
      .find(s => s.stageId === 'citation_check')
    expect(citation?.degraded).toBe(false)
    expect(citation?.output).toContain('D2')
    expect(citation?.output).toContain('未在检索结果中找到')
  })

  it('inventiveness manifest: time baseline, search, and prior-art filtering feed the three-step method', async () => {
    const prompts: string[] = []
    const model: PatentModelPort = {
      stream: async function* (request) {
        const prompt = request.messages.map(m => m.content).join('\n')
        prompts.push(prompt)
        const text = prompt.includes('专利权利要求分析专家')
          ? JSON.stringify({
            elements: [{ id: '1a', claimNo: 1, text: '一种装置', kind: 'preamble' }],
            rows: [],
          })
          : prompt.includes('检索关键词')
            ? '{"keywords":["壳体","限位凸台"]}'
            : prompt.includes('生成创造性结论')
              ? '对比文件 D1 给出了技术启示，不具备创造性。'
              : '产出：区别特征为限位凸台。'
        yield { type: 'delta', text }
        yield { type: 'done' }
      },
    }
    const search = async () => [
      { title: 'D1 早公开', publicationDate: '2023-01-01', url: 'https://example.com/d1', snippet: '壳体内设置限位凸台' },
      { title: 'D2 后公开', publicationDate: '2024-07-01', url: 'https://example.com/d2' },
    ]
    const tool = createPatentWorkflowRunTool({ model, search })
    const value = (await tool.execute(
      {
        manifestId: 'patent_inventiveness_v1',
        input: '一种装置，包括壳体和限位凸台。',
        filingDate: '2024-06-01',
        approveStageIds: ['approval'],
      },
      exec,
    )) as PatentWorkflowRunOutput
    expect(value.ok).toBe(true)
    expect(value.completed).toBe(true)
    const stages = (value.stages ?? []) as WorkflowStageResult[]
    expect(stages.find(s => s.stageId === 'time_baseline')?.degraded).toBe(false)
    const filter = stages.find(s => s.stageId === 'prior_art_filter')
    expect(filter?.degraded).toBe(false)
    expect(filter?.output).toContain('保留 1 篇')
    expect(filter?.output).toContain('排除 1 篇')
    const citation = stages.find(s => s.stageId === 'citation_check')
    expect(citation?.degraded).toBe(false)
    expect(citation?.output).toContain('引用全部接地')
    const closest = prompts.find(p => p.includes('确定最接近的现有技术'))
    expect(closest).toContain('D1 早公开')
    expect(closest).toContain('## 上游阶段产出: prior_art_filter')
  })

  it('inventiveness manifest: problem_check rejects a problem restating the distinguishing feature', async () => {
    const runWithProblem = async (problem: string): Promise<WorkflowStageResult | undefined> => {
      const model: PatentModelPort = {
        stream: async function* (request) {
          const prompt = request.messages.map(m => m.content).join('\n')
          const output = prompt.includes('专利权利要求分析专家')
            ? JSON.stringify({
              elements: [{ id: '1a', claimNo: 1, text: '一种装置', kind: 'preamble' }],
              rows: [],
            })
            : prompt.includes('实质对比确定区别技术特征')
              ? JSON.stringify({
                distinguishing_features: ['设置限位凸台'],
                actual_technical_problem: problem,
                effect_of_diff: '可靠定位',
              })
              : '产出'
          yield { type: 'delta', text: output }
          yield { type: 'done' }
        },
      }
      const tool = createPatentWorkflowRunTool({ model, search: async () => [] })
      const value = (await tool.execute(
        { manifestId: 'patent_inventiveness_v1', input: '一种装置，包括壳体。' },
        exec,
      )) as PatentWorkflowRunOutput
      expect(value.ok).toBe(true)
      return ((value.stages ?? []) as WorkflowStageResult[]).find(s => s.stageId === 'problem_check')
    }

    const rejected = await runWithProblem('如何设置限位凸台')
    expect(rejected).toBeDefined()
    expect(rejected!.degraded).toBe(false)
    expect(rejected!.output).toContain('未通过')
    expect(rejected!.output).toContain('区别特征自身')

    const accepted = await runWithProblem('如何将装配温度从95℃降至78℃')
    expect(accepted).toBeDefined()
    expect(accepted!.degraded).toBe(false)
    expect(accepted!.output).toContain('通过')
  })

  it('oa-response manifest: response_check flags a missing rejection ground in the draft', async () => {
    const notice =
      '权利要求 1-2 不具备创造性，不符合专利法第22条第3款的规定；权利要求 3 的保护范围不清楚，不符合专利法第26条第4款的规定。'
    const runWithDraft = async (draft: string): Promise<WorkflowStageResult | undefined> => {
      const model: PatentModelPort = {
        stream: async function* (request) {
          const prompt = request.messages.map(m => m.content).join('\n')
          const output = prompt.includes('撰写意见陈述书') ? draft : '{"features":["f1"]}'
          yield { type: 'delta', text: output }
          yield { type: 'done' }
        },
      }
      const tool = createPatentWorkflowRunTool({ model, search: async () => [] })
      const value = (await tool.execute(
        { manifestId: 'patent_oa_response_v1', input: notice },
        exec,
      )) as PatentWorkflowRunOutput
      expect(value.ok).toBe(true)
      return ((value.stages ?? []) as WorkflowStageResult[])
        .find(stage => stage.stageId === 'response_check')
    }

    const missing = await runWithDraft('关于创造性：对比文件 1 与 2 的结合无技术启示。')
    expect(missing).toBeDefined()
    expect(missing!.degraded).toBe(false)
    expect(missing!.output).toContain('未通过')
    expect(missing!.output).toContain('不清楚')

    const covered = await runWithDraft(
      '关于创造性：对比文件 1 与 2 的结合无技术启示。\n关于不清楚：修改权利要求 3 的表述。',
    )
    expect(covered).toBeDefined()
    expect(covered!.degraded).toBe(false)
    expect(covered!.output).toContain('通过')
  })

  it('oa-response manifest: amendment_basis rejects a new feature absent from the original application', async () => {
    const notice = '权利要求 1 不具备创造性，不符合专利法第22条第3款的规定。'
    const originalClaims = '1. 一种装置，包括壳体，其特征在于，所述壳体上设置有散热孔和过滤网。'
    const runWithDraft = async (draft: string): Promise<WorkflowStageResult | undefined> => {
      const model: PatentModelPort = {
        stream: async function* (request) {
          const prompt = request.messages.map(m => m.content).join('\n')
          const output = prompt.includes('撰写意见陈述书') ? draft : '{"features":["f1"]}'
          yield { type: 'delta', text: output }
          yield { type: 'done' }
        },
      }
      const tool = createPatentWorkflowRunTool({ model, search: async () => [] })
      const value = (await tool.execute(
        { manifestId: 'patent_oa_response_v1', input: notice, claims: originalClaims },
        exec,
      )) as PatentWorkflowRunOutput
      expect(value.ok).toBe(true)
      return ((value.stages ?? []) as WorkflowStageResult[])
        .find(stage => stage.stageId === 'amendment_basis')
    }

    const added = await runWithDraft(
      [
        '关于创造性：对比文件 1 未公开散热孔。',
        '修改后权利要求书：',
        '1. 一种装置，包括壳体，其特征在于，所述壳体上设置有散热孔，所述壳体内设置有不锈钢材质的过滤网。',
      ].join('\n'),
    )
    expect(added).toBeDefined()
    expect(added!.degraded).toBe(false)
    expect(added!.output).toContain('未通过')
    expect(added!.output).toContain('不锈钢')

    const supported = await runWithDraft(
      [
        '关于创造性：对比文件 1 未公开散热孔。',
        '修改后权利要求书：',
        '1. 一种装置，包括壳体，其特征在于，所述壳体上设置有散热孔和过滤网。',
      ].join('\n'),
    )
    expect(supported).toBeDefined()
    expect(supported!.degraded).toBe(false)
    expect(supported!.output).toContain('通过')
  })

})
