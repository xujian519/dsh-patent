import { describe, expect, it } from 'vitest'
import { checkAbstract } from '../src/tool/spec-abstract.ts'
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

  it('composed abstract carries no keyword line', () => {
    const abstract = composeAbstract({
      title: '一种智能门锁',
      technical_problem: '现有门锁无法远程授权',
      technical_solution: '采用蓝牙模块与控制器',
      beneficial_effects: '授权响应时间缩短',
    })
    expect(abstract).not.toMatch(/^(?:关键词|关键字)\s*[:：]/m)
    expect(abstract).not.toContain('关键词：')
    expect(checkAbstract({ abstract }, false)).toEqual([])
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
    expect(checkAbstract({ abstract: '本发明公开了一种检测装置，包括壳体。' }, false)).toEqual([])
    expect(checkAbstract({ abstract: '本发明公开了一种关键词检索装置，包括壳体。' }, false)).toEqual([])
    expect(checkAbstract({ abstract: '本发明公开了一种检测装置。关键词：检测；壳体。' }, false)).toEqual([])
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
