import { describe, expect, it } from 'vitest'
import {
  FULL_WIDTH_RATIO,
  GLYPH_ASCENT_RATIO,
  GLYPH_DESCENT_RATIO,
  GLYPH_WIDTH_RATIO,
  UPPER_WIDTH_RATIO,
  boxCrossedBySegment,
  boxQuad,
  glyphBox,
  inflateQuad,
  leaderEnd,
  quadCrossedBySegment,
  textWidthMm,
} from '../src/figure/glyph-box.ts'

describe('textWidthMm', () => {
  it('西文按 0.6 倍字号、全角按 1 倍字号逐字累加', () => {
    expect(textWidthMm('1', 4)).toBeCloseTo(4 * GLYPH_WIDTH_RATIO, 10)
    expect(textWidthMm('x1', 4)).toBeCloseTo(2 * 4 * GLYPH_WIDTH_RATIO, 10)
    expect(textWidthMm('接地', 4)).toBeCloseTo(2 * 4 * FULL_WIDTH_RATIO, 10)
    // 半角与全角混排逐字累加：汉字、全角标点各占一个字号，数字与字母按 0.6。
    expect(textWidthMm('接1', 4)).toBeCloseTo(4 * (FULL_WIDTH_RATIO + GLYPH_WIDTH_RATIO), 10)
    expect(textWidthMm('，', 4)).toBeCloseTo(4 * FULL_WIDTH_RATIO, 10)
    expect(textWidthMm('ア', 4)).toBeCloseTo(4 * FULL_WIDTH_RATIO, 10)
    expect(textWidthMm('가', 4)).toBeCloseTo(4 * FULL_WIDTH_RATIO, 10)
  })

  it('西文大写单独按 0.75 倍字号（实测缩写比小写宽三成）', () => {
    expect(textWidthMm('GND', 4)).toBeCloseTo(3 * 4 * UPPER_WIDTH_RATIO, 10)
    expect(textWidthMm('G1', 4)).toBeCloseTo(4 * (UPPER_WIDTH_RATIO + GLYPH_WIDTH_RATIO), 10)
  })

  it('空内容宽度为零', () => {
    expect(textWidthMm('', 4)).toBe(0)
  })
})

describe('glyphBox', () => {
  it('middle 对齐时以基线锚点为中心、按三种比例展开', () => {
    const box = glyphBox('1', [20, 10], 4, 'middle')
    const width = 4 * GLYPH_WIDTH_RATIO
    expect(box.maxX - box.minX).toBeCloseTo(width, 10)
    expect(box.minX).toBeCloseTo(20 - width / 2, 10)
    expect(box.maxX).toBeCloseTo(20 + width / 2, 10)
    expect(box.minY).toBeCloseTo(10 - 4 * GLYPH_ASCENT_RATIO, 10)
    expect(box.maxY).toBeCloseTo(10 + 4 * GLYPH_DESCENT_RATIO, 10)
  })

  it('start 从锚点起排、end 到锚点止', () => {
    const width = 4 * GLYPH_WIDTH_RATIO
    expect(glyphBox('1', [20, 10], 4, 'start').minX).toBe(20)
    expect(glyphBox('1', [20, 10], 4, 'end').maxX).toBe(20)
    expect(glyphBox('1', [20, 10], 4, 'end').minX).toBeCloseTo(20 - width, 10)
  })

  it('多字与全角内容按内容宽度展开', () => {
    expect(glyphBox('接地', [20, 10], 4, 'start').maxX).toBeCloseTo(20 + 8, 10)
    expect(glyphBox('接地', [20, 10], 4, 'end').minX).toBeCloseTo(12, 10)
  })
})

describe('boxCrossedBySegment', () => {
  const box = { minX: 0, minY: 0, maxX: 10, maxY: 6 }

  it('端点落在框内即算穿过', () => {
    expect(boxCrossedBySegment(box, [5, 3], [20, 3])).toBe(true)
    expect(boxCrossedBySegment(box, [20, 3], [5, 3])).toBe(true)
  })

  it('两端在框外但线段穿过框也算', () => {
    expect(boxCrossedBySegment(box, [-5, 3], [15, 3])).toBe(true)
    expect(boxCrossedBySegment(box, [5, -5], [5, 15])).toBe(true)
  })

  it('贴边、共线与完全在框外不算', () => {
    expect(boxCrossedBySegment(box, [-5, 0], [15, 0])).toBe(false)
    expect(boxCrossedBySegment(box, [0, 0], [10, 0])).toBe(false)
    expect(boxCrossedBySegment(box, [-5, -5], [15, -5])).toBe(false)
    expect(boxCrossedBySegment(box, [20, 20], [30, 30])).toBe(false)
  })
})

