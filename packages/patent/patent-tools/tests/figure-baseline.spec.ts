import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BASELINE_ROOT,
  currentEnvironment,
  loadManifest,
  loadRecordedEnvironment,
  recordAll,
  replayCase,
  verifyLegacyBaselines,
} from './figure-baseline-harness.ts'
import type { BaselineCoverage, BaselineEntry } from './figure-baseline-harness.ts'

/**
 * baseline corpus 回放：四类渲染入口的最小、完整、边界与非法输入。
 *
 * M0/M1 的等价性验收只认这份清单（总方案 §8）。回放不调用 FreeCAD：结构线稿与
 * 剖切来源使用签入的录制 fixture；dot CLI 与 Inkscape 两条宿主相关通路在版本
 * 与录制不一致时标为 `not_applicable`，不拿别的版本冒充等价。
 *
 * 录制（需要真实外部工具）：
 * `FIGURE_BASELINE_RECORD=1 pnpm exec vitest run packages/patent/patent-tools/tests/figure-baseline.spec.ts`
 */

const RECORDING = process.env.FIGURE_BASELINE_RECORD === '1'
const manifest = loadManifest()
const ENTRIES: readonly BaselineEntry[] = ['vector', 'dot', 'structure', 'section-source']
const COVERAGES: readonly BaselineCoverage[] = ['minimal', 'complete', 'boundary', 'invalid']

describe('baseline corpus 完整性', () => {
  it('四类入口各有最小、完整、边界与非法输入', () => {
    for (const entry of ENTRIES) {
      const cases = manifest.cases.filter(testCase => testCase.entry === entry)
      expect(cases.length, `${entry} 没有用例`).toBeGreaterThan(0)
      for (const coverage of COVERAGES) {
        expect(
          cases.some(testCase => testCase.coverage === coverage),
          `${entry} 缺少 ${coverage} 输入`,
        ).toBe(true)
      }
    }
  })

  it('用例标识唯一且每个用例都有输入文件', () => {
    const ids = new Set<string>()
    for (const testCase of manifest.cases) {
      expect(ids.has(testCase.id), `重复的用例标识 ${testCase.id}`).toBe(false)
      ids.add(testCase.id)
      expect(existsSync(join(BASELINE_ROOT, 'cases', testCase.id, 'input.json')), `${testCase.id} 缺少 input.json`).toBe(true)
      if (!RECORDING) {
        expect(existsSync(join(BASELINE_ROOT, 'cases', testCase.id, 'expected.json')), `${testCase.id} 缺少 expected.json`).toBe(true)
      }
    }
  })

  it('剥离关联标识新增属性与包装后与冻结基线逐字节一致', () => {
    expect(verifyLegacyBaselines(manifest)).toEqual([])
  })

  it('登记了 Graphviz CLI、多面板、跨图续号、文字转路径与落版比例', () => {
    const ids = new Set(manifest.cases.map(testCase => testCase.id))
    expect(ids.has('dot-cli-engine')).toBe(true)
    expect(ids.has('dot-panels')).toBe(true)
    expect(ids.has('dot-family-continuation')).toBe(true)
    expect(ids.has('dot-text-to-path')).toBe(true)
    expect(ids.has('dot-landing-cnipa')).toBe(true)
  })
})

if (RECORDING) {
  it('录制全部用例', async () => {
    await recordAll(manifest)
  }, 900_000)
} else {
  const recorded = loadRecordedEnvironment()

  it('进程内 Graphviz WASM 版本与录制一致', () => {
    expect(currentEnvironment().graphvizWasm).toBe(recorded.graphvizWasm)
  })

  for (const testCase of manifest.cases) {
    it(`${testCase.entry}/${testCase.coverage}：${testCase.id}`, async (context) => {
      const result = await replayCase(testCase, recorded)
      if (result.status === 'not_applicable') {
        context.skip(result.reason)
        return
      }
      expect(result.status).toBe('passed')
    }, 120_000)
  }
}
