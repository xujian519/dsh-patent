/**
 * Visible-text gate regressions: HTML tokenization and character references,
 * invisible formatting characters, Markdown visible projection, and the DOCX
 * projection's own format semantics.
 */
import { describe, expect, it } from 'vitest'
import type { AntiPattern, DocumentStyle, StyleSections } from '@deepseek-ai/dsh-doc-style'
import { checkDocumentText } from '../src/checks.ts'

function style(antiPatterns: readonly AntiPattern[]): DocumentStyle {
  const sections: StyleSections = {
    tone: { formality: '', perspective: '', language: '' },
    voice: { principles: [] },
    antiPatterns,
    disclaimers: new Map(),
    citation: { style: '', format: '' },
    outputConventions: { confidenceLabel: false, weakVisual: false },
  }
  return { name: 'test-style', domain: 'test', version: '1', sections }
}

const FORBIDDEN = style([
  { word: '绝对', replace: '通常', severity: 'block' },
  { word: 'TODO', replace: '待办', severity: 'block' },
])

const levels = (text: string, options: Parameters<typeof checkDocumentText>[1], check: 'placeholder' | 'anti_pattern'): string[] =>
  checkDocumentText(text, options).filter(finding => finding.check === check).map(finding => finding.level)

describe('visible-text gate', () => {
  it('closes abrupt HTML comments so following body text still blocks', () => {
    for (const html of ['<!-->{{secret}}', '<!--->{{secret}}', '<!-- hidden --!>{{secret}}']) {
      expect(levels(html, { format: 'html' }, 'placeholder'), html).toEqual(['block'])
    }
    expect(levels('<!-->绝对可行', { format: 'html', style: FORBIDDEN }, 'anti_pattern')).toEqual(['block'])
  })

  it('matches forbidden words and placeholders in decoded visible HTML text', () => {
    const htmlCases = [
      '<p>&#32477;对可行。</p>',
      '<p>&#x7EDD;对可行。</p>',
      '<p>绝&#23545;可行。</p>',
      '<p><b>绝</b>对可行。</p>',
      '<p>绝<!-- gap -->对可行。</p>',
      '<p>绝&#x200b;对可行。</p>',
    ]
    for (const html of htmlCases) {
      expect(levels(html, { format: 'html', style: FORBIDDEN }, 'anti_pattern'), html).toContain('block')
    }
    expect(levels('<p>&#123;&#123;client&#125;&#125;|&#91;TBD&#93;</p>', { format: 'html' }, 'placeholder'))
      .toEqual(['block', 'block'])
    expect(levels('<p>&amp;#123;client&amp;#125;</p>', { format: 'html' }, 'placeholder')).toEqual([])
  })

  it('matches forbidden words and entities in Markdown visible text', () => {
    for (const markdown of ['**绝**对可行。', '*绝*对可行。', '绝**对**可行。', '[绝](https://example.com)对可行。']) {
      expect(levels(markdown, { style: FORBIDDEN }, 'anti_pattern'), markdown).toContain('block')
    }
    expect(levels('`绝对`可行。', { style: FORBIDDEN }, 'anti_pattern')).toEqual(['warn'])
    expect(levels('<!-- {{secret}} -->\n正文', {}, 'placeholder').filter(level => level === 'block')).toEqual([])
    expect(levels('<!-- 绝对 -->\n正文', { style: FORBIDDEN }, 'anti_pattern').filter(level => level === 'block')).toEqual([])
  })

  it('does not treat invisible HTML comments, attributes, or script bodies as blocking', () => {
    for (const html of ['<!-- 绝对 --><p>正文</p>', '<img alt="绝对">', '<script>绝对</script><p>正文</p>']) {
      expect(levels(html, { format: 'html', style: FORBIDDEN }, 'anti_pattern').filter(level => level === 'block'), html)
        .toEqual([])
    }
  })

  it('strips default-ignorable format characters when matching forbidden words and placeholders', () => {
    const invisible = ['\u200b', '\u2060', '\ufeff', '\u00ad', '\u200e', '\u2063']
    for (const mark of invisible) {
      expect(levels(`绝${mark}对可行。`, { style: FORBIDDEN }, 'anti_pattern'), mark).toEqual(['block'])
      expect(levels(`{${mark}{client}${mark}}`, {}, 'placeholder'), mark).toEqual(['block'])
    }
    expect(levels('绝\u200b\u2060对', { style: FORBIDDEN }, 'anti_pattern')).toEqual(['block'])
    expect(levels('绝 对', { style: FORBIDDEN }, 'anti_pattern')).toEqual([])
    expect(levels('👨\u200d👩\u200d👧 正文', { style: FORBIDDEN }, 'anti_pattern')).toEqual([])
    expect(checkDocumentText('第一行\n\n绝\u200b对', { style: FORBIDDEN }).find(f => f.check === 'anti_pattern')?.line).toBe(3)
  })

  it('only opens HTML tags where the tokenizer sees an ASCII letter', () => {
    for (const html of [
      '<div>< code>{{secret}}</ code></div>',
      '<div><\tcode>{{secret}}</\tcode></div>',
      '<div><\ncode>{{secret}}</\ncode></div>',
      '<div>< /code>{{secret}}</ code></div>',
    ]) {
      expect(levels(html, { format: 'html' }, 'placeholder'), html).toContain('block')
    }
    expect(levels('< pre>绝对</ pre>', { format: 'html', style: FORBIDDEN }, 'anti_pattern')).toEqual(['block'])
    expect(levels('<code>{{secret}}</code>', { format: 'html' }, 'placeholder')).toEqual(['warn'])
    expect(levels('<pre>绝对</pre>', { format: 'html', style: FORBIDDEN }, 'anti_pattern')).toEqual(['warn'])
  })

  it('treats DOCX projection as plain visible text rather than Markdown', () => {
    expect(levels('三反引号\n\n{{secret}}\n\n三反引号', { format: 'docx' }, 'placeholder')).toEqual(['block'])
    expect(levels('`绝对`', { format: 'docx', style: FORBIDDEN }, 'anti_pattern')).toEqual(['block'])
    expect(checkDocumentText('[go](#missing)', { format: 'docx' }).filter(f => f.check === 'broken_anchor')).toEqual([])
    expect(checkDocumentText('# 报告\n\n正文内容。\n', { format: 'docx' })).toEqual([])
    expect(checkDocumentText('# 报告\n', { format: 'docx' })).toEqual([])
    expect(checkDocumentText('# 报告\n', {
      format: 'docx',
      docxHeadings: [{ start: 0, text: '# 报告', level: 1 }],
    })).toEqual([
      { check: 'empty_section', level: 'warn', detail: '第 1 行的标题 "报告" 下没有任何内容', line: 1 },
    ])
  })

  it('keeps tokenizer edge cases on the visible-text side of the gate', () => {
    expect(levels('<CODE>{{secret}}</CODE>', { format: 'html' }, 'placeholder')).toEqual(['warn'])
    expect(levels('{{secret}}</code', { format: 'html' }, 'placeholder')).toEqual(['block'])
    expect(levels('{{secret}}</ 1', { format: 'html' }, 'placeholder')).toEqual(['block'])
    expect(levels('<script></script>{{secret}}<p>正文</p>', { format: 'html' }, 'placeholder')).toContain('block')
    expect(levels('<script>a `b`</script>{{secret}}', {}, 'placeholder')).toContain('block')
  })

  it('decodes numeric character references without a semicolon in HTML', () => {
    for (const html of ['&#123&#123;secret&#125;&#125;', '&#123&#123secret&#125&#125', '&#x7B&#x7B;secret&#x7D;&#x7D;']) {
      expect(levels(html, { format: 'html' }, 'placeholder'), html).toEqual(['block'])
    }
    expect(levels('&#91TBD&#93', { format: 'html' }, 'placeholder')).toEqual(['block'])
    expect(levels('&#x7EDD对可行', { format: 'html', style: FORBIDDEN }, 'anti_pattern')).toContain('block')
    expect(levels('绝&#23545可行', { format: 'html', style: FORBIDDEN }, 'anti_pattern')).toContain('block')
    // Markdown also uses the loose numeric rule; CommonMark would keep a missing-semicolon literal, so this is deliberately fail-closed.
    expect(levels('&#x7EDD对可行', { style: FORBIDDEN }, 'anti_pattern')).toEqual(['block'])
    expect(levels('&copy对可行', { style: FORBIDDEN }, 'anti_pattern')).toEqual([])
  })

  it('closes script and style raw text at malformed closing tags', () => {
    for (const html of ['<script>x</script/>{{secret}}', '<script>x</script foo>{{secret}}', '<style>x</style/>{{secret}}']) {
      expect(levels(html, { format: 'html' }, 'placeholder'), html).toEqual(['block'])
    }
    expect(levels('<script>x</scripting>{{secret}}', { format: 'html' }, 'placeholder')).toEqual(['warn'])
    expect(levels('<script>x</script {{secret}}', { format: 'html' }, 'placeholder')).toEqual(['warn'])
  })

  it('handles literal ampersands, underscores, escapes, and images in visible text', () => {
    expect(checkDocumentText('A & B', { style: FORBIDDEN }).filter(f => f.check === 'anti_pattern')).toEqual([])
    expect(checkDocumentText('<p>A & B</p>', { format: 'html', charBudget: 3 }).filter(f => f.check === 'length_budget'))
      .toEqual([])
    expect(levels('_绝对_', { style: FORBIDDEN }, 'anti_pattern')).toEqual(['block'])
    expect(levels('\\*绝对\\*', { style: FORBIDDEN }, 'anti_pattern')).toEqual(['block'])
    expect(levels('绝\\对\\', { style: FORBIDDEN }, 'anti_pattern')).toEqual([])
    expect(levels('![绝对](https://example.com)', { style: FORBIDDEN }, 'anti_pattern')).toEqual(['block'])
    expect(levels('绝!对 [绝]无链接', { style: FORBIDDEN }, 'anti_pattern')).toEqual([])
    expect(levels('&#32477;对可行。', { style: FORBIDDEN }, 'anti_pattern')).toEqual(['block'])
  })
})
