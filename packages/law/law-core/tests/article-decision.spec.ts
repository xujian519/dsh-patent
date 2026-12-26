/**
 * The competing-home rule: what evidence makes another entry the proposition's
 * home, and what evidence is too weak to accuse a correct citation.
 */
import { describe, expect, it } from 'vitest'
import {
  articleCitationFocus,
  articleComparableEntries,
  articleParagraphNumbers,
  createOverlapIndex,
  decideArticleCitation,
  findCompetingEntries,
  supportMismatchReason,
  type ComparableEntry,
  type DecisionArticle,
  type OverlapIndex,
} from '../src/index.ts'

/** Build one comparable entry. */
function entry(label: string, topics: string[], text: string | null): ComparableEntry {
  return { label, topics, text }
}

/** Index a set of entries the way the decision indexes a baseline. */
function indexOf(entries: readonly ComparableEntry[]): OverlapIndex {
  return createOverlapIndex(entries)
}

describe('findCompetingEntries', () => {
  it('orders text carriers by the share of the proposition they carry', () => {
    const entries = [
      entry('第 1 条', [], null),
      entry('第 2 条', [], '甲乙丙'),
      entry('第 3 条', [], '甲乙丙丁'),
    ]
    const carriers = findCompetingEntries(entries, indexOf(entries), '甲乙丙丁', 0.5, '第 1 条', 0)
    expect(carriers.map(carrier => carrier.label)).toEqual(['第 3 条', '第 2 条'])
    expect(carriers.map(carrier => carrier.textBacked)).toEqual([true, true])
    expect(carriers[1]?.evidence).toContain('字面重合 57%')
  })

  it('quotes the carrying sentence, not the opening sentence', () => {
    const entries = [
      entry('第 1 条', [], null),
      entry('第 2 条', [], '第一句无关。第二句提到目标主题。'),
    ]
    const [carrier] = findCompetingEntries(entries, indexOf(entries), '目标主题', 0.75, '第 1 条', 0)
    expect(carrier?.evidence).toContain('第二句提到目标主题')
    expect(carrier?.evidence).not.toContain('第一句无关')
  })

  it('keeps a cross-sentence match on one line', () => {
    const entries = [
      entry('第 1 条', [], null),
      entry('第 2 条', [], '甲乙。\n\n丙丁'),
    ]
    const [carrier] = findCompetingEntries(entries, indexOf(entries), '乙丙', 0.75, '第 1 条', 0)
    expect(carrier?.textBacked).toBe(true)
    expect(carrier?.evidence).toContain('甲乙。 丙丁')
    expect(carrier?.evidence).not.toContain('\n')
  })

  it('reports a topic that names the claim, with its text when it has one', () => {
    const entries = [
      entry('第 1 条', [], null),
      entry('第 2 条', ['分案申请'], '原申请不得改变类别。'),
      entry('第 3 条', ['复审请求书的撰写'], null),
    ]
    const carriers = findCompetingEntries(entries, indexOf(entries), '分案申请；复审请求书的撰写', 0.75, '第 1 条', 0)
    expect(carriers.map(carrier => carrier.label)).toEqual(['第 3 条', '第 2 条'])
    expect(carriers[0]?.evidence).toBe('主题词「复审请求书的撰写」')
    expect(carriers[1]?.evidence).toContain('主题词「分案申请」；原文「')
    expect(carriers.every(carrier => !carrier.textBacked)).toBe(true)
  })

  it('accepts a topic that contains the whole claim', () => {
    const entries = [
      entry('第 1 条', [], null),
      entry('第 2 条', ['创造性判断方法'], null),
    ]
    expect(findCompetingEntries(entries, indexOf(entries), '创造性', 0.75, '第 1 条', 0))
      .toEqual([{ label: '第 2 条', textBacked: false, evidence: '主题词「创造性判断方法」' }])
  })

  it('accepts a short topic when the competing text is closer than the cited text', () => {
    const entries = [
      entry('第 1 条', [], null),
      entry('第 2 条', ['目标'], '目标主题正文'),
    ]
    // 目标 只占 11 字命题的约六分之一；但第 2 条的文本比所引条目更接近命题时，
    // 它仍是更强的归宿。
    expect(findCompetingEntries(entries, indexOf(entries), '目标主题的其他要求与说明', 0.75, '第 1 条', 0.1)
      .map(carrier => carrier.label)).toEqual(['第 2 条'])
    expect(findCompetingEntries(entries, indexOf(entries), '目标主题的其他要求与说明', 0.75, '第 1 条', 0.9))
      .toEqual([])
  })

  it('rejects a topic that is only a shared word inside a longer claim', () => {
    const entries = [
      entry('第 1 条', [], null),
      entry('第 2 条', ['申请日'], '申请日另有定义。'),
    ]
    // 申请日 在 24 字命题里只占八分之一，且所引条目的文本重合更高，
    // 不能据此指认第 2 条更贴近。
    expect(findCompetingEntries(entries, indexOf(entries), '申请人主动修改申请文件的时机为自申请日起2个月内', 0.75, '第 1 条', 0.2))
      .toEqual([])
  })

  it('reports no competing entry for a blank proposition', () => {
    const entries = [entry('第 1 条', [], null), entry('第 2 条', ['目标主题'], '目标主题正文')]
    expect(findCompetingEntries(entries, indexOf(entries), '   ', 0.75, '第 1 条', 0)).toEqual([])
  })

  it('skips the cited entry and the labels the citation already covers', () => {
    const entries = [
      entry('第 1 条', ['目标主题'], null),
      entry('第 2 条', [], '目标主题正文'),
    ]
    expect(findCompetingEntries(entries, indexOf(entries), '目标主题', 0.75, '第 1 条', 0, label => label === '第 2 条'))
      .toEqual([])
  })
})

