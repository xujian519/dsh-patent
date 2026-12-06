import { describe, expect, it } from 'vitest'
import { insideRegion, locateMaterialRegion, matchRegions } from '../src/figure/material-region.ts'
import type { RegionShape } from '../src/figure/material-region.ts'

/** 正方形区域（外轮廓 (x,y) 起、边长 size）。 */
function square(x: number, y: number, size = 10): readonly (readonly [number, number])[] {
  return [[x, y], [x + size, y], [x + size, y + size], [x, y + size]]
}

/** 位于 (cx, cy) 的方孔（边长 size）。 */
function hole(cx: number, cy: number, size = 2): readonly (readonly [number, number])[] {
  const half = size / 2
  return [
    [cx - half, cy - half],
    [cx + half, cy - half],
    [cx + half, cy + half],
    [cx - half, cy + half],
  ]
}

/** 材料区域：外轮廓 + 孔。 */
function region(x: number, y: number, holes: readonly (readonly (readonly [number, number])[])[] = []): RegionShape {
  return { outline: square(x, y), ...(holes.length === 0 ? {} : { holes }) }
}

describe('insideRegion', () => {
  it('落在材料内为 true，落在孔内或轮廓外为 false', () => {
    const withHole = region(0, 0, [hole(5, 5)])
    expect(insideRegion([1, 1], withHole)).toBe(true)
    expect(insideRegion([5, 5], withHole)).toBe(false)
    expect(insideRegion([-1, 5], withHole)).toBe(false)
  })

  it('孔环缺省时按无孔处理（剖视零件与定位区域的公共形状）', () => {
    expect(insideRegion([5, 5], region(0, 0))).toBe(true)
  })
})

describe('locateMaterialRegion', () => {
  it('返回唯一材料归属，轮廓重叠时报多个归属', () => {
    expect(locateMaterialRegion([2, 2], [region(0, 0)])).toEqual({ kind: 'material', index: 0 })
    expect(locateMaterialRegion([2, 2], [region(0, 0), region(0, 0)])).toEqual({ kind: 'ambiguous', indexes: [0, 1] })
  })

  it('孔内与区域外分别报告', () => {
    expect(locateMaterialRegion([5, 5], [region(0, 0, [hole(5, 5)])])).toEqual({ kind: 'hole', indexes: [0] })
    expect(locateMaterialRegion([50, 50], [region(0, 0)])).toEqual({ kind: 'outside' })
  })

  it('轮廓边与孔边算材料边界（引线可起自零件表面）', () => {
    expect(locateMaterialRegion([0, 5], [region(0, 0)])).toEqual({ kind: 'material', index: 0 })
    expect(locateMaterialRegion([4, 5], [region(0, 0, [hole(5, 5)])])).toEqual({ kind: 'material', index: 0 })
  })
})

describe('matchRegions', () => {
  it('按锚点配对并保留区域的附加字段', () => {
    const regions = [
      { ...region(0, 0), index: 1, netAreaMm2: 100 },
      { ...region(20, 0), index: 2, netAreaMm2: 100 },
    ]
    const result = matchRegions(regions, [[2, 2], [22, 2]])
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.matches.map(item => item.index)).toEqual([1, 2])
    expect(result.matches[0]?.netAreaMm2).toBe(100)
  })

  it('区域数与锚点数不等时返回 count', () => {
    const result = matchRegions([region(0, 0)], [[2, 2], [3, 3]])
    expect(result).toEqual({ ok: false, failure: { kind: 'count', regionCount: 1, anchorCount: 2 } })
  })

  it('锚点不在任何区域时返回 outside 与原始坐标', () => {
    const result = matchRegions([region(0, 0)], [[50, 50]])
    expect(result).toEqual({ ok: false, failure: { kind: 'outside', anchorIndex: 0, anchor: [50, 50] } })
  })

  it('锚点同时落在多个区域时返回 ambiguous 与区域位置', () => {
    const result = matchRegions([region(0, 0), region(0, 0)], [[2, 2], [50, 50]])
    expect(result).toEqual({ ok: false, failure: { kind: 'ambiguous', anchorIndex: 0, regionPositions: [0, 1] } })
  })

  it('两个锚点落在同一区域时返回 claimed，并指回先认领的锚点', () => {
    const result = matchRegions([region(0, 0), region(20, 0)], [[2, 2], [3, 3]])
    expect(result).toEqual({
      ok: false,
      failure: { kind: 'claimed', regionPosition: 0, firstAnchorIndex: 0, anchorIndex: 1 },
    })
  })
})
