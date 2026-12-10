import { describe, expect, it } from 'vitest'
import {
  LeaderSolveError,
  leaderTextRect,
  leaderTextWidth,
  solveLeaderPlacements,
} from '../src/figure/solver/leader.ts'
import type {
  LeaderOutline,
  LeaderPoint,
  LeaderRect,
  LeaderSolveOptions,
  LeaderSolveResult,
  LeaderTarget,
} from '../src/figure/solver/leader.ts'

/** 轴对齐矩形。 */
function rect(minX: number, minY: number, maxX: number, maxY: number): LeaderRect {
  return { minX, minY, maxX, maxY }
}

/** 由顶点构造多边形轮廓，包围盒按顶点范围计算。 */
function polygon(points: readonly LeaderPoint[]): LeaderOutline {
  return {
    kind: 'polygon',
    points,
    rect: rect(
      Math.min(...points.map(point => point.x)),
      Math.min(...points.map(point => point.y)),
      Math.max(...points.map(point => point.x)),
      Math.max(...points.map(point => point.y)),
    ),
  }
}

/** 10 × 20 的目标矩形。 */
const BOX = polygon([
  { x: 30, y: 40 },
  { x: 70, y: 40 },
  { x: 70, y: 60 },
  { x: 30, y: 60 },
])

/** 没有任何轮廓边与候选射线相交的交叉四边形。 */
const DEGENERATE = polygon([
  { x: 0, y: 6 },
  { x: 12, y: 4 },
  { x: 10, y: 2 },
  { x: 2, y: 8 },
])

/** 求解选项：默认斜向优先、零净距、不外推。 */
function options(overrides: Partial<LeaderSolveOptions> = {}): LeaderSolveOptions {
  return {
    gap: 10,
    push: { step: 2, limit: 30 },
    clearance: 0,
    obstacles: { rects: [], segments: [] },
    geometry: 'diagonal-first',
    ...overrides,
  }
}

/** 两个轴对齐矩形是否重叠。 */
function overlaps(a: LeaderRect, b: LeaderRect): boolean {
  return a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY
}

/** 一个目标；默认标号 1、字号 10、无其他轮廓。 */
function target(groupId: string, outline: LeaderOutline, overrides: Partial<LeaderTarget> = {}): LeaderTarget {
  return { groupId, numeral: '1', fontSize: 10, outline, blockers: [], ...overrides }
}

/** 断言求解抛出指定类别。 */
function expectSolveError(run: () => void, code: LeaderSolveError['code']): void {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(LeaderSolveError)
    expect((error as LeaderSolveError).code).toBe(code)
    return
  }
  throw new Error('预期求解失败，但实际成功')
}

/** 取唯一的已放置结果。 */
function onlyPlaced(results: readonly LeaderSolveResult[]) {
  expect(results).toHaveLength(1)
  const result = results[0] as LeaderSolveResult
  expect(result.status).toBe('placed')
  if (result.status !== 'placed') throw new Error('预期放置成功')
  return result
}