describe('supportMismatchReason', () => {
  it('names every carrier with the evidence that makes it a home', () => {
    const reason = supportMismatchReason('专利法', '目标主题', [
      { label: '第 2 条', textBacked: true, evidence: '原文「目标主题」；字面重合 100%' },
      { label: '第 3 条', textBacked: false, evidence: '主题词「目标」' },
    ])
    expect(reason).toContain('《专利法》第 2 条（原文「目标主题」；字面重合 100%）、第 3 条（主题词「目标」）')
    expect(reason).toContain('更贴近命题「目标主题」')
  })
})

describe('narrowed citations', () => {
  const articles: DecisionArticle[] = [
    {
      article: 1,
      paragraphs: [1, 2],
      topics: [],
      text: '第一款写申请日。\n第二款写优先权。',
      sourceDoc: 'fixture',
      verifiedOn: '2026-01-01',
    },
    {
      article: 2,
      topics: ['主动修改'],
      text: '申请人可以提出请求。',
      sourceDoc: 'fixture',
      verifiedOn: '2026-01-01',
    },
    {
      article: 3,
      topics: [],
      text: '国务院专利行政部门应当更正错误。',
      sourceDoc: 'fixture',
      verifiedOn: '2026-01-01',
    },
  ]
  const baseline = { law: '专利法', maxArticle: 3, maxVerifiedOn: '2026-01-01', articles }
  const reference = { article: 1, paragraph: 1 }

  it('is not contradicted by another entry topic alone', () => {
    const verdict = decideArticleCitation(reference, baseline, articles[0], { proposition: '主动修改' })
    expect(verdict.decision).toBe('unmatched')
  })

  it('is contradicted by another entry whose transcribed text carries the claim', () => {
    const verdict = decideArticleCitation(reference, baseline, articles[0], {
      proposition: '国务院专利行政部门应当更正错误',
    })
    expect(verdict.decision).toBe('mismatch')
    expect(verdict.reason).toContain('第 3 条')
  })

  it('keeps the correction-article suffix on narrowed focus labels', () => {
    const amendment: DecisionArticle = {
      article: 1,
      amendment: 1,
      paragraphs: [1],
      topics: [],
      text: '申请人应当写明下列事项：\n（一）名称。',
      sourceDoc: 'fixture',
      verifiedOn: '2026-01-01',
    }
    const verdict = decideArticleCitation(
      { article: 1, amendment: 1, paragraph: 1, item: 2 },
      { law: '专利法', maxArticle: 1, maxVerifiedOn: '2026-01-01', articles: [amendment] },
      amendment,
      {},
    )
    expect(verdict.decision).toBe('mismatch')
    expect(verdict.reason).toContain('第 1 条之一第 1 款')
  })
})

