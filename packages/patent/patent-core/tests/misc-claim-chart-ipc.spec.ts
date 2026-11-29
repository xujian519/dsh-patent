import { expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { classifyIpc, type ClaimChart } from '@deepseek-ai/dsh-patent-core'
import { loadClaimChart, renderChartMarkdown } from '../src/claim-chart/runtime/store.ts'

it('store：loadClaimChart 缺失/损坏与 renderChartMarkdown 兜底', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cc-store-'))
  const prevCwd = process.cwd()
  process.chdir(dir)
  try {
    expect(loadClaimChart('case-1', 'missing')).toBeNull()
    const outputs = join(dir, 'data', 'cases', 'case-1', 'outputs')
    mkdirSync(outputs, { recursive: true })
    writeFileSync(join(outputs, 'claim-chart-bad.json'), '{oops')
    expect(loadClaimChart('case-1', 'bad')).toBeNull()
    writeFileSync(join(outputs, 'claim-chart-noshape.json'), '{"rows":[]}')
    expect(loadClaimChart('case-1', 'noshape')).toBeNull()

    const chart: ClaimChart = {
      chartId: 'x', mode: 'invalidity', caseId: 'c',
      elements: [{ id: '1a', claimNo: 1, text: '包括壳体', kind: 'limitation' }],
      targets: [], claimNos: [1],
      claims: [],
      rows: [{
        elementId: '9z', targetId: 'D1', quote: 'q', pinCite: '[D1 段[1]]',
        mapping: 'literal', state: 'literal', verified: false,
      }],
      gaps: [{ elementId: '9z', targetId: 'D1', kind: 'partial', reason: 'r', suggestion: 's' }],
      draftNotice: '免责',
    }
    const md = renderChartMarkdown(chart)
    expect(md).toContain('9z')
    expect(md).toContain('☐')
    // verified 行渲染 ✓
    const verified = renderChartMarkdown({ ...chart, rows: [{ ...chart.rows[0]!, verified: true }] })
    expect(verified).toContain('✓')
    // 无缺口
    const noGap = renderChartMarkdown({ ...chart, gaps: [] })
    expect(noGap).toContain('无缺口')
  } finally {
    process.chdir(prevCwd)
    rmSync(dir, { recursive: true, force: true })
  }
})

it('classifyIpc：同部内多明细域取置信度更高者', () => {
  const results = classifyIpc('医药 药物 剂型 食品 饮料')
  expect(results[0]?.section).toBe('A')
  expect(results[0]?.detail).toBe('A61')
})
