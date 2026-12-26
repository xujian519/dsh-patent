import { describe, expect, it } from 'vitest'
import {
  checkRecordedSource,
  readArticleEntries,
  readCount,
  readOptionalCount,
  readOptionalDate,
  readRecordedSource,
  type RecordedSource,
} from '../src/index.ts'
import { fail } from './fixture.ts'

describe('review regressions in index-asset', () => {
  it('F-LEG-041 rejects impossible calendar dates and accepts leap days', () => {
    expect(readOptionalDate({ day: '2024-02-29' }, 'day', fail)).toBe('2024-02-29')
    expect(readOptionalDate({ day: '2026-12-31' }, 'day', fail)).toBe('2026-12-31')
    for (const bad of ['2025-02-29', '2026-02-30', '2026-13-01', '2026-00-10', '2026-01-00', '2026-04-31']) {
      expect(() => readOptionalDate({ day: bad }, 'day', fail), bad).toThrow(/日历中不存在该日期/)
    }
    expect(readRecordedSource({ sourceDoc: '官方', verifiedOn: '2024-02-29' }, fail))
      .toEqual({ sourceDoc: '官方', verifiedOn: '2024-02-29' })
    expect(() => readRecordedSource({ sourceDoc: '官方', verifiedOn: '2025-02-29' }, fail))
      .toThrow(/日历中不存在该日期/)
  })

  it('F-LEG-042 rejects counts beyond the safe integer range and non-finite numbers', () => {
    expect(readCount(Number.MAX_SAFE_INTEGER, 'count', fail)).toBe(Number.MAX_SAFE_INTEGER)
    expect(readOptionalCount({ count: Number.MAX_SAFE_INTEGER }, 'count', fail)).toBe(Number.MAX_SAFE_INTEGER)
    for (const bad of [Number.MAX_SAFE_INTEGER + 1, 1e20, Number.POSITIVE_INFINITY, Number.NaN, -1, 1.5]) {
      expect(() => readCount(bad, 'count', fail), String(bad)).toThrow(/正整数/)
      expect(() => readOptionalCount({ count: bad }, 'count', fail), String(bad)).toThrow(/正整数/)
    }
    const entry = {
      article: Number.MAX_SAFE_INTEGER + 1,
      topics: ['测试'],
      text: null,
      sourceDoc: null,
      verifiedOn: null,
    }
    expect(() => readArticleEntries([entry], fail)).toThrow(/article 必须是正整数/)

    const paragraphs = {
      article: 1,
      paragraphs: [Number.MAX_SAFE_INTEGER + 1],
      topics: ['测试'],
      text: null,
      sourceDoc: null,
      verifiedOn: null,
    }
    expect(() => readArticleEntries([paragraphs], fail)).toThrow(/paragraphs 必须是正整数/)
  })

  it('F-LEG-044 rejects paragraph lists that are not 1..N in order', () => {
    const entry = (paragraphs: number[]) => ({
      article: 22,
      paragraphs,
      topics: ['测试'],
      text: null,
      sourceDoc: null,
      verifiedOn: null,
    })
    expect(readArticleEntries([entry([1, 2, 3])], fail)[0]?.paragraphs).toEqual([1, 2, 3])
    for (const bad of [[2, 1], [1, 3], [1, 2, 4]]) {
      expect(() => readArticleEntries([entry(bad)], fail), String(bad))
        .toThrow(/从 1 开始连续递增/)
    }
    expect(() => readArticleEntries([entry([0, 1])], fail)).toThrow(/paragraphs 必须是正整数/)
  })

  it('keeps the all-or-nothing recording check beside calendar validation', () => {
    const empty: RecordedSource = { sourceDoc: null, verifiedOn: null }
    expect(() => { checkRecordedSource(null, empty, fail, '第1条') }).not.toThrow()
    expect(() => {
      checkRecordedSource('条文', { sourceDoc: '官方', verifiedOn: '2024-02-29' }, fail, '第1条')
    }).not.toThrow()
  })
})