describe('law-name topics', () => {
  const article: DecisionArticle = {
    article: 4,
    topics: ['民法典'],
    text: '民事主体在民事活动中的法律地位一律平等。',
    sourceDoc: 'fixture',
    verifiedOn: '2026-01-01',
  }
  const baseline = { law: '民法典', maxArticle: 1260, maxVerifiedOn: '2026-01-01', articles: [article] }

  it('does not let the law name support an unrelated proposition', () => {
    const verdict = decideArticleCitation({ article: 4 }, baseline, article, {
      proposition: '民法典第4条规定：当事人订立合同应当采用书面形式，并交付定金。',
    })
    expect(verdict.decision).toBe('unmatched')
  })

  it('does not let a split law short name support an unrelated proposition', () => {
    const stated: DecisionArticle = {
      article: 1119,
      topics: ['民法典', '继承'],
      text: '继承从被继承人死亡时开始。',
      sourceDoc: 'fixture',
      verifiedOn: '2026-01-01',
    }
    const split = { law: '民法典·继承编', maxArticle: 1260, maxVerifiedOn: '2026-01-01', articles: [stated] }
    const verdict = decideArticleCitation({ article: 1119 }, split, stated, {
      proposition: '民法典第1119条规定：当事人订立合同应当采用书面形式。',
    })
    expect(verdict.decision).toBe('unmatched')
  })

  it('leaves the exported comparable topics unchanged', () => {
    expect(articleComparableEntries([article])[0]?.topics).toEqual(['民法典'])
  })

  it('still supports a proposition the text carries', () => {
    const verdict = decideArticleCitation({ article: 4 }, baseline, article, {
      proposition: '民法典规定，民事主体在民事活动中的法律地位一律平等。',
    })
    expect(verdict.decision).toBe('valid')
  })
})

/** Call the focus helper on a transcribed fixture entry. */
function focusOn(
  entry: DecisionArticle,
  reference: { article: number; amendment?: number; paragraph?: number; item?: number },
) {
  if (entry.text === null) throw new Error('fixture article must carry transcribed text')
  return articleCitationFocus({ ...entry, text: entry.text }, reference)
}

