/**
 * 一致性判据单一实现：统一求值器产出的事实，跨图工具、说明书校验与原子
 * 只做投影。本用例固定一组同时触发多类缺陷的输入，证明三个入口看到的是同一份
 * 判据结果，而不是三套各自漂移的谓词。
 */

import { describe, expect, it } from 'vitest'
import { evaluateFigureConsistency } from '../src/figure/figure-consistency.ts'
import { checkFigureSetConsistency } from '../src/figure/figure-set-consistency.ts'
import {
  checkFigureMarkConsistency,
  checkFigureNumberSequence,
  checkNumeralTableCoverage,
} from '../src/tool/spec-figure-marks.ts'
import type { FigureAnalysisResult } from '../src/tool/spec-types.ts'

const FIGURES = [
  { figureNumber: 1, components: [{ refNumber: '10', name: '壳体' }] },
  { figureNumber: 3, components: [{ refNumber: '10', name: '底座' }, { refNumber: '20', name: '' }] },
]

const SPEC = [
  '## 附图说明',
  '图1为整体结构图；1-壳体。',
  '图3为局部放大图。',
  '## 具体实施方式',
  '如图1所示，壳体(10)与支架(30)连接；如图4所示，转轴(40)安装在壳体上。',
].join('\n')

const CLAIMS = '根据权利要求1所述的装置，其特征在于，转轴(40)安装在壳体(10)上。'

const ANALYSIS: FigureAnalysisResult[] = FIGURES.map(figure => ({
  figureNumber: figure.figureNumber,
  usable: true,
  components: figure.components.map(component => ({ refNumber: component.refNumber })),
}))

