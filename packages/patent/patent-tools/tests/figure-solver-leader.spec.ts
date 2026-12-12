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
  LeaderPlacement,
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
    bend: 'none',
    baseline: 'none',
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

/** 取直线放置的线段；折线用例不走这里。 */
function segmentOf(placement: LeaderPlacement) {
  if (placement.path.kind !== 'straight') throw new Error('预期直线放置')
  return placement.path.segment
}

/** 断言放置文本框的上下边界与按实际文字基线算出的字形框一致。 */
function expectTextBoxMatchesGlyph(placement: LeaderPlacement): void {
  const glyph = leaderTextRect(
    placement.numeral,
    { x: placement.text.x, y: placement.text.y },
    placement.fontSize,
    placement.text.anchor,
  )
  expect(placement.textBox.minY).toBeCloseTo(glyph.minY, 10)
  expect(placement.textBox.maxY).toBeCloseTo(glyph.maxY, 10)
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
    expect(segmentOf(placed.placement).x1).toBe(70)
    expect(segmentOf(placed.placement).y1).toBe(40)
    expect(segmentOf(placed.placement).x2).toBeCloseTo(70 + offset, 10)
    expect(segmentOf(placed.placement).y2).toBeCloseTo(40 - offset, 10)
    expect(placed.placement.text.anchor).toBe('start')
    expect(placed.placement.text.x).toBeCloseTo(70 + offset + 3, 10)
    expect(placed.placement.text.y).toBeCloseTo(40 - offset - 3 + 3.5, 10)
  })

  it('正交优先先试右侧方向，基线按字形比例垂直居中', () => {
    const placed = onlyPlaced(solveLeaderPlacements([target('g-1', BOX)], options({ geometry: 'orthogonal-first' })))
    expect(placed.placement.direction).toBe('orthogonal')
    expect(segmentOf(placed.placement)).toEqual({ x1: 70, y1: 50, x2: 80, y2: 50 })
    expect(placed.placement.text).toEqual({ x: 83, y: 53.5, anchor: 'start' })
  })

  it('配置标号净距后文字框边距引线端为配置值', () => {
    const placed = onlyPlaced(solveLeaderPlacements(
      [target('g-1', BOX)],
      options({ geometry: 'orthogonal-first', labelGap: 2 }),
    ))
    expect(segmentOf(placed.placement).x2).toBe(80)
    expect(placed.placement.text.x).toBe(82)
    expect(placed.placement.text.y).toBeCloseTo(50 + (0.75 - 0.12) / 2 * 10, 10)
  })

  it('矩形角点是真实顶点时斜向锚点取角点', () => {
    const placed = onlyPlaced(solveLeaderPlacements([target('g-1', BOX)], options()))
    expect(segmentOf(placed.placement).x1).toBe(70)
    expect(segmentOf(placed.placement).y1).toBe(40)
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
    expect(segmentOf(placed.placement).x2).toBe(82)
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
    expect(segmentOf(placed.placement).x2).toBe(20)
    expect(placed.placement.text.anchor).toBe('end')
  })

  it('净距内的其他元素使候选不可用', () => {
    const blockers = [rect(91.2, 49, 92, 51)]
    const noPush = { step: 0, limit: 0 }
    const zero = onlyPlaced(solveLeaderPlacements(
      [target('g-1', BOX, { blockers })],
      options({ geometry: 'orthogonal-first', push: noPush }),
    ))
    expect(segmentOf(zero.placement).x2).toBe(80)
    const cleared = onlyPlaced(solveLeaderPlacements(
      [target('g-1', BOX, { blockers })],
      options({ geometry: 'orthogonal-first', clearance: 0.5, push: noPush }),
    ))
    expect(segmentOf(cleared.placement).x2).toBe(20)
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
    expect(segmentOf(placed.placement)).toEqual({ x1: 80, y1: 50, x2: 90, y2: 50 })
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
    expect(overlaps(first.placement.textBox, second.placement.textBox)).toBe(false)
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
    expectSolveError(
      () => solveLeaderPlacements([target('g', BOX, { clusterId: '' })], options()),
      'empty-cluster',
    )
  })
})