describe('solveLeaderPlacements 候选顺序', () => {
  it('斜向优先从右上角沿 45° 外推，标号与引线共用 groupId', () => {
    const placed = onlyPlaced(solveLeaderPlacements([target('g-1', BOX)], options()))
    expect(placed.phase).toBe(1)
    expect(placed.placement.groupId).toBe('g-1')
    expect(placed.placement.numeral).toBe('1')
    expect(placed.placement.fontSize).toBe(10)
    expect(placed.placement.direction).toBe('diagonal')
    const offset = 10 * Math.SQRT1_2
    expect(placed.placement.line.x1).toBe(70)
    expect(placed.placement.line.y1).toBe(40)
    expect(placed.placement.line.x2).toBeCloseTo(70 + offset, 10)
    expect(placed.placement.line.y2).toBeCloseTo(40 - offset, 10)
    expect(placed.placement.text.anchor).toBe('start')
    expect(placed.placement.text.x).toBeCloseTo(70 + offset + 3, 10)
    expect(placed.placement.text.y).toBeCloseTo(40 - offset - 3 + 3.5, 10)
  })

  it('正交优先先试右侧方向，基线按字形比例垂直居中', () => {
    const placed = onlyPlaced(solveLeaderPlacements([target('g-1', BOX)], options({ geometry: 'orthogonal-first' })))
    expect(placed.placement.direction).toBe('orthogonal')
    expect(placed.placement.line).toEqual({ x1: 70, y1: 50, x2: 80, y2: 50 })
    expect(placed.placement.text).toEqual({ x: 83, y: 53.5, anchor: 'start' })
  })

  it('配置标号净距后文字框边距引线端为配置值', () => {
    const placed = onlyPlaced(solveLeaderPlacements(
      [target('g-1', BOX)],
      options({ geometry: 'orthogonal-first', labelGap: 2 }),
    ))
    expect(placed.placement.line.x2).toBe(80)
    expect(placed.placement.text.x).toBe(82)
    expect(placed.placement.text.y).toBeCloseTo(50 + (0.75 - 0.12) / 2 * 10, 10)
  })

  it('矩形角点是真实顶点时斜向锚点取角点', () => {
    const placed = onlyPlaced(solveLeaderPlacements([target('g-1', BOX)], options()))
    expect(placed.placement.line.x1).toBe(70)
    expect(placed.placement.line.y1).toBe(40)
  })
})

describe('solveLeaderPlacements 避让与外推', () => {
  it('首个位置冲突时按步长外推，近处被占仍优先外推', () => {
    const blockers = [
      rect(83, 44, 84, 56),
      rect(17, 44, 30, 56),
      rect(46, 19, 54, 40),
      rect(46, 60, 54, 82),
    ]
    const placed = onlyPlaced(solveLeaderPlacements(
      [target('g-1', BOX, { blockers })],
      options({ geometry: 'orthogonal-first', push: { step: 2, limit: 2 } }),
    ))
    expect(placed.placement.line.x2).toBe(82)
    expect(placed.placement.text.x).toBe(85)
  })

  it('图内线条穿过右侧走廊时改用左侧方向', () => {
    const placed = onlyPlaced(solveLeaderPlacements(
      [target('g-1', BOX)],
      options({
        geometry: 'orthogonal-first',
        obstacles: { rects: [], segments: [{ x1: 75, y1: 30, x2: 75, y2: 70 }] },
      }),
    ))
    expect(placed.placement.line.x2).toBe(20)
    expect(placed.placement.text.anchor).toBe('end')
  })

  it('净距内的其他元素使候选不可用', () => {
    const blockers = [rect(91.2, 49, 92, 51)]
    const noPush = { step: 0, limit: 0 }
    const zero = onlyPlaced(solveLeaderPlacements(
      [target('g-1', BOX, { blockers })],
      options({ geometry: 'orthogonal-first', push: noPush }),
    ))
    expect(zero.placement.line.x2).toBe(80)
    const cleared = onlyPlaced(solveLeaderPlacements(
      [target('g-1', BOX, { blockers })],
      options({ geometry: 'orthogonal-first', clearance: 0.5, push: noPush }),
    ))
    expect(cleared.placement.line.x2).toBe(20)
  })

  it('所有候选被占时返回 no-space', () => {
    const results = solveLeaderPlacements(
      [target('g-1', BOX, { blockers: [rect(-1000, -1000, 1000, 1000)] })],
      options({ geometry: 'orthogonal-first', push: { step: 0, limit: 0 } }),
    )
    expect(results).toEqual([{ status: 'no-space', phase: 2, groupId: 'g-1' }])
  })
})

