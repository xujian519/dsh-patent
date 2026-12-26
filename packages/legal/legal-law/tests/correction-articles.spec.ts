import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { LegalArticleEntry, LegalLawBaseline } from '../src/types.ts'
import { findLegalArticle, parseLegalLawBaseline } from '../src/baseline.ts'
import {
  extractLegalLawReferences,
  formatLegalLawReference,
  parseLegalLawReference,
  rebuildStatutePattern,
  scanUnrecognizedLegalCitations,
} from '../src/reference.ts'
import { verifyLegalCitation } from '../src/verify.ts'

const BUILTIN_LAW_NAMES = ['民法典', '民事诉讼法', '劳动合同法', '公司法'] as const

afterEach(() => {
  rebuildStatutePattern(BUILTIN_LAW_NAMES)
})

beforeEach(() => {
  rebuildStatutePattern([...BUILTIN_LAW_NAMES, '刑法'])
})

const BASE_ENTRY: LegalArticleEntry = {
  article: 133,
  topics: ['交通肇事'],
  text: '违反交通运输管理法规，因而发生重大事故，致人重伤、死亡或者使公私财产遭受重大损失的，处三年以下有期徒刑或者拘役。',
  sourceDoc: '刑法(2020-12-26).md',
  verifiedOn: '2026-10-26',
}

const AMENDMENT_ONE: LegalArticleEntry = {
  article: 133,
  amendment: 1,
  topics: ['危险驾驶', '醉酒驾驶'],
  text: '在道路上驾驶机动车，有下列情形之一的，处拘役，并处罚金：（一）追逐竞驶，情节恶劣的；（二）醉酒驾驶机动车的。',
  sourceDoc: '刑法(2020-12-26).md',
  verifiedOn: '2026-10-26',
}

function criminalBaseline(articles: LegalArticleEntry[]): LegalLawBaseline {
  return {
    law: '刑法',
    document: '中华人民共和国刑法',
    revision: '2020-12-26 通过',
    maxArticle: 452,
    maxVerifiedOn: '2026-10-26',
    maxSource: '刑法(2020-12-26).md',
    articles,
  }
}

function baselines(articles: LegalArticleEntry[]): Map<string, LegalLawBaseline> {
  return new Map([['刑法', criminalBaseline(articles)]])
}

describe('correction article references', () => {
  it('parses 条之一/之二 as an amendment of the base article', () => {
    expect(parseLegalLawReference('刑法第133条之一')).toEqual({
      kind: 'law-article',
      law: '刑法',
      article: 133,
      amendment: 1,
      raw: '刑法第133条之一',
    })
    expect(parseLegalLawReference('刑法第133条之二')).toMatchObject({ article: 133, amendment: 2 })
    expect(parseLegalLawReference('刑法第一百三十三条之十')).toMatchObject({ article: 133, amendment: 10 })
    expect(parseLegalLawReference('刑法第一百三十三条之一百')).toMatchObject({ article: 133, amendment: 100 })
    expect(parseLegalLawReference('刑法第一百三十三条之１')).toMatchObject({ article: 133, amendment: 1 })
  })

  it('keeps the base article and its amendments distinct when extracting', () => {
    const references = extractLegalLawReferences('刑法第133条、刑法第133条之一、刑法第133条之二')
    expect(references.map(reference => reference.raw)).toEqual([
      '刑法第133条',
      '刑法第133条之一',
      '刑法第133条之二',
    ])
    expect(references.map(reference => reference.amendment)).toEqual([undefined, 1, 2])
  })

  it('never folds an amendment into the base article when the suffix is malformed', () => {
    const text = '刑法第133条之十十'
    expect(extractLegalLawReferences(text)).toEqual([])
    expect(scanUnrecognizedLegalCitations(text, [])).toEqual(['第133条之十十'])
  })

  it('never folds a dangling or interrupted amendment suffix into the base article', () => {
    for (const text of [
      '刑法第133条之',
      '刑法第133条之，',
      '刑法第133条之第2款',
      '刑法第133条之（一）',
      '刑法第133条之一之二',
      '刑法第133条、之一',
    ]) {
      const references = extractLegalLawReferences(text)
      expect(references, text).toEqual([])
      expect(scanUnrecognizedLegalCitations(text, references), text).not.toEqual([])
    }
  })

  it('keeps a possessive 之 phrase on the base article', () => {
    const text = '依照刑法第133条之规定处理'
    const references = extractLegalLawReferences(text)
    expect(references).toHaveLength(1)
    expect(references[0]).toMatchObject({ law: '刑法', article: 133 })
    expect(references[0]?.amendment).toBeUndefined()
    expect(scanUnrecognizedLegalCitations(text, references)).toEqual([])
  })

  it('formats the correction suffix', () => {
    expect(formatLegalLawReference({
      kind: 'law-article',
      law: '刑法',
      article: 133,
      amendment: 1,
      raw: '刑法第133条之一',
    })).toBe('《刑法》第一百三十三条之一')
  })

  it('continues from one amendment to another without inheriting the base', () => {
    const references = extractLegalLawReferences('刑法第133条之一、第133条之二')
    expect(references.map(reference => reference.amendment)).toEqual([1, 2])
    expect(references.every(reference => reference.article === 133)).toBe(true)
  })
})