describe('solveLeaderPlacements 单次曲折（L3）', () => {
  it('bend: single 在每档先给折线：指向段 45°、收尾段水平到文字框边', () => {
    const placed = onlyPlaced(solveLeaderPlacements([target('g-1', BOX)], options({ bend: 'single' })))
    const path = placed.placement.path
    expect(path.kind).toBe('elbow')
    if (path.kind !== 'elbow') throw new Error('预期折线放置')
    const offset = 10 * Math.SQRT1_2
    expect(path.point.x1).toBe(70)
    expect(path.point.y1).toBe(40)
    expect(path.point.x2).toBeCloseTo(70 + offset, 10)
    expect(path.point.y2).toBeCloseTo(40 - offset, 10)
    expect(path.bend).toEqual({ x: path.point.x2, y: path.point.y2 })
    expect(path.run.y1).toBe(path.run.y2)
    expect(path.run.x2).toBeGreaterThan(path.run.x1)
    expect(path.run.x1).toBeCloseTo(path.bend.x, 10)
    expect(path.run.y1).toBeCloseTo(path.bend.y, 10)
    expect(placed.placement.corridors).toHaveLength(2)
    // 运行段到文字框边仍留一个文字净距（缺省 0.3 × 字号 = 3）。
    expect(placed.placement.textBox.minX).toBeCloseTo(path.run.x2 + 3, 10)
    expectTextBoxMatchesGlyph(placed.placement)
  })

  it('缺省 bend: none 仍只产生直线路径', () => {
    const placed = onlyPlaced(solveLeaderPlacements([target('g-1', BOX)], options()))
    expect(placed.placement.path.kind).toBe('straight')
  })

  it('折线文字框压住下方元素时不会误放', () => {
    const blocker = rect(80, 35.8, 95, 37.2)
    const results = solveLeaderPlacements(
      [target('g-1', BOX, { blockers: [blocker] })],
      options({ bend: 'single', labelGap: 1 }),
    )
    const placed = onlyPlaced(results)
    const glyph = leaderTextRect(
      placed.placement.numeral,
      { x: placed.placement.text.x, y: placed.placement.text.y },
      placed.placement.fontSize,
      placed.placement.text.anchor,
    )
    expect(overlaps(glyph, blocker)).toBe(false)
    expect(overlaps(placed.placement.textBox, blocker)).toBe(false)
  })

  it('折线收尾段被占时回退同档直线候选', () => {
    const offset = 10 * Math.SQRT1_2
    const endX = 70 + offset
    const endY = 40 - offset
    const results = solveLeaderPlacements([target('g-1', BOX)], options({
      bend: 'single',
      obstacles: {
        rects: [],
        segments: [{ x1: endX + 1.5, y1: endY - 1, x2: endX + 1.5, y2: endY + 1 }],
      },
    }))
    const placed = onlyPlaced(results)
    expect(placed.placement.path.kind).toBe('straight')
    expect(segmentOf(placed.placement).x2).toBeCloseTo(endX, 10)
  })
})