describe('figure consistency single implementation', () => {
  it('produces every cross-source finding from one evaluation', () => {
    const evaluation = evaluateFigureConsistency({
      figures: FIGURES,
      claimContext: '壳体(10)与支架(30)连接',
      specification: SPEC,
      claims: CLAIMS,
      numeralTable: [{ numeral: '10' }, { numeral: '20' }],
      declaredDrawingCount: 3,
    })
    const codes = evaluation.findings.map(finding => finding.code)
    expect(codes).toEqual(expect.arrayContaining([
      'name-conflict',
      'figure-number-gap',
      'figure-reference-missing',
      'figure-mark-unlisted',
      'figure-mark-dangling',
      'claim-mark-not-on-figure',
      'numeral-unregistered',
      'numeral-unmentioned',
      'drawing-count-mismatch',
    ]))
    expect(evaluation.conflicts[0]?.ref).toBe('10')
    expect(evaluation.missingFigureNumbers).toEqual([2])
    expect(evaluation.missingRefs).toEqual(['30'])
  })

  it('projects the same cross-figure facts into the tool report', () => {
    const evaluation = evaluateFigureConsistency({
      figures: FIGURES,
      claimContext: '壳体(10)与支架(30)连接',
    })
    const report = checkFigureSetConsistency(FIGURES, '壳体(10)与支架(30)连接')
    expect(report.conflicts).toEqual(evaluation.conflicts)
    expect(report.missingFigureNumbers).toEqual(evaluation.missingFigureNumbers)
    expect(report.duplicateFigureNumbers).toEqual(evaluation.duplicateFigureNumbers)
    expect(report.missingRefs).toEqual(evaluation.missingRefs)
    expect(report.status).toBe('failed')
  })

  it('evaluates specification-only input without a figure list', () => {
    const evaluation = evaluateFigureConsistency({
      specification: '## 附图说明\n图1为整体结构图。\n## 具体实施方式\n如图1所示。',
    })
    expect(evaluation.figureCount).toBe(0)
    expect(evaluation.findings).toEqual([])
  })

  it('keeps an unassigned figure out of numbering while merging its marks', () => {
    const evaluation = evaluateFigureConsistency({
      figures: [
        { components: [{ refNumber: '10', name: '壳体' }] },
        { figureNumber: 2, components: [{ refNumber: '20', name: '盖板' }] },
      ],
    })
    expect(evaluation.missingFigureNumbers).toEqual([1])
    expect(evaluation.numericComponents['10']?.figureNumbers).toEqual([])
    expect(evaluation.numericComponents['20']?.figureNumbers).toEqual([2])
  })

  it('projects drawing-description and mark findings into specification violations', () => {
    const sequence = checkFigureNumberSequence(SPEC)
    expect(sequence[0]?.message).toContain('缺少图2')

    const marks = checkFigureMarkConsistency(SPEC, ANALYSIS, CLAIMS, [{ numeral: '10' }, { numeral: '20' }])
    expect(marks.some(violation => violation.message.includes('附图说明中的标记 1 在附图中不存在'))).toBe(true)
    expect(marks.some(violation => violation.message.includes('权利要求引用的附图标记 40'))).toBe(true)

    const table = checkNumeralTableCoverage(ANALYSIS, [{ numeral: '10' }])
    expect(table[0]?.message).toContain('图面标记 20')
  })

  it('reports claim mark references separately from description and figure correspondence', () => {
    const figures = [{ figureNumber: 1, components: [{ refNumber: '1', name: '壳体' }] }]
    const referenceOnly = evaluateFigureConsistency({
      figures,
      specification: '## 附图说明\n图1为结构图；图中：1-壳体。\n## 具体实施方式\n实施例1：壳体1。',
      claims: '一种装置，包括壳体（1）。',
    })
    expect(referenceOnly.claimMarkReferences.status).toBe('passed')
    expect(referenceOnly.findings).toEqual([])

    const missing = evaluateFigureConsistency({
      figures,
      claims: '一种装置，包括壳体（9）。',
    })
    expect(missing.claimMarkReferences.status).toBe('failed')
    expect(missing.findings.map(finding => finding.code)).toContain('claim-mark-not-on-figure')

    const unassessed = evaluateFigureConsistency({ figures })
    expect(unassessed.claimMarkReferences.status).toBe('not_assessed')
    expect(evaluateFigureConsistency({ figures, claims: '一种装置，包括壳体1。' }).claimMarkReferences.status)
      .toBe('not_assessed')
    expect(evaluateFigureConsistency({ figures, claims: '一种装置，包括壳体。' }).claimMarkReferences.status)
      .toBe('not_applicable')
  })

  it('requires description text and figure marks themselves, not claims or the numeral table', () => {
    const evaluation = evaluateFigureConsistency({
      figures: [{
        figureNumber: 1,
        usable: true,
        components: [{ refNumber: '10', name: '壳体' }, { refNumber: '20', name: '盖板' }],
      }],
      specification: '## 附图说明\n图1为结构图；图中：10-壳体；20-盖板；30-底座；\n## 具体实施方式\n实施例1：装置包括壳体。',
      claims: '一种装置，包括壳体（10）和盖板（20）。',
      numeralTable: [{ numeral: '10' }, { numeral: '20' }, { numeral: '30' }],
    })
    const unmentioned = evaluation.findings.find(finding => finding.code === 'figure-mark-unmentioned')
    expect(unmentioned).toMatchObject({ refs: ['10', '20'] })
    const dangling = evaluation.findings.find(finding => finding.code === 'figure-mark-dangling')
    expect(dangling).toMatchObject({ refs: ['30'] })
    expect(evaluation.claimMarkReferences.status).toBe('passed')
    expect(evaluation.markCorrespondenceStatus).toBe('failed')
  })

  it('does not treat step numbers or physical quantities as figure mark mentions', () => {
    const text = '## 附图说明\n图1为结构图；图中：1-壳体；10-底座；\n## 具体实施方式\n步骤1：将材料加热至10毫米。'
    const violations = checkFigureMarkConsistency(text, [
      { usable: true, components: [{ refNumber: '1' }, { refNumber: '10' }] },
    ])
    const unmentioned = violations.find(violation =>
      violation.rule === 'figure_mark_consistency' && violation.message.includes('未在说明书正文'))
    expect(unmentioned?.message).toContain('1、10')
  })
})
