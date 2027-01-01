import { describe, expect, it } from 'vitest'
import type { SpecViolation } from '../src/tool/spec-types.ts'
import { SpecCheckHandler } from '../src/atoms/spec-check.ts'

const handler = new SpecCheckHandler()

const VALID_SPEC = [
  '## 技术领域',
  '本发明涉及一种检测装置。',
  '## 背景技术',
  '现有检测装置存在精度不足的问题。',
  '## 发明内容',
  '本发明要解决现有检测装置精度不足的技术问题。',
  '本发明提供一种高精度检测装置。',
  '本发明的有益效果是：与现有技术相比，检测精度提高20%。',
  '## 附图说明',
  '图1是本发明实施例的结构示意图。',
  '## 具体实施方式',
  '实施例1：如图1所示，本实施例提供一种检测装置，包括壳体。',
].join('\n')

const run = (state: Record<string, unknown>) => handler.execute({ state })

describe('SpecCheckHandler', () => {
  it('spec mode passes a complete specification and reports the spec rule set', async () => {
    const text = VALID_SPEC
      .replace('图1是本发明实施例的结构示意图。', '图1是本发明实施例的结构示意图；图中：1-壳体。')
      .replace('实施例1：如图1所示，本实施例提供一种检测装置，包括壳体。', '实施例1：如图1所示，本实施例提供一种检测装置，包括壳体1。')
    const out = await run({
      mode: 'spec',
      text,
      patent_type: 'invention',
      has_drawings: true,
      figure_analysis: [{ figureNumber: 1, usable: true, components: [{ refNumber: '1', name: '壳体' }] }],
      numeral_table: [{ numeral: '1' }],
    })
    expect(out.spec_check_passed).toBe(true)
    expect(out.spec_check_score).toBe(1)
    expect(out.spec_check_violations).toEqual([])
    expect(String(out.spec_check_report)).toContain('说明书合规检查')
    expect(String(out.spec_check_report)).toContain('通过')
    expect(out.specification_check_passed).toBe(true)
    expect(out.specification_check_report).toBe(out.spec_check_report)
    expect(out.spec_form_check_passed).toBe(true)
    expect(out.spec_figure_check_passed).toBe(true)
    expect(out.spec_prohibitions_check_passed).toBe(true)
    expect(Array.isArray(out.spec_not_assessed)).toBe(true)
  })

  it('spec mode reads an upstream enablement report as an evaluated input and ignores degraded markers', async () => {
    const report = '充分公开实体判定（A26.3）：通过'
    const out = await run({ mode: 'spec', text: VALID_SPEC, enablement_report: report })
    expect(String(out.spec_check_report)).toContain(`enablement_report ${report.length} 字`)

    const degradedOut = await run({
      mode: 'spec',
      text: VALID_SPEC,
      enablement_report: '[WORKFLOW_DEGRADED] 未配置模型客户端',
    })
    expect(String(degradedOut.spec_check_report)).not.toContain('enablement_report ')
  })

  it('spec mode records an upstream claim-breadth report and ignores degraded markers', async () => {
    const report = '权利要求概括范围判定（A26.4）：通过'
    const out = await run({ mode: 'spec', text: VALID_SPEC, claim_breadth_report: report })
    expect(String(out.spec_check_report)).toContain(`claim_breadth_report ${report.length} 字`)

    const degradedOut = await run({
      mode: 'spec',
      text: VALID_SPEC,
      claim_breadth_report: '[WORKFLOW_DEGRADED] 未配置模型客户端',
    })
    expect(String(degradedOut.spec_check_report)).not.toContain('claim_breadth_report ')
  })

  it('spec mode reads title, abstract, patent type, drawings and figure analysis', async () => {
    const out = await run({
      mode: 'spec',
      text: VALID_SPEC,
      title: '一种检测装置',
      abstract: '摘要内容。',
      patent_type: 'invention',
      has_drawings: true,
      figure_analysis: [{ usable: true, components: [{ refNumber: '1' }] }],
      drawing_count: 2,
      abstract_figure_number: 9,
    })
    const violations = out.spec_check_violations as SpecViolation[]
    expect(violations.find(v => v.rule === 'drawing_count')?.severity).toBe('error')
    expect(violations.find(v => v.rule === 'abstract_drawing_number')?.severity).toBe('error')
    expect(out.spec_form_check_passed).toBe(false)
    expect(out.spec_figure_check_passed).toBe(false)
    const notAssessed = out.spec_not_assessed as Array<{ id: string }>
    expect(notAssessed.map(item => item.id)).not.toContain('figure-analysis')
  })

  it('spec mode reads the numeral table and reports an unregistered figure mark', async () => {
    const out = await run({
      mode: 'spec',
      text: VALID_SPEC,
      patent_type: 'invention',
      figure_analysis: [{ usable: true, components: [{ refNumber: '1' }, { refNumber: '2' }] }],
      numeral_table: [{ numeral: '1' }],
    })
    const violations = out.spec_check_violations as SpecViolation[]
    const missing = violations.find(v => v.rule === 'figure_numeral_table')
    expect(missing?.severity).toBe('warning')
    expect(missing?.message).toContain('2')
    expect(out.spec_check_warnings).toEqual([])
  })

  it('spec mode skips the numeral-table check when no table is supplied', async () => {
    const out = await run({
      mode: 'spec',
      text: VALID_SPEC,
      patent_type: 'invention',
      figure_analysis: [{ usable: true, components: [{ refNumber: '9' }] }],
    })
    const violations = out.spec_check_violations as SpecViolation[]
    expect(violations.find(v => v.rule === 'figure_numeral_table')).toBeUndefined()
    expect(out.spec_check_warnings).toEqual([])
  })

  it('spec mode degrades a malformed numeral table to a warning instead of failing', async () => {
    for (const table of [['1'], [[]], [{}], [{ numeral: '  ' }]]) {
      const out = await run({
        mode: 'spec',
        text: VALID_SPEC,
        patent_type: 'invention',
        figure_analysis: [{ usable: true, components: [{ refNumber: '9' }] }],
        numeral_table: table,
      })
      expect(out.spec_check_passed).toBe(true)
      expect(out.spec_check_warnings).toHaveLength(1)
      expect(String((out.spec_check_warnings as string[])[0])).toContain('形状不合法')
      const violations = out.spec_check_violations as SpecViolation[]
      expect(violations.find(v => v.rule === 'figure_numeral_table')).toBeUndefined()
    }
  })

  it('spec mode fails a utility model without drawings', async () => {
    const out = await run({ mode: 'spec', text: VALID_SPEC, patent_type: 'utility_model', has_drawings: false })
    const violations = out.spec_check_violations as SpecViolation[]
    expect(violations.find(v => v.rule === 'utility_model_drawings')?.severity).toBe('error')
    expect(out.spec_form_check_passed).toBe(false)
  })

  it('spec mode keeps blocking not-assessed figure evidence and formal blockers in spec_form_check', async () => {
    const out = await run({
      mode: 'spec',
      text: VALID_SPEC,
      patent_type: 'invention',
      has_drawings: true,
    })
    expect(out.spec_form_check_passed).toBe(false)
    expect(String(out.spec_form_check_report)).toContain('正式提交阻断')
    expect(String(out.spec_form_check_report)).toContain('未通过')
    expect(String(out.spec_form_check_report)).toContain('figure-analysis')
    const warningBlocked = await run({
      mode: 'spec',
      text: `${VALID_SPEC}\n图2中包括标号2。`,
      patent_type: 'invention',
      has_drawings: true,
      figure_analysis: [{ figureNumber: 1, usable: true, components: [{ refNumber: '1' }] }, { figureNumber: 2, usable: true, components: [{ refNumber: '2' }] }],
      numeral_table: [{ numeral: '1' }],
    })
    expect(warningBlocked.spec_form_check_passed).toBe(false)
  })

  it('spec mode does not report a claims verdict when no claims are supplied', async () => {
    const out = await run({ mode: 'spec', text: VALID_SPEC, patent_type: 'invention' })
    expect(out.spec_claims_check_passed).toBeUndefined()
    expect(out.spec_claims_check_report).toBeUndefined()
  })

  it('spec mode writes separate form, claims, figure and prohibition verdicts', async () => {
    const out = await run({
      mode: 'spec',
      text: `${VALID_SPEC}\n对比文件为世界领先方案。`,
      claims: '1. 一种检测装置，其特征在于，包括所述壳体、所述弹簧、所述电机。',
      patent_type: 'invention',
    })
    expect(out.spec_form_check_passed).toBe(false)
    expect(out.spec_prohibitions_check_passed).toBe(false)
    expect(out.spec_claims_check_passed).toBe(false)
    expect(String(out.spec_form_check_report)).toContain('说明书形式检查')
    expect(String(out.spec_claims_check_report)).toContain('权利要求支持与单一性检查')
  })

  it('spec mode reports a missing required section as an error', async () => {
    const out = await run({ mode: 'spec', text: '## 技术领域\n本发明涉及一种检测装置。' })
    expect(out.spec_check_passed).toBe(false)
    const violations = out.spec_check_violations as SpecViolation[]
    const sections = violations.find(v => v.rule === 'sections')
    expect(sections?.severity).toBe('error')
    expect(String(out.spec_check_report)).toContain('缺少必要章节')
    expect(out.specification_check_passed).toBe(false)
  })

  it('claims mode rejects claim features absent from the specification (A26.4)', async () => {
    const claims = '1. 一种检测装置，其特征在于，包括所述壳体、所述弹簧和所述电机。'
    const out = await run({ mode: 'claims', text: VALID_SPEC, claims })
    expect(out.spec_check_passed).toBe(false)
    const violations = out.spec_check_violations as SpecViolation[]
    const coverage = violations.find(v => v.rule === 'claim_coverage')
    expect(coverage?.severity).toBe('error')
    expect(coverage?.message).toContain('弹簧')
    expect(String(out.spec_check_report)).toContain('权利要求合规检查')
    // claims 模式不写 A26.3 的说明书报告，避免 legal-gaps 把权项检查当成充分公开检查。
    expect(out.specification_check_report).toBeUndefined()
    expect(out.specification_check_passed).toBeUndefined()
  })

  it('claims mode passes when every claim feature is recorded in the specification', async () => {
    const claims = '1. 一种检测装置，其特征在于，包括所述壳体、所述弹簧和所述电机。'
    const out = await run({ mode: 'claims', text: `${VALID_SPEC}\n本实施例的壳体、弹簧和电机协同工作。`, claims })
    expect(out.spec_check_passed).toBe(true)
    expect(out.spec_check_violations).toEqual([])
  })

  it('claims mode reports independent-claim unity with structured claim units (A31.1)', async () => {
    const out = await run({
      mode: 'claims',
      text: VALID_SPEC,
      claims: '1. 一种检测装置。\n2. 一种通信方法。',
      claim_units: [
        { number: 1, kind: 'independent', preamble: '一种检测装置', characterized: '包括壳体与弹簧' },
        { number: 2, kind: 'independent', preamble: '一种通信方法', characterized: '发送数据包' },
      ],
    })
    expect(out.spec_check_passed).toBe(false)
    const violations = out.spec_check_violations as SpecViolation[]
    const unity = violations.find(v => v.rule === 'claim_unity')
    expect(unity?.severity).toBe('error')
    expect(unity?.message).toContain('单一性')
  })

  it('reads the text and claims from the configured keys', async () => {
    const out = await run({
      mode: 'claims',
      text_key: 'source_text',
      claims_key: 'draft',
      source_text: VALID_SPEC,
      draft: '1. 一种检测装置，其特征在于，包括所述壳体。',
    })
    expect(out.spec_check_passed).toBe(true)
  })

  it('reads claim units, coverage entries and tech domain through their configured keys', async () => {
    const out = await run({
      mode: 'claims',
      text: VALID_SPEC,
      claims: '1. 一种检测装置。\n2. 一种通信方法。',
      tech_domain: 'mechanical',
      claim_units_key: 'units',
      coverage_entries_key: 'coverage',
      units: [
        { number: 1, kind: 'independent', preamble: '一种检测装置', characterized: '包括壳体与弹簧' },
        { number: 2, kind: 'independent', preamble: '一种通信方法', characterized: '发送数据包' },
      ],
      coverage: [{ claim_id: 'claim_1', features: ['壳体'], embodiment_refs: ['壳体'] }],
    })
    const violations = out.spec_check_violations as SpecViolation[]
    expect(violations.find(v => v.rule === 'claim_unity')).toBeDefined()
    expect(violations.find(v => v.rule === 'claim_embodiment_coverage')).toBeUndefined()
  })

  it('reads coverage entries from the default key', async () => {
    const out = await run({
      mode: 'claims',
      text: VALID_SPEC,
      claims: '1. 一种检测装置，其特征在于，包括所述壳体。',
      coverage_entries: [{ claim_id: 'claim_1', features: ['壳体'], embodiment_refs: ['壳体'] }],
    })
    expect(out.spec_check_passed).toBe(true)
  })

  it('derives claim units and coverage entries when the workflow state has none', async () => {
    const claims = [
      '1. 一种检测装置，其特征在于，包括所述壳体与所述弹簧。',
      '2. 根据权利要求1所述的检测装置，其特征在于，所述弹簧为螺旋弹簧。',
      '3. 一种通信方法，其特征在于，包括发送所述数据包。',
    ].join('\n')
    const out = await run({
      mode: 'claims',
      text: `${VALID_SPEC}\n本实施例的壳体与弹簧、数据包协同工作。`,
      claims,
    })
    const units = out.claim_units as { number: number; kind: string; preamble: string }[]
    expect(units.map(unit => unit.number)).toEqual([1, 2, 3])
    expect(units.map(unit => unit.kind)).toEqual(['independent', 'dependent', 'independent'])
    expect(units[1]?.preamble).toBe('根据权利要求1所述的检测装置')
    const entries = out.coverage_entries as { claim_id: string; features: string[] }[]
    expect(entries.map(entry => entry.claim_id)).toEqual(['claim_1', 'claim_2', 'claim_3'])
    expect(entries[0]?.features).toContain('壳体')
    // 两条独立权利要求主题不同，派生出的权项让 A31.1 真正执行。
    const violations = out.spec_check_violations as SpecViolation[]
    expect(violations.find(v => v.rule === 'claim_unity')?.severity).toBe('error')
  })

  it('F-PAT-476：派生权项把概括引用项作为独立从属条目并分别抽特征', async () => {
    const claims = [
      '1. 一种检测装置，其特征在于，包括所述壳体与所述弹簧。',
      '2. 根据前述权利要求中任一项所述的检测装置，其特征在于，还包括滤芯。',
      '3. 根据权利要求1至2中任意一项所述的检测装置，其特征在于，还包括电机。',
    ].join('\n')
    const out = await run({
      mode: 'claims',
      text: `${VALID_SPEC}\n本实施例的壳体、弹簧、滤芯与电机协同工作。`,
      claims,
    })
    const units = out.claim_units as { number: number; kind: string }[]
    expect(units.map(unit => unit.number)).toEqual([1, 2, 3])
    expect(units.map(unit => unit.kind)).toEqual(['independent', 'dependent', 'dependent'])
    const entries = out.coverage_entries as { claim_id: string; features: string[] }[]
    expect(entries.map(entry => entry.claim_id)).toEqual(['claim_1', 'claim_2', 'claim_3'])
    expect(entries.find(entry => entry.claim_id === 'claim_2')?.features).toContain('滤芯')
    expect(entries.find(entry => entry.claim_id === 'claim_2')?.features).not.toContain('电机')
    expect(entries.find(entry => entry.claim_id === 'claim_3')?.features).toContain('电机')
    expect(out.spec_check_passed).toBe(true)
  })

  it('derives numeral_table from the configured table when the state has none', async () => {
    const withTable = new SpecCheckHandler({
      loadNumeralTables: async () => ({
        entries: [{ scope: 'case-1', numerals: [{ componentId: 'a', label: '壳体', numeral: '1' }] }],
      }),
    })
    const out = await withTable.execute({
      state: {
        mode: 'spec',
        caseId: 'case-1',
        text: VALID_SPEC,
        patent_type: 'invention',
        figure_analysis: [{ usable: true, components: [{ refNumber: '1' }, { refNumber: '2' }] }],
      },
    })
    const violations = out.spec_check_violations as SpecViolation[]
    expect(violations.find(v => v.rule === 'figure_numeral_table')?.message).toContain('2')
    expect(out.numeral_table).toEqual([{ numeral: '1' }])
  })

  it('warns when the claims carry no recognizable numbering', async () => {
    const claims = [
      '一种装置，其特征在于，包括所述壳体。',
      '根据权利要求1所述的装置，其特征在于，所述弹簧为螺旋弹簧。',
    ].join('\n')
    const out = await run({ mode: 'claims', text: VALID_SPEC, claims })
    expect(out.spec_check_warnings).toContain('权利要求书未识别到权项编号，已按单项处理，A31.1 单一性检查未执行')
    expect(out.claim_units).toEqual([
      expect.objectContaining({ number: 1, kind: 'independent' }),
    ])
  })

  it('skips the coverage matrix when the specification has no 具体实施方式 section', async () => {
    const text = VALID_SPEC.replace('## 具体实施方式', '## 实施例')
    const out = await run({ mode: 'claims', text, claims: '1. 一种装置，其特征在于，包括所述壳体。' })
    expect(out.spec_check_warnings).toContain('说明书未找到非空的「具体实施方式」章节，A26.4 覆盖矩阵未执行')
    expect(out.coverage_entries).toEqual([])
  })

  it('warns about claims that yield no technical feature', async () => {
    const claims = [
      '1. 一种装置，其特征在于，包括所述壳体。',
      '2. 一种方法，其特征在于，执行。',
    ].join('\n')
    const out = await run({ mode: 'claims', text: VALID_SPEC, claims })
    expect(out.spec_check_warnings).toContain('有 1 条权利要求未提取到技术特征，A26.4 覆盖矩阵未覆盖这些权项')
    expect(out.coverage_entries).toEqual([expect.objectContaining({ claim_id: 'claim_1' })])
  })

  it('keeps explicitly supplied claim inputs, including empty arrays', async () => {
    const out = await run({
      mode: 'claims',
      text: VALID_SPEC,
      claims: '一种装置，其特征在于，包括所述壳体。',
      claim_units: [],
      coverage_entries: [],
      numeral_table: [],
    })
    expect(out.claim_units).toEqual([])
    expect(out.coverage_entries).toEqual([])
    // 空标号表按“未提供”读取，不写回状态。
    expect(out.numeral_table).toBeUndefined()
    expect(out.spec_check_warnings).toEqual([])
  })

  it('reports an unmatched numeral-table scope and a loader failure as warnings', async () => {
    const state = {
      mode: 'spec',
      caseId: 'case-1',
      text: VALID_SPEC,
      patent_type: 'invention',
      figure_analysis: [{ usable: true, components: [{ refNumber: '1' }] }],
    }
    const unmatched = new SpecCheckHandler({
      loadNumeralTables: async () => ({
        entries: [{ scope: 'case-2', numerals: [{ componentId: 'a', label: '壳体', numeral: '1' }] }],
        warning: '标号表版本较旧',
      }),
    })
    const unmatchedOut = await unmatched.execute({ state })
    expect(unmatchedOut.spec_check_warnings).toContain('未找到与本案匹配的附图标记表作用域，本次未做标号表覆盖检查')
    expect(unmatchedOut.spec_check_warnings).toContain('标号表版本较旧')
    expect(unmatchedOut.numeral_table).toBeUndefined()

    const failing = new SpecCheckHandler({
      loadNumeralTables: () => Promise.reject(new Error('disk full')),
    })
    const failingOut = await failing.execute({ state })
    expect(failingOut.spec_check_warnings).toContain('读取附图标记表失败：disk full')

    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- non-Error loader rejection
    const failingText = new SpecCheckHandler({ loadNumeralTables: () => Promise.reject('plain-failure') })
    const failingTextOut = await failingText.execute({ state })
    expect(failingTextOut.spec_check_warnings).toContain('读取附图标记表失败：plain-failure')
  })

  it('writes an explicitly supplied numeral table back in claims mode', async () => {
    const out = await run({
      mode: 'claims',
      text: VALID_SPEC,
      claims: '1. 一种装置，其特征在于，包括所述壳体。',
      numeral_table: [{ numeral: '1' }],
      figure_analysis: [],
    })
    expect(out.numeral_table).toEqual([{ numeral: '1' }])
  })

  it('fails loud as degraded when the specification text is missing', async () => {
    const out = await run({ mode: 'spec' })
    expect(String(out._error)).toContain('[spec-check]')
    expect(String(out._error)).toContain('说明书文本缺失')
  })

  it('fails loud as degraded when claims mode has no claims text', async () => {
    const out = await run({ mode: 'claims', text: VALID_SPEC })
    expect(String(out._error)).toContain('[spec-check]')
    expect(String(out._error)).toContain('权利要求文本缺失')
  })

  it('rejects an unknown mode instead of silently falling back', async () => {
    const out = await run({ mode: 'claims2', text: VALID_SPEC })
    expect(String(out._error)).toContain('[spec-check]')
    expect(String(out._error)).toContain('未知 mode')
  })
})
