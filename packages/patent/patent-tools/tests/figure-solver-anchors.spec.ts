import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ComponentId, GeometryAnchor, ViewId } from '@deepseek-ai/dsh-patent-core'
import {
  anchorId,
  buildViewAnchors,
  selectVisibleAnchor,
} from '../src/figure/solver/anchors.ts'
import type { ViewAnchorSelection } from '../src/figure/solver/anchors.ts'
import { FigureSolverError } from '../src/figure/solver/contracts.ts'
import { freeCadViewAnchors } from '../src/figure/solver/providers/freecad.ts'

/** M3-5：逐视图锚点身份、可见性解析与 FreeCAD manifest 适配。 */

const FRONT = brandString<ViewId>('view:front')
const TOP = brandString<ViewId>('view:top')
const BASE = brandString<ComponentId>('component:base')
const COVER = brandString<ComponentId>('component:cover')

/** 取出可见选择里的锚点；测试辅助，不改变被测函数的返回类型。 */
function visible(selection: ViewAnchorSelection): GeometryAnchor {
  if (selection.status !== 'visible') throw new Error('expected a visible anchor')
  return selection.anchor
}

describe('anchor identity', () => {
  it('同一部件在不同视图得到不同 anchorId', () => {
    expect(anchorId(FRONT, BASE, 0)).not.toBe(anchorId(TOP, BASE, 0))
    expect(anchorId(FRONT, BASE, 0)).toBe('anchor:view:front:component:base:0')
  })

  it('同一视图与部件内按候选出现顺序编号', () => {
    const anchors = buildViewAnchors([
      { viewId: FRONT, componentId: BASE, point: { xMm: 1, yMm: 2 }, source: 'auto' },
      { viewId: FRONT, componentId: BASE, point: { xMm: 3, yMm: 4 }, source: 'auto' },
      { viewId: FRONT, componentId: COVER, point: { xMm: 5, yMm: 6 }, source: 'auto' },
    ])
    expect(anchors.map(anchor => anchor.id)).toEqual([
      'anchor:view:front:component:base:0',
      'anchor:view:front:component:base:1',
      'anchor:view:front:component:cover:0',
    ])
  })

  it('缺少可见性观测时记 not_assessed', () => {
    const [anchor] = buildViewAnchors([
      { viewId: FRONT, componentId: BASE, point: { xMm: 1, yMm: 2 }, source: 'explicit' },
    ])
    expect(anchor?.visibility).toBe('not_assessed')
    expect(anchor?.source).toBe('explicit')
  })

  it('拒绝空视图、空部件与非有限坐标', () => {
    expect(() => buildViewAnchors([
      { viewId: brandString<ViewId>(''), componentId: BASE, point: { xMm: 0, yMm: 0 }, source: 'auto' },
    ])).toThrow(FigureSolverError)
    expect(() => buildViewAnchors([
      { viewId: FRONT, componentId: brandString<ComponentId>(''), point: { xMm: 0, yMm: 0 }, source: 'auto' },
    ])).toThrow(/componentId 不能为空/)
    expect(() => buildViewAnchors([
      { viewId: FRONT, componentId: BASE, point: { xMm: Number.NaN, yMm: 0 }, source: 'auto' },
    ])).toThrow(/坐标必须是有限数/)
    expect(() => anchorId(FRONT, BASE, -1)).toThrow(/非负整数/)
  })
})

describe('per-view visibility', () => {
  it('同一部件在两个视图各自保存可见性，不共享结论', () => {
    const anchors = buildViewAnchors([
      { viewId: FRONT, componentId: BASE, point: { xMm: 10, yMm: 20 }, source: 'auto', visibility: 'visible' },
      { viewId: TOP, componentId: BASE, point: { xMm: 10, yMm: 20 }, source: 'auto', visibility: 'occluded' },
    ])
    expect(anchors.map(anchor => anchor.visibility)).toEqual(['visible', 'occluded'])
    expect(selectVisibleAnchor(anchors, FRONT, BASE).status).toBe('visible')
    expect(selectVisibleAnchor(anchors, TOP, BASE)).toEqual({
      status: 'not_assessed',
      viewId: TOP,
      componentId: BASE,
    })
  })

  it('遮挡时换用同一视图里另一个可见候选', () => {
    const anchors = buildViewAnchors([
      { viewId: FRONT, componentId: BASE, point: { xMm: 1, yMm: 1 }, source: 'auto', visibility: 'occluded' },
      { viewId: FRONT, componentId: BASE, point: { xMm: 9, yMm: 9 }, source: 'auto', visibility: 'visible' },
    ])
    const chosen = visible(selectVisibleAnchor(anchors, FRONT, BASE))
    expect(chosen.point).toEqual({ xMm: 9, yMm: 9 })
    expect(chosen.id).toBe('anchor:view:front:component:base:1')
  })

  it('没有可见候选时明确返回 not_assessed，而不是复用遮挡点', () => {
    const anchors = buildViewAnchors([
      { viewId: FRONT, componentId: BASE, point: { xMm: 1, yMm: 1 }, source: 'auto', visibility: 'occluded' },
      { viewId: FRONT, componentId: BASE, point: { xMm: 2, yMm: 2 }, source: 'auto', visibility: 'not_assessed' },
    ])
    expect(selectVisibleAnchor(anchors, FRONT, BASE)).toEqual({
      status: 'not_assessed',
      viewId: FRONT,
      componentId: BASE,
    })
  })

  it('不会拿另一个部件的可见锚点顶替', () => {
    const anchors = buildViewAnchors([
      { viewId: FRONT, componentId: BASE, point: { xMm: 1, yMm: 1 }, source: 'auto', visibility: 'occluded' },
      { viewId: FRONT, componentId: COVER, point: { xMm: 2, yMm: 2 }, source: 'auto', visibility: 'visible' },
    ])
    expect(selectVisibleAnchor(anchors, FRONT, BASE).status).toBe('not_assessed')
  })
})