describe('quadCrossedBySegment', () => {
  const quad = boxQuad({ minX: 0, minY: 0, maxX: 10, maxY: 6 })

  it('端点落在边界上不算穿过：引线止点解在框边上，坐标只保留三位小数', () => {
    expect(quadCrossedBySegment(quad, [-5, 3], [0, 3])).toBe(false)
    // 止点落在边界内侧 1e-12 毫米（浮点噪声）同样不算。
    expect(quadCrossedBySegment(quad, [-5, 3], [1e-12, 3])).toBe(false)
  })

  it('进入深度不超过容差不算穿过，超过才算', () => {
    expect(quadCrossedBySegment(quad, [-5, 3], [0.005, 3])).toBe(false)
    expect(quadCrossedBySegment(quad, [-5, 3], [0.02, 3])).toBe(true)
  })

  it('仿射矩形（旋转后的占位框）按同一判定量测：穿过与沿边线两种情形', () => {
    // 顶点 (17,9)、宽向量 (0,2)、高向量 (−6,0)：即 x∈[11,17]、y∈[9,11] 的 6×2 矩形。
    const rotated = { origin: [17, 9] as const, edgeWidth: [0, 2] as const, edgeHeight: [-6, 0] as const }
    expect(quadCrossedBySegment(rotated, [15, 10], [25, 10])).toBe(true)
    expect(quadCrossedBySegment(rotated, [15, 9], [25, 9])).toBe(false)
  })

  it('退化矩形（字号为零等）不判穿过', () => {
    expect(quadCrossedBySegment({ origin: [0, 0], edgeWidth: [0, 0], edgeHeight: [0, 0] }, [-5, 0], [5, 0])).toBe(false)
    expect(quadCrossedBySegment(boxQuad({ minX: 0, minY: 0, maxX: 10, maxY: 0 }), [-5, 0], [5, 0])).toBe(false)
  })
})

describe('leaderEnd', () => {
  it('水平引线止于占位框左右边界', () => {
    // 基线 (20,10)、字号 4：框 x 18.8–21.2、y 7–10.48，框心 (20, 8.74)。
    // 引线指向框心，故从左侧来、从右侧来都从左/右边界出框（不是上下边界）。
    const fromLeft = leaderEnd('1', [20, 10], 4, 'middle', [10, 10])
    const fromRight = leaderEnd('1', [20, 10], 4, 'middle', [30, 10])
    expect(fromLeft?.[0]).toBeCloseTo(18.8, 10)
    expect(fromRight?.[0]).toBeCloseTo(21.2, 10)
    for (const end of [fromLeft, fromRight]) {
      expect(end?.[1]).toBeGreaterThan(7)
      expect(end?.[1]).toBeLessThan(10.48)
    }
  })

  it('竖直引线止于占位框上下边界（按来向取上界或下界）', () => {
    const above = leaderEnd('1', [20, 10], 4, 'middle', [20, 0])
    expect(above?.[0]).toBeCloseTo(20, 10)
    expect(above?.[1]).toBeCloseTo(7, 10)
    const below = leaderEnd('1', [20, 10], 4, 'middle', [20, 30])
    expect(below?.[0]).toBeCloseTo(20, 10)
    expect(below?.[1]).toBeCloseTo(10.48, 10)
  })

  it('全角内容的框更宽，引线相应提前止步', () => {
    // 「接地」宽 8、半宽 4：自右侧来的引线止于 x=24，而非单字宽时的 21.2。
    expect(leaderEnd('接地', [20, 10], 4, 'middle', [40, 10])?.[0]).toBeCloseTo(24, 10)
  })

  it('引线方向与框心同高时按水平边求止点（竖直后退量为无穷大）', () => {
    // 框心 y=8.74；同一高度自左侧来，只有左右边界决定后退量。
    const end = leaderEnd('1', [20, 10], 4, 'middle', [10, 8.74])
    expect(end?.[0]).toBeCloseTo(18.8, 10)
    expect(end?.[1]).toBeCloseTo(8.74, 10)
  })

  it('起点与数字中心重合、或起点已落在占位框内时不画引线', () => {
    // 框心在 (20, 8.74)（基线 10 减去上升 3、下降 0.48 的中点）。
    expect(leaderEnd('1', [20, 10], 4, 'middle', [20, 8.74])).toBeUndefined()
    // 起点在框内（框 y 7–10.48）：后退量不小于起点距离，故不画。
    expect(leaderEnd('1', [20, 10], 4, 'middle', [20, 9])).toBeUndefined()
  })
})

