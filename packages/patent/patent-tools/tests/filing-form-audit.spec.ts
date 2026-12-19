/**
 * 申请文件成文前预检：校验文本必须由成文通道同一份映射产出。
 */

import { describe, expect, it } from 'vitest'
import type { SpecDraft } from '@deepseek-ai/dsh-patent-core'
import { draftTextsDigest } from '@deepseek-ai/dsh-patent-core'
import { filingTextsFromDraft } from '@deepseek-ai/dsh-patent-filing'
import {
  auditFilingDraft,
  formTextFromDraft,
} from '../src/tool/internal/filing-form-audit.ts'

/** 一份按交付要求写完的草案：五部分齐全、权项不带项号、附图说明每条一幅图。 */
function specDraft(overrides: Partial<SpecDraft> = {}): SpecDraft {
  return {
    meta: {
      caseNumber: 'CN2026-0001',
      title: '一种智能保温杯',
      applicant: '示例科技有限公司',
      inventor: '张三',
      agent: 'XX 知识产权代理事务所',
      date: '2026-10-09',
    },
    claims: [
      '一种智能保温杯，其特征在于，包括杯体、温度显示模块和加热单元。',
      '如权利要求 1 所述的智能保温杯，其特征在于，还包括控制模块。',
    ],
    abstract: ['本发明公开一种智能保温杯，包括杯体、温度显示模块和加热单元，能显示水温并保持恒温。'],
    figureFiles: ['fig1.png', 'fig2.png'],
    sections: {
      technicalField: [{ kind: 'paragraph', text: '本发明属于日用品技术领域。' }],
      background: [{ kind: 'paragraph', text: '现有保温杯无法显示水温，使用者难以掌握饮水时机。' }],
      summary: [{ kind: 'paragraph', text: '本发明提供一种智能保温杯，能显示水温并保持恒温。' }],
      drawingDescriptions: [{ kind: 'list', items: ['智能保温杯的整体结构示意图', '加热控制逻辑的模块框图'] }],
      embodiment: [
        { kind: 'paragraph', text: '下面结合图1和图2对本发明作进一步说明。' },
        { kind: 'paragraph', text: '如图1所示，杯体1与杯盖2连接，温度显示模块3固定在杯盖2上。' },
        { kind: 'paragraph', text: '如图2所示，控制模块4与加热单元5连接。' },
      ],
    },
    ...overrides,
  }
}

/** 与草案配套的最小可用图面输入：存在可用分析结果与已定义标号表，不制造标号发现。 */
const FIGURE_INPUTS = {
  figureAnalysis: [{ figureNumber: 1, usable: true, components: [] }],
  numeralTable: [],
} as const

describe('formTextFromDraft', () => {
  it('按 docx 通道的节点顺序摊平，五个部分各成一个标题行', () => {
    const { text, claims, abstract } = formTextFromDraft(specDraft())
    expect(text.split('\n').filter(line => line.startsWith('### '))).toEqual([
      '### 技术领域',
      '### 背景技术',
      '### 发明内容',
      '### 附图说明',
      '### 具体实施方式',
    ])
    expect(text).toContain('图1为智能保温杯的整体结构示意图；')
    expect(claims.split('\n')[0]).toBe('1. 一种智能保温杯，其特征在于，包括杯体、温度显示模块和加热单元。')
    expect(abstract).toContain('本发明公开一种智能保温杯')
  })

  it('表格行不进文本，表题段照常进入', () => {
    const draft = specDraft()
    draft.sections.embodiment = [
      { kind: 'table', name: '温度档位', header: ['档位', '温度'], rows: [['一档', '40℃']] },
    ]
    const { text } = formTextFromDraft(draft)
    expect(text).toContain('表 1 · 温度档位')
    expect(text).not.toContain('一档')
  })
})

