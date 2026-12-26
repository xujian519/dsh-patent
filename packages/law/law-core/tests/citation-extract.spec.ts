import { describe, expect, it } from 'vitest'
import {
  collectReferenceCandidates,
  collectReferences,
  readStatuteArticleCandidate,
  readStatuteArticleCandidates,
  scanUnrecognizedReferences,
} from '@deepseek-ai/dsh-law-core'

function matchOf(text: string): RegExpExecArray {
  const match = /[\s\S]+/.exec(text)
  if (match === null) throw new Error('expected a match')
  return match
}

describe('readStatuteArticleCandidate', () => {
  it('接受可解析的条、款、项', () => {
    expect(readStatuteArticleCandidate(matchOf('专利法第22条第3款第（二）项'), {
      article: '22',
      paragraph: '3',
      itemParen: '二',
    }, '专利法')?.reference).toMatchObject({ article: 22, paragraph: 3, item: 2 })
  })

  it('条号不可解析时拒绝整条引用', () => {
    expect(readStatuteArticleCandidate(matchOf('专利法第十十条'), { article: '十十' }, '专利法')).toBeNull()
  })

  it('款或项不可解析时拒绝整条引用，而不是降级为更宽的条', () => {
    expect(readStatuteArticleCandidate(matchOf('专利法第22条第十十款'), {
      article: '22',
      paragraph: '十十',
    }, '专利法')).toBeNull()
    expect(readStatuteArticleCandidate(matchOf('专利法第22条第3款第十十项'), {
      article: '22',
      paragraph: '3',
      item: '十十',
    }, '专利法')).toBeNull()
    expect(readStatuteArticleCandidate(matchOf('专利法第22条第3款第（十十）项'), {
      article: '22',
      paragraph: '3',
      itemParen: '十十',
    }, '专利法')).toBeNull()
  })

  it('解析修正条后缀，畸形后缀拒绝整条引用', () => {
    expect(readStatuteArticleCandidate(matchOf('刑法第133条之一'), {
      article: '133',
      amendment: '一',
    }, '刑法')?.reference).toMatchObject({ article: 133, amendment: 1 })
    expect(readStatuteArticleCandidate(matchOf('刑法第133条之十十'), {
      article: '133',
      amendment: '十十',
    }, '刑法')).toBeNull()
    expect(readStatuteArticleCandidate(matchOf('刑法第133条之〇'), {
      article: '133',
      amendment: '〇',
    }, '刑法')).toBeNull()
  })
})

describe('scanUnrecognizedReferences', () => {
  const pattern = () => /第\d+条/g

  it('略去落在已识别引用里面的片段，包括书名号后的条号', () => {
    expect(scanUnrecognizedReferences('《专利法》第22条，另见第99条', [{ raw: '专利法第22条' }], pattern()))
      .toEqual(['第99条'])
  })

  it('同一条号出现在已识别引用之外时仍然列出', () => {
    expect(scanUnrecognizedReferences(
      '第22条第3款。另见第22条第十十款',
      [{ raw: '第22条第3款' }],
      pattern(),
    )).toEqual(['第22条'])
  })

  it('重复出现的已识别引用每一处都盖住', () => {
    expect(scanUnrecognizedReferences('第22条。第22条。', [{ raw: '第22条' }], pattern())).toEqual([])
  })

  it('已识别原文去掉书名号后为空时，不盖住其它片段', () => {
    expect(scanUnrecognizedReferences('第99条', [{ raw: '' }, { raw: '》' }], pattern())).toEqual(['第99条'])
  })

  it('只由空白组成的片段不列入', () => {
    expect(scanUnrecognizedReferences('  第99条', [], /第\d+条|\s+/g)).toEqual(['第99条'])
  })
})


describe('readStatuteArticleCandidates', () => {
  const plain = /第\d+条/.exec('第22条')
  if (plain === null) throw new Error('expected a match')
  const withTail = /第\d+条/.exec('第22条A')
  if (withTail === null) throw new Error('expected a match')

  it('rejects malformed tails, bad endpoints, empty lists, and overlong lists', () => {
    expect(readStatuteArticleCandidates(withTail, { article: '22' }, '专利法')).toEqual([])
    expect(readStatuteArticleCandidates(plain, { rangeStart: '22' }, '专利法')).toEqual([])
    expect(readStatuteArticleCandidates(plain, { rangeStart: '十十', rangeEnd: '24' }, '专利法')).toEqual([])
    expect(readStatuteArticleCandidates(plain, { rangeStart: '24', rangeEnd: '22' }, '专利法')).toEqual([])
    expect(readStatuteArticleCandidates(plain, { rangeStart: '1', rangeEnd: '999' }, '专利法')).toEqual([])
    expect(readStatuteArticleCandidates(plain, { list: '1、十十' }, '专利法')).toEqual([])
    expect(readStatuteArticleCandidates(plain, { list: '零、1' }, '专利法')).toEqual([])
    expect(readStatuteArticleCandidates(plain, { list: '' }, '专利法')).toEqual([])
    expect(readStatuteArticleCandidates(plain, {
      list: Array.from({ length: 201 }, (_, index) => String(index + 1)).join('、'),
    }, '专利法')).toEqual([])
    expect(readStatuteArticleCandidates(plain, { article: '十十' }, '专利法')).toEqual([])
  })

  it('rejects a malformed tail and a missing article in the single-candidate path', () => {
    expect(readStatuteArticleCandidate(withTail, { article: '22' }, '专利法')).toBeNull()
    expect(readStatuteArticleCandidate(matchOf('第条'), {}, '专利法')).toBeNull()
  })

  it('deduplicates by reference identity while keeping first spans', () => {
    const candidate = (start: number, article: number) => ({
      start,
      end: start + 4,
      reference: { kind: 'law-article' as const, law: '专利法', article, raw: `第${article}条` },
    })
    const candidates = [candidate(0, 1), candidate(5, 1), candidate(10, 2)]
    const continuation = () => []
    const identity = (reference: { article: number }) => String(reference.article)
    expect(collectReferences(candidates, 20, continuation, identity))
      .toEqual([candidates[0]!.reference, candidates[2]!.reference])
    expect(collectReferenceCandidates(candidates, 20, continuation, identity))
      .toEqual([candidates[0], candidates[2]])
  })
})
