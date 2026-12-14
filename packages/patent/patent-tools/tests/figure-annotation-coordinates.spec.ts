import { describe, expect, it } from 'vitest'
import {
  AnnotationCoordinateError,
  createCoordinateSpace,
  mmToPx,
  mmToUserUnit,
  pxToMm,
  pxToUserUnit,
  userUnitToMm,
  userUnitToPx,
} from '../src/figure/annotation/coordinates.ts'

/** 三级坐标换算：可逆、缩放、旋转与平移。 */

function space(overrides: Partial<Parameters<typeof createCoordinateSpace>[0]> = {}) {
  return createCoordinateSpace({
    viewBox: { x: 0, y: 0, width: 100, height: 50 },
    widthMm: 200,
    heightMm: 100,
    surfacePx: { width: 1000, height: 500 },
    ...overrides,
  })
}

describe('annotation coordinates', () => {
  it('converts pixels to user units and millimeters without scaling', () => {
    const coordinates = space()
    const point = pxToMm(coordinates, { x: 100, y: 50 })
    expect(point.xMm).toBeCloseTo(20, 9)
    expect(point.yMm).toBeCloseTo(10, 9)
    expect(pxToUserUnit(coordinates, { x: 100, y: 50 })).toEqual({ x: 10, y: 5 })
    expect(userUnitToMm(coordinates, { x: 10, y: 5 })).toEqual({ xMm: 20, yMm: 10 })
    expect(mmToUserUnit(coordinates, { xMm: 20, yMm: 10 })).toEqual({ x: 10, y: 5 })
  })

  it('round-trips pixels and millimeters with zoom and pan', () => {
    const coordinates = space({ zoom: 2, panPx: { x: 100, y: 50 } })
    const pixel = { x: 333, y: 222 }
    const user = pxToUserUnit(coordinates, pixel)
    // fit = 20 px/单位，originPx = (100, 50)；zoom 与 pan 后的绝对落点不是纯往返恒等式。
    expect(user.x).toBeCloseTo(11.65, 9)
    expect(user.y).toBeCloseTo(8.6, 9)
    const mm = pxToMm(coordinates, pixel)
    expect(mm.xMm).toBeCloseTo(23.3, 9)
    expect(mm.yMm).toBeCloseTo(17.2, 9)
    const back = mmToPx(coordinates, mm)
    expect(back.x).toBeCloseTo(pixel.x, 9)
    expect(back.y).toBeCloseTo(pixel.y, 9)
    expect(userUnitToPx(coordinates, user).x).toBeCloseTo(pixel.x, 9)
  })

  it('round-trips with a quarter turn and follows the clockwise direction', () => {
    const coordinates = space({ rotationDeg: 90 })
    const pixel = { x: 700, y: 120 }
    // 顺时针 90° 的逆变换绕中心 (500, 250) 转 -90°：偏移 (200, -130) 落到 (370, 50)。
    const user = pxToUserUnit(coordinates, pixel)
    expect(user.x).toBeCloseTo(37, 9)
    expect(user.y).toBeCloseTo(5, 9)
    const mm = pxToMm(coordinates, pixel)
    expect(mm.xMm).toBeCloseTo(74, 9)
    expect(mm.yMm).toBeCloseTo(10, 9)
    const back = mmToPx(coordinates, mm)
    expect(back.x).toBeCloseTo(pixel.x, 9)
    expect(back.y).toBeCloseTo(pixel.y, 9)
  })

  it('normalizes negative rotation and reuses the same result', () => {
    expect(space({ rotationDeg: -270 }).rotationDeg).toBe(90)
    expect(space({ rotationDeg: 360 }).rotationDeg).toBe(0)
  })

  it('rejects non-90-degree rotation', () => {
    expect(() => space({ rotationDeg: 45 })).toThrow(AnnotationCoordinateError)
  })

  it('rejects non-finite and non-positive dimensions', () => {
    expect(() => space({ viewBox: { x: 0, y: 0, width: 0, height: 50 } })).toThrow(/viewBox.width/)
    expect(() => space({ widthMm: Number.NaN })).toThrow(/widthMm/)
    expect(() => space({ surfacePx: { width: 0, height: 500 } })).toThrow(/surfacePx.width/)
    expect(() => space({ zoom: -1 })).toThrow(/zoom/)
    expect(() => space({ panPx: { x: Number.POSITIVE_INFINITY, y: 0 } })).toThrow(/panPx.x/)
  })

  it('rejects non-finite point coordinates', () => {
    const coordinates = space()
    expect(() => pxToUserUnit(coordinates, { x: Number.NaN, y: 0 })).toThrow(/px.x/)
    expect(() => userUnitToMm(coordinates, { x: 0, y: Number.POSITIVE_INFINITY })).toThrow(/userUnit.y/)
    expect(() => mmToUserUnit(coordinates, { xMm: Number.NEGATIVE_INFINITY, yMm: 0 })).toThrow(/mm.xMm/)
  })
})