describe('articleCitationFocus — 条/款/项 narrowing truth table', () => {
  const multiParagraph: DecisionArticle = {
    article: 22,
    paragraphs: [1, 2],
    topics: [],
    text: '第一款内容。\n第二款内容：\n（一）第一项内容\n（二）第二项内容',
    sourceDoc: 'fixture',
    verifiedOn: '2026-01-01',
  }
  const baseline = { law: '专利法', maxArticle: 100, maxVerifiedOn: '2026-01-01', articles: [multiParagraph] }

  it('keeps the whole article when no paragraph or item is named', () => {
    const focus = focusOn(multiParagraph, { article: 22 })
    expect(focus).toMatchObject({ text: multiParagraph.text, narrowed: false, missingItem: null, unverified: null })
  })

  it('narrows to a listed and aligned paragraph and lists its siblings', () => {
    const focus = focusOn(multiParagraph, { article: 22, paragraph: 1 })
    expect(focus.text).toBe('第一款内容。')
    expect(focus.narrowed).toBe(true)
    expect(focus.unverified).toBeNull()
    expect(focus.siblings).toEqual([{ label: '第 22 条第 2 款', text: '第二款内容：\n（一）第一项内容\n（二）第二项内容' }])
  })

  it('narrows an item-only citation to its unique item across paragraphs', () => {
    const focus = focusOn(multiParagraph, { article: 22, item: 2 })
    expect(focus).toMatchObject({ text: '（二）第二项内容', narrowed: true, missingItem: null, unverified: null })
    expect(focus.siblings).toEqual([{ label: '第 22 条第 2 款第 1 项', text: '（一）第一项内容' }])
  })

  it('reports an item-only citation whose item is absent while the article has items', () => {
    const focus = focusOn(multiParagraph, { article: 22, item: 9 })
    expect(focus.narrowed).toBe(false)
    expect(focus.missingItem).toBe('第 22 条的正文不含第 9 项')
    expect(focus.unverified).toBeNull()
  })

  it('fails closed when the same item number repeats across paragraphs', () => {
    const duplicated: DecisionArticle = {
      ...multiParagraph,
      paragraphs: [1, 2],
      text: '前款内容：\n（一）甲项\n后款内容：\n（一）乙项',
    }
    const focus = focusOn(duplicated, { article: 22, item: 1 })
    expect(focus.narrowed).toBe(false)
    expect(focus.missingItem).toBeNull()
    expect(focus.unverified).toContain('重复')
    expect(decideArticleCitation({ article: 22, item: 1 }, { ...baseline, articles: [duplicated] }, duplicated, {}).decision)
      .toBe('unverified')
  })

  it('reports an explicit paragraph and a missing item as a mismatch', () => {
    const focus = focusOn(multiParagraph, { article: 22, paragraph: 2, item: 9 })
    expect(focus.missingItem).toBe('第 22 条第 2 款的正文不含第 9 项')
    expect(focus.unverified).toBeNull()
    const verdict = decideArticleCitation({ article: 22, paragraph: 2, item: 9 }, baseline, multiParagraph, {})
    expect(verdict.decision).toBe('mismatch')
    expect(verdict.reason).toBe('第 22 条第 2 款的正文不含第 9 项')
  })

  it('narrows an explicit paragraph and item to the item text', () => {
    const focus = focusOn(multiParagraph, { article: 22, paragraph: 2, item: 2 })
    expect(focus).toMatchObject({ text: '（二）第二项内容', narrowed: true, missingItem: null, unverified: null })
    expect(focus.siblings).toEqual([{ label: '第 22 条第 2 款第 1 项', text: '（一）第一项内容' }])
  })

  it('fails closed when the cited paragraph has no item structure to locate', () => {
    const plain: DecisionArticle = {
      ...multiParagraph,
      paragraphs: [1],
      text: '民事主体从事民事活动，应当遵循诚信原则。',
    }
    const focus = focusOn(plain, { article: 22, paragraph: 1, item: 9 })
    expect(focus.narrowed).toBe(false)
    expect(focus.missingItem).toBeNull()
    expect(focus.unverified).toContain('未保留项结构')
    expect(focus.unverified).toContain('第 9 项')
    const verdict = decideArticleCitation({ article: 22, paragraph: 1, item: 9 }, { ...baseline, articles: [plain] }, plain, {})
    expect(verdict.decision).toBe('unverified')
    expect(verdict.reason).toContain('未保留项结构')
  })

  it('parses inline item markers in a single-line paragraph', () => {
    const inline: DecisionArticle = {
      ...multiParagraph,
      paragraphs: [1],
      text: '具备下列条件的民事法律行为有效：（一）行为人具有相应的民事行为能力；（二）意思表示真实。',
    }
    const focus = focusOn(inline, { article: 22, item: 2 })
    expect(focus).toMatchObject({ text: '（二）意思表示真实。', narrowed: true, missingItem: null, unverified: null })
    const verdict = decideArticleCitation({ article: 22, item: 2 }, { ...baseline, articles: [inline] }, inline, { proposition: '意思表示真实' })
    expect(verdict.decision).toBe('valid')
    expect(verdict.reason).toContain('第 2 项')
    expect(decideArticleCitation({ article: 22, item: 9 }, { ...baseline, articles: [inline] }, inline, {}).decision).toBe('mismatch')
  })

  it('fails closed when inline item markers cannot be parsed', () => {
    const malformed: DecisionArticle = {
      ...multiParagraph,
      paragraphs: [1],
      text: '具备下列条件的有效：（十十）无法解析的项；（二）意思表示真实。',
    }
    const focus = focusOn(malformed, { article: 22, item: 1 })
    expect(focus.narrowed).toBe(false)
    expect(focus.missingItem).toBeNull()
    expect(focus.unverified).toContain('无法解析')
    expect(decideArticleCitation({ article: 22, item: 1 }, { ...baseline, articles: [malformed] }, malformed, {}).decision)
      .toBe('unverified')
  })

  it('parses numbered items on their own lines', () => {
    const numbered: DecisionArticle = {
      ...multiParagraph,
      paragraphs: [1],
      text: '有下列情形之一：\n1.第一项内容；\n2.第二项内容。',
    }
    const focus = focusOn(numbered, { article: 22, item: 2 })
    expect(focus.text).toBe('2.第二项内容。')
    expect(focus.narrowed).toBe(true)
    expect(focus.unverified).toBeNull()
  })

  it('ignores cross-references that are not list item markers', () => {
    const crossRef: DecisionArticle = {
      ...multiParagraph,
      paragraphs: [1],
      text: '对前款第（四）项所列产品的生产方法，可以依照本法规定授予专利权。',
    }
    const focus = focusOn(crossRef, { article: 22, item: 4 })
    expect(focus.narrowed).toBe(false)
    expect(focus.missingItem).toBeNull()
    expect(focus.unverified).toContain('未保留项结构')
  })

  it('returns unverified for a paragraph when the entry records no paragraphs', () => {
    const unlisted: DecisionArticle = {
      article: 22,
      topics: [],
      text: '第一段。\n第二段。',
      sourceDoc: 'fixture',
      verifiedOn: '2026-01-01',
    }
    for (const paragraph of [1, 2, 99]) {
      const focus = focusOn(unlisted, { article: 22, paragraph })
      expect(focus.narrowed).toBe(false)
      expect(focus.unverified).toContain('未登记款数')
      expect(focus.unverified).toContain(`第 ${paragraph} 款`)
      const verdict = decideArticleCitation({ article: 22, paragraph }, { ...baseline, articles: [unlisted] }, unlisted, {})
      expect(verdict.decision).toBe('unverified')
    }
  })

  it('fails closed when paragraph metadata does not line up with the text', () => {
    for (const misaligned of [
      { paragraphs: [1, 2], text: '只有一段。' },
      { paragraphs: [1, 3], text: '第一段。\n第二段。' },
      { paragraphs: [1, 2], text: '第一段。\n第二段。\n第三段。' },
    ]) {
      const entry: DecisionArticle = {
        article: 22,
        topics: [],
        text: misaligned.text,
        paragraphs: misaligned.paragraphs,
        sourceDoc: 'fixture',
        verifiedOn: '2026-01-01',
      }
      const focus = focusOn(entry, { article: 22, paragraph: 1 })
      expect(focus.narrowed).toBe(false)
      expect(focus.unverified).toContain('无法对齐')
      const verdict = decideArticleCitation({ article: 22, paragraph: 1 }, { ...baseline, articles: [entry] }, entry, {})
      expect(verdict.decision).toBe('unverified')
    }
  })

  it('fails closed for an item-only citation when paragraph metadata is misaligned', () => {
    const misaligned: DecisionArticle = {
      ...multiParagraph,
      paragraphs: [1, 2],
      text: '一款正文：（一）第一项；（二）第二项。',
    }
    const focus = focusOn(misaligned, { article: 22, item: 1 })
    expect(focus.narrowed).toBe(false)
    expect(focus.unverified).toContain('无法对齐')
  })

  it('reports a listed-but-absent paragraph as a mismatch through the decider', () => {
    const verdict = decideArticleCitation({ article: 22, paragraph: 99 }, baseline, multiParagraph, {})
    expect(verdict.decision).toBe('mismatch')
    expect(verdict.reason).toBe('第 22 条索引载明共 2 款，不含第 99 款')
  })

  it('decides paragraph-level propositions only on the cited paragraph text', () => {
    const supported = decideArticleCitation({ article: 22, paragraph: 1 }, baseline, multiParagraph, { proposition: '第一款内容' })
    expect(supported.decision).toBe('valid')
    expect(supported.reason).toContain('第 1 款')
    const sibling = decideArticleCitation({ article: 22, paragraph: 1 }, baseline, multiParagraph, { proposition: '第二款内容' })
    expect(sibling.decision).toBe('mismatch')
    expect(sibling.reason).toContain('第 2 款')
  })

  it('decides item-level propositions only on the cited item text', () => {
    const supported = decideArticleCitation({ article: 22, item: 2 }, baseline, multiParagraph, { proposition: '第二项内容' })
    expect(supported.decision).toBe('valid')
    expect(supported.reason).toContain('第 2 项')
    expect(supported.reason).not.toContain('第 1 项')
    const other = decideArticleCitation({ article: 22, item: 2 }, baseline, multiParagraph, { proposition: '第一项内容' })
    expect(other.decision).toBe('mismatch')
    expect(other.reason).toContain('第 1 项')
  })

  it('never judges a nonexistent item valid without proposition', () => {
    expect(decideArticleCitation({ article: 22, item: 9 }, baseline, multiParagraph, {}).decision).toBe('mismatch')
    expect(decideArticleCitation({ article: 22, paragraph: 2, item: 9 }, baseline, multiParagraph, {}).decision).toBe('mismatch')
    expect(decideArticleCitation({ article: 22, paragraph: 1, item: 9 }, baseline, multiParagraph, {}).decision).toBe('unverified')
  })

  it('ignores markdown and structural headings when aligning paragraphs', () => {
    const withHeadings: DecisionArticle = {
      ...multiParagraph,
      paragraphs: [1],
      text: '民事主体从事民事活动，应当遵循诚信原则。\n## 第一节　一般规定\n第二编　物权',
    }
    const focus = focusOn(withHeadings, { article: 22, paragraph: 1 })
    expect(focus.narrowed).toBe(true)
    expect(focus.text).toBe('民事主体从事民事活动，应当遵循诚信原则。')
    expect(focus.unverified).toBeNull()
    const verdict = decideArticleCitation({ article: 22, paragraph: 1 }, { ...baseline, articles: [withHeadings] }, withHeadings, { proposition: '遵循诚信原则' })
    expect(verdict.decision).toBe('valid')
    expect(verdict.reason).toContain('第 1 款')
  })
})