describe('solveLeaderPlacements 轮廓与阶段', () => {
  it('轮廓求交失败时正交优先在第二阶段返回 anchor-unavailable', () => {
    const results = solveLeaderPlacements(
      [target('g-1', DEGENERATE)],
      options({ geometry: 'orthogonal-first' }),
    )
    expect(results).toEqual([{ status: 'anchor-unavailable', phase: 2, groupId: 'g-1' }])
  })

  it('轮廓求交失败时斜向优先在首轮返回 anchor-unavailable', () => {
    const results = solveLeaderPlacements([target('g-1', DEGENERATE)], options())
    expect(results).toEqual([{ status: 'anchor-unavailable', phase: 1, groupId: 'g-1' }])
  })

  it('椭圆轮廓按解析式取锚点', () => {
    const ellipse: LeaderOutline = {
      kind: 'ellipse',
      rect: rect(20, 30, 80, 70),
      cx: 50,
      cy: 50,
      rx: 30,
      ry: 20,
    }
    const placed = onlyPlaced(solveLeaderPlacements([target('g-1', ellipse)], options({ geometry: 'orthogonal-first' })))
    expect(placed.placement.line).toEqual({ x1: 80, y1: 50, x2: 90, y2: 50 })
  })

  it('正交四向均被占用时进入第二阶段斜向扫描', () => {
    const blockers = [
      rect(69, 48, 90, 52),
      rect(10, 48, 31, 52),
      rect(48, 30, 52, 41),
      rect(48, 59, 52, 70),
    ]
    const placed = onlyPlaced(solveLeaderPlacements(
      [target('g-1', BOX, { blockers })],
      options({ geometry: 'orthogonal-first', push: { step: 0, limit: 0 } }),
    ))
    expect(placed.phase).toBe(2)
    expect(placed.placement.direction).toBe('diagonal')
  })

  it('阶段二斜向也被占用时返回 no-space', () => {
    const blockers = [
      rect(69, 48, 90, 52),
      rect(10, 48, 31, 52),
      rect(48, 30, 52, 41),
      rect(48, 59, 52, 70),
      rect(70, 20, 90, 40),
      rect(10, 20, 30, 40),
      rect(70, 60, 90, 80),
      rect(10, 60, 30, 80),
    ]
    const results = solveLeaderPlacements(
      [target('g-1', BOX, { blockers })],
      options({ geometry: 'orthogonal-first', push: { step: 0, limit: 0 } }),
    )
    expect(results).toEqual([{ status: 'no-space', phase: 2, groupId: 'g-1' }])
  })
})

describe('solveLeaderPlacements 组身份', () => {
  it('每个目标各自成组，groupId 与标号逐字保留', () => {
    const results = solveLeaderPlacements(
      [
        target('annotation-a-100', BOX, { numeral: '100' }),
        target('annotation-b-100', BOX, { numeral: '100' }),
      ],
      options({ geometry: 'orthogonal-first' }),
    )
    expect(results.map(result => result.status === 'placed' ? result.placement.groupId : result.groupId))
      .toEqual(['annotation-a-100', 'annotation-b-100'])
    const first = results[0]
    const second = results[1]
    if (first?.status !== 'placed' || second?.status !== 'placed') throw new Error('预期两个目标都放置成功')
    expect(first.placement.numeral).toBe('100')
    expect(second.placement.numeral).toBe('100')
    expect(first.placement.groupId).not.toBe(second.placement.groupId)
    expect(overlaps(first.placement.occupied[1], second.placement.occupied[1])).toBe(false)
  })

  it('空 groupId 与重复 groupId 都 fail loud', () => {
    expectSolveError(
      () => solveLeaderPlacements([target('', BOX)], options()),
      'empty-group',
    )
    expectSolveError(
      () => solveLeaderPlacements([target('g', BOX), target('g', BOX)], options()),
      'duplicate-group',
    )
  })
})

describe('leaderTextWidth 与 leaderTextRect', () => {
  it('CJK 按满宽、数字按窄宽累加', () => {
    expect(leaderTextWidth('10', 10)).toBeCloseTo(12, 10)
    expect(leaderTextWidth('中文', 10)).toBeCloseTo(20, 10)
  })

  it('按 text-anchor 定位文本框，基线上下按 glyph-box 比例展开', () => {
    expect(leaderTextRect('10', { x: 50, y: 60 }, 10, 'start'))
      .toEqual({ minX: 50, minY: 52.5, maxX: 62, maxY: 61.2 })
    expect(leaderTextRect('10', { x: 50, y: 60 }, 10, 'middle'))
      .toEqual({ minX: 44, minY: 52.5, maxX: 56, maxY: 61.2 })
    expect(leaderTextRect('10', { x: 50, y: 60 }, 10, 'end'))
      .toEqual({ minX: 38, minY: 52.5, maxX: 50, maxY: 61.2 })
  })
})