describe('FreeCAD manifest adapter', () => {
  it('按视图映射部件并独立生成锚点 id 与可见性', () => {
    const anchors = freeCadViewAnchors([
      {
        name: 'front',
        anchors: [
          { numeral: '10', model: 0, point2d: [1, 2], visibility: 'visible' },
          { numeral: '11', model: 1, point2d: [3, 4], visibility: 'not_assessed' },
        ],
      },
      {
        name: 'top',
        anchors: [
          { numeral: '10', model: 0, point2d: [5, 6], visibility: 'occluded' },
          { numeral: '11', model: 1, point2d: [7, 8], visibility: 'visible' },
        ],
      },
    ], {
      viewIds: { front: FRONT, top: TOP },
      componentIds: [BASE, COVER],
    })
    expect(anchors.map(anchor => [anchor.viewId, anchor.componentId, anchor.visibility])).toEqual([
      [FRONT, BASE, 'visible'],
      [FRONT, COVER, 'not_assessed'],
      [TOP, BASE, 'occluded'],
      [TOP, COVER, 'visible'],
    ])
    expect(new Set(anchors.map(anchor => anchor.id)).size).toBe(4)
    expect(selectVisibleAnchor(anchors, FRONT, BASE).status).toBe('visible')
    expect(selectVisibleAnchor(anchors, TOP, BASE).status).toBe('not_assessed')
  })

  it('同一部件的多个件号各自保留为独立候选', () => {
    const anchors = freeCadViewAnchors([
      {
        name: 'front',
        anchors: [
          { numeral: '10', model: 0, point2d: [1, 2], visibility: 'occluded' },
          { numeral: '12', model: 0, point2d: [3, 4], visibility: 'visible' },
        ],
      },
    ], { viewIds: { front: FRONT }, componentIds: [BASE] })
    expect(anchors.map(anchor => anchor.id)).toEqual([
      'anchor:view:front:component:base:0',
      'anchor:view:front:component:base:1',
    ])
    expect(visible(selectVisibleAnchor(anchors, FRONT, BASE)).point).toEqual({ xMm: 3, yMm: 4 })
  })

  it('manifest 未记录来源时按 auto，显式来源原样保留', () => {
    const anchors = freeCadViewAnchors([
      {
        name: 'front',
        anchors: [
          { numeral: '10', model: 0, point2d: [1, 2] },
          { numeral: '11', model: 1, point2d: [3, 4], source: 'explicit' },
        ],
      },
    ], { viewIds: { front: FRONT }, componentIds: [BASE, COVER] })
    expect(anchors.map(anchor => anchor.source)).toEqual(['auto', 'explicit'])
  })

  it('没有锚点的视图不要求视图映射', () => {
    expect(freeCadViewAnchors([
      { name: 'detail', anchors: [] },
    ], { viewIds: {}, componentIds: [] })).toEqual([])
  })

  it('视图、零件归属或投影点缺失时 fail loud', () => {
    const refs = { viewIds: { front: FRONT }, componentIds: [BASE] }
    expect(() => freeCadViewAnchors([
      { name: 'top', anchors: [{ numeral: '10', model: 0, point2d: [0, 0] }] },
    ], refs)).toThrow(/视图 top 没有对应的 PDIR 视图/)
    expect(() => freeCadViewAnchors([
      { name: 'front', anchors: [{ numeral: '10', model: null, point2d: [0, 0] }] },
    ], refs)).toThrow(/没有声明归属零件/)
    expect(() => freeCadViewAnchors([
      { name: 'front', anchors: [{ numeral: '10', model: 3, point2d: [0, 0] }] },
    ], refs)).toThrow(/零件下标 3 没有对应的 PDIR 部件/)
    expect(() => freeCadViewAnchors([
      { name: 'front', anchors: [{ numeral: '10', model: 0, point2d: [0] }] },
    ], refs)).toThrow(/point2d 必须是两个有限数/)
    expect(() => freeCadViewAnchors([
      { name: 'front', anchors: [{ numeral: '10', model: 0, point2d: [0, Number.POSITIVE_INFINITY] }] },
    ], refs)).toThrow(/point2d 必须是两个有限数/)
  })
})
