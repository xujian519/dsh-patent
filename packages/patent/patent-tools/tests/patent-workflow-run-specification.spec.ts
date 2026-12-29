import { describe, expect, it } from 'vitest'
import { type PatentModelPort, type WorkflowStageResult } from '@deepseek-ai/dsh-patent-core'
import { buildWorkflowRunContext } from '../src/tool/internal/workflow-helpers.ts'
import { createPatentWorkflowRunTool, type PatentWorkflowRunOutput } from '../src/tool/patent-workflow-run.ts'
import { exec, fakeModel, fakeSearch, useSpecLifecycle } from './patent-workflow-run-support.ts'

useSpecLifecycle()

describe('specification workflow gates', () => {
  const runDisclosure = async (extra: Record<string, unknown>) => {
    const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: fakeSearch })
    return (await tool.execute(
      {
        manifestId: 'patent_disclosure_v1',
        input: '本实施例提供一种检测装置，包括壳体和设置在壳体内的弹簧。',
        approveStageIds: ['review_gate'],
        ...extra,
      },
      exec,
    )) as PatentWorkflowRunOutput
  }

  it('maps structured and JSON-text figureAnalysis and chartTargets identically', async () => {
    const figures = [
      { figureNumber: 1, usable: true, components: [{ refNumber: '1' }] },
      { usable: true, components: [] },
    ]
    const targets = [{ id: 'D1', kind: 'prior-art', title: '对比文件1' }]
    const view = (value: PatentWorkflowRunOutput): Array<[string, boolean | undefined, string | undefined]> =>
      (value.stages ?? []).map((stage) => {
        const record = stage as WorkflowStageResult
        return [record.stageId, record.degraded, record.output]
      })
    const structured = await runDisclosure({ figureAnalysis: figures, chartTargets: targets })
    const text = await runDisclosure({
      figureAnalysis: JSON.stringify(figures),
      chartTargets: JSON.stringify(targets),
    })
    expect(structured.ok).toBe(true)
    expect(view(structured)).toEqual(view(text))
  })

  it('passes a complete invention draft without drawings through spec-check and legal-gaps', async () => {
    const quotedFeature = '包括壳体和设置在壳体内的弹簧'
    const tool = createPatentWorkflowRunTool({
      model: {
        stream: async function* (request) {
          const prompt = request.messages.map(message => message.content).join('\n')
          const text = prompt.includes('problem_insight')
            ? '{"problem_insight": [{"id": "P1", "problem": "p1", "insight": "i1"}]}'
            : `{"features": ["${quotedFeature}"], "problems": ["p1"], "effects": ["e1"]}`
          yield { type: 'delta', text }
          yield { type: 'done' }
        },
      },
      search: fakeSearch,
    })
    const value = (await tool.execute(
      {
        manifestId: 'patent_disclosure_v1',
        input: `本实施例提供一种检测装置，${quotedFeature}。`,
        approveStageIds: ['review_gate'],
        title: '一种检测装置',
        abstract: '摘要内容。',
        background: '现有检测装置的检测精度不足。',
        patentType: 'invention',
        hasDrawings: false,
      },
      exec,
    )) as PatentWorkflowRunOutput
    expect(value.ok).toBe(true)
    const stages = (value.stages ?? []) as WorkflowStageResult[]
    const draft = stages.find(stage => stage.stageId === 'draft_specification')
    expect(draft?.output).toContain('现有检测装置的检测精度不足。')
    expect(draft?.output).toContain('专利类型: invention')
    expect(draft?.output).toContain('**说明书草案（一种检测装置）**')
    expect(draft?.output).toContain(quotedFeature)
    expect(draft?.output).not.toContain('【撰写指引】')
    const specCheck = stages.find(stage => stage.stageId === 'spec_check')
    expect(specCheck?.degraded).toBe(false)
    expect(specCheck?.output).toContain('说明书合规检查（A26.3/A26.4）：通过')
    const gaps = stages.find(stage => stage.stageId === 'legal_gaps')
    expect(gaps?.output).toContain('[通过] 专利法实施细则第20条、第21条')
    expect(gaps?.output).toContain('[未评估] 专利法第26条第3款')
  })

  it('parses the sub-agent figure-analysis output into the array spec-check reads', async () => {
    const fallback = fakeModel()
    const model: PatentModelPort = {
      stream: async function* (request) {
        const prompt = request.messages.map(message => message.content).join('\n')
        if (!prompt.includes('逐图分析附图')) {
          yield* fallback.stream(request)
          return
        }
        yield { type: 'delta', text: '[{"figureNumber":1,"usable":true,"components":[{"refNumber":"1"}]}]' }
        yield { type: 'done' }
      },
    }
    const tool = createPatentWorkflowRunTool({ model, search: fakeSearch })
    const value = await tool.execute({
      manifestId: 'patent_disclosure_v1',
      input: '本实施例提供一种检测装置，包括壳体。',
      approveStageIds: ['review_gate'],
      title: '一种检测装置',
      patentType: 'invention',
      hasDrawings: true,
      figureFiles: ['fig1.svg'],
    }, exec) as PatentWorkflowRunOutput
    const stages = (value.stages ?? []) as WorkflowStageResult[]
    const parsed = stages.find(stage => stage.stageId === 'figure_analysis_parse')
    expect(parsed?.degraded).toBe(false)
    expect(parsed?.output).toContain('"usable": true')
  })

  it('fails a utility model without drawings and blocks the form checkpoint', async () => {
    const value = await runDisclosure({
      title: '一种检测装置',
      background: '现有检测装置的检测精度不足。',
      patentType: 'utility_model',
      hasDrawings: false,
      figureAnalysis: JSON.stringify([
        { figureNumber: 1, usable: true, components: [{ refNumber: '1' }] },
        { usable: true, components: [] },
      ]),
      drawingCount: 1,
      abstractFigureNumber: 1,
      figureFiles: ['fig1.svg'],
    })
    const stages = (value.stages ?? []) as WorkflowStageResult[]
    const specCheck = stages.find(stage => stage.stageId === 'spec_check')
    expect(specCheck?.output).toContain('未通过')
    const gaps = stages.find(stage => stage.stageId === 'legal_gaps')
    expect(gaps?.output).toContain('[未通过] 专利法实施细则第20条、第21条')
  })
})

