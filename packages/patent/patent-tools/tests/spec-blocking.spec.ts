/**
 * 规则级正式提交阻断元数据与 `formalBlockingPassed` 摘要。
 */

import { describe, expect, it } from 'vitest'
import { draftTextsChars, draftTextsDigest } from '@deepseek-ai/dsh-patent-core'
import { isFormalBlockingViolation } from '../src/tool/spec-blocking.ts'
import { renderSpecification, validateSpecification } from '../src/tool/validate-specification.ts'

const VALID_SPEC = [
  '## 技术领域',
  '本发明涉及一种检测装置。',
  '## 背景技术',
  '现有检测装置存在精度不足的问题。',
  '## 发明内容',
  '本发明要解决现有检测装置精度不足的技术问题。',
  '本发明提供一种高精度检测装置，包括壳体。',
  '本发明的有益效果是：与现有技术相比，检测精度提高20%。',
  '## 附图说明',
  '图1是本发明实施例的结构示意图。',
  '## 具体实施方式',
  '实施例1：如图1所示，本实施例提供一种检测装置，包括壳体。',
].join('\n')

const FIGURE_INPUTS = {
  figure_analysis: [{ figureNumber: 1, usable: true, components: [] }],
  numeral_table: [],
}

describe('isFormalBlockingViolation', () => {
  it('仅对清单内规则与生效严重级返回 true', () => {
    expect(isFormalBlockingViolation({ rule: 'placeholder_content', severity: 'error' })).toBe(true)
    expect(isFormalBlockingViolation({ rule: 'placeholder_content', severity: 'warning' })).toBe(false)
    expect(isFormalBlockingViolation({ rule: 'abstract_length', severity: 'error' })).toBe(true)
    expect(isFormalBlockingViolation({ rule: 'abstract_length', severity: 'warning' })).toBe(false)
    expect(isFormalBlockingViolation({ rule: 'figure_mark_consistency', severity: 'error' })).toBe(true)
    expect(isFormalBlockingViolation({ rule: 'figure_mark_consistency', severity: 'warning' })).toBe(false)
    expect(isFormalBlockingViolation({ rule: 'figure_numeral_table', severity: 'warning' })).toBe(true)
    expect(isFormalBlockingViolation({ rule: 'figure_numeral_table', severity: 'error' })).toBe(false)
    expect(isFormalBlockingViolation({ rule: 'utility_model_figure_content', severity: 'warning' })).toBe(true)
    expect(isFormalBlockingViolation({ rule: 'embodiments', severity: 'error' })).toBe(false)
    expect(isFormalBlockingViolation({ rule: 'unknown_rule', severity: 'error' })).toBe(false)
  })
})

