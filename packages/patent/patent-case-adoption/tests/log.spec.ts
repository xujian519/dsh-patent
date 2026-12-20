import { describe, expect, it } from 'vitest'
import { parseMatterLog } from '../src/index.ts'

describe('matter log clue parsing', () => {
  it('parses current structured entries and ignores headings and blank lines', () => {
    const result = parseMatterLog([
      '# 案卷日志',
      '',
      '- 2026-12-20T10:00:00+08:00 | UTC 2026-12-20T02:00:00.000Z | 撰写 | 产物 04-撰写/a.md、04-撰写/b.pdf | 取代 04-撰写/old.md、04-撰写/old2.docx | 张三 | 修改内容',
      '- 2026-12-20T11:00:00+08:00 | UTC 2026-12-20T03:00:00.000Z | 归档 | 产物 — | 取代 — | 李四 | 归档',
      '- 2026-12-20T12:00:00+08:00 | UTC 2026-12-20T04:00:00.000Z | 门禁 | 产物 a.md、、b.md | 取代 c.md |  | 检查',
    ].join('\r\n'))

    expect(result.structuredEntries).toBe(3)
    expect(result.legacyEntries).toBe(0)
    expect(result.unparsedLines).toBe(0)
    expect(result.entries.map(entry => entry.action)).toEqual(['撰写', '归档', '门禁'])
    expect(result.entries[0]).toEqual({
      format: 'structured',
      action: '撰写',
      artifacts: ['04-撰写/a.md', '04-撰写/b.pdf'],
      supersedes: ['04-撰写/old.md', '04-撰写/old2.docx'],
    })
    expect(result.entries[1]?.artifacts).toEqual([])
    expect(result.entries[1]?.supersedes).toEqual([])
    expect(result.entries[2]?.artifacts).toEqual(['a.md', 'b.md'])
  })

  it('parses legacy labeled and unlabeled list entries', () => {
    const result = parseMatterLog([
      '- 2025-01-01 | 撰写 | 产物：a.md；b.pdf | 取代: old.md | 张三 | 修改',
      'action: draft | artifacts: x.docx; y.txt | supersedes: old.docx',
      '动作：修订 | 产物 —',
      '- 修订 | 产物 a.md | 无标签',
      '- 撰写 04-撰写/a.md、sketch.svg claims_draft@abcdef123456',
      '- 撰写',
      '- 交付 | 产物 04-撰写/final.pdf',
    ].join('\n'))

    expect(result.structuredEntries).toBe(0)
    expect(result.legacyEntries).toBe(7)
    expect(result.unparsedLines).toBe(0)
    expect(result.entries[0]).toEqual({
      format: 'legacy',
      action: '撰写',
      artifacts: ['a.md', 'b.pdf'],
      supersedes: ['old.md'],
    })
    expect(result.entries[1]).toEqual({
      format: 'legacy',
      action: 'draft',
      artifacts: ['x.docx', 'y.txt'],
      supersedes: ['old.docx'],
    })
    expect(result.entries[2]).toEqual({ format: 'legacy', action: '修订', artifacts: [], supersedes: [] })
    expect(result.entries[3]).toEqual({ format: 'legacy', action: '修订', artifacts: ['a.md'], supersedes: [] })
    expect(result.entries[4]).toEqual({
      format: 'legacy',
      action: '撰写',
      artifacts: ['04-撰写/a.md', 'sketch.svg', 'claims_draft@abcdef123456'],
      supersedes: [],
    })
    expect(result.entries[5]).toEqual({ format: 'legacy', action: '撰写', artifacts: [], supersedes: [] })
    expect(result.entries[6]).toEqual({ format: 'legacy', action: '交付', artifacts: ['04-撰写/final.pdf'], supersedes: [] })
  })

  it('ignores URLs, punctuation tokens, and non-path prose while counting unparsed lines', () => {
    const result = parseMatterLog([
      '- 撰写 https://example.com/a.pdf http://example.org/b.md www.example.com/c.pdf （） notes',
      '- 2025-01-01 | 张三 | 无匹配',
      '普通说明文字',
      '   ',
      '# 标题',
    ].join('\n'))

    expect(result.structuredEntries).toBe(0)
    expect(result.legacyEntries).toBe(1)
    expect(result.unparsedLines).toBe(2)
    expect(result.entries[0]).toEqual({ format: 'legacy', action: '撰写', artifacts: [], supersedes: [] })
  })

  it('recognizes quoted and punctuated path tokens', () => {
    const result = parseMatterLog("- 撰写 'quoted.md' `backtick.pdf` (extra.docx).")
    expect(result.entries).toEqual([{
      format: 'legacy',
      action: '撰写',
      artifacts: ['quoted.md', 'backtick.pdf', 'extra.docx'],
      supersedes: [],
    }])
  })
})
