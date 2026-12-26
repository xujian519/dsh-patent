import { describe, expect, it } from 'vitest'
import { findRawMarkup } from '@deepseek-ai/dsh-patent-core'

describe('findRawMarkup', () => {
  it('detects LaTeX delimiters and commands', () => {
    expect(findRawMarkup('公式 $E=mc^2$')).toMatchObject({ kind: 'latex-delimiter', excerpt: '$E=mc^2$' })
    expect(findRawMarkup('公式 $$E=mc^2$$')).toMatchObject({ kind: 'latex-delimiter' })
    expect(findRawMarkup('公式 \\(E=mc^2\\)')).toMatchObject({ kind: 'latex-delimiter' })
    expect(findRawMarkup('分式 \\frac{a}{b}')).toMatchObject({ kind: 'latex-command', excerpt: '\\frac' })
  })

  it('detects underscore and caret script notation across scripts', () => {
    expect(findRawMarkup('温度 T_i')).toMatchObject({ kind: 'script-markup' })
    expect(findRawMarkup('E=Σ_i[Δt_i]')).toMatchObject({ kind: 'script-markup' })
    expect(findRawMarkup('f(T_i)=Q10^((T_i−T_ref)/10)')).toMatchObject({ kind: 'script-markup' })
    expect(findRawMarkup('10^-3')).toMatchObject({ kind: 'script-markup' })
    expect(findRawMarkup('x^-1')).toMatchObject({ kind: 'script-markup' })
    expect(findRawMarkup('m^{2}')).toMatchObject({ kind: 'script-markup' })
    expect(findRawMarkup('x_{i}')).toMatchObject({ kind: 'script-markup' })
  })

  it('detects Markdown emphasis, code, strikethrough and headings', () => {
    expect(findRawMarkup('**加粗**文字')).toMatchObject({ kind: 'markdown' })
    expect(findRawMarkup('使用 `code` 变量')).toMatchObject({ kind: 'markdown' })
    expect(findRawMarkup('~~删除~~')).toMatchObject({ kind: 'markdown' })
    expect(findRawMarkup('## 小标题')).toMatchObject({ kind: 'markdown' })
    expect(findRawMarkup('**加粗**\n## 技术领域\n本发明属于检测领域。', { allowMarkdown: true })).toBeUndefined()
  })

  it('keeps the earliest markup candidate across brace, caret, and heading forms', () => {
    expect(findRawMarkup('x_{i} + y^2')).toMatchObject({ kind: 'script-markup' })
    expect(findRawMarkup('公式 $x$ 在前\n## 小标题')).toMatchObject({ kind: 'latex-delimiter' })
    const long = `$${'x'.repeat(50)}$$`
    const clipped = findRawMarkup(long)
    expect(clipped).toMatchObject({ kind: 'latex-delimiter' })
    expect(clipped?.excerpt).toHaveLength(41)
    expect(clipped?.excerpt.endsWith('…')).toBe(true)
  })

  it('detects formatting HTML tags', () => {
    expect(findRawMarkup('温度 T<sub>i</sub>')).toMatchObject({ kind: 'html-tag', excerpt: '<sub>' })
  })

  it('accepts plain Unicode formulas and ordinary text', () => {
    for (const text of [
      'R=R₀−E',
      '等效时间累积量 E = Σ Δtᵢ × f(Tᵢ) × g(RHᵢ)',
      'Tᵢ = 25℃，RHᵢ ≤ 60%，误差 ≤ 5%',
      '本发明的示例参数为 10 mm 与 20 mm。',
      '待补录项以 ____ 表示。',
      '参数 technical_field 与 main_use 由调用方显式给出。',
      '代码标识符 snake_case_identifier 不属于公式。',
      '环境变量 API_KEY、编码 UTF_8 与案号 CN_2026 都是标识符。',
    ]) {
      expect(findRawMarkup(text), text).toBeUndefined()
    }
  })
})
