import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DRAWING_TYPE_IDS } from '../src/figure/drawing-type.ts'
import type { BuiltinDrawingTypeId } from '../src/figure/drawing-type.ts'
import { resolveDrawingStyle } from '../src/figure/style.ts'
import type { ResolvedStyle } from '../src/figure/drawing-style.ts'
import { buildPlotDiagram } from '../src/figure/plot-diagram.ts'
import { buildCircuitDiagram } from '../src/figure/circuit-diagram.ts'
import { buildSectionDiagram } from '../src/figure/section-diagram.ts'
import { buildSequenceDiagram } from '../src/figure/sequence-diagram.ts'
import { buildAppearanceViewSheet } from '../src/figure/appearance-view-sheet.ts'
import { resolveLeaderOptions } from '../src/tool/figure-render-plan.ts'
import {
  BASELINE_ROOT,
  currentEnvironment,
  loadManifest,
  loadRecordedEnvironment,
  recordAll,
  replayCase,
  verifyLegacyBaselines,
} from './figure-baseline-harness.ts'
import type { BaselineCoverage, BaselineEntry, BaselineRequires } from './figure-baseline-harness.ts'

/** 图型覆盖登记：每个规范图型落在哪个 baseline 用例，或为何没有用例。 */
type TypeCoverage = {
  drawingType: string
  status: 'covered' | 'gap'
  cases: string[]
  styleFields: string[]
  note: string
}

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

  it('每个规范图型都有覆盖登记或明确的缺口', () => {
    const coverage = JSON.parse(
      readFileSync(join(BASELINE_ROOT, 'coverage.json'), 'utf8'),
    ) as { types: TypeCoverage[] }
    expect(coverage.types.map(entry => entry.drawingType).sort()).toEqual([...DRAWING_TYPE_IDS].sort())
    expect(coverage.types.filter(entry => entry.status === 'gap').map(entry => entry.drawingType))
      .toEqual(['mechanical.assembly'])
    const ids = new Set(manifest.cases.map(testCase => testCase.id))
    for (const entry of coverage.types) {
      expect(entry.note.trim(), `${entry.drawingType} 缺少说明`).not.toBe('')
      if (entry.status === 'covered') {
        expect(entry.cases.length, `${entry.drawingType} 没有覆盖用例`).toBeGreaterThan(0)
        for (const id of entry.cases) {
          expect(ids.has(id), `${entry.drawingType} 的用例 ${id} 未在 manifest 登记`).toBe(true)
        }
      } else {
        expect(entry.cases, `${entry.drawingType} 标为缺口却登记了用例`).toEqual([])
      }
    }
  })
})

/** 构造一份只覆盖指定图型字段的所级体例。 */
function styleWith(typeId: BuiltinDrawingTypeId, patch: Record<string, unknown>): ResolvedStyle {
  return resolveDrawingStyle({
    office: 'cnipa',
    typeId,
    officeLayer: {
      file: 'test-office.yml',
      value: {
        id: 'test-office',
        version: 1,
        basis: 'test',
        office: 'cnipa',
        types: { [typeId]: patch },
      },
    },
  })
}

