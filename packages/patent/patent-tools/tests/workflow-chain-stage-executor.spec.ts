import { describe, expect, it } from 'vitest'
import type { PipelineState, StageProvider, WorkflowContext, WorkflowStage } from '@deepseek-ai/dsh-patent-core'
import { createChainStageExecutor } from '../src/tool/internal/workflow-helpers.ts'

const stage = (overrides: Partial<WorkflowStage> = {}): WorkflowStage => ({
  id: 'draft',
  strategy: 'chain',
  description: '撰写意见陈述书',
  ...overrides,
})

const ctx = (input: string): WorkflowContext => ({ input })

function captureProvider(
  writingSkillsForStage?: StageProvider['writingSkillsForStage'],
): { provider: StageProvider; prompts: string[] } {
  const prompts: string[] = []
  const provider: StageProvider = {
    callLLM: async (prompt) => {
      prompts.push(prompt)
      return 'ok'
    },
    ...(writingSkillsForStage === undefined ? {} : { writingSkillsForStage }),
  }
  return { provider, prompts }
}

describe('createChainStageExecutor', () => {
  it('无 guidance 时提示词只含角色、阶段描述与材料', async () => {
    const { provider, prompts } = captureProvider()
    const output = await createChainStageExecutor(provider, 'patent_workflow_run')(
      stage(),
      ctx('交底书正文'),
      {},
    )
    expect(output).toBe('ok')
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toContain('撰写意见陈述书')
    expect(prompts[0]).toContain('<data>\n"交底书正文"\n</data>')
  })

  it('有 guidance 时指引插入阶段描述与材料之间', async () => {
    const { provider, prompts } = captureProvider()
    await createChainStageExecutor(provider, 'patent_workflow_run')(
      stage({ guidance: '驳回类型解析表：A-充分公开…' }),
      ctx('交底书正文'),
      {},
    )
    expect(prompts[0]).toContain('撰写意见陈述书\n驳回类型解析表：A-充分公开…\n<data>')
  })

  it('consumes 声明的上游产出按声明顺序注入', async () => {
    const { provider, prompts } = captureProvider()
    const state: PipelineState = { closest: 'D1 选定理由', diff: '区别特征清单', hint: '不应出现' }
    await createChainStageExecutor(provider, 'patent_workflow_run')(
      stage({ consumes: ['diff', 'closest'] }),
      ctx('交底书正文'),
      state,
    )
    const prompt = prompts[0] ?? ''
    expect(prompt).toContain('## 上游阶段产出: diff\n<data>\n"区别特征清单"\n</data>')
    expect(prompt).toContain('## 上游阶段产出: closest\n<data>\n"D1 选定理由"\n</data>')
    expect(prompt.indexOf('上游阶段产出: diff')).toBeLessThan(prompt.indexOf('上游阶段产出: closest'))
    expect(prompt).not.toContain('不应出现')
  })

  it('consumes 声明的阶段无产出时给出显式标记', async () => {
    const { provider, prompts } = captureProvider()
    await createChainStageExecutor(provider, 'patent_workflow_run')(
      stage({ consumes: ['closest'] }),
      ctx('交底书正文'),
      { closest: '   ' },
    )
    expect(prompts[0]).toContain('## 上游阶段产出: closest\n（该阶段无产出）')
  })

  it('consumes 条目带投影时只注入投影，不注入原文', async () => {
    const { provider, prompts } = captureProvider()
    const chart = JSON.stringify({
      elements: [{ id: '1a', claimNo: 1, text: '一种阀体伴热夹套结构', kind: 'preamble' }],
      targets: [{ id: 'CN101234567A', kind: 'prior-art' }],
      rows: [
        { elementId: '1a', targetId: 'CN101234567A', quote: '', pinCite: '', mapping: 'needs-evidence', state: 'needs-evidence', verified: false },
      ],
    }, null, 2)
    await createChainStageExecutor(provider, 'patent_workflow_run')(
      stage({ consumes: ['claim-chart#rows'] }),
      ctx('通知书正文'),
      { 'claim-chart': chart },
    )
    const prompt = prompts[0] ?? ''
    expect(prompt).toContain('## 上游阶段产出: claim-chart\n')
    expect(prompt).toContain('要素映射结论（1 项要素 / 1 篇对比文件')
    // 结构化全文字段不进提示词：投影就是为了不再把整张 JSON 塞进去。
    expect(prompt).not.toContain('"verified"')
  })

  it('未注册的投影直接抛错，不静默退回全文', async () => {
    const { provider } = captureProvider()
    await expect(
      createChainStageExecutor(provider, 'patent_workflow_run')(
        stage({ consumes: ['closest#rows'] }),
        ctx('通知书正文'),
        { closest: 'D1 选定理由' },
      ),
    ).rejects.toThrow(/未注册的投影/)
  })

  it('consumes 声明的上游产出超长时截断并标注', async () => {
    const { provider, prompts } = captureProvider()
    await createChainStageExecutor(provider, 'patent_workflow_run')(
      stage({ consumes: ['closest'] }),
      ctx('交底书正文'),
      { closest: '长'.repeat(4001) },
    )
    const prompt = prompts[0] ?? ''
    expect(prompt).toContain(`"${'长'.repeat(4000)}\\n（截断，完整内容见 run 记录）"`)
    expect(prompt).not.toContain('长'.repeat(4001))
  })

  it('材料超长时同样截断并标注', async () => {
    const { provider, prompts } = captureProvider()
    await createChainStageExecutor(provider, 'patent_workflow_run')(stage(), ctx('文'.repeat(12001)), {})
    const prompt = prompts[0] ?? ''
    expect(prompt).toContain(`"${'文'.repeat(12000)}\\n（截断，完整内容见 run 记录）"`)
    expect(prompt).not.toContain('文'.repeat(12001))
  })

  it('提供 claims 时单独注入权利要求书块', async () => {
    const { provider, prompts } = captureProvider()
    await createChainStageExecutor(provider, 'patent_workflow_run')(
      stage(),
      ctx('通知书正文'),
      { claims: '1. 一种装置，其特征在于…' },
    )
    const prompt = prompts[0] ?? ''
    expect(prompt).toContain('## 权利要求书（本次调用的 claims 参数）\n<data>\n"1. 一种装置，其特征在于…"\n</data>')
  })

  it('未提供 claims 时不注入权利要求书块', async () => {
    const { provider, prompts } = captureProvider()
    await createChainStageExecutor(provider, 'patent_workflow_run')(stage(), ctx('通知书正文'), {})
    expect(prompts[0]).not.toContain('权利要求书（本次调用的 claims 参数）')
  })

  it('回退重跑时把上一轮评审意见接在材料与上游产出之后', async () => {
    const { provider, prompts } = captureProvider()
    await createChainStageExecutor(provider, 'patent_workflow_run')(
      stage({ consumes: ['closest'] }),
      ctx('通知书正文'),
      { closest: 'D1 选定理由', slop_revision_hint: '命中套话表述：填充词「进一步地」 → （删除）' },
    )
    const prompt = prompts[0] ?? ''
    expect(prompt).toContain('## 上一轮评审意见（须逐条处理，不得忽略）\n<data>')
    expect(prompt).toContain('填充词「进一步地」')
    // 顺序：材料 → 上游产出 → 评审意见（评审意见是对本阶段产出的修订要求，不是上游数据）。
    expect(prompt.indexOf('上游阶段产出: closest')).toBeLessThan(prompt.indexOf('上一轮评审意见'))
  })

  it('无评审意见时不注入该块', async () => {
    const { provider, prompts } = captureProvider()
    await createChainStageExecutor(provider, 'patent_workflow_run')(stage(), ctx('通知书正文'), {
      slop_revision_hint: '  ',
    })
    expect(prompts[0]).not.toContain('上一轮评审意见')
  })

  it('提供写作模式时在提示词末尾追加【本阶段写作模式】段', async () => {
    const { provider, prompts } = captureProvider(stageId =>
      stageId === 'draft' ? '  使用开放式过渡，不写「进一步地」。  ' : undefined)
    await createChainStageExecutor(provider, 'patent_workflow_run')(stage(), ctx('通知书正文'), {})
    const prompt = prompts[0] ?? ''
    expect(prompt).toContain('\n\n【本阶段写作模式】\n使用开放式过渡，不写「进一步地」。')
    expect(prompt.endsWith('使用开放式过渡，不写「进一步地」。')).toBe(true)
  })

  it('未提供、阶段未声明或写作模式为空白时提示词逐字节不变', async () => {
    const baseline = captureProvider()
    const undeclared = captureProvider(() => undefined)
    const blank = captureProvider(() => '   ')
    for (const capture of [baseline, undeclared, blank]) {
      await createChainStageExecutor(capture.provider, 'patent_workflow_run')(
        stage(),
        ctx('通知书正文'),
        {},
      )
    }
    expect(undeclared.prompts[0]).toBe(baseline.prompts[0])
    expect(blank.prompts[0]).toBe(baseline.prompts[0])
    expect(baseline.prompts[0]).not.toContain('【本阶段写作模式】')
  })

  it('写作模式按阶段 id 注入，未配置的 stage 不追加', async () => {
    const { provider, prompts } = captureProvider(stageId =>
      stageId === 'claim-chart' ? '只属于 claim-chart 的模式' : undefined)
    await createChainStageExecutor(provider, 'patent_workflow_run')(stage(), ctx('通知书正文'), {})
    expect(prompts[0]).not.toContain('【本阶段写作模式】')
  })
})
