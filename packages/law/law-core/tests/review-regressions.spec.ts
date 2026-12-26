import { describe, expect, it } from 'vitest'
import {
  articleCitationFocus,
  citationReportLines,
  createOverlapIndex,
  decideArticleCitation,
  findCompetingEntries,
  formatPercent,
  malformedCitationTail,
  normalizeTopic,
  readArticleContinuations,
  PROPOSITION_SUPPORT_DEFAULT,
  renderCitationDecisionRows,
  resolveSupportThreshold,
  textOverlap,
  topicOverlap,
  truncateProposition,
  type ArticleCandidate,
  type ArticleDecision,
  type CitationReportRow,
  type CitationTreatment,
  type DecisionArticle,
} from '@deepseek-ai/dsh-law-core'

describe('review regressions in law-core', () => {
  it('F-LEG-027 escapes pipes, backslashes, and newlines inside a decision row', () => {
    const report = renderCitationDecisionRows([{
      label: 'A|B',
      decision: 'valid',
      policy: 'allow',
      reason: 'a|b\\c\nd\r\ne\rf',
    }])
    const lines = report.split('\n')
    expect(lines).toHaveLength(3)
    expect(report).toContain('A\\|B')
    expect(report).toContain('a\\|b\\\\c d e f')
    expect(lines[2]).not.toContain('\n')
  })

  it('F-LEG-043 truncates by grapheme so surrogate pairs and combining marks stay whole', () => {
    expect(truncateProposition('中'.repeat(40))).toBe('中'.repeat(40))
    expect(truncateProposition('中'.repeat(41))).toBe(`${'中'.repeat(40)}…`)
    expect(truncateProposition(`${'a'.repeat(39)}😀后`)).toBe(`${'a'.repeat(39)}😀…`)
    expect(truncateProposition(`${'a'.repeat(39)}e\u0301后`)).toBe(`${'a'.repeat(39)}e\u0301…`)
  })

  it('F-LEG-044 treats a reversed or gapped paragraph list as unaligned instead of falling back to the article', () => {
    const reversed = articleCitationFocus({
      article: 143,
      paragraphs: [2, 1],
      text: '第一款文本\n第二款文本',
    }, { paragraph: 1 })
    expect(reversed.unverified).toContain('无法对齐')
    expect(reversed.narrowed).toBe(false)

    const gapped = articleCitationFocus({
      article: 143,
      paragraphs: [1, 3],
      text: '第一款文本\n第二款文本',
    }, { paragraph: 1 })
    expect(gapped.unverified).toContain('无法对齐')
    expect(gapped.narrowed).toBe(false)
  })

  it('reports a legacy unrecognized note when no summary is supplied', () => {
    const text = citationReportLines<
      CitationReportRow<ArticleDecision, CitationTreatment>,
      ArticleDecision,
      CitationTreatment
    >(
      [],
      ['第1条'],
      () => '',
      rows => renderCitationDecisionRows(rows),
    ).join('\n')
    expect(text).toContain('至少 1 种')
  })

  it('validates formatPercent input', () => {
    expect(formatPercent(0.57)).toBe('57%')
    for (const bad of [-0.1, 1.1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => formatPercent(bad)).toThrow(RangeError)
    }
  })

  it('skips a competing-topic lookup for a proposition with no normalized characters', () => {
    const entries = [
      { label: '第 1 条', topics: [], text: null },
      { label: '第 2 条', topics: ['目标'], text: '无关正文' },
    ]
    expect(findCompetingEntries(entries, createOverlapIndex(entries), '。', 0.75, '第 1 条', 0)).toEqual([])
  })

  it('detects malformed ASCII tails after a citation token', () => {
    expect(malformedCitationTail('第22条A', 4)).toBe('A')
    expect(malformedCitationTail('第22条.2', 4)).toBe('.2')
    expect(malformedCitationTail('第22条正文', 4)).toBeNull()
  })

  it('skips a malformed continuation tail and resolves a subitem continuation', () => {
    const baseText = '专利法第22条'
    const base: ArticleCandidate = {
      start: 0,
      end: baseText.length,
      reference: { kind: 'law-article', law: '专利法', article: 22, raw: baseText },
    }
    const malformed = `${baseText}、第23条至`
    expect(readArticleContinuations(malformed, base, malformed.length)).toEqual([])
    const withSubitem = `${baseText}、第2款第3项第4目`
    const continuations = readArticleContinuations(withSubitem, base, withSubitem.length)
    expect(continuations).toHaveLength(1)
    expect(continuations[0]!.reference).toMatchObject({
      kind: 'law-article',
      law: '专利法',
      article: 22,
      paragraph: 2,
      item: 3,
      subitem: 4,
      raw: '第2款第3项第4目',
    })
  })

  it('F-LEG-074 reports occurrence and distinct counts rather than the capped list length', () => {
    const items = Array.from({ length: 10 }, (_, index) => `第${index + 1}条`)
    const findings: CitationReportRow<ArticleDecision, CitationTreatment>[] = []
    const text = citationReportLines<
      CitationReportRow<ArticleDecision, CitationTreatment>,
      ArticleDecision,
      CitationTreatment
    >(
      findings,
      items,
      () => '',
      rows => renderCitationDecisionRows(rows),
      { distinct: 12, occurrences: 13, truncated: true },
    ).join('\n')
    expect(text).toContain('13 处')
    expect(text).toContain('12 种不同片段')
    expect(text).toContain('仅列出前 10 种')
    expect(text).not.toContain('至少 10 种')
  })

  it('F-LEG-077 folds full-width Latin letters in topic overlap and competing-article decisions', () => {
    expect(topicOverlap(['PCT'], '本案适用ＰＣＴ途径')).toBe(true)
    expect(topicOverlap(['pct'], '本案适用ＰＣＴ途径')).toBe(true)
    expect(topicOverlap(['基因或者DNA片段'], '说明书记载基因或者ＤＮＡ片段')).toBe(true)
    expect(normalizeTopic(' ＰＣＴ ')).toBe('pct')

    const entries = [
      { label: '第 1 条', topics: ['pct'], text: '本案适用 ＤＮＡ 检测方法。' },
      { label: '第 2 条', topics: ['其他'], text: '无关文本。' },
    ]
    const index = createOverlapIndex(entries)
    expect(textOverlap(index, '本案适用ＤＮＡ检测方法', entries[0]!.text))
      .toBe(textOverlap(index, '本案适用DNA检测方法', entries[0]!.text))

    const articleOne: DecisionArticle = {
      article: 1,
      paragraphs: [1],
      topics: ['其他'],
      text: '第一条的无关文本',
      sourceDoc: '官方全文',
      verifiedOn: '2026-01-01',
    }
    const articleTwo: DecisionArticle = {
      article: 2,
      topics: ['PCT'],
      text: '第二条的无关文本',
      sourceDoc: '官方全文',
      verifiedOn: '2026-01-01',
    }
    const baseline = {
      law: '测试法',
      maxArticle: 10,
      maxVerifiedOn: '2026-01-01',
      articles: [articleOne, articleTwo],
    }
    expect(decideArticleCitation({ article: 1 }, baseline, articleOne, {
      proposition: '本案适用ＰＣＴ途径',
    }).decision).toBe('mismatch')
    expect(decideArticleCitation({ article: 1 }, baseline, articleOne, {
      proposition: '本案适用PCT途径',
    }).decision).toBe('mismatch')
  })

  it('F-LEG-078 validates supportThreshold in the public decision API', () => {
    expect(resolveSupportThreshold(undefined)).toBe(PROPOSITION_SUPPORT_DEFAULT)
    expect(resolveSupportThreshold(0.0001)).toBe(0.0001)
    expect(resolveSupportThreshold(1)).toBe(1)
    for (const bad of [0, -0.1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1.0001]) {
      expect(() => resolveSupportThreshold(bad)).toThrow(RangeError)
    }
    const baseline = { law: '测试法', maxArticle: 10, maxVerifiedOn: '2026-01-01', articles: [] }
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 2]) {
      expect(() => decideArticleCitation({ article: 1 }, baseline, undefined, { supportThreshold: bad }))
        .toThrow(RangeError)
    }
  })
})
