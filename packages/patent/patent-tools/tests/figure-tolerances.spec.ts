import { describe, expect, it } from 'vitest'
import { DEFAULT_TERMINAL_METRICS } from '../src/figure/drawing-style.ts'
import { MECHANICAL_TERMINAL_RULE } from '../src/figure/drawing-type.ts'
import { STRUCTURE_ANCHOR_TOLERANCE_MM } from '../src/figure/freecad-structure-script.ts'
import { DEFAULT_LABEL_GAP_TOLERANCE_MM, RENDER_CLEARANCE_MM } from '../src/figure/render-check-findings.ts'
import { loadManifest } from './figure-baseline-harness.ts'

/**
 * P0-6：M3 的等价容差、端子尺寸与净距起点必须与代码常量一致。
 *
 * 登记值在 `fixtures/figure-baseline/manifest.json`；修改任一值就是修改验收口径，
 * 需要显式评审，M3 不得在用例失败后临时放宽。
 */

const { equivalent, terminal, gap } = loadManifest().tolerances

describe('P0-6 等价容差', () => {
  it('直绘图型按同一布局函数的浮点舍入上限比较', () => {
    expect(equivalent.vectorMm).toBe(1e-9)
  })

  it('Graphviz 图型按点坐标容差换算，画布同为点值', () => {
    expect(equivalent.dotPt).toBe(0.01)
  })

  it('结构线稿与剖切来源各自登记', () => {
    expect(equivalent.structureAnchorMm).toBe(STRUCTURE_ANCHOR_TOLERANCE_MM)
    expect(equivalent.sectionSourceMm).toBe(0)
  })
})

describe('P0-6 端子尺寸', () => {
  it('与体例默认值和机械图型规则一致', () => {
    expect(terminal).toEqual({
      dotDiameterMm: DEFAULT_TERMINAL_METRICS.dotDiameterMm,
      arrowLengthMm: DEFAULT_TERMINAL_METRICS.arrowLengthMm,
      arrowWidthMm: DEFAULT_TERMINAL_METRICS.arrowWidthMm,
      thinWallMaxMm: MECHANICAL_TERMINAL_RULE.thinWallMaxMm,
    })
  })
})

describe('P0-6 净距起点', () => {
  it('引线标号容差与复核默认值一致', () => {
    expect(gap.leaderLabelToleranceMm).toBe(DEFAULT_LABEL_GAP_TOLERANCE_MM)
  })

  it('按图型登记的净距下限与复核表完全一致', () => {
    expect(gap.clearanceMm).toEqual(RENDER_CLEARANCE_MM)
  })
})
