import { describe, expect, it } from 'vitest'
import { resolveAutoViewCenterlines } from '../src/figure/structure-auto-centerlines.ts'
import type { AutoCenterlineCylinder } from '../src/figure/structure-auto-centerlines.ts'
import type { StructureCenterline } from '../src/figure/structure-svg-postprocess.ts'

const BASE_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-50 -50 100 100" width="100mm" height="100mm">',
  '<g fill="none" stroke="#000000" stroke-width="0.7"><path d="M-30 30 L30 30"/></g>',
  '</svg>',
].join('')

const SOLID_TAIL = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-50 -50 100 100" width="100mm" height="100mm">',
  '<g fill="none" stroke="#000000" stroke-width="0.7"><path d="M-6 0 L-3.5 0"/></g>',
  '</svg>',
].join('')

const SOLID_BOTH = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-50 -50 100 100" width="100mm" height="100mm">',
  '<g fill="none" stroke="#000000" stroke-width="0.7"><path d="M-1 0 L1 0"/></g>',
  '</svg>',
].join('')

function circleCylinder(overrides: Partial<AutoCenterlineCylinder> = {}): AutoCenterlineCylinder {
  const radius = 1
  const center = [0, 0]
  const cross = (half: number): { from: number[]; to: number[] }[] => [
    { from: [center[0]! - half, center[1]!], to: [center[0]! + half, center[1]!] },
    { from: [center[0]!, center[1]! - half], to: [center[0]!, center[1]! + half] },
  ]
  return {
    featureId: 'm0-c1',
    role: 'through_hole',
    center2d: center,
    axis2d: null,
    diameter: 2 * radius,
    centerlines: cross(Math.max(radius + 4, 4)),
    retryCenterlines: cross(radius + 2),
    visibleInView: true,
    ...overrides,
  }
}

function args(overrides: Partial<Parameters<typeof resolveAutoViewCenterlines>[0]> = {}): Parameters<typeof resolveAutoViewCenterlines>[0] {
  return {
    svg: BASE_SVG,
    figureNumber: 1,
    viewName: 'top',
    viewKind: 'view',
    exploded: false,
    cylinders: [circleCylinder()],
    manualCenterlines: [],
    autoCenterlines: true,
    ...overrides,
  }
}

describe('resolveAutoViewCenterlines', () => {
  it('关闭开关时只写手工中心线，不生成自动线', () => {
    const manual: StructureCenterline[] = [{ from: [-5, 0], to: [5, 0] }]
    const result = resolveAutoViewCenterlines(args({ autoCenterlines: false, manualCenterlines: manual }))
    expect(result.drawn + result.retried + result.skipped).toBe(0)
    expect(result.accepted).toEqual([])
    expect(result.svg).toContain('data-dsh-role="centerline"')
    expect(result.svg.split('<g data-dsh-role="centerline"').length - 1).toBe(1)
  })

  it('可见性为 false 或分解图/放大图/iso 时不画自动中心线', () => {
    expect(resolveAutoViewCenterlines(args({ cylinders: [circleCylinder({ visibleInView: false })] })).accepted).toEqual([])
    expect(resolveAutoViewCenterlines(args({ exploded: true })).accepted).toEqual([])
    expect(resolveAutoViewCenterlines(args({ viewKind: 'detail' })).accepted).toEqual([])
    expect(resolveAutoViewCenterlines(args({ viewName: 'iso' })).accepted).toEqual([])
  })

  it('同心圆孔按最大直径只画一组中心十字', () => {
    const large = circleCylinder({
      featureId: 'm0-c1',
      diameter: 12,
      centerlines: [
        { from: [-10, 0], to: [10, 0] },
        { from: [0, -10], to: [0, 10] },
      ],
      retryCenterlines: [
        { from: [-8, 0], to: [8, 0] },
        { from: [0, -8], to: [0, 8] },
      ],
    })
    const small = circleCylinder({ featureId: 'm0-c2', diameter: 6 })
    const result = resolveAutoViewCenterlines(args({ cylinders: [small, large] }))
    expect(result.drawn).toBe(1)
    expect(result.accepted).toHaveLength(2)
    expect(result.svg.split('<g data-dsh-role="centerline"').length - 1).toBe(1)
    expect(result.svg).toContain('x1="-10"')
    expect(result.svg).toContain('y2="10"')
  })

  it('同轴共线的轴线区间取并集，只生成一条覆盖最外跨度的轴线中心线', () => {
    const upper: AutoCenterlineCylinder = {
      featureId: 'm0-c1',
      role: 'shaft',
      center2d: [0, 0],
      axis2d: [1, 0],
      diameter: 12,
      centerlines: [{ from: [-10, 0], to: [10, 0] }],
      retryCenterlines: [{ from: [-8, 0], to: [8, 0] }],
      visibleInView: true,
    }
    const lower: AutoCenterlineCylinder = {
      ...upper,
      featureId: 'm0-c2',
      diameter: 6,
      centerlines: [{ from: [5, 0], to: [25, 0] }],
      retryCenterlines: [{ from: [7, 0], to: [23, 0] }],
    }
    const result = resolveAutoViewCenterlines(args({ cylinders: [upper, lower] }))
    expect(result.drawn).toBe(1)
    expect(result.accepted).toHaveLength(1)
    expect(result.accepted[0]).toEqual({ from: [-10, 0], to: [25, 0] })
    expect(result.svg.match(/<g data-dsh-role="centerline"/g)).toHaveLength(1)
  })

  it('初始候选冲突而缩短候选通过时改为缩短并写 warning', () => {
    const result = resolveAutoViewCenterlines(args({ svg: SOLID_TAIL }))
    expect(result.retried).toBe(1)
    expect(result.drawn).toBe(0)
    expect(result.skipped).toBe(0)
    expect(result.accepted[0]).toEqual({ from: [-3, 0], to: [3, 0] })
    expect(result.warnings).toHaveLength(1)
    expect(result.warnings[0]).toContain('图1 top')
    expect(result.warnings[0]).toContain('featureId=m0-c1')
    expect(result.warnings[0]).toContain('角色=through_hole')
    expect(result.warnings[0]).toContain('直径=2毫米')
    expect(result.warnings[0]).toContain('已缩短')
  })

  it('初始与缩短候选都冲突时整组跳过并写 warning', () => {
    const result = resolveAutoViewCenterlines(args({ svg: SOLID_BOTH }))
    expect(result.skipped).toBe(1)
    expect(result.accepted).toEqual([])
    expect(result.warnings[0]).toContain('已跳过')
    expect(result.svg).not.toContain('data-dsh-role="centerline"')
  })

  it('既有 finding 保留但不误算为本次自动中心线新增冲突', () => {
    const withExisting = [
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-50 -50 100 100" width="100mm" height="100mm">',
      '<g fill="none" stroke="#000000" stroke-width="0.7"><path d="M-10 40 L10 40"/></g>',
      '<text x="10" y="40" font-size="5" fill="#000000" stroke="none">2</text>',
      '</svg>',
    ].join('')
    const result = resolveAutoViewCenterlines(args({ svg: withExisting }))
    expect(result.drawn).toBe(1)
    expect(result.skipped).toBe(0)
  })

  it('手工中心线被保留且不参与自动降级改写', () => {
    const manual: StructureCenterline[] = [{ from: [-20, 30], to: [-15, 35] }]
    const result = resolveAutoViewCenterlines(args({ svg: SOLID_BOTH, manualCenterlines: manual }))
    expect(result.skipped).toBe(1)
    expect(result.svg).toContain('<line x1="-20" y1="30"')
  })
})
