import { expect, it } from 'vitest'
import { DRAFT_NOTICE, renderChartMarkdown, type ClaimChart } from '@deepseek-ai/dsh-patent-core'

function chart(overrides: Partial<ClaimChart> = {}): ClaimChart {
  return {
    chartId: 't1',
    mode: 'invalidity',
    caseId: 'case-1',
    elements: [{ id: '1a', claimNo: 1, text: '包括壳体', kind: 'limitation' }],
    claimNos: [1, 2],
    claims: [
      { claimNo: 1, claimType: 'independent', refersTo: [] },
      { claimNo: 2, claimType: 'dependent', refersTo: [1] },
    ],
    targets: [{ id: 'D1', kind: 'prior-art' }],
    rows: [
      {
        elementId: '1a',
        targetId: 'D1',
        quote: '壳体',
        pinCite: '[D1 段[0001]]',
        mapping: 'literal',
        state: 'literal',
        verified: false,
      },
    ],
    gaps: [{ elementId: '1a', targetId: 'D1', kind: 'partial', reason: 'r', suggestion: '补充检索' }],
    draftNotice: DRAFT_NOTICE,
    ...overrides,
  }
}

it('renders gaps, rows and claim references with missing-element fallbacks', () => {
  const md = renderChartMarkdown(chart({
    rows: [
      {
        elementId: '9z',
        targetId: 'D1',
        quote: 'q',
        pinCite: '',
        mapping: 'literal',
        state: 'literal',
        verified: false,
      },
    ],
    gaps: [{ elementId: '9z', targetId: 'D1', kind: 'partial', reason: 'r', suggestion: 's' }],
  }))
  expect(md).toContain('`9z`  → D1（partial）：s')
  expect(md).toContain('| 9z |  | q |  | literal | ☐ |')
  expect(md).toContain('| 1 | 独立 | — |')
  expect(md).toContain('| 2 | 从属 | 1 |')
})

it('renders the no-gap notice when there are no gaps', () => {
  const md = renderChartMarkdown(chart({ gaps: [] }))
  expect(md).toContain('（无缺口：全部要素均有证据映射）')
})
