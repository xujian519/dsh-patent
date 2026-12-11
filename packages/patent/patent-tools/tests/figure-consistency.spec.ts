import { describe, expect, it } from 'vitest'
import {
  FigureConsistencyHandler,
  figureConsistencyAtom,
  type FigureConsistencyCoverage,
  type FigureConsistencyFinding,
} from '../src/atoms/figure-consistency.ts'
import type { FigureNumeralEntry } from '../src/figure/numeral-store.ts'

/** 标准说明书：图1/图2 连续，正文标号与标号表双向一致。 */
const SPEC = [
  '## 技术领域',
  '本发明涉及一种装置。',
  '## 附图说明',
  '图1为本发明的整体结构示意图；',
  '图2为俯视图。',
  '## 具体实施方式',
  '如图1和图2所示，所述壳体10固定于底座20，所述盖板30盖合于壳体10。',
].join('\n')

/** 标号表作用域条目。 */
const TABLE: FigureNumeralEntry[] = [
  {
    scope: 'case-1',
    numerals: [
      { componentId: 'housing', label: '壳体', numeral: '10' },
      { componentId: 'base', label: '底座', numeral: '20' },
      { componentId: 'cover', label: '盖板', numeral: '30' },
    ],
  },
]

/** 构造 handler。 */
function handler(tables: FigureNumeralEntry[] = TABLE, enabled = true) {
  return new FigureConsistencyHandler({
    enabled,
    loadTables: async () => ({ entries: tables }),
  })
}

/** 执行并取发现列表。 */
async function findingsOf(
  state: Record<string, unknown>,
  tables: FigureNumeralEntry[] = TABLE,
): Promise<FigureConsistencyFinding[]> {
  const out = await handler(tables).execute({ state })
  return out['figure_consistency_findings'] as FigureConsistencyFinding[]
}

/** 按规则编号取一条发现。 */
function findingByRule(
  findings: readonly FigureConsistencyFinding[],
  rule: FigureConsistencyFinding['rule'],
): FigureConsistencyFinding | undefined {
  return findings.find(finding => finding.rule === rule)
}

/** 取覆盖对象。 */
function coverageOf(out: Record<string, unknown>): FigureConsistencyCoverage {
  return out['figure_consistency_coverage'] as FigureConsistencyCoverage
}