describe('articleParagraphNumbers', () => {
  it('counts the paragraph breaks the runtime narrowing reads', () => {
    expect(articleParagraphNumbers('')).toEqual([])
    expect(articleParagraphNumbers('条文内容。\n## 第一节　标题\n第二款内容。')).toEqual([1, 2])
    expect(articleParagraphNumbers('条文内容。\n第二编　物权\n第一分编　通则\n第二款内容。')).toEqual([1, 2])
    expect(articleParagraphNumbers('条文内容。\n附　则\n附件一\n附件二')).toEqual([1])
    expect(articleParagraphNumbers('条文内容。\n（一）项一\n（二）项二')).toEqual([1])
    expect(articleParagraphNumbers('条文内容。\n1.项一\n2.项二')).toEqual([1])
  })
})

describe('articleCitationFocus text structure reuse', () => {
  it('reuses cached paragraph and item structure for a repeated text', () => {
    const entry: DecisionArticle = {
      article: 22,
      paragraphs: [1, 2],
      topics: [],
      text: '第一款的指引：（一）甲项；（二）乙项。\n第二款正文。',
      sourceDoc: 'fixture',
      verifiedOn: '2026-01-01',
    }
    const first = focusOn(entry, { article: 22, item: 2 })
    expect(first).toMatchObject({ text: '（二）乙项。', narrowed: true, missingItem: null, unverified: null })
    expect(focusOn(entry, { article: 22, item: 2 })).toEqual(first)
    const paragraph = focusOn(entry, { article: 22, paragraph: 1 })
    expect(paragraph.text).toBe('第一款的指引：（一）甲项；（二）乙项。')
    expect(paragraph.narrowed).toBe(true)
  })

  it('keeps distinct texts apart when the cache window turns over', () => {
    for (let index = 0; index < 17; index++) {
      const entry: DecisionArticle = {
        article: index + 1,
        paragraphs: [1],
        topics: [],
        text: `第${index + 1}条：（一）条文甲${index}；（二）条文乙${index}。`,
        sourceDoc: 'fixture',
        verifiedOn: '2026-01-01',
      }
      const focus = focusOn(entry, { article: index + 1, item: 2 })
      expect(focus.narrowed).toBe(true)
      expect(focus.text).toBe(`（二）条文乙${index}。`)
    }
  })
})

describe('articleCitationFocus direct fail-closed paths', () => {
  const entry: DecisionArticle = {
    article: 22,
    paragraphs: [1, 2],
    topics: [],
    text: '第一款内容。\n第二款内容：\n（一）第一项内容\n（二）第二项内容',
    sourceDoc: 'fixture',
    verifiedOn: '2026-01-01',
  }

  it('reports a listed-but-absent paragraph as unverified to direct callers', () => {
    const focus = focusOn(entry, { article: 22, paragraph: 99 })
    expect(focus.narrowed).toBe(false)
    expect(focus.unverified).toBe('第 22 条索引载明共 2 款，不含第 99 款')
  })

  it('fails closed when an item number repeats inside the cited paragraph', () => {
    const repeated: DecisionArticle = {
      ...entry,
      paragraphs: [1],
      text: '（一）甲项\n（一）乙项',
    }
    const focus = focusOn(repeated, { article: 22, paragraph: 1, item: 1 })
    expect(focus.narrowed).toBe(false)
    expect(focus.unverified).toContain('重复出现，无法确定对应文本')
  })
})