describe('specification inputs', () => {
  it('maps title, abstract, patent type, drawings and figure analysis into the workflow state', () => {
    const ctx = buildWorkflowRunContext({
      input: '技术交底书',
      title: '一种检测装置',
      abstract: '摘要内容。',
      background: '现有检测装置精度不足。',
      patentType: 'utility_model',
      hasDrawings: true,
      figureAnalysis: [{ figureNumber: 1, usable: true, components: [{ refNumber: '1' }] }],
      figureFiles: ['fig1.svg'],
      drawingCount: 1,
      abstractFigureNumber: 1,
    })
    expect(ctx).toMatchObject({
      title: '一种检测装置',
      abstract: '摘要内容。',
      background: '现有检测装置精度不足。',
      patent_type: 'utility_model',
      has_drawings: true,
      figure_analysis: [{ figureNumber: 1, usable: true, components: [{ refNumber: '1' }] }],
      figure_files: ['fig1.svg'],
      drawing_count: 1,
      abstract_figure_number: 1,
    })
  })

  it('maps the claim-count ceiling into the workflow state', () => {
    expect(buildWorkflowRunContext({ input: '技术交底书', maxClaims: 8 }).max_claims).toBe(8)
    expect(buildWorkflowRunContext({ input: '技术交底书' })).not.toHaveProperty('max_claims')
  })

  it('attaches the run input as inline evidence to bare product chart targets', () => {
    const attached = buildWorkflowRunContext({
      input: '被控产品说明书：壳体与滤芯。',
      chartTargets: JSON.stringify([
        { id: 'P1', kind: 'product', title: '被控产品A' },
        { id: 'D1', kind: 'prior-art', title: '对比文件1', source_path: 'compare.md' },
      ]),
    })
    const targets = JSON.parse(String(attached.chart_targets)) as Array<Record<string, unknown>>
    expect(targets[0]).toMatchObject({ id: 'P1', text: '被控产品说明书：壳体与滤芯。' })
    // 对比文件正文来自 source_path：不得借用运行输入，否则引用会对照错文档。
    expect(targets[1]).not.toHaveProperty('text')
    // 非数组 JSON 与非对象条目原样保留：由原子给出可操作的错误，不在映射层静默重写。
    const notArray = JSON.stringify({ id: 'P1', kind: 'product' })
    expect(buildWorkflowRunContext({ input: '交底书', chartTargets: notArray }).chart_targets).toBe(notArray)
    const mixed = buildWorkflowRunContext({
      input: '被控产品说明书',
      chartTargets: JSON.stringify([null, { id: 'P1', kind: 'product', title: 'A' }]),
    })
    const mixedTargets = JSON.parse(String(mixed.chart_targets)) as unknown[]
    expect(mixedTargets[0]).toBeNull()
    expect(mixedTargets[1]).toMatchObject({ id: 'P1', text: '被控产品说明书' })
    const explicit = JSON.stringify([{ id: 'P1', kind: 'product', text: '自带正文' }])
    expect(buildWorkflowRunContext({ input: '交底书', chartTargets: explicit }).chart_targets).toBe(explicit)
    expect(buildWorkflowRunContext({ input: '交底书', chartTargets: '[]' }).chart_targets).toBe('[]')
    // 非法 JSON 原样传递：由原子给出可操作的错误，不在映射层静默重写。
    expect(buildWorkflowRunContext({ input: '交底书', chartTargets: '{bad json' }).chart_targets).toBe('{bad json')
  })

  it('rejects a non-positive claim-count ceiling before the run starts', async () => {
    const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: async () => [] })
    await expect(tool.execute(
      { manifestId: 'patent_novelty_v1', input: '交底书正文', maxClaims: 0 },
      exec,
    )).rejects.toThrow(/maxClaims/)
  })

  it('maps search-coverage knobs into the workflow state and keeps the single-round default', () => {
    const configured = buildWorkflowRunContext({
      input: '技术交底书',
      maxSearchRounds: 3,
      coverageThreshold: 2,
      maxResultsPerRound: 4,
    })
    expect(configured).toMatchObject({
      search_max_rounds: '3',
      coverage_threshold: '2',
      max_results_per_round: '4',
    })

    const fallback = buildWorkflowRunContext({ input: '技术交底书' })
    expect(fallback).toMatchObject({ search_max_rounds: '1', coverage_threshold: '0' })
    expect(fallback).not.toHaveProperty('max_results_per_round')
  })

  it('passes the deployment search-coverage knobs through the tool run', async () => {
    const searches: Array<{ query: string; maxResults: number | undefined }> = []
    const model: PatentModelPort = {
      stream: async function* (request) {
        const prompt = request.messages.map(m => m.content).join('\n')
        let text = '{"features":["阀体"],"problems":["p1"],"effects":["e1"]}'
        if (prompt.includes('problem_insight')) text = '{"problem_insight": [{"id": "P1", "problem": "p1", "insight": "i1"}]}'
        else if (prompt.includes('检索关键词')) text = '{"keywords":["阀体","伴热夹套"]}'
        else if (prompt.includes('生成新颖性分析结论')) text = '对比文件 D1 公开了全部技术特征。'
        yield { type: 'delta', text }
        yield { type: 'done' }
      },
    }
    const tool = createPatentWorkflowRunTool({
      model,
      search: async (query, options) => {
        searches.push({ query, maxResults: options?.maxResults })
        return [{ title: 'D1', publicationDate: '2023-01-01', url: 'https://example.com/d1', snippet: '阀体' }]
      },
      searchCoverage: { maxSearchRounds: 3, coverageThreshold: 4, maxResultsPerRound: 4 },
    })
    const value = (await tool.execute(
      { manifestId: 'patent_novelty_v1', input: '交底书正文', claims: '1. 一种装置，其特征在于，包括壳体。', approveStageIds: ['approval'] },
      exec,
    )) as PatentWorkflowRunOutput
    expect(value.ok).toBe(true)
    // 三轮上限与每轮条数上限都真正传到检索端口，而不是只把配置读进上下文。
    expect(searches).toHaveLength(3)
    expect(searches.every(entry => entry.maxResults === 4)).toBe(true)
    const searchStage = ((value.stages ?? []) as WorkflowStageResult[]).find(stage => stage.stageId === 'search')
    expect(searchStage?.degraded).toBe(false)
    expect(searchStage?.output).toContain('检索覆盖度')
    expect(searchStage?.output).toContain('第 3 轮')
  })

  it('rejects malformed figure-analysis entries at the tool input boundary', async () => {
    const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: fakeSearch })
    const cases: Array<[string, string]> = [
      ['{"usable":true}', 'figureAnalysis 必须是 JSON 数组'],
      ['[null]', 'figureAnalysis[0] 必须是对象'],
      ['[{"usable":"yes","components":[]}]', 'figureAnalysis[0].usable 必须是布尔值'],
      ['[{"usable":true,"figureNumber":0,"components":[]}]', 'figureAnalysis[0].figureNumber 必须是正整数'],
      ['[{"usable":true}]', 'figureAnalysis[0].components 必须是数组'],
      ['[{"usable":true,"components":[null]}]', 'figureAnalysis[0].components[0] 必须是对象'],
      ['[{"usable":true,"components":[{"refNumber":1}]}]', 'figureAnalysis[0].components[0].refNumber 必须是字符串'],
    ]
    for (const [figureAnalysis, message] of cases) {
      await expect(
        tool.execute({ manifestId: 'patent_disclosure_v1', input: 'x', figureAnalysis }, exec),
        message,
      ).rejects.toThrow(message)
    }
  })

  it('rejects non-positive drawing counts and abstract figure numbers', async () => {
    const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: fakeSearch })
    await expect(
      tool.execute({ manifestId: 'patent_disclosure_v1', input: 'x', drawingCount: 0 }, exec),
    ).rejects.toThrow(/drawingCount/)
    await expect(
      tool.execute({ manifestId: 'patent_disclosure_v1', input: 'x', abstractFigureNumber: 0 }, exec),
    ).rejects.toThrow(/abstractFigureNumber/)
  })
})
