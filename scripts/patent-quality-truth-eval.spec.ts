import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BASELINE_PATH,
  compareWithBaseline,
  createBaseline,
  runTruthProbes,
  type TruthBaseline,
  type TruthProbeResult,
} from './patent-quality-truth-eval.ts'

function baselineOf(results: readonly TruthProbeResult[]): TruthBaseline {
  return createBaseline(results, '2026-12-26T00:00:00.000Z')
}

const PASSED: TruthProbeResult = { id: 'a', description: 'a', passed: true, detail: 'ok' }
const FAILED: TruthProbeResult = { id: 'b', description: 'b', passed: false, detail: 'bad' }

describe('patent quality truth eval baseline', () => {
  it('accepts a matching failure set and reports new or stale failures', () => {
    const baseline = baselineOf([PASSED, FAILED])
    expect(compareWithBaseline([PASSED, FAILED], baseline)).toEqual([])
    expect(compareWithBaseline([{ ...PASSED, passed: false }, FAILED], baseline)).toContain('探针新增失败：a')
    expect(compareWithBaseline([PASSED, { ...FAILED, passed: true }], baseline)).toContain('已知失败已转绿但基线未更新：b')
  })

  it('reports baseline and result id mismatches', () => {
    const baseline = baselineOf([PASSED])
    expect(compareWithBaseline([PASSED, FAILED], baseline)).toEqual(expect.arrayContaining([
      '基线缺少探针记录：b',
      '探针新增失败：b',
    ]))
    expect(compareWithBaseline([], baseline)).toEqual(['基线包含已不存在的探针：a'])
  })

  it('runs the shipped probes and matches the frozen baseline', async () => {
    const results = await runTruthProbes()
    const baseline = JSON.parse(readFileSync(resolve(BASELINE_PATH), 'utf8')) as TruthBaseline
    expect(results.map(result => result.id)).toEqual([
      'law-verify-gate-truth',
      'law-verify-decision-gate-truth',
      'dependent-claim-parent-features',
      'workflow-quality-verdict-truth',
      'degraded-stage-not-passed',
      'structured-feature-input-truth',
      'managed-filing-return-gate-truth',
      'figure-evidence-truth',
      'tool-scope-gate-truth',
    ])
    expect(baseline.command).toContain('patent-quality-truth-eval.ts --write')
    expect(baseline.environment).toContain('node ')
    expect(compareWithBaseline(results, baseline)).toEqual([])
  })
})