describe('solveLeaderPlacements 共享基准线（L4）', () => {
  /** 高度 4 的窄条轮廓；中心 y 由调用方给出。 */
  const thinRow = (centerY: number): LeaderOutline => polygon([
    { x: 30, y: centerY - 2 },
    { x: 70, y: centerY - 2 },
    { x: 70, y: centerY + 2 },
    { x: 30, y: centerY + 2 },
  ])

  /** 与 BOX 同侧、y 稍低的第二个轮廓；右侧锚点 y 比第一组低 8。 */
  const LOWER = polygon([
    { x: 80, y: 54 },
    { x: 120, y: 54 },
    { x: 120, y: 62 },
    { x: 80, y: 62 },
  ])

  it('同组标号对齐到同一条竖直基准线，运行段沿基准线走', () => {
    const results = solveLeaderPlacements(
      [target('g-1', BOX), target('g-2', LOWER)],
      options({ baseline: 'column' }),
    )
    expect(results.map(result => result.status)).toEqual(['placed', 'placed'])
    const first = results[0]
    const second = results[1]
    if (first?.status !== 'placed' || second?.status !== 'placed') throw new Error('预期两个目标都放置成功')
    const baselineX = 130
    expect(first.placement.baseline).toBe(true)
    expect(second.placement.baseline).toBe(true)
    expect(first.placement.textBox.minX).toBeCloseTo(baselineX + 3, 10)
    expect(second.placement.textBox.minX).toBeCloseTo(baselineX + 3, 10)
    expect(first.placement.path.kind).toBe('straight')
    const secondPath = second.placement.path
    expect(secondPath.kind).toBe('elbow')
    if (secondPath.kind !== 'elbow') throw new Error('预期折线放置')
    expect(secondPath.point.x2).toBeCloseTo(baselineX, 10)
    expect(secondPath.run.x1).toBeCloseTo(baselineX, 10)
    expect(secondPath.run.x2).toBeCloseTo(baselineX, 10)
    expect(secondPath.run.y2).toBeGreaterThan(secondPath.run.y1)
    expectTextBoxMatchesGlyph(first.placement)
    expectTextBoxMatchesGlyph(second.placement)
  })

  it('右侧基准线被占时改用左侧，仍保持共线', () => {
    const blocker = rect(80, 0, 140, 100)
    const placed = onlyPlaced(solveLeaderPlacements(
      [target('g-1', BOX, { blockers: [blocker] })],
      options({ baseline: 'column' }),
    ))
    expect(placed.placement.baseline).toBe(true)
    // 左侧基准线 = 轮廓左缘 30 - gap 10 = 20；文字框右缘再外移净距 3。
    expect(placed.placement.textBox.maxX).toBeCloseTo(17, 10)
  })

  it('左右两侧都不可用时改用上侧基准线', () => {
    const placed = onlyPlaced(solveLeaderPlacements(
      [target('g-1', BOX, { blockers: [rect(80, 0, 200, 200), rect(-100, 0, 20, 200)] })],
      options({ baseline: 'column', labelGap: 3 }),
    ))
    expect(placed.placement.baseline).toBe(true)
    // 上侧基准线 = 轮廓上缘 40 - gap 10 = 30；文字框底边再外移净距 3。
    expect(placed.placement.textBox.maxY).toBeCloseTo(27, 10)
    expectTextBoxMatchesGlyph(placed.placement)
  })

  it('右左上三侧都不可用时改用下侧基准线', () => {
    const placed = onlyPlaced(solveLeaderPlacements(
      [target('g-1', BOX, {
        blockers: [rect(80, 0, 200, 200), rect(-100, 0, 20, 200), rect(-100, -100, 200, 25)],
      })],
      options({ baseline: 'column', labelGap: 3 }),
    ))
    expect(placed.placement.baseline).toBe(true)
    // 下侧基准线 = 轮廓下缘 60 + gap 10 = 70；文字框顶边再外移净距 3。
    expect(placed.placement.textBox.minY).toBeCloseTo(73, 10)
    expectTextBoxMatchesGlyph(placed.placement)
  })

  it('四侧都被占时基准线组回退，单目标候选也失败则返回 no-space', () => {
    const blocked = [
      rect(80, 0, 200, 200),
      rect(-100, 0, 20, 200),
      rect(-100, -100, 200, 25),
      rect(-100, 68, 200, 300),
    ]
    const results = solveLeaderPlacements(
      [target('g-1', BOX, { blockers: blocked })],
      options({ baseline: 'column' }),
    )
    expect(results).toEqual([{ status: 'no-space', phase: 1, groupId: 'g-1' }])
  })

  it('基准线策略遇到轮廓锚点不可用时仍按单目标结果回报', () => {
    const results = solveLeaderPlacements(
      [target('g-1', DEGENERATE)],
      options({ baseline: 'column' }),
    )
    expect(results).toEqual([{ status: 'anchor-unavailable', phase: 1, groupId: 'g-1' }])
  })

  it('同一 y 的标号按 groupId 稳定排序，右侧冲突时改用横向基准线', () => {
    const right = polygon([
      { x: 80, y: 40 },
      { x: 120, y: 40 },
      { x: 120, y: 60 },
      { x: 80, y: 60 },
    ])
    const results = solveLeaderPlacements(
      [target('g-b', right), target('g-a', BOX)],
      options({ baseline: 'column' }),
    )
    expect(results.map(result => result.status)).toEqual(['placed', 'placed'])
    for (const result of results) {
      if (result.status !== 'placed') continue
      expect(result.placement.baseline).toBe(true)
    }
  })

  it('部分目标给出 clusterId 时缺省者各自成组', () => {
    const results = solveLeaderPlacements(
      [target('g-1', BOX, { clusterId: 'c' }), target('g-2', LOWER)],
      options({ baseline: 'column' }),
    )
    expect(results.map(result => result.status)).toEqual(['placed', 'placed'])
    for (const result of results) {
      if (result.status !== 'placed') continue
      expect(result.placement.baseline).toBe(true)
    }
  })

  it('同基准线上多个运行段重叠时按共用基准线放行', () => {
    const results = solveLeaderPlacements(
      [target('g-1', thinRow(50)), target('g-2', thinRow(52)), target('g-3', thinRow(54))],
      options({ baseline: 'column', clearance: 4 }),
    )
    expect(results.map(result => result.status)).toEqual(['placed', 'placed', 'placed'])
    const third = results[2]
    if (third?.status !== 'placed') throw new Error('预期第三个目标放置成功')
    expect(third.placement.path.kind).toBe('elbow')
    if (third.placement.path.kind !== 'elbow') throw new Error('预期折线放置')
    expect(third.placement.path.run.y2 - third.placement.path.run.y1).toBeGreaterThan(0)
  })

  it('零标号净距时运行走廊与相邻标号框重叠也会被组判定检查', () => {
    const results = solveLeaderPlacements(
      [target('g-1', thinRow(50)), target('g-2', thinRow(52)), target('g-3', thinRow(54))],
      options({ baseline: 'column', labelGap: 0 }),
    )
    expect(results).toHaveLength(3)
    expect(results.every(result => result.status !== 'anchor-unavailable')).toBe(true)
  })

  it('横向基准线的多个运行段重叠时按共用基准线放行', () => {
    const column = (centerX: number): LeaderOutline => polygon([
      { x: centerX - 2, y: 40 },
      { x: centerX + 2, y: 40 },
      { x: centerX + 2, y: 80 },
      { x: centerX - 2, y: 80 },
    ])
    const results = solveLeaderPlacements(
      [target('g-1', column(50)), target('g-2', column(52)), target('g-3', column(54))],
      options({ baseline: 'column', clearance: 4 }),
    )
    expect(results.map(result => result.status)).toEqual(['placed', 'placed', 'placed'])
    for (const result of results) {
      if (result.status !== 'placed') continue
      expect(result.placement.baseline).toBe(true)
    }
  })

  it('clusterId 把相距很远的标号并入同一基准线', () => {
    const far = polygon([
      { x: 200, y: 200 },
      { x: 240, y: 200 },
      { x: 240, y: 220 },
      { x: 200, y: 220 },
    ])
    const shared = solveLeaderPlacements(
      [target('g-1', BOX, { clusterId: 'c' }), target('g-2', far, { clusterId: 'c' })],
      options({ baseline: 'column' }),
    )
    const separate = solveLeaderPlacements(
      [target('g-1', BOX), target('g-2', far)],
      options({ baseline: 'column' }),
    )
    const sharedFirst = shared[0]
    const separateFirst = separate[0]
    if (sharedFirst?.status !== 'placed' || separateFirst?.status !== 'placed') throw new Error('预期放置成功')
    expect(sharedFirst.placement.textBox.minX).toBeCloseTo(253, 10)
    expect(separateFirst.placement.textBox.minX).toBeCloseTo(83, 10)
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
