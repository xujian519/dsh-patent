import { describe, expect, it } from 'vitest'
import { checkAbstract, parenthesizeMarks } from '../src/tool/spec-abstract.ts'
import { composeAbstract } from '../src/tool/draft-specification.ts'

/** 摘要检查的独立用例：只读摘要与摘要附图号，不依赖说明书全文规则。 */

describe('checkAbstract', () => {
  it('引用权利要求时给出 warning，不阻断', () => {
    const violations = checkAbstract({ abstract: '根据权利要求1所述的装置，包括本体。' }, false)
    const claim = violations.find(violation => violation.rule === 'abstract_claim_reference')
    expect(claim).toMatchObject({ family: 'abstract', severity: 'warning' })
  })

  it('附图标记未加括号时报 error，已加括号不报', () => {
    const bare = checkAbstract({ abstract: '本发明包括壳体1与盖板2。' }, false)
    expect(bare.find(violation => violation.rule === 'abstract_mark_parentheses')?.severity).toBe('error')
    const parenthesized = checkAbstract({ abstract: '本发明包括壳体（1）与盖板(2)。' }, false)
    expect(parenthesized.some(violation => violation.rule === 'abstract_mark_parentheses')).toBe(false)
  })

  it('全角裸标号与半角同等报未加括号', () => {
    const full = checkAbstract({ abstract: '本发明包括壳体１０。' }, false)
    expect(full.find(violation => violation.rule === 'abstract_mark_parentheses')?.severity).toBe('error')
    expect(parenthesizeMarks('本发明包括壳体１０。')).toBe('本发明包括壳体（１０）。')
  })

  it('composed abstract parenthesizes bare component marks', () => {
    const abstract = composeAbstract({
      title: '门锁',
      technical_solution: '采用壳体1，与盖板2。',
    })
    expect(abstract).toContain('壳体（1）')
    expect(abstract).toContain('盖板（2）')
    expect(checkAbstract({ abstract }, false).some(violation => violation.rule === 'abstract_mark_parentheses')).toBe(false)
    // 图号与数量词不补括号，与 checkAbstract 的排除判据一致。
    const withQuantity = composeAbstract({ title: '门锁', technical_solution: '如图1所示，长度为2。' })
    expect(withQuantity).toContain('图1')
    expect(withQuantity).toContain('长度为2')
  })

  it('composed abstract carries five elements and no keyword line', () => {
    const abstract = composeAbstract({
      title: '一种智能门锁',
      technical_field: '智能锁具技术领域',
      technical_problem: '现有门锁无法远程授权',
      technical_solution: '采用蓝牙模块与控制器',
      main_use: '家庭安防',
      beneficial_effects: '授权响应时间缩短',
    })
    expect(abstract).not.toMatch(/^(?:关键词|关键字)\s*[:：]/m)
    expect(abstract).not.toContain('关键词：')
    expect(checkAbstract({
      title: '一种智能门锁',
      technical_field: '智能锁具技术领域',
      main_use: '家庭安防',
      abstract,
    }, false)).toEqual([])
  })

  it('摘要五要素齐全时不报 warning，缺技术领域或主要用途时给出 warning', () => {
    const complete = '本发明公开了一种智能门锁，属于智能锁具技术领域，要解决的技术问题是如何远程授权。技术方案：采用蓝牙模块与控制器。主要用途：家庭安防。'
    expect(checkAbstract({
      title: '一种智能门锁',
      technical_field: '智能锁具技术领域',
      main_use: '家庭安防',
      abstract: complete,
    }, false)).toEqual([])
    const missingField = checkAbstract({
      title: '一种智能门锁',
      main_use: '家庭安防',
      abstract: '本发明公开了一种智能门锁，要解决的技术问题是如何远程授权。技术方案：采用蓝牙模块与控制器。主要用途：家庭安防。',
    }, false).find(violation => violation.rule === 'abstract_five_elements')
    expect(missingField).toMatchObject({ family: 'abstract', severity: 'warning' })
    expect(missingField?.message).toContain('所属技术领域')
    const missingUse = checkAbstract({
      title: '一种智能门锁',
      technical_field: '智能锁具技术领域',
      abstract: '本发明公开了一种智能门锁，属于智能锁具技术领域，要解决的技术问题是如何远程授权。技术方案：采用蓝牙模块与控制器。',
    }, false).find(violation => violation.rule === 'abstract_five_elements')
    expect(missingUse?.message).toContain('主要用途')
    const mismatch = checkAbstract({
      title: '智能门锁',
      technical_field: '智能锁具技术领域',
      main_use: '家庭安防',
      abstract: complete.replace('家庭安防', '办公门禁'),
    }, false).find(violation => violation.rule === 'abstract_five_elements')
    expect(mismatch?.message).toContain('发明名称')
    expect(mismatch?.message).toContain('主要用途')
  })

  it('显式技术领域与摘要不匹配时报所属技术领域；无显式来源但文本含领域线索时不误报', () => {
    const complete = '本发明公开了一种智能门锁，属于智能锁具技术领域，要解决的技术问题是如何远程授权。技术方案：采用蓝牙模块与控制器。主要用途：家庭安防。'
    const fieldMismatch = checkAbstract({
      title: '一种智能门锁',
      technical_field: '机械技术领域',
      main_use: '家庭安防',
      abstract: complete,
    }, false).find(violation => violation.rule === 'abstract_five_elements')
    expect(fieldMismatch?.message).toContain('所属技术领域')
    expect(fieldMismatch?.message).not.toContain('未提供 technical_field 来源')
    const textual = checkAbstract({
      title: '一种智能门锁',
      main_use: '家庭安防',
      abstract: complete.replace('智能锁具技术领域', '锁具技术领域'),
    }, false)
    expect(textual).toEqual([])
  })

  it('图号与数量词不当作未加括号的附图标记', () => {
    for (const abstract of ['如图1所示，装置包括本体。', '本体的长度为2。']) {
      const violations = checkAbstract({ abstract }, false)
      expect(violations.some(violation => violation.rule === 'abstract_mark_parentheses')).toBe(false)
    }
  })

  it('方案与方式编号不当作未加括号的附图标记', () => {
    for (const abstract of [
      '本发明提供方案1，采用壳体（1）与盖板（2）。',
      '本发明采用方式2，设置壳体（1）。',
    ]) {
      const violations = checkAbstract({ abstract }, false)
      expect(violations.some(violation => violation.rule === 'abstract_mark_parentheses')).toBe(false)
    }
  })

  it('名称含物理量词的组件仍识别为附图标记', () => {
    const cases = [
      ['本发明包括温度传感器1，用于检测温度。', '温度传感器（1）'],
      ['本发明包括压力传感器2。', '压力传感器（2）'],
      ['本发明包括速度传感器3。', '速度传感器（3）'],
      ['本发明包括质量流量计4。', '质量流量计（4）'],
      ['本发明包括长度测量仪5。', '长度测量仪（5）'],
    ] as const
    for (const [abstract, marked] of cases) {
      expect(checkAbstract({ abstract }, false).some(v => v.rule === 'abstract_mark_parentheses'), abstract).toBe(true)
      expect(parenthesizeMarks(abstract)).toContain(marked)
    }
    const composed = composeAbstract({ title: '温度检测装置', technical_solution: '采用温度传感器1，用于检测温度。' })
    expect(composed).toContain('温度传感器（1）')
    expect(checkAbstract({ abstract: composed }, false).some(v => v.rule === 'abstract_mark_parentheses')).toBe(false)
  })

  it('数量谓词不当作附图标记', () => {
    for (const abstract of ['本体的长度为2。', '本体的温度为80。', '本体的压力为5。']) {
      expect(checkAbstract({ abstract }, false).some(v => v.rule === 'abstract_mark_parentheses'), abstract).toBe(false)
      expect(parenthesizeMarks(abstract), abstract).not.toContain('（')
    }
  })

  it('商业宣传用语报 error', () => {
    const violations = checkAbstract({ abstract: '本发明世界领先。' }, false)
    expect(violations.find(violation => violation.rule === 'abstract_commercial_advertising')?.severity).toBe('error')
  })

  it('行首关键词或关键字行报 error', () => {
    for (const abstract of [
      '本发明公开了一种检测装置。\n关键词：检测装置',
      '本发明公开了一种检测装置。\n关键字: 检测；装置',
      '本发明公开了一种检测装置。\n  关键词：检测装置',
      '本发明公开了一种检测装置。\n- 关键词：检测装置',
      '本发明公开了一种检测装置。\n**关键词**：检测装置',
    ]) {
      const violations = checkAbstract({ abstract }, false)
      expect(violations.find(violation => violation.rule === 'abstract_keyword_line')).toMatchObject({
        family: 'abstract',
        severity: 'error',
        section: '摘要',
      })
    }
  })

  it('普通摘要不因没有关键词行或句中提到关键词而报错', () => {
    const complete = '本发明公开了一种检测装置，属于检测装置技术领域，要解决的技术问题是精度不足。技术方案：采用双传感器结构，包括壳体。主要用途：工业检测。'
    expect(checkAbstract({ title: '一种检测装置', technical_field: '检测装置技术领域', main_use: '工业检测', abstract: complete }, false)).toEqual([])
    expect(checkAbstract({ abstract: '本发明公开了一种关键词检索装置，包括壳体。' }, false)
      .some(violation => violation.rule === 'abstract_keyword_line')).toBe(false)
    expect(checkAbstract({ abstract: '本发明公开了一种检测装置。关键词：检测；壳体。' }, false)
      .some(violation => violation.rule === 'abstract_keyword_line')).toBe(false)
  })

  it('摘要文本在 300 字边界内通过、超限报 error', () => {
    for (const length of [300, 301]) {
      const violations = checkAbstract({ abstract: '字'.repeat(length) }, false)
      const found = violations.find(violation => violation.rule === 'abstract_length')
      expect(found?.severity).toBe(length === 300 ? 'warning' : 'error')
    }
  })

  it('摘要附图号读取请求书字段，并与中文图号对齐', () => {
    const text = '## 附图说明\n图一为整体图。\n图二为剖视图。'
    expect(checkAbstract({ text, abstract: '摘要。', abstract_figure_number: 2 }, true)
      .some(violation => violation.rule === 'abstract_drawing_number')).toBe(false)
    const invalid = checkAbstract({ text, abstract: '摘要。', abstract_figure_number: 3 }, true)
    expect(invalid.find(violation => violation.rule === 'abstract_drawing_number')?.severity).toBe('error')
  })

  it('摘要为空时不产生违规', () => {
    expect(checkAbstract({}, true)).toEqual([])
    expect(checkAbstract({ abstract: '   ' }, true)).toEqual([])
  })
})

