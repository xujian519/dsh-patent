import { describe, expect, it } from 'vitest'
import { checkRawMarkup } from '../src/tool/spec-markup.ts'
import { validateSpecification } from '../src/tool/validate-specification.ts'

const PLAIN_SPEC = [
  '### 技术领域',
  '本发明涉及一种检测装置。',
  '### 背景技术',
  '现有检测装置存在精度不足的问题。',
  '### 发明内容',
  '本发明提供一种检测装置。',
  '### 具体实施方式',
  '实施例1：本实施例提供一种检测装置，其剩余有效期为 R=R₀−E。',
].join('\n\n')

describe('checkRawMarkup', () => {
  it('accepts plain Unicode formulas and Markdown syntax in the markdown specification text', () => {
    expect(checkRawMarkup({ text: PLAIN_SPEC })).toEqual([])
    expect(checkRawMarkup({ text: `**说明书草案（一种检测装置）**\n\n${PLAIN_SPEC}` })).toEqual([])
    expect(checkRawMarkup({
      claims: '一种装置，其剩余有效期 R=R₀−E。',
      abstract: '本发明公开一种装置，累积量 E = Σ Δtᵢ × f(Tᵢ)。',
      title: '一种检测装置',
    })).toEqual([])
  })

  it('rejects Markdown markers in claims, abstract and title', () => {
    const violations = checkRawMarkup({
      claims: '一种 **增强** 装置。',
      abstract: '本发明公开一种装置，使用 `code` 变量。',
      title: '一种检测装置',
    })
    expect(violations).toHaveLength(2)
    expect(violations[0]?.message).toContain('权利要求书')
    expect(violations[1]?.message).toContain('说明书摘要')
  })

  it('reports LaTeX and script markup in the specification text with its location', () => {
    const text = `${PLAIN_SPEC}\n\n其中 E=Σ_i[Δt_i×f(T_i)]。`
    const violations = checkRawMarkup({ text })
    expect(violations).toHaveLength(1)
    expect(violations[0]).toMatchObject({
      rule: 'raw_markup',
      family: 'structure',
      severity: 'error',
      line: 17,
    })
    expect(violations[0]?.matchedSentence).toContain('E=Σ_i')
    expect(violations[0]?.message).toContain('上下标标记')
    expect(violations[0]?.suggestion).toContain('Unicode')
  })

  it('reports raw markup in claims, abstract and title without a specification line', () => {
    const violations = checkRawMarkup({
      claims: '一种装置，满足 $R=R_0-E$。',
      abstract: '本发明公开一种装置，温度 T<sub>i</sub> 随时间变化。',
      title: '一种 **增强** 装置',
    })
    expect(violations.map(violation => violation.rule)).toEqual(['raw_markup', 'raw_markup', 'raw_markup'])
    expect(violations.map(violation => violation.message)).toEqual([
      expect.stringContaining('权利要求书'),
      expect.stringContaining('说明书摘要'),
      expect.stringContaining('发明名称'),
    ])
    for (const violation of violations) {
      expect(violation.line).toBeUndefined()
      expect(violation.matchedSentence).toBeUndefined()
    }
  })

  it('is a formal blocking error through validateSpecification', () => {
    const out = validateSpecification({
      text: `${PLAIN_SPEC}\n\n其中温度 T_i 升高。`,
      patent_type: 'invention',
    })
    const violation = out.violations.find(entry => entry.rule === 'raw_markup')
    expect(violation?.severity).toBe('error')
    expect(violation?.blocking).toBe(true)
    expect(out.formalBlockingPassed).toBe(false)
  })
})