describe('figure-consistency atom', () => {
  it('声明 gate 契约与输出键', () => {
    expect(figureConsistencyAtom).toMatchObject({
      name: 'figure-consistency',
      category: 'gate',
    })
    expect(figureConsistencyAtom.inputSchema).toContain('specification')
    expect(figureConsistencyAtom.outputSchema).toEqual([
      'figure_consistency_report',
      'figure_consistency_passed',
      'figure_consistency_findings',
      'figure_consistency_scope',
      'figure_consistency_status',
      'figure_consistency_coverage',
    ])
  })

  it('正文标号与标号表双向一致时通过', async () => {
    const out = await handler().execute({ state: { caseId: 'case-1', specification: SPEC, drawing_count: 2 } })
    expect(out['figure_consistency_passed']).toBe(true)
    expect(out['figure_consistency_status']).toBe('passed')
    expect(out['figure_consistency_scope']).toBe('case-1')
    expect(out['figure_consistency_findings']).toEqual([])
    const report = String(out['figure_consistency_report'])
    expect(report).toContain('通过（0 项提示）')
    expect(report).toContain('正文标号：10、20、30')
  })

  it('正文标号未在标号表登记时报错', async () => {
    const findings = await findingsOf({
      caseId: 'case-1',
      specification: `${SPEC}\n所述支架40固定于底座20。`,
      drawing_count: 2,
    })
    const finding = findingByRule(findings, 'numeral-unregistered')
    expect(finding).toMatchObject({ severity: 'error' })
    expect(finding?.message).toContain('正文标号 40 未在附图标记表（作用域 case-1）中登记')
  })

  it('存在错误级发现时状态为失败，旧布尔保持一致', async () => {
    const out = await handler().execute({
      state: { caseId: 'case-1', specification: `${SPEC}\n所述支架40固定于底座20。`, drawing_count: 2 },
    })
    expect(out['figure_consistency_status']).toBe('failed')
    expect(out['figure_consistency_passed']).toBe(false)
  })

  it('标号表条目未在正文出现时只提示，不翻转通过', async () => {
    const out = await handler([
      {
        scope: 'case-1',
        numerals: [
          { componentId: 'housing', label: '壳体', numeral: '10' },
          { componentId: 'base', label: '底座', numeral: '20' },
          { componentId: 'cover', label: '盖板', numeral: '30' },
          { componentId: 'bolt', label: '螺栓', numeral: '40' },
        ],
      },
    ]).execute({ state: { caseId: 'case-1', specification: SPEC, drawing_count: 2 } })
    expect(out['figure_consistency_passed']).toBe(true)
    expect(out['figure_consistency_status']).toBe('passed')
    const finding = findingByRule(out['figure_consistency_findings'] as FigureConsistencyFinding[], 'numeral-unmentioned')
    expect(finding).toMatchObject({ severity: 'warning' })
    expect(finding?.message).toContain('标号 40 未在说明书正文出现')
  })

  it('括号形与直连形标记都被识别，图号不会被当成部件标号', async () => {
    const findings = await findingsOf(
      {
        caseId: 'case-1',
        specification: [
          '## 附图说明',
          '图1为本发明的整体结构示意图。',
          '## 具体实施方式',
          '如图1所示，所述壳体（10）固定于底座20。',
        ].join('\n'),
        drawing_count: 1,
      },
      [
        {
          scope: 'case-1',
          numerals: [
            { componentId: 'housing', label: '壳体', numeral: '10' },
            { componentId: 'base', label: '底座', numeral: '20' },
          ],
        },
      ],
    )
    expect(findings).toEqual([])
  })

  it('图号跳号时报错', async () => {
    const findings = await findingsOf({
      caseId: 'case-1',
      specification: [
        '## 附图说明',
        '图1为本发明的整体结构示意图；',
        '图3为俯视图。',
        '## 具体实施方式',
        '所述壳体10固定于底座20。',
      ].join('\n'),
      drawing_count: 3,
    })
    const finding = findingByRule(findings, 'figure-number-gap')
    expect(finding).toMatchObject({ severity: 'error' })
    expect(finding?.message).toContain('缺少图2')
  })

  it('图号重复时报错', async () => {
    const findings = await findingsOf({
      caseId: 'case-1',
      specification: [
        '## 附图说明',
        '图1为本发明的整体结构示意图；',
        '图1为俯视图。',
        '## 具体实施方式',
        '所述壳体10固定于底座20。',
      ].join('\n'),
    })
    const finding = findingByRule(findings, 'figure-number-duplicate')
    expect(finding?.message).toContain('附图编号重复：图1')
  })

  it('图号未按顺序排列时报错', async () => {
    const findings = await findingsOf({
      caseId: 'case-1',
      specification: [
        '## 附图说明',
        '图2为俯视图；',
        '图1为本发明的整体结构示意图。',
        '## 具体实施方式',
        '所述壳体10固定于底座20。',
      ].join('\n'),
    })
    const finding = findingByRule(findings, 'figure-number-order')
    expect(finding?.message).toContain('图号未按顺序排列')
  })

  it('正文引用不在附图说明中的图号时报错', async () => {
    const findings = await findingsOf({
      caseId: 'case-1',
      specification: [
        '## 附图说明',
        '图1为本发明的整体结构示意图；',
        '图2为俯视图。',
        '## 具体实施方式',
        '如图3所示，所述壳体10固定于底座20。',
      ].join('\n'),
      drawing_count: 2,
    })
    const finding = findings.find(candidate => candidate.rule === 'figure-reference-missing'
      && candidate.message.includes('正文引用的图3不在附图说明中'))
    expect(finding).toMatchObject({ severity: 'error' })
  })

  it('缺附图说明章节时只提示，不把正文图号判成错误', async () => {
    const findings = await findingsOf({
      caseId: 'case-1',
      specification: '## 具体实施方式\n如图1所示，所述壳体10固定于底座20。',
      has_drawings: true,
    })
    const finding = findingByRule(findings, 'figure-reference-missing')
    expect(finding).toMatchObject({ severity: 'warning' })
    expect(finding?.message).toContain('缺少附图说明章节')
  })

  it('声明附图数量与附图说明条目数不一致时报错', async () => {
    const findings = await findingsOf({
      caseId: 'case-1',
      specification: SPEC,
      drawing_count: 3,
    })
    const finding = findingByRule(findings, 'drawing-count-mismatch')
    expect(finding?.message).toContain('声明的附图数量为 3 幅，附图说明实际列出 2 幅')
  })

  it('正文图号超出声明数量时报错', async () => {
    const findings = await findingsOf({
      caseId: 'case-1',
      specification: [
        '## 附图说明',
        '图1为本发明的整体结构示意图。',
        '## 具体实施方式',
        '如图2所示，所述壳体10固定于底座20。',
      ].join('\n'),
      drawing_count: 1,
    })
    const finding = findings.find(candidate => candidate.rule === 'figure-reference-missing'
      && candidate.message.includes('超出声明的附图数量 1'))
    expect(finding).toBeDefined()
  })

  it('标号表中的非数字占位标号不参与比对', async () => {
    const findings = await findingsOf(
      {
        caseId: 'case-1',
        specification: SPEC,
        drawing_count: 2,
      },
      [
        {
          scope: 'case-1',
          numerals: [
            { componentId: 'housing', label: '壳体', numeral: '10' },
            { componentId: 'base', label: '底座', numeral: '20' },
            { componentId: 'cover', label: '盖板', numeral: '30' },
            { componentId: 'placeholder', label: '结构图', numeral: 'U1' },
          ],
        },
      ],
    )
    expect(findings).toEqual([])
  })

  it('案件 id 带路径时用末段匹配作用域', async () => {
    const out = await handler().execute({ state: { caseId: '/cases/case-1', specification: SPEC, drawing_count: 2 } })
    expect(out['figure_consistency_scope']).toBe('case-1')
    expect(out['figure_consistency_passed']).toBe(true)
  })

  it('没有案件标识且只有一条标号表时直接采用它的作用域', async () => {
    const out = await handler().execute({ state: { specification: SPEC, drawing_count: 2 } })
    expect(out['figure_consistency_scope']).toBe('case-1')
  })

  it('只有一条标号表但案件标识不匹配时不跨案评估', async () => {
    const out = await handler().execute({
      state: { caseId: 'case-2', specification: SPEC, drawing_count: 2 },
    })
    expect(out['figure_consistency_scope']).toBe('not_assessed')
    expect(out['figure_consistency_passed']).toBe(false)
    expect(out['figure_consistency_status']).toBe('not_assessed')
    expect(String(out['figure_consistency_report'])).toContain('可用作用域：case-1')
  })

  it('标题可匹配作用域，重复候选去重', async () => {
    const out = await handler().execute({
      state: { caseId: 'case-1', title: 'case-1', specification: SPEC, drawing_count: 2 },
    })
    expect(out['figure_consistency_scope']).toBe('case-1')
  })

  it('多条标号表且没有匹配作用域时记未评估并列出可用作用域', async () => {
    const out = await handler([
      { scope: 'case-a', numerals: [{ componentId: 'a', label: '壳体', numeral: '10' }] },
      { scope: 'case-b', numerals: [{ componentId: 'b', label: '底座', numeral: '20' }] },
    ]).execute({ state: { caseId: 'case-c', specification: SPEC } })
    expect(out['figure_consistency_scope']).toBe('not_assessed')
    expect(out['figure_consistency_passed']).toBe(false)
    expect(String(out['figure_consistency_report'])).toContain('可用作用域：case-a、case-b')
  })

  it('标号表为空时记未评估', async () => {
    const out = await handler([]).execute({ state: { caseId: 'case-1', specification: SPEC } })
    expect(out['figure_consistency_scope']).toBe('not_assessed')
    expect(String(out['figure_consistency_report'])).toContain('附图标记表为空或不存在')
  })

  it('未评估结果也带上标号表存储提示', async () => {
    const withWarning = new FigureConsistencyHandler({
      loadTables: async () => ({ entries: [], warning: '索引文件损坏，已按空索引处理' }),
    })
    const out = await withWarning.execute({ state: { caseId: 'case-1', specification: SPEC } })
    expect(out['figure_consistency_scope']).toBe('not_assessed')
    expect(String(out['figure_consistency_report'])).toContain('标号表提示：索引文件损坏')
  })

  it('作用域表没有可用标号时记未评估', async () => {
    const out = await handler([
      { scope: 'case-1', numerals: [{ componentId: 'a', label: '结构图', numeral: 'U1' }] },
    ]).execute({ state: { caseId: 'case-1', specification: SPEC } })
    expect(out['figure_consistency_scope']).toBe('not_assessed')
    expect(String(out['figure_consistency_report'])).toContain('没有可用标号')
  })

  it('标号表读取失败时降级', async () => {
    const failing = new FigureConsistencyHandler({
      loadTables: async () => {
        throw new Error('磁盘不可读')
      },
    })
    const out = await failing.execute({ state: { caseId: 'case-1', specification: SPEC, drawing_count: 2 } })
    expect(String(out['_error'])).toContain('读取附图标记表失败：磁盘不可读')
  })

  it('标号表读取失败且原因不是 Error 时按字符串降级', async () => {
    const failing = new FigureConsistencyHandler({
      loadTables: async () => {
        throw '读取失败'
      },
    })
    const out = await failing.execute({ state: { caseId: 'case-1', specification: SPEC, drawing_count: 2 } })
    expect(String(out['_error'])).toContain('读取附图标记表失败：读取失败')
  })

  it('标号表存储提示写进报告', async () => {
    const withWarning = new FigureConsistencyHandler({
      loadTables: async () => ({ entries: TABLE, warning: '索引文件损坏，已按空索引处理' }),
    })
    const out = await withWarning.execute({ state: { caseId: 'case-1', specification: SPEC, drawing_count: 2 } })
    expect(String(out['figure_consistency_report'])).toContain('标号表提示：索引文件损坏')
  })

  it('未注入读取器时记未评估', async () => {
    const out = await new FigureConsistencyHandler().execute({
      state: { caseId: 'case-1', specification: SPEC, drawing_count: 2 },
    })
    expect(out['figure_consistency_scope']).toBe('not_assessed')
    expect(String(out['figure_consistency_report'])).toContain('未注入附图标记表读取器')
  })

  it('开关关闭时记不适用，不判通过', async () => {
    const out = await handler(TABLE, false).execute({
      state: { caseId: 'case-1', specification: SPEC, drawing_count: 2 },
    })
    expect(out['figure_consistency_scope']).toBe('not_applicable')
    expect(out['figure_consistency_passed']).toBe(false)
    expect(out['figure_consistency_status']).toBe('not_applicable')
    expect(String(out['figure_consistency_report'])).toContain('figureConsistencyEnabled=false')
  })

  it('带字母后缀的图号记未评估', async () => {
    const out = await handler().execute({
      state: {
        caseId: 'case-1',
        specification: [
          '## 附图说明',
          '图1A为整体结构示意图；',
          '## 具体实施方式',
          '如图1A所示，所述壳体10固定。',
        ].join('\n'),
        drawing_count: 1,
      },
    })
    expect(out['figure_consistency_scope']).toBe('not_assessed')
    expect(out['figure_consistency_passed']).toBe(false)
    expect(String(out['figure_consistency_report'])).toContain('带字母后缀的图号')
  })

  it('无附图时记不适用', async () => {
    const out = await handler().execute({ state: { caseId: 'case-1', specification: '## 技术领域\n本发明涉及一种方法。' } })
    expect(out['figure_consistency_scope']).toBe('not_applicable')
    expect(out['figure_consistency_passed']).toBe(false)
    expect(String(out['figure_consistency_report'])).toContain('不适用')
  })

  it('显式 has_drawings=false 但存在附图文件时仍核验', async () => {
    const out = await handler().execute({
      state: {
        caseId: 'case-1',
        specification: SPEC,
        has_drawings: false,
        figure_files: ['/tmp/fig1.svg'],
        drawing_count: 2,
      },
    })
    expect(out['figure_consistency_scope']).toBe('case-1')
  })

  it('附图分析结果与附图说明条目都能证明存在附图', async () => {
    const viaAnalysis = await handler().execute({
      state: {
        caseId: 'case-1',
        specification: '## 具体实施方式\n所述壳体10固定于底座20。',
        figure_analysis: [{ usable: true, components: [] }],
      },
    })
    expect(viaAnalysis['figure_consistency_scope']).toBe('case-1')

    const viaDescription = await handler().execute({
      state: { caseId: 'case-1', specification: '## 附图说明\n图1为本发明的整体结构示意图。' },
    })
    expect(viaDescription['figure_consistency_scope']).toBe('case-1')
  })

  it('说明书缺失时降级', async () => {
    const out = await handler().execute({ state: { caseId: 'case-1' } })
    expect(String(out['_error'])).toContain('输入为空（specification 缺失）')
  })

  it('只有分隔符的 caseId 不会产生空作用域候选', async () => {
    const out = await handler().execute({ state: { caseId: '/', specification: SPEC, drawing_count: 2 } })
    expect(out['figure_consistency_scope']).toBe('case-1')
  })

  it('正文无标号时报告写「无」，标号表全部记提示', async () => {
    const out = await handler().execute({
      state: { caseId: 'case-1', specification: '## 具体实施方式\n本装置包括壳体、底座与盖板。', has_drawings: true },
    })
    const report = String(out['figure_consistency_report'])
    expect(report).toContain('正文标号：无')
    expect(out['figure_consistency_findings']).toHaveLength(3)
  })

  it('覆盖表：四来源并集、正文引用、图面与正文标号', async () => {
    const out = await handler().execute({
      state: {
        caseId: 'case-1',
        specification: SPEC,
        drawing_count: 2,
        figure_analysis: [
          { figureNumber: 1, usable: true, components: [{ refNumber: '10' }, { refNumber: '20' }] },
          { figureNumber: 2, usable: true, components: [{ refNumber: '30' }] },
        ],
      },
    })
    const coverage = coverageOf(out)
    expect(coverage.status).toBe('complete')
    expect(coverage.figures).toEqual([
      {
        figureNumber: 1,
        referencedInBody: true,
        numeralsOnFigure: ['10', '20'],
        numeralsInBody: ['10', '20'],
        figureAnalysis: 'assessed',
      },
      {
        figureNumber: 2,
        referencedInBody: true,
        numeralsOnFigure: ['30'],
        numeralsInBody: ['30'],
        figureAnalysis: 'assessed',
      },
    ])
    expect(coverage.unassignedNumerals).toEqual([])
    expect(String(out['figure_consistency_report'])).toContain('正文引用覆盖（完整）')
    expect(String(out['figure_consistency_report'])).toContain('图1：正文已引用；图面标号 10、20；正文标号 10、20')
  })

  it('覆盖表把没有标号的已评估图标为「无」', async () => {
    const out = await handler().execute({
      state: {
        caseId: 'case-1',
        specification: '## 附图说明\n图1为示意图。\n## 具体实施方式\n如图1所示，本装置包括壳体。',
        drawing_count: 1,
        figure_analysis: [{ figureNumber: 1, usable: true, components: [] }],
      },
    })
    const coverage = coverageOf(out)
    expect(coverage.figures).toEqual([{
      figureNumber: 1,
      referencedInBody: true,
      numeralsOnFigure: [],
      numeralsInBody: [],
      figureAnalysis: 'assessed',
    }])
    expect(String(out['figure_consistency_report'])).toContain('图1：正文已引用；图面标号 无；正文标号 无')
  })

  it('覆盖表记录正文未引用的图，但完整评估仍可为 complete', async () => {
    const out = await handler().execute({
      state: {
        caseId: 'case-1',
        specification: SPEC.replace('如图1和图2所示', '如图1所示'),
        drawing_count: 2,
        figure_analysis: [
          { figureNumber: 1, usable: true, components: [{ refNumber: '10' }] },
          { figureNumber: 2, usable: true, components: [{ refNumber: '30' }] },
        ],
      },
    })
    const coverage = coverageOf(out)
    expect(coverage.status).toBe('complete')
    expect(coverage.figures.find(figure => figure.figureNumber === 2)?.referencedInBody).toBe(false)
    expect(String(out['figure_consistency_report'])).toContain('图2：正文未引用')
  })

  it('覆盖表：没有视觉结果时逐图标 not_assessed，状态为 partial', async () => {
    const out = await handler().execute({
      state: { caseId: 'case-1', specification: SPEC, drawing_count: 2 },
    })
    const coverage = coverageOf(out)
    expect(coverage.status).toBe('partial')
    expect(coverage.figures.map(figure => figure.figureAnalysis)).toEqual(['not_assessed', 'not_assessed'])
    expect(String(out['figure_consistency_report'])).toContain('图1：正文已引用；图面标号未评估')
  })

  it('覆盖表保留正文引用图号（附图说明之外），并写无附图事实限制', async () => {
    const out = await handler().execute({
      state: {
        caseId: 'case-1',
        specification: '## 具体实施方式\n如图3所示，所述壳体10固定于底座20。',
        has_drawings: false,
      },
    })
    const coverage = coverageOf(out)
    expect(coverage.figures).toHaveLength(1)
    expect(coverage.figures[0]).toMatchObject({
      figureNumber: 3,
      referencedInBody: true,
      figureAnalysis: 'not_assessed',
    })
    expect(coverage.status).toBe('partial')
    expect(coverage.limitations.join('\n')).toContain('无附图事实')
    expect(out['figure_consistency_status']).toBe('not_applicable')
    expect(String(out['figure_consistency_report'])).toContain('图3：正文已引用；图面标号未评估')
  })

  it('覆盖表把缺 figureNumber 的视觉标号列入 unassigned', async () => {
    const out = await handler().execute({
      state: {
        caseId: 'case-1',
        specification: SPEC,
        drawing_count: 2,
        figure_analysis: [{ usable: true, components: [{ refNumber: '40' }] }],
      },
    })
    const coverage = coverageOf(out)
    expect(coverage.unassignedNumerals).toEqual(['40'])
    expect(coverage.status).toBe('partial')
    expect(String(out['figure_consistency_report'])).toContain('未归图标号：40')
  })

  it('带字母后缀时覆盖对象为未评估且不生成图行', async () => {
    const out = await handler().execute({
      state: {
        caseId: 'case-1',
        specification: [
          '## 附图说明',
          '图1A为整体结构示意图；',
          '## 具体实施方式',
          '如图1A所示，所述壳体10固定。',
        ].join('\n'),
        drawing_count: 1,
      },
    })
    const coverage = coverageOf(out)
    expect(coverage.status).toBe('not_assessed')
    expect(coverage.figures).toEqual([])
    expect(coverage.limitations.join('\n')).toContain('带字母后缀')
    expect(String(out['figure_consistency_report'])).toContain('正文引用覆盖：未评估')
  })

  it('读取失败时仍计算覆盖并附在降级原因后，主 status 不写', async () => {
    const failing = new FigureConsistencyHandler({
      loadTables: async () => {
        throw new Error('磁盘不可读')
      },
    })
    const out = await failing.execute({ state: { caseId: 'case-1', specification: SPEC, drawing_count: 2 } })
    const coverage = coverageOf(out)
    expect(['complete', 'partial']).toContain(coverage.status)
    expect(coverage.figures.length).toBeGreaterThan(0)
    expect(out['figure_consistency_status']).toBeUndefined()
    expect(String(out['_error'])).toContain('正文引用覆盖：')
  })

  it('空说明书降级仍返回空覆盖与正文缺失限制', async () => {
    const out = await handler().execute({ state: { caseId: 'case-1' } })
    const coverage = coverageOf(out)
    expect(coverage.status).toBe('not_assessed')
    expect(coverage.figures).toEqual([])
    expect(coverage.limitations.join('\n')).toContain('正文缺失')
    expect(String(out['_error'])).toContain('正文引用覆盖：未评估')
  })

  it('drawing_count 超出 1..999 或非整数时不展开并写限制', async () => {
    for (const drawingCount of [1000, 1.5]) {
      const out = await handler().execute({
        state: { caseId: 'case-1', specification: SPEC, drawing_count: drawingCount },
      })
      const coverage = coverageOf(out)
      expect(coverage.figures.every(figure => figure.figureNumber <= 2)).toBe(true)
      expect(coverage.limitations.join('\n')).toContain('1..999')
    }
  })

  it('全角与半角标号在覆盖表中归一相交', async () => {
    const out = await handler().execute({
      state: {
        caseId: 'case-1',
        specification: SPEC.replace('壳体10', '壳体１０'),
        drawing_count: 2,
        figure_analysis: [{ figureNumber: 1, usable: true, components: [{ refNumber: '１０' }] }],
      },
    })
    const coverage = coverageOf(out)
    expect(coverage.figures[0]?.numeralsOnFigure).toEqual(['10'])
    expect(coverage.figures[0]?.numeralsInBody).toEqual(['10'])
  })

  it('覆盖段最多列 20 张图并汇总其余', async () => {
    const section = Array.from({ length: 25 }, (_unused, index) => `图${String(index + 1)}为示意图`).join('；')
    const out = await handler().execute({
      state: {
        caseId: 'case-1',
        specification: `## 附图说明\n${section}。\n## 具体实施方式\n所述壳体10固定于底座20。`,
        drawing_count: 25,
      },
    })
    const report = String(out['figure_consistency_report'])
    expect(report).toContain('另有 5 张图未列示')
    expect(report.split('\n').filter(line => line.startsWith('- 图'))).toHaveLength(20)
  })

  it('无效附图分析条目被忽略，合法条目仍参与覆盖', async () => {
    const out = await handler().execute({
      state: {
        caseId: 'case-1',
        specification: SPEC,
        drawing_count: 2,
        figure_analysis: [
          null,
          'x',
          { usable: 'yes' },
          { usable: true },
          { usable: true, figureNumber: 0 },
          { usable: true, figureNumber: -1 },
          { usable: true, figureNumber: 1.5 },
          { usable: true, components: 'x' },
          { usable: true, components: [{ refNumber: 1 }] },
          { usable: true, figureNumber: 1, components: [{ refNumber: '10' }] },
        ],
      },
    })
    const coverage = coverageOf(out)
    expect(coverage.figures.find(figure => figure.figureNumber === 1)?.figureAnalysis).toBe('assessed')
    expect(coverage.figures.find(figure => figure.figureNumber === 1)?.numeralsOnFigure).toEqual(['10'])
  })

  it('有附图声明但没有任何图号时覆盖为 partial 并写限制', async () => {
    const out = await handler().execute({
      state: { caseId: 'case-1', specification: '## 技术领域\n本发明涉及一种方法。', has_drawings: true },
    })
    const coverage = coverageOf(out)
    expect(coverage.status).toBe('partial')
    expect(coverage.figures).toEqual([])
    expect(coverage.limitations.join('\n')).toContain('未发现可覆盖的图号')
  })

  it('降级原因中的紧凑覆盖在超过 5 张图时汇总', async () => {
    const section = Array.from({ length: 6 }, (_unused, index) => `图${String(index + 1)}为示意图`).join('；')
    const failing = new FigureConsistencyHandler({
      loadTables: async () => {
        throw new Error('磁盘不可读')
      },
    })
    const out = await failing.execute({
      state: {
        caseId: 'case-1',
        specification: `## 附图说明\n${section}。\n## 具体实施方式\n所述壳体10固定。`,
        drawing_count: 6,
      },
    })
    expect(String(out['_error'])).toContain('等 6 张图')
  })

  it('降级覆盖没有可覆盖图号时写明确摘要', async () => {
    const failing = new FigureConsistencyHandler({
      loadTables: async () => {
        throw new Error('磁盘不可读')
      },
    })
    const out = await failing.execute({
      state: { caseId: 'case-1', specification: '## 技术领域\n本发明涉及一种方法。', has_drawings: true },
    })
    expect(String(out['_error'])).toContain('无可覆盖图号')
  })

  it('同一 state 的覆盖报告两次渲染一致', async () => {
    const h = handler()
    const state = {
      caseId: 'case-1',
      specification: SPEC,
      drawing_count: 2,
      figure_analysis: [
        { figureNumber: 1, usable: true, components: [{ refNumber: '10' }] },
        { figureNumber: 2, usable: true, components: [{ refNumber: '30' }] },
      ],
    }
    const first = await h.execute({ state })
    const second = await h.execute({ state })
    expect(String(first['figure_consistency_report'])).toBe(String(second['figure_consistency_report']))
  })
})