describe('inflateQuad', () => {
  it('轴对齐框向外扩净距：原点后退、两条边各加长两倍净距', () => {
    const quad = inflateQuad(boxQuad({ minX: 10, minY: 20, maxX: 14, maxY: 24 }), 1.5)
    expect(quad.origin).toEqual([8.5, 18.5])
    expect(quad.edgeWidth).toEqual([7, 0])
    expect(quad.edgeHeight).toEqual([0, 7])
  })

  it('退化矩形（一条边向量为零）按零方向外扩，不产生 NaN', () => {
    const inflated = inflateQuad({ origin: [0, 0], edgeWidth: [0, 0], edgeHeight: [0, 10] }, 1)
    expect(inflated.origin).toEqual([0, -1])
    expect(inflated.edgeWidth).toEqual([0, 0])
    expect(inflated.edgeHeight).toEqual([0, 12])
  })

  it('零净距原样返回', () => {
    const box = { minX: 10, minY: 20, maxX: 14, maxY: 24 }
    expect(inflateQuad(boxQuad(box), 0)).toEqual(boxQuad(box))
  })

  it('外扩后的框与原框在四边各留出净距：贴着外框的线段不算穿过，越过 1.5 毫米的才算', () => {
    const box = { minX: 0, minY: 0, maxX: 10, maxY: 4 }
    const inflated = inflateQuad(boxQuad(box), 1.5)
    const crossing = (x: number): boolean => quadCrossedBySegment(inflated, [x, -5], [x, 5])
    // 净距边界在 x = −1.5 与 11.5；框内与外扩 1.5 毫米以内都算相交。
    expect(crossing(-1.4)).toBe(true)
    expect(crossing(-1.6)).toBe(false)
    expect(crossing(11.4)).toBe(true)
    expect(crossing(11.6)).toBe(false)
  })

  it('旋转 −90° 的框沿自身两条边外扩，净距方向随之旋转', () => {
    // 10×4 的框绕原点转 −90°：宽变成竖直的 10，高变成水平的 4。
    const box = { minX: 0, minY: 0, maxX: 10, maxY: 4 }
    const rotated = inflateQuad({
      origin: [0, 0],
      edgeWidth: [0, -10],
      edgeHeight: [4, 0],
    }, 1)
    // 宽向边 (0,−10) 的外扩沿其自身方向 → 竖直方向各加 1；高向边 (4,0) 同理 → 水平各加 1。
    expect(rotated.origin).toEqual([-1, 1])
    expect(rotated.edgeWidth).toEqual([0, -12])
    expect(rotated.edgeHeight).toEqual([6, 0])
    expect(box).toEqual({ minX: 0, minY: 0, maxX: 10, maxY: 4 })
  })
})

describe('缩印字形框线性换算', () => {
  it('线性 2/3 缩印后字形框宽高按同一比例缩小', () => {
    const base = glyphBox('接地1', [20, 10], 4, 'middle')
    const factor = 2 / 3
    const reduced = glyphBox('接地1', [20 * factor, 10 * factor], 4 * factor, 'middle')
    expect(reduced.maxX - reduced.minX).toBeCloseTo((base.maxX - base.minX) * factor, 10)
    expect(reduced.maxY - reduced.minY).toBeCloseTo((base.maxY - base.minY) * factor, 10)
    expect(reduced.minX).toBeCloseTo(base.minX * factor, 10)
    expect(reduced.minY).toBeCloseTo(base.minY * factor, 10)
  })

  it('摘要版心缩放后全角与西文宽度比例保持一致', () => {
    const baseFont = 4
    const scale = 0.333
    const base = textWidthMm('接1GND', baseFont)
    const scaled = textWidthMm('接1GND', baseFont * scale)
    expect(scaled).toBeCloseTo(base * scale, 10)
  })
})
