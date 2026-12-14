import { describe, expect, it } from 'vitest'
import { assessCoverage, formatSearchCoverage } from '../src/search/coverage.ts'
import type { StageSearchHit } from '../src/types.ts'

/** 四维全中的命中集：两个来源、两个年份、两个申请人，标题覆盖两个查询词。 */
const FULL: StageSearchHit[] = [
  {
    title: 'Battery thermal management system',
    snippet: 'A cooling loop for a battery pack.',
    url: 'https://patents.google.com/patent/US11452699B2',
    publicationDate: '2022-09-27',
    assignee: 'Apple Inc.',
  },
  {
    title: 'Battery cooling structure',
    snippet: 'A thermal management structure.',
    url: 'https://patents.google.com/patent/CN115690481A',
    publicationDate: '2019-06-01',
    assignee: '宁德时代新能源科技股份有限公司',
  },
]

describe('assessCoverage 四维覆盖度', () => {
  it('四个维度都能单独命中', () => {
    const report = assessCoverage(FULL, 'battery thermal')
    expect(report.satisfied).toEqual(['keyword-family', 'source-diversity', 'time-spread', 'assignee'])
    expect(report.missing).toEqual([])
    expect(report.notAssessed).toEqual([])
    expect(report.score).toBe(1)
  })

  it('关键词族只覆盖 1/3 时记为缺失，其余维度不受影响', () => {
    const report = assessCoverage(FULL, 'battery refrigeration compressor')
    expect(report.satisfied).not.toContain('keyword-family')
    expect(report.missing).toContain('keyword-family')
    expect(report.satisfied).toEqual(['source-diversity', 'time-spread', 'assignee'])
  })

  it('同一专利局来源不算来源多样性；无 URL 的条目不能证明来源', () => {
    const sameSource = assessCoverage([
      { title: 'A', url: 'https://patents.google.com/patent/US1' },
      { title: 'B', url: 'https://patents.google.com/patent/US2' },
    ], 'A B')
    expect(sameSource.missing).toContain('source-diversity')

    const noUrl = assessCoverage([
      { title: 'A' },
      { title: 'B' },
    ], 'A B')
    expect(noUrl.notAssessed).toContain('source-diversity')
  })

  it('只有一年公开日时时间跨度缺失，完全没有公开日时记未评估', () => {
    const oneYear = assessCoverage([
      { title: 'A', publicationDate: '2022-01-01' },
      { title: 'B', publicationDate: '2022-05-01' },
    ], 'A B')
    expect(oneYear.missing).toContain('time-spread')

    const noDate = assessCoverage([{ title: 'A' }, { title: 'B' }], 'A B')
    expect(noDate.notAssessed).toContain('time-spread')
  })

  it('申请人全缺时记未评估且不计入分母', () => {
    const report = assessCoverage([
      {
        title: 'battery thermal',
        url: 'https://patents.google.com/patent/US1',
        publicationDate: '2020-01-01',
      },
    ], 'battery thermal')
    expect(report.notAssessed).toContain('assignee')
    // keyword-family 命中、来源单一、时间单一：1 满足 / 2 缺失。
    expect(report.satisfied).toEqual(['keyword-family'])
    expect(report.missing).toEqual(['source-diversity', 'time-spread'])
    expect(report.score).toBeCloseTo(1 / 3)
  })

  it('申请人只有一个时记为缺失', () => {
    const report = assessCoverage([
      { title: 'battery thermal', assignee: 'Apple Inc.' },
      { title: 'battery thermal 2', assignee: 'Apple Inc.' },
    ], 'battery thermal')
    expect(report.missing).toContain('assignee')
    expect(report.notAssessed).not.toContain('assignee')
  })

  it('空命中集：关键词族可判定为缺失，其余维度未评估，得分为 0', () => {
    const report = assessCoverage([], 'battery thermal')
    expect(report.satisfied).toEqual([])
    expect(report.missing).toEqual(['keyword-family'])
    expect(report.notAssessed).toEqual(['source-diversity', 'time-spread', 'assignee'])
    expect(report.score).toBe(0)
  })

  it('查询无法拆出关键词时关键词族未评估', () => {
    const report = assessCoverage(FULL, 'a')
    expect(report.notAssessed).toContain('keyword-family')
  })

  it('URL 缺失或无法解析时来源维度未评估', () => {
    const titleOnly = assessCoverage([{ title: 'US123' }], 'ab')
    expect(titleOnly.missing).toContain('source-diversity')

    const emptyTitleAndUrl = assessCoverage([{ title: '', url: '' }], 'ab')
    expect(emptyTitleAndUrl.notAssessed).toContain('source-diversity')

    const invalidUrl = assessCoverage([{ title: 'plain title', url: 'not a url' }], 'ab')
    expect(invalidUrl.notAssessed).toContain('source-diversity')
  })
})

describe('formatSearchCoverage', () => {
  it('渲染已覆盖、缺失、未评估与门槛', () => {
    const report = assessCoverage([
      { title: 'battery thermal', url: 'https://patents.google.com/patent/US1' },
    ], 'battery thermal')
    const text = formatSearchCoverage(report, { threshold: 2 })
    expect(text).toContain('检索覆盖度：1/2 维达标；门槛 2；得分 0.50')
    expect(text).toContain('- 已覆盖：关键词族')
    expect(text).toContain('- 缺失：来源多样性')
    expect(text).toContain('- 未评估：时间跨度、申请人')
  })

  it('逐轮日志带查询截断、命中数与失败原因', () => {
    const report = assessCoverage(FULL, 'battery thermal')
    const longQuery = 'x'.repeat(100)
    const text = formatSearchCoverage(report, {
      threshold: 2,
      rounds: [
        { round: 1, query: longQuery, hits: 2, newHits: 2, ...report },
        {
          round: 2,
          query: 'battery',
          hits: 0,
          newHits: 0,
          ...report,
          error: 'timeout',
        },
      ],
    })
    expect(text).toContain(`- 第 1 轮：${'x'.repeat(80)}… → 2 篇（新增 2）`)
    expect(text).toContain('- 第 2 轮：battery → 0 篇（新增 0），检索失败：timeout')
  })

  it('未给门槛时报告不打印门槛段', () => {
    const text = formatSearchCoverage(assessCoverage(FULL, 'battery thermal'))
    expect(text).toContain('检索覆盖度：4/4 维达标；得分 1.00')
    expect(text).not.toContain('门槛')
  })

  it('门槛未启用时明确写未判定，不写通过', () => {
    const text = formatSearchCoverage(assessCoverage([], 'x'), { assessed: false })
    expect(text).toBe('检索覆盖度：本程序未启用覆盖度门槛（threshold 0），未作判定。')
  })
})
