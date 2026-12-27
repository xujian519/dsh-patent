import { describe, expect, it } from 'vitest'
import { DraftSpecificationHandler } from '../src/atoms/draft-specification.ts'
import { SpecCheckHandler } from '../src/atoms/spec-check.ts'

const handler = new DraftSpecificationHandler()
const run = (state: Record<string, unknown>) => handler.execute({ state })

describe('DraftSpecificationHandler', () => {
  it('assembles the five specification parts from the workflow state', async () => {
    const out = await run({
      title: '一种检测装置',
      source_text: '本实施例提供一种检测装置，包括壳体和设置在壳体内的弹簧。',
      technical_field: '机械技术领域',
      main_use: '工业检测',
      problems: ['检测精度不足', 42, ''],
      effects: ['提高检测精度，误差由 2 毫米降至 1 毫米。'],
      embodiments: ['本实施例提供一种检测装置，包括壳体和设置在壳体内的弹簧。'],
      drawing_descriptions: ['整体结构示意图'],
      background: '现有检测装置的检测精度不足。',
      tech_domain: 'mechanical',
      patent_type: 'invention',
      has_drawings: true,
    })
    const specification = String(out.specification)
    for (const heading of ['技术领域', '背景技术', '发明内容', '附图说明', '具体实施方式']) {
      expect(specification).toContain(`## ${heading}`)
    }
    expect(specification).toContain('机械技术领域')
    expect(specification).toContain('检测精度不足')
    expect(specification).toContain('误差由 2 毫米降至 1 毫米')
    expect(specification).toContain('图1为整体结构示意图')
    expect(specification).toContain('实施例1：本实施例提供一种检测装置')
    expect(out.draft_specification_warnings).toEqual([])
    expect(String(out.abstract)).toContain('检测装置')
    expect(String(out.abstract)).not.toContain('关键词：')
    expect(Array.from(String(out.abstract)).length).toBeLessThanOrEqual(300)
  })

  it('uses the resolved domain and the feature table instead of the full text', async () => {
    const resolved = await run({
      title: '一种检测装置',
      resolved_tech_domain: 'mechanical',
      source_text: '本实施例提供一种检测装置，包括壳体和弹簧；数据经接口传输。',
      embodiments: ['本实施例提供一种检测装置，包括壳体和弹簧；数据经接口传输。'],
      has_drawings: true,
    })
    expect(String(resolved.specification)).toContain('机械技术领域')

    // 没有显式领域时，用特征表判断；整段技术方案里的“接口/数据”不应把机械装置判成软件。
    const detected = await run({
      title: '一种检测装置',
      features: ['壳体', '弹簧'],
      source_text: '本实施例提供一种检测装置，包括壳体和弹簧；数据经接口传输。',
      embodiments: ['本实施例提供一种检测装置，包括壳体和弹簧；数据经接口传输。'],
      has_drawings: true,
    })
    expect(String(detected.specification)).toContain('机械技术领域')
  })

  it('derives the title from the first source line and falls back to the solution as the embodiment', async () => {
    const out = await run({
      text: '# 检测装置\n本实施例提供一种检测装置，包括壳体。',
    })
    const specification = String(out.specification)
    expect(specification).toContain('一种检测装置')
    expect(specification).toContain('【撰写指引】记载要解决的技术问题')
    expect(specification).toContain('实施例1：# 检测装置')
  })

  it('keeps a first-line title between 25 and 40 characters', async () => {
    // 审查指南允许发明名称一般 25 字、特殊情况 40 字：26–40 字的合法标题不能被丢弃。
    const title = '一种基于深度学习的工业机器人视觉检测系统及其控制方法'
    const out = await run({ text: `# ${title}\n本实施例提供一种检测装置，包括壳体。` })
    // 断言草案标题行而不只是正文：正文原样包含首行，测不出标题是否被替换。
    expect(String(out.specification)).toContain(`**说明书草案（${title}）**`)
  })

  it('uses a generic title when the first line is a body sentence', async () => {
    const out = await run({ input: '这是一个没有换行且超过二十五个字的技术方案描述文本用于测试标题回退且没有句末标点但长度足够触发回退判定' })
    expect(String(out.specification)).toContain('一种技术方案')
  })

  it('uses a generic title when the first line ends a sentence', async () => {
    const out = await run({ input: '本实施例提供一种检测装置，包括壳体。' })
    expect(String(out.specification)).toContain('一种技术方案')
  })

  it('prefers explicit problem and effect strings over extracted arrays', async () => {
    const out = await run({
      source_text: '一种检测装置，包括壳体。',
      technical_problem: '提升检测精度',
      beneficial_effects: '误差降低 50%',
      problems: ['被忽略的问题'],
      effects: ['被忽略的效果'],
    })
    const specification = String(out.specification)
    expect(specification).toContain('提升检测精度')
    expect(specification).toContain('误差降低 50%')
    expect(specification).not.toContain('被忽略的问题')
    expect(specification).not.toContain('被忽略的效果')
  })

  it('falls back to a generic title when the first line has no title text', async () => {
    const out = await run({ text: '###\n本实施例提供一种检测装置。' })
    expect(String(out.specification)).toContain('一种技术方案')
  })

  it('ignores unknown enums and non-string list entries', async () => {
    const out = await run({
      source_text: '一种检测装置，包括壳体。',
      problems: [null],
      effects: [1],
      tech_domain: 'unknown',
      patent_type: 'design',
    })
    const specification = String(out.specification)
    expect(specification).toContain('本发明涉及')
    expect(specification).toContain('【撰写指引】记载要解决的技术问题')
    expect(specification).toContain('【撰写指引】记载有益效果')
  })

  it('fails loud as degraded when no material is supplied', async () => {
    const out = await run({})
    expect(String(out._error)).toContain('[draft-specification]')
    expect(String(out._error)).toContain('输入为空')
  })

  it('produces a complete draft that spec-check accepts in spec mode', async () => {
    const draft = await run({
      title: '检测装置',
      source_text: '本实施例提供一种检测装置，包括壳体和设置在壳体内的弹簧。',
      problems: ['检测精度不足'],
      effects: ['提高检测精度，误差由 2 毫米降至 1 毫米。'],
      embodiments: ['本实施例提供一种检测装置，包括壳体和设置在壳体内的弹簧。'],
      drawing_descriptions: ['整体结构示意图'],
      background: '现有检测装置的检测精度不足。',
      has_drawings: true,
    })
    expect(draft.complete).toBe(true)
    expect(draft.missing_inputs).toEqual([])
    const checked = await new SpecCheckHandler().execute({
      state: {
        ...draft,
        mode: 'spec',
        text_key: 'specification',
        claims_key: 'claims_draft',
        claims_draft: '1. 一种检测装置，其特征在于，包括壳体和弹簧。',
        figure_analysis: [{ figureNumber: 1, usable: true, components: [{ refNumber: '1' }] }],
        numeral_table: [{ numeral: '1' }],
      },
    })
    expect(checked.spec_check_passed).toBe(true)
    expect(checked.specification_check_passed).toBe(true)
    expect(checked.spec_form_check_passed).toBe(true)
    expect(String(checked.specification_check_report)).toContain('说明书合规检查')
    expect(String(checked.specification_check_report)).toContain('通过')
  })

  it('an unfinished draft fails spec-check and names the missing sections', async () => {
    const draft = await run({ title: '检测装置', source_text: '一种检测装置，包括壳体。' })
    expect(draft.complete).toBe(false)
    expect(draft.missing_inputs).toContain('背景技术')
    const checked = await new SpecCheckHandler().execute({
      state: { ...draft, mode: 'spec', text_key: 'specification' },
    })
    expect(checked.spec_check_passed).toBe(false)
    expect(String(checked.spec_check_report)).toContain('模板占位标记')
  })

  it('omits the drawing section from an invention draft without drawings', async () => {
    const draft = await run({ title: '检测装置', source_text: '一种检测装置，包括壳体。' })
    expect(String(draft.specification)).not.toContain('## 附图说明')
    expect(draft.missing_inputs).not.toContain('附图说明')
  })

  it('keeps the drawing guide for a utility model without drawings', async () => {
    const draft = await run({ title: '检测装置', source_text: '一种检测装置，包括壳体。', patent_type: 'utility_model' })
    expect(String(draft.specification)).toContain('## 附图说明')
    expect(draft.missing_inputs).toContain('附图说明')
  })

  it('derives the background from the resolved technical problem', async () => {
    const out = await run({
      source_text: '一种检测装置，包括壳体。',
      problems: ['检测精度不足'],
    })
    const specification = String(out.specification)
    expect(specification).toContain('现有技术中，检测精度不足')
    expect(specification).not.toContain('【撰写指引】描述现有技术的不足')
  })

  it('uses the technical-solution paragraphs as embodiments when none are supplied', async () => {
    const out = await run({
      source_text: '## 技术方案\n\n将壳体经热碱液处理。\n\n装入弹簧。',
      problems: ['检测精度不足'],
      effects: ['提高检测精度。'],
    })
    const specification = String(out.specification)
    expect(specification).toContain('将壳体经热碱液处理。')
    expect(specification).toContain('装入弹簧。')
    expect(out.complete).toBe(true)
  })

  it('keeps derived embodiments even when a feature table is present', async () => {
    const out = await run({
      source_text: '## 技术方案\n\n将壳体经热碱液处理。\n\n装入弹簧。',
      problems: ['检测精度不足'],
      effects: ['提高检测精度。'],
      features: ['一个与派生块措辞不一致的特征'],
    })
    expect(String(out.specification)).toContain('将壳体经热碱液处理。')
    expect(out.complete).toBe(true)
    expect(String(out.draft_specification_warnings)).toContain('未标注特征编号')
  })
})