describe('体例字段驱动输出', () => {
  const plotInput = {
    series: [{ name: '序列', points: [[0, 0], [1, 1]] as const }],
    xLabel: '时间',
    yLabel: '温度',
  }

  it('曲线图字号覆盖改变图面字号', () => {
    const base = buildPlotDiagram(plotInput, resolveDrawingStyle({ office: 'cnipa', typeId: 'mechanical.plot' }))
    const changed = buildPlotDiagram(plotInput, styleWith('mechanical.plot', { fonts: { bodyMm: 4.5 } }))
    expect(base.body).not.toBe(changed.body)
    expect(changed.body).toContain('font-size="4.5"')
  })

  it('曲线图线宽覆盖改变轴线描边', () => {
    const changed = buildPlotDiagram(plotInput, styleWith('mechanical.plot', { lineWidthsMm: { outline: 0.6 } }))
    expect(changed.body).toContain('stroke-width="0.6"')
  })

  it('电路图细线覆盖改变导线描边', () => {
    const circuitInput = {
      components: [
        { id: 'r1', kind: 'resistor', col: 0, row: 0 },
        { id: 'r2', kind: 'resistor', col: 1, row: 0 },
      ] as const,
      connections: [{ from: 'r1', to: 'r2' }],
    }
    const changed = buildCircuitDiagram(circuitInput, styleWith('electrical.circuit', { lineWidthsMm: { thin: 0.4 } }))
    expect(changed.body).toContain('stroke-width="0.4"')
  })

  it('电路图字号覆盖改变元件文字', () => {
    const circuitInput = {
      components: [
        { id: 'r1', kind: 'resistor', label: 'R1', col: 0, row: 0 },
        { id: 'r2', kind: 'resistor', label: 'R2', col: 1, row: 0 },
      ] as const,
      connections: [{ from: 'r1', to: 'r2' }],
    }
    const changed = buildCircuitDiagram(circuitInput, styleWith('electrical.circuit', { fonts: { bodyMm: 4.5 } }))
    expect(changed.body).toContain('font-size="4.5"')
  })

  it('剖视图剖面线覆盖改变图面', () => {
    const sectionInput = {
      parts: [{ outline: [[0, 0], [20, 0], [20, 10], [0, 10]] as const }],
    }
    const base = buildSectionDiagram(sectionInput, resolveDrawingStyle({ office: 'cnipa', typeId: 'mechanical.section' }))
    const changed = buildSectionDiagram(sectionInput, styleWith('mechanical.section', { hatch: { angleDeg: 30, spacingMm: 5 } }))
    expect(base.body).not.toBe(changed.body)
  })

  it('剖视图导线宽与字号覆盖改变图面', () => {
    const sectionInput = {
      parts: [{ outline: [[0, 0], [20, 0], [20, 10], [0, 10]] as const, label: '1' }],
    }
    const changed = buildSectionDiagram(sectionInput, styleWith('mechanical.section', {
      lineWidthsMm: { outline: 0.6 },
      fonts: { bodyMm: 4.5 },
    }))
    expect(changed.body).toContain('stroke-width="0.6"')
    expect(changed.body).toContain('font-size="4.5"')
  })

  it('剖视图端子尺寸从体例读取', () => {
    const sectionInput = {
      parts: [{ outline: [[0, 0], [20, 0], [20, 10], [0, 10]] as const, label: '1' }],
    }
    const changed = buildSectionDiagram(sectionInput, styleWith('mechanical.section', {
      terminal: { metrics: { dotDiameterMm: 2, arrowLengthMm: 3, arrowWidthMm: 1 } },
    }))
    const terminal = changed.body.match(/<circle[^>]*data-dsh-role="terminal"[^>]*\/>/)?.[0]
    expect(terminal).toContain('r="1"')
  })

  it('时序图线宽与字号覆盖改变图面', () => {
    const sequenceInput = {
      participants: [{ id: 'a', label: '甲' }, { id: 'b', label: '乙' }],
      messages: [{ from: 'a', to: 'b', label: '消息' }],
    }
    const changed = buildSequenceDiagram(sequenceInput, styleWith('software.sequence', {
      lineWidthsMm: { thin: 0.4 },
      fonts: { bodyMm: 4.5 },
    }))
    expect(changed.body).toContain('stroke-width="0.4"')
    expect(changed.body).toContain('font-size="4.5"')
  })

  it('外观视图根描边覆盖进入外壳', () => {
    const input = {
      views: [{ name: '主视图' as const, body: '<rect x="0" y="0" width="40" height="20"/>', widthMm: 40, heightMm: 20 }],
    }
    const changed = buildAppearanceViewSheet(input, styleWith('appearance.view', { lineWidthsMm: { outline: 0.6 } }))
    expect(changed.spec.strokeWidthMm).toBe(0.6)
  })

  it('外观视图名字号覆盖改变图面字号', () => {
    const input = {
      views: [{ name: '主视图' as const, body: '<rect x="0" y="0" width="40" height="20"/>', widthMm: 40, heightMm: 20 }],
    }
    const changed = buildAppearanceViewSheet(input, styleWith('appearance.view', { fonts: { viewNameMm: 5 } }))
    expect(changed.spec.body).toContain('font-size="5"')
  })

  it('引线净距、推步与推限从体例读取', () => {
    const style = styleWith('mechanical.section', {
      leader: { clearanceMm: 1.2, pushStepMm: 4, pushLimitMm: 40 },
    })
    expect(resolveLeaderOptions({}, 'cross_section', style)).toEqual({
      clearanceMm: 1.5,
      pushStepMm: 4,
      pushLimitMm: 40,
      geometry: 'diagonal-first',
      bend: 'none',
      baseline: 'none',
    })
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

  /** 实际跳过的用例与原因：汇总测试与 CI 日志需要看到它们，不能静默消失。 */
  const skippedCases: { id: string; requires: BaselineRequires; reason: string }[] = []

  /** `skipReason` 只允许产出缺失工具或版本不匹配两类说明。 */
  const allowedSkipReason = (requires: BaselineRequires, reason: string): boolean => {
    const tool = requires === 'graphviz-cli' ? 'graphviz' : 'Inkscape'
    const missing = requires === 'graphviz-cli' ? '宿主没有 graphviz dot' : '宿主没有 Inkscape'
    return reason === missing || new RegExp(`^${tool} .+ 与录制版本 .+ 不同$`).test(reason)
  }

  for (const testCase of manifest.cases) {
    it(`${testCase.entry}/${testCase.coverage}：${testCase.id}`, async (context) => {
      const result = await replayCase(testCase, recorded)
      if (result.status === 'not_applicable') {
        const requires = testCase.requires
        if (requires === undefined) {
          throw new Error(`${testCase.id} 未声明 requires 却返回 not_applicable：${result.reason}`)
        }
        expect(allowedSkipReason(requires, result.reason), `${testCase.id} 的跳过原因不在外部工具门禁口径内：${result.reason}`)
          .toBe(true)
        skippedCases.push({ id: testCase.id, requires, reason: result.reason })
        context.skip(result.reason)
        return
      }
      expect(result.status).toBe('passed')
    }, 120_000)
  }

  it('外部工具不适用时输出跳过清单，且只允许已登记 requires 的用例跳过', () => {
    for (const item of skippedCases) {
      const declared = manifest.cases.find(testCase => testCase.id === item.id)
      expect(declared?.requires, `${item.id} 未登记 requires 却被跳过`).toBe(item.requires)
    }
    if (skippedCases.length > 0) {
      console.warn(
        `figure-baseline: ${String(skippedCases.length)} 个外部工具用例因版本或缺失跳过，未与录制基线比较：\n`
        + skippedCases.map(item => `- ${item.id}（${item.requires}）：${item.reason}`).join('\n'),
      )
    }
  })
}