describe('validateSpecification 正式提交阻断口径', () => {
  it('图面输入齐全且规则通过时 formalBlockingPassed 为 true', () => {
    const out = validateSpecification({
      text: VALID_SPEC,
      title: '一种检测装置',
      patent_type: 'invention',
      has_drawings: true,
      drawing_count: 1,
      ...FIGURE_INPUTS,
    })
    expect(out.passed).toBe(true)
    expect(out.formalBlockingPassed).toBe(true)
    expect(out.violations.every(violation => violation.blocking === false)).toBe(true)
    expect(out.not_assessed.some(item => item.blocking === true)).toBe(false)
  })

  it('passed=true 可被阻断的 warning 级规则判定为 formalBlockingPassed=false', () => {
    const out = validateSpecification({
      text: VALID_SPEC,
      title: '一种检测装置',
      patent_type: 'invention',
      has_drawings: true,
      drawing_count: 1,
      figure_analysis: [{ figureNumber: 1, usable: true, components: [{ refNumber: '9' }] }],
      numeral_table: [{ numeral: '1' }],
    })
    expect(out.passed).toBe(true)
    expect(out.formalBlockingPassed).toBe(false)
    const unregistered = out.violations.find(v => v.rule === 'figure_numeral_table')
    expect(unregistered?.severity).toBe('warning')
    expect(unregistered?.blocking).toBe(true)
    const consistencyWarnings = out.violations.filter(v => v.rule === 'figure_mark_consistency')
    expect(consistencyWarnings.every(v => v.severity === 'warning' && v.blocking === false)).toBe(true)
  })

  it('缺失图面数据时以阻断的未评估项使 formalBlockingPassed 为 false', () => {
    const out = validateSpecification({
      text: VALID_SPEC,
      title: '一种检测装置',
      patent_type: 'invention',
      has_drawings: true,
      drawing_count: 1,
    })
    expect(out.passed).toBe(true)
    expect(out.formalBlockingPassed).toBe(false)
    expect(out.not_assessed).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'figure-analysis', blocking: true }),
      expect.objectContaining({ id: 'numeral-table', blocking: true }),
    ]))
  })

  it('实用新型方法或组合物权项阻断正式提交，产品权项放行', () => {
    const method = validateSpecification({
      text: VALID_SPEC,
      title: '一种检测装置',
      claims: '1. 一种螺栓的制造方法，其特征在于：包括热镦粗与搓丝。',
      patent_type: 'utility_model',
      has_drawings: true,
      drawing_count: 1,
      ...FIGURE_INPUTS,
    })
    expect(method.violations.find(v => v.rule === 'utility_model_method_claim')?.blocking).toBe(true)
    expect(method.formalBlockingPassed).toBe(false)

    const composition = validateSpecification({
      text: VALID_SPEC,
      title: '一种检测装置',
      claims: '1. 一种润滑脂组合物，其特征在于：由基础油与稠化剂组成。',
      patent_type: 'utility_model',
      has_drawings: true,
      drawing_count: 1,
      ...FIGURE_INPUTS,
    })
    expect(composition.violations.find(v => v.rule === 'utility_model_composition')?.blocking).toBe(true)
    expect(composition.formalBlockingPassed).toBe(false)

    const product = validateSpecification({
      text: VALID_SPEC,
      title: '一种检测装置',
      claims: '1. 一种螺栓，其特征在于：包括螺栓本体与垫圈。',
      patent_type: 'utility_model',
      has_drawings: true,
      drawing_count: 1,
      figure_analysis: [{
        figureNumber: 1,
        usable: true,
        figureType: 'mechanical.section',
        components: [{ refNumber: '1', name: '壳体', kind: 'mechanical' }],
      }],
      figure_contents: [{
        figureNumber: 1,
        content: 'structure',
        source: 'vector',
        purpose: '整体结构图',
        structureStatus: 'passed',
        basis: ['component:1@壳体'],
        reason: '结构图证据齐全',
      }],
      numeral_table: [],
    })
    expect(product.formalBlockingPassed).toBe(true)
  })

  it('实用新型附图内容 warning 阻断正式提交，结构图放行，缺证据转未评估', () => {
    const effectText = [
      '## 技术领域',
      '本发明涉及一种检测装置。',
      '## 背景技术',
      '现有检测装置存在精度不足的问题。',
      '## 发明内容',
      '本发明要解决现有检测装置精度不足的技术问题。',
      '本发明提供一种高精度检测装置，包括壳体。',
      '本发明的有益效果是：与现有技术相比，检测精度提高20%。',
      '## 附图说明',
      '图1为现有技术结构图。',
      '图2为性能曲线图。',
      '## 具体实施方式',
      '实施例1：如图1所示，本实施例提供一种检测装置，包括壳体。',
    ].join('\n')
    const bad = validateSpecification({
      text: effectText,
      title: '一种检测装置',
      claims: '1. 一种检测装置，其特征在于：包括壳体。',
      patent_type: 'utility_model',
      has_drawings: true,
      drawing_count: 2,
      figure_analysis: [
        { figureNumber: 1, usable: true, figureType: 'plot', components: [{ refNumber: '1', kind: 'mechanical' }] },
        { figureNumber: 2, usable: true, figureType: 'mechanical.plot', components: [{ refNumber: '2', kind: 'mechanical' }] },
      ],
      numeral_table: [],
    })
    const warning = bad.violations.find(v => v.rule === 'utility_model_figure_content')
    expect(warning?.severity).toBe('warning')
    expect(warning?.blocking).toBe(true)
    expect(bad.formalBlockingPassed).toBe(false)

    const missingEvidence = validateSpecification({
      text: VALID_SPEC,
      title: '一种检测装置',
      claims: '1. 一种检测装置，其特征在于：包括壳体。',
      patent_type: 'utility_model',
      has_drawings: true,
      drawing_count: 1,
      ...FIGURE_INPUTS,
    })
    expect(missingEvidence.violations.some(v => v.rule === 'utility_model_figure_content')).toBe(false)
    expect(missingEvidence.not_assessed.some(item => item.id === 'figure-structure-expression' && item.blocking === true)).toBe(true)
    expect(missingEvidence.formalBlockingPassed).toBe(false)

    const good = validateSpecification({
      text: VALID_SPEC,
      title: '一种检测装置',
      claims: '1. 一种检测装置，其特征在于：包括壳体。',
      patent_type: 'utility_model',
      has_drawings: true,
      drawing_count: 1,
      figure_analysis: [{
        figureNumber: 1,
        usable: true,
        figureType: 'mechanical.section',
        components: [{ refNumber: '1', name: '壳体', kind: 'mechanical' }],
      }],
      figure_contents: [{
        figureNumber: 1,
        content: 'structure',
        source: 'vector',
        purpose: '整体结构图',
        structureStatus: 'passed',
        basis: ['component:1@壳体'],
        reason: '结构图证据齐全',
      }],
      numeral_table: [],
    })
    expect(good.violations.some(v => v.rule === 'utility_model_figure_content')).toBe(false)
    expect(good.formalBlockingPassed).toBe(true)
  })

  it('摘要关键词行阻断正式提交，普通摘要放行', () => {
    const bad = validateSpecification({
      text: VALID_SPEC,
      title: '一种检测装置',
      abstract: '本发明公开一种检测装置。\n关键词：检测；装置',
      patent_type: 'invention',
      has_drawings: true,
      drawing_count: 1,
      ...FIGURE_INPUTS,
    })
    expect(bad.violations.find(v => v.rule === 'abstract_keyword_line')?.blocking).toBe(true)
    expect(bad.formalBlockingPassed).toBe(false)

    const good = validateSpecification({
      text: VALID_SPEC,
      title: '一种检测装置',
      abstract: '本发明公开一种检测装置。',
      patent_type: 'invention',
      has_drawings: true,
      drawing_count: 1,
      ...FIGURE_INPUTS,
    })
    expect(good.violations.some(v => v.rule === 'abstract_keyword_line')).toBe(false)
    expect(good.formalBlockingPassed).toBe(true)
  })

  it('数值范围端点与正文占位阻断正式提交', () => {
    const text = [
      '## 技术领域',
      '本发明涉及一种检测装置。',
      '## 背景技术',
      '现有检测装置存在精度不足的问题。',
      '## 发明内容',
      '本发明要解决现有检测装置精度不足的技术问题。',
      '本发明提供一种高精度检测装置，包括壳体。',
      '本发明的有益效果是：与现有技术相比，检测精度提高20%。',
      '## 具体实施方式',
      '实施例1：温度范围为40℃至80℃时，检测装置保持稳定。',
    ].join('\n')
    const out = validateSpecification({
      text,
      title: '一种检测装置',
      patent_type: 'invention',
      has_drawings: false,
    })
    expect(out.violations.find(v => v.rule === 'numeric_range_endpoints')?.blocking).toBe(true)
    expect(out.formalBlockingPassed).toBe(false)

    const placeholder = validateSpecification({
      text: VALID_SPEC.replace('本发明提供一种高精度检测装置，包括壳体。', '此处填写技术方案。'),
      title: '一种检测装置',
      patent_type: 'invention',
      has_drawings: false,
    })
    expect(placeholder.violations.find(v => v.rule === 'placeholder_content')?.blocking).toBe(true)
    expect(placeholder.formalBlockingPassed).toBe(false)
  })

  it('权项引用语命中时阻断正式提交', () => {
    const text = VALID_SPEC.replace(
      '本发明提供一种高精度检测装置，包括壳体。',
      '如权利要求1至3中任意一项所述，本发明提供一种高精度检测装置，包括壳体。',
    )
    const out = validateSpecification({
      text,
      title: '一种检测装置',
      patent_type: 'invention',
      has_drawings: false,
    })
    const citation = out.violations.find(v => v.rule === 'claim_citation_phrase')
    expect(citation?.severity).toBe('error')
    expect(citation?.blocking).toBe(true)
    expect(out.formalBlockingPassed).toBe(false)
  })

  it('非阻断的 description error 不使 formalBlockingPassed 失败', () => {
    const text = [
      '## 技术领域',
      '本发明涉及一种检测装置。',
      '## 背景技术',
      '现有检测装置精度不足。',
      '## 发明内容',
      '本发明要解决现有检测装置精度不足的技术问题，提供一种检测装置。本发明的有益效果是：与现有技术相比，检测精度提高20%。',
      '## 具体实施方式',
      '实施例1：本实施例提供一种检测装置，包括壳体。',
    ].join('\n')
    const out = validateSpecification({
      text,
      title: '一种检测装置',
      patent_type: 'invention',
      has_drawings: false,
    })
    expect(out.passed).toBe(false)
    expect(out.violations.find(v => v.rule === 'invention_content_elements')?.blocking).toBe(false)
    expect(out.formalBlockingPassed).toBe(true)
  })

  it('携带 draft 投影摘要与长度，与 draftTextsDigest 一致', () => {
    const input = {
      text: VALID_SPEC,
      title: '一种检测装置',
      claims: '1. 一种检测装置，其特征在于，包括壳体。',
      abstract: '本发明公开一种检测装置，包括壳体。',
    }
    const out = validateSpecification(input)
    const expected = draftTextsDigest({
      text: input.text,
      claims: input.claims,
      abstract: input.abstract,
      title: input.title,
    })
    expect(out.draftDigest).toBe(expected)
    expect(out.evaluated.find(entry => entry.field === 'draft')).toEqual({
      field: 'draft',
      chars: draftTextsChars(input),
      digest: expected,
    })
  })

  it('渲染无违规但与未评估阻断项时列出阻断数量', () => {
    const out = validateSpecification({
      text: VALID_SPEC,
      title: '一种检测装置',
      patent_type: 'invention',
      has_drawings: true,
      drawing_count: 1,
    })
    const rendered = renderSpecification(out)
    expect(rendered).toContain('正式提交阻断：未通过（2 项阻断）')
    expect(rendered).toContain('numeral-table')
  })

  it('渲染违规行时只给正式阻断项加标记', () => {
    const out = validateSpecification({
      text: VALID_SPEC,
      title: '一种检测装置',
      patent_type: 'invention',
      has_drawings: true,
      drawing_count: 1,
      figure_analysis: [{ figureNumber: 1, usable: true, components: [{ refNumber: '9' }] }],
      numeral_table: [{ numeral: '1' }],
    })
    const rendered = renderSpecification(out)
    expect(rendered).toContain('[warning][阻断]（附图说明） 图面标记 9 未在附图标记表中登记')
    expect(rendered).toContain('[warning]（附图说明） 附图标记 9 未在附图说明中列出')
    expect(rendered).not.toContain('[warning][阻断]（附图说明） 附图标记 9 未在附图说明中列出')
  })
})