describe('correction article index and verification', () => {
  it('parses amendment fields in the index and rejects duplicate composite keys', () => {
    const baseline = parseLegalLawBaseline([
      'law: 刑法',
      'document: 中华人民共和国刑法',
      'maxArticle: 452',
      'articles:',
      '  - article: 133',
      '    topics: [交通肇事]',
      '    paragraphs: [1]',
      '    text: 基础条文',
      '    sourceDoc: 刑法.md',
      '    verifiedOn: 2026-10-26',
      '  - article: 133',
      '    amendment: 1',
      '    topics: [危险驾驶]',
      '    paragraphs: [1]',
      '    text: 修正条文',
      '    sourceDoc: 刑法.md',
      '    verifiedOn: 2026-10-26',
    ].join('\n'), 'criminal.yaml')
    expect(baseline.articles.map(entry => [entry.article, entry.amendment])).toEqual([
      [133, undefined],
      [133, 1],
    ])
    expect(findLegalArticle(baseline, 133)).toMatchObject({ text: '基础条文' })
    expect(findLegalArticle(baseline, 133, 1)).toMatchObject({ text: '修正条文' })
    expect(findLegalArticle(baseline, 133, 2)).toBeUndefined()

    const sorted = parseLegalLawBaseline([
      'law: 刑法',
      'document: 中华人民共和国刑法',
      'maxArticle: 452',
      'articles:',
      '  - article: 134',
      '    topics: [普通]',
      '    paragraphs: [1]',
      '    text: 基础134',
      '    sourceDoc: 刑法.md',
      '    verifiedOn: 2026-10-26',
      '  - article: 133',
      '    amendment: 2',
      '    topics: [修正二]',
      '    paragraphs: [1]',
      '    text: 修正二',
      '    sourceDoc: 刑法.md',
      '    verifiedOn: 2026-10-26',
      '  - article: 133',
      '    amendment: 1',
      '    topics: [修正一]',
      '    paragraphs: [1]',
      '    text: 修正一',
      '    sourceDoc: 刑法.md',
      '    verifiedOn: 2026-10-26',
      '  - article: 133',
      '    topics: [基础]',
      '    paragraphs: [1]',
      '    text: 基础133',
      '    sourceDoc: 刑法.md',
      '    verifiedOn: 2026-10-26',
    ].join('\n'), 'criminal.yaml')
    expect(sorted.articles.map(entry => [entry.article, entry.amendment])).toEqual([
      [133, undefined],
      [133, 1],
      [133, 2],
      [134, undefined],
    ])

    expect(() => parseLegalLawBaseline([
      'law: 刑法',
      'document: 中华人民共和国刑法',
      'articles:',
      '  - article: 133',
      '    amendment: 1',
      '    topics: [危险驾驶]',
      '    text: null',
      '    sourceDoc: null',
      '    verifiedOn: null',
      '  - article: 133',
      '    amendment: 1',
      '    topics: [危险驾驶]',
      '    text: null',
      '    sourceDoc: null',
      '    verifiedOn: null',
    ].join('\n'), 'criminal.yaml')).toThrow(/重复/)
  })

  it('verifies an amendment against its own entry and not the base article', () => {
    const index = baselines([BASE_ENTRY, AMENDMENT_ONE])
    const amendment = verifyLegalCitation({
      kind: 'law-article',
      law: '刑法',
      article: 133,
      amendment: 1,
      raw: '刑法第133条之一',
    }, index, { proposition: '醉酒驾驶机动车' })
    expect(amendment.decision).toBe('valid')
    expect(amendment.entry).toMatchObject({ article: 133, amendment: 1 })

    const base = verifyLegalCitation({
      kind: 'law-article',
      law: '刑法',
      article: 133,
      raw: '刑法第133条',
    }, index, { proposition: '醉酒驾驶机动车' })
    expect(base.decision).toBe('mismatch')
    expect(base.reason).toContain('第 133 条之一')
  })

  it('never treats an unindexed amendment as the base article', () => {
    const index = baselines([BASE_ENTRY])
    const finding = verifyLegalCitation({
      kind: 'law-article',
      law: '刑法',
      article: 133,
      amendment: 1,
      raw: '刑法第133条之一',
    }, index)
    expect(finding.decision).toBe('not-indexed')
    expect(finding.reason).toContain('第 133 条之一')
  })
})
