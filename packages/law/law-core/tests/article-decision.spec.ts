/**
 * The competing-home rule: what evidence makes another entry the proposition's
 * home, and what evidence is too weak to accuse a correct citation.
 */
import { describe, expect, it } from 'vitest'
import {
  articleComparableEntries,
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