describe('auditFilingDraft', () => {
  it('放行一份形式正确且图面输入齐全的草案，并给出草案摘要', () => {
    const draft = specDraft()
    const report = auditFilingDraft(draft, FIGURE_INPUTS)
    expect(report.formalBlockingPassed).toBe(true)
    expect(report.notAssessed.filter(item => item.blocking)).toEqual([])
    expect(report.draftDigest).toBe(draftTextsDigest(filingTextsFromDraft(draft)))
  })

  it('未提供图面分析或标号表时以阻断的未评估项拒绝正式提交', () => {
    const report = auditFilingDraft(specDraft())
    expect(report.formalBlockingPassed).toBe(false)
    expect(report.notAssessed).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'figure-analysis', blocking: true }),
      expect.objectContaining({ id: 'numeral-table', blocking: true }),
    ]))
  })

  it('接受不带图号与组件列表的可用分析结果', () => {
    const report = auditFilingDraft(specDraft(), {
      figureAnalysis: [{ usable: true }],
      numeralTable: [],
    })
    expect(report.formalBlockingPassed).toBe(true)
  })

  it('缺失项原因覆盖校验器默认原因并保持阻断', () => {
    const report = auditFilingDraft(specDraft(), {
      missing: [{ id: 'figure-analysis', label: '图面标号一致性', reason: '同案 artifact 解析失败' }],
    })
    const item = report.notAssessed.find(entry => entry.id === 'figure-analysis')
    expect(item?.reason).toBe('同案 artifact 解析失败')
    expect(item?.blocking).toBe(true)
  })

  it('拒绝说明书记载的附图标记带括号', () => {
    const draft = specDraft()
    draft.sections.embodiment = [
      { kind: 'paragraph', text: '如图1所示，杯体（1）与杯盖（2）连接，温度显示模块（3）固定在杯盖（2）上。' },
    ]
    const report = auditFilingDraft(draft, FIGURE_INPUTS)
    const violation = report.violations.find(entry => entry.rule === 'figure_mark_parentheses')
    expect(violation?.blocking).toBe(true)
    expect(report.formalBlockingPassed).toBe(false)
  })

  it('拒绝图号写成「图 1」留空格', () => {
    const draft = specDraft()
    draft.sections.embodiment = [{ kind: 'paragraph', text: '如图 1 所示，杯体1与杯盖2连接。' }]
    const report = auditFilingDraft(draft, FIGURE_INPUTS)
    expect(report.violations.find(entry => entry.rule === 'figure_number_spacing')?.blocking).toBe(true)
  })

  it('实用新型草案没有附图时拒绝成文', () => {
    const draft = specDraft({ patentType: 'utility_model', figureFiles: [] })
    const report = auditFilingDraft(draft, { ...FIGURE_INPUTS, numeralTable: [] })
    const violation = report.violations.find(entry => entry.rule === 'utility_model_drawings')
    expect(violation?.blocking).toBe(true)
    expect(report.formalBlockingPassed).toBe(false)
  })

  it('运行图面标号一致性：悬空标号 error 阻断正式提交', () => {
    const draft = specDraft()
    draft.sections.drawingDescriptions = [{
      kind: 'list',
      items: ['智能保温杯的整体结构示意图；图中：1-杯体；2-杯盖；', '加热控制逻辑的模块框图；图中：3-温度显示模块；'],
    }]
    const report = auditFilingDraft(draft, {
      figureAnalysis: [{ figureNumber: 1, usable: true, components: [{ refNumber: '1' }] }],
      numeralTable: [{ numeral: '1' }],
    })
    const dangling = report.violations.find(entry =>
      entry.rule === 'figure_mark_consistency' && entry.severity === 'error')
    expect(dangling?.blocking).toBe(true)
    expect(report.formalBlockingPassed).toBe(false)
  })

  it('运行标号表覆盖：未登记标号的 warning 也阻断正式提交', () => {
    const draft = specDraft()
    const report = auditFilingDraft(draft, {
      figureAnalysis: [{ figureNumber: 1, usable: true, components: [{ refNumber: '9' }] }],
      numeralTable: [{ numeral: '1' }],
    })
    const unregistered = report.violations.find(entry => entry.rule === 'figure_numeral_table')
    expect(unregistered?.severity).toBe('warning')
    expect(unregistered?.blocking).toBe(true)
    expect(report.formalBlockingPassed).toBe(false)
  })

  it('正文占位 error 阻断正式提交', () => {
    const draft = specDraft()
    draft.sections.summary = [{ kind: 'paragraph', text: '此处填写本发明的技术方案。' }]
    const report = auditFilingDraft(draft, FIGURE_INPUTS)
    const violation = report.violations.find(entry => entry.rule === 'placeholder_content')
    expect(violation?.blocking).toBe(true)
    expect(report.formalBlockingPassed).toBe(false)
  })

  it('数值范围端点缺少实施例时阻断正式提交', () => {
    const draft = specDraft()
    draft.sections.embodiment = [
      { kind: 'paragraph', text: '实施例1：温度范围为40℃至80℃时，智能保温杯保持恒温。' },
    ]
    const report = auditFilingDraft(draft, FIGURE_INPUTS)
    const violation = report.violations.find(entry => entry.rule === 'numeric_range_endpoints')
    expect(violation?.blocking).toBe(true)
    expect(report.formalBlockingPassed).toBe(false)
  })

  it('非阻断的 description error 不使 formalBlockingPassed 失败', () => {
    const report = auditFilingDraft(specDraft(), FIGURE_INPUTS)
    const embodiments = report.violations.find(entry => entry.rule === 'embodiments')
    expect(embodiments?.severity).toBe('error')
    expect(embodiments?.blocking).toBe(false)
    expect(report.formalBlockingPassed).toBe(true)
  })

  it('拒绝正文出现项目符号以外的规定外标题', () => {
    const draft = specDraft()
    draft.sections.summary = [{ kind: 'paragraph', text: '要解决的技术问题' }]
    const report = auditFilingDraft(draft, FIGURE_INPUTS)
    expect(report.violations.map(entry => entry.rule)).not.toContain('heading_set')
  })

  it('草案与 artifact 申请类型冲突时阻断，不静默采用较宽松者', () => {
    const planFigure = {
      figureNumber: 1,
      applicationType: 'utility_model' as const,
      content: 'structure' as const,
      source: 'vector' as const,
      purpose: '整体结构图',
      structureStatus: 'passed' as const,
      basis: ['component:c1@[0012]'],
      reason: '有结构依据',
    }
    const report = auditFilingDraft(specDraft({ patentType: 'invention' }), {
      ...FIGURE_INPUTS,
      figureContents: [planFigure],
    })
    const conflict = report.violations.find(entry => entry.rule === 'application_type_conflict')
    expect(conflict?.blocking).toBe(true)
    expect(conflict?.message).toContain('不得静默采用较宽松的类型')
    expect(report.formalBlockingPassed).toBe(false)

    const missingDraftType = auditFilingDraft(specDraft(), {
      ...FIGURE_INPUTS,
      figureContents: [planFigure],
    })
    expect(missingDraftType.notAssessed.find(item => item.id === 'application-type')?.blocking).toBe(true)
    expect(missingDraftType.formalBlockingPassed).toBe(false)
  })

  it('保留图面分析的图型、组件元数据与连接关系，并核对验收申请类型', () => {
    const report = auditFilingDraft(specDraft({ patentType: 'utility_model' }), {
      figureAnalysis: [{
        figureNumber: 1,
        usable: true,
        figureType: 'mechanical.section',
        components: [
          { refNumber: '1', name: '壳体', kind: 'mechanical', description: '外壳' },
          { refNumber: '2' },
        ],
        connections: [
          { source: '1', target: '2', kind: 'connects', description: '固定连接' },
          { source: '2', target: '1', kind: 'connects' },
        ],
      }],
      numeralTable: [{ numeral: '1' }, { numeral: '2' }],
      figureContents: [{
        figureNumber: 1,
        content: 'structure',
        source: 'vector',
        purpose: '整体结构图',
        structureStatus: 'passed',
        basis: ['component:1@[0012]'],
        reason: '有结构依据',
      }],
      acceptanceApplicationType: 'utility_model',
    })
    expect(report.violations.some(item => item.rule === 'application_type_conflict')).toBe(false)
    expect(report.notAssessed.some(item => item.id === 'figure-structure-expression')).toBe(false)
  })

  it('实用新型结构表达按 artifact 评估：失败阻断、缺证据未评估、有证据放行', () => {
    const draft = specDraft({ patentType: 'utility_model' })
    const entry = (overrides: Record<string, unknown> = {}) => ({
      figureNumber: 1,
      applicationType: 'utility_model' as const,
      content: 'structure' as const,
      source: 'vector' as const,
      purpose: '整体结构图',
      structureStatus: 'passed' as const,
      basis: ['component:c1@[0012]'],
      reason: '有结构依据',
      ...overrides,
    })
    const passed = auditFilingDraft(draft, {
      ...FIGURE_INPUTS,
      figureContents: [entry(), entry({ figureNumber: 2 })],
    })
    expect(passed.violations.some(item => item.rule === 'utility_model_figure_content')).toBe(false)
    expect(passed.notAssessed.some(item => item.id === 'figure-structure-expression')).toBe(false)

    const failed = auditFilingDraft(draft, {
      ...FIGURE_INPUTS,
      figureContents: [
        entry({ content: 'effect', structureStatus: 'failed', reason: '效果、性能图不能证明产品形状、构造' }),
        entry({ figureNumber: 2, content: 'effect', structureStatus: 'failed', reason: '效果、性能图不能证明产品形状、构造' }),
      ],
    })
    const violation = failed.violations.find(item => item.rule === 'utility_model_figure_content')
    expect(violation?.severity).toBe('warning')
    expect(violation?.blocking).toBe(true)

    const unassessed = auditFilingDraft(draft, {
      ...FIGURE_INPUTS,
      figureContents: [
        entry({ structureStatus: 'not_assessed', basis: [], reason: '缺少组件、视图或关系证据' }),
        entry({ figureNumber: 2, structureStatus: 'not_assessed', basis: [], reason: '缺少组件、视图或关系证据' }),
      ],
    })
    expect(unassessed.notAssessed.find(item => item.id === 'figure-structure-expression')?.blocking).toBe(true)
    expect(unassessed.formalBlockingPassed).toBe(false)
  })
})