describe('摘要裸标号后边界（F-PAT-374）', () => {
  it('标号后紧跟连词、动词或助词时同样报错并自动补括号', () => {
    const cases = [
      ['本发明包括壳体1与支架。', ['壳体（1）']],
      ['本发明包括壳体1连接于底座。', ['壳体（1）']],
      ['本发明包括壳体1的端部。', ['壳体（1）']],
      ['本发明包括壳体1和盖板2。', ['壳体（1）', '盖板（2）']],
      ['本发明包括壳体1、盖板2。', ['壳体（1）', '盖板（2）']],
      ['本发明包括壳体1', ['壳体（1）']],
      ['本发明包括壳体1 。', ['壳体（1）']],
      ['本发明包括壳体１与支架。', ['壳体（１）']],
    ] as const
    for (const [abstract, marked] of cases) {
      expect(checkAbstract({ abstract }, false).some(violation => violation.rule === 'abstract_mark_parentheses'), abstract).toBe(true)
      const fixed = parenthesizeMarks(abstract)
      for (const mark of marked) expect(fixed, abstract).toContain(mark)
      expect(checkAbstract({ abstract: fixed }, false).some(violation => violation.rule === 'abstract_mark_parentheses'), abstract).toBe(false)
    }
  })

  it('数量与单位语境不当作裸标号', () => {
    for (const abstract of ['本体的长度为2mm。', '本体的温度为80℃。', '本体的长度为2。', '本发明包括2个壳体。', '本发明包括3层结构。']) {
      expect(checkAbstract({ abstract }, false).some(violation => violation.rule === 'abstract_mark_parentheses'), abstract).toBe(false)
    }
  })
})
