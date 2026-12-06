/**
 * 标注坐标的三级换算：surface 像素 → SVG 用户单位 → 毫米。
 *
 * 外部标注器只看到屏幕像素；补丁与 PDIR-G 使用毫米。换算必须与 SVG 根元素
 * 的 `viewBox`、画布尺寸、`zoom`、平移和旋转一致，并且可逆：同一坐标往返后
 * 仍在原值附近。这里只做仿射换算，不解释图元或归属。
 * @module @deepseek-ai/dsh-patent-tools/figure/annotation/coordinates
 */

import type { AnnotationSpace } from '@deepseek-ai/dsh-patent-core'

/** 屏幕像素坐标。 */
export type PxPoint = { readonly x: number; readonly y: number }

/** SVG 用户单位坐标。 */
export type UserUnitPoint = { readonly x: number; readonly y: number }

/** 毫米坐标；与 PDIR-G 的 `Point` 同形。 */
export type MmPoint = { readonly xMm: number; readonly yMm: number }

/** 坐标空间校验失败。 */
export class AnnotationCoordinateError extends Error {
  /** 稳定失败分类。 */
  readonly code: 'shape-invalid'

  /**
   * @param message - 面向调用方的具体原因。
   */
  constructor(message: string) {
    super(message)
    this.name = 'AnnotationCoordinateError'
    this.code = 'shape-invalid'
  }
}

/** 已解析的连续换算；`surfacePx` 与用户单位的比例、平移与旋转固定。 */
export type AnnotationCoordinateSpace = {
  /** 用户单位 → 毫米的 X 缩放。 */
  readonly userUnitToMmX: number
  /** 用户单位 → 毫米的 Y 缩放。 */
  readonly userUnitToMmY: number
  /** 像素 → 用户单位的等比缩放。 */
  readonly pxToUserUnitScale: number
  /** 像素空间的内容原点。 */
  readonly originPx: PxPoint
  /** `viewBox` 原点（用户单位）。 */
  readonly viewBoxOrigin: UserUnitPoint
  /** 旋转中心（像素）。 */
  readonly rotationCenterPx: PxPoint
  /** 归一化到 [0, 360) 的顺时针旋转角。 */
  readonly rotationDeg: number
}

/** 校验有限数。 */
function finite(value: number, what: string): number {
  if (!Number.isFinite(value)) {
    throw new AnnotationCoordinateError(`${what} 必须是有限数：${String(value)}`)
  }
  return value
}

/** 校验正有限数。 */
function positive(value: number, what: string): number {
  finite(value, what)
  if (value <= 0) throw new AnnotationCoordinateError(`${what} 必须是正数：${String(value)}`)
  return value
}

/** 把角度归一化到 [0, 360)，并拒绝非 90 度整数倍。 */
function normalizeRotation(value: number): number {
  finite(value, 'rotationDeg')
  if (value % 90 !== 0) {
    throw new AnnotationCoordinateError(`rotationDeg 只接受 90 度的整数倍：${String(value)}`)
  }
  const normalized = ((value % 360) + 360) % 360
  return normalized
}

/** 绕中心旋转一个点（角度为正时顺时针，与 SVG `rotate()` 一致）。 */
function rotate(point: PxPoint, center: PxPoint, degrees: number): PxPoint {
  const radians = (degrees * Math.PI) / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  const dx = point.x - center.x
  const dy = point.y - center.y
  return {
    x: center.x + dx * cos - dy * sin,
    y: center.y + dx * sin + dy * cos,
  }
}

/**
 * 解析标注坐标空间。
 * @param space - 视口、画布与 surface 变换。
 * @returns 可逆的三级换算。
 * @throws AnnotationCoordinateError 数值非有限、尺寸非正或旋转不是 90 度整数倍时。
 */
export function createCoordinateSpace(space: AnnotationSpace): AnnotationCoordinateSpace {
  const viewBox = {
    x: finite(space.viewBox.x, 'viewBox.x'),
    y: finite(space.viewBox.y, 'viewBox.y'),
    width: positive(space.viewBox.width, 'viewBox.width'),
    height: positive(space.viewBox.height, 'viewBox.height'),
  }
  const widthMm = positive(space.widthMm, 'widthMm')
  const heightMm = positive(space.heightMm, 'heightMm')
  const surfaceWidth = positive(space.surfacePx.width, 'surfacePx.width')
  const surfaceHeight = positive(space.surfacePx.height, 'surfacePx.height')
  const zoom = space.zoom === undefined ? 1 : positive(space.zoom, 'zoom')
  const rotationDeg = normalizeRotation(space.rotationDeg ?? 0)
  const fit = Math.min(surfaceWidth / viewBox.width, surfaceHeight / viewBox.height) * zoom
  const contentWidth = viewBox.width * fit
  const contentHeight = viewBox.height * fit
  const originPx = space.panPx === undefined
    ? { x: (surfaceWidth - contentWidth) / 2, y: (surfaceHeight - contentHeight) / 2 }
    : { x: finite(space.panPx.x, 'panPx.x'), y: finite(space.panPx.y, 'panPx.y') }
  return {
    userUnitToMmX: widthMm / viewBox.width,
    userUnitToMmY: heightMm / viewBox.height,
    pxToUserUnitScale: fit,
    originPx,
    viewBoxOrigin: { x: viewBox.x, y: viewBox.y },
    rotationCenterPx: { x: surfaceWidth / 2, y: surfaceHeight / 2 },
    rotationDeg,
  }
}

/**
 * surface 像素 → SVG 用户单位。
 * @param space - 已解析坐标空间。
 * @param point - 屏幕像素点。
 * @returns 用户单位点。
 */
export function pxToUserUnit(space: AnnotationCoordinateSpace, point: PxPoint): UserUnitPoint {
  const rotated = rotate(
    { x: finite(point.x, 'px.x'), y: finite(point.y, 'px.y') },
    space.rotationCenterPx,
    -space.rotationDeg,
  )
  return {
    x: space.viewBoxOrigin.x + (rotated.x - space.originPx.x) / space.pxToUserUnitScale,
    y: space.viewBoxOrigin.y + (rotated.y - space.originPx.y) / space.pxToUserUnitScale,
  }
}

/**
 * SVG 用户单位 → surface 像素。
 * @param space - 已解析坐标空间。
 * @param point - 用户单位点。
 * @returns 屏幕像素点。
 */
export function userUnitToPx(space: AnnotationCoordinateSpace, point: UserUnitPoint): PxPoint {
  const x = space.originPx.x + (finite(point.x, 'userUnit.x') - space.viewBoxOrigin.x) * space.pxToUserUnitScale
  const y = space.originPx.y + (finite(point.y, 'userUnit.y') - space.viewBoxOrigin.y) * space.pxToUserUnitScale
  return rotate({ x, y }, space.rotationCenterPx, space.rotationDeg)
}

/**
 * SVG 用户单位 → 毫米。
 * @param space - 已解析坐标空间。
 * @param point - 用户单位点。
 * @returns 毫米点。
 */
export function userUnitToMm(space: AnnotationCoordinateSpace, point: UserUnitPoint): MmPoint {
  return {
    xMm: finite(point.x, 'userUnit.x') * space.userUnitToMmX,
    yMm: finite(point.y, 'userUnit.y') * space.userUnitToMmY,
  }
}

/**
 * 毫米 → SVG 用户单位。
 * @param space - 已解析坐标空间。
 * @param point - 毫米点。
 * @returns 用户单位点。
 */
export function mmToUserUnit(space: AnnotationCoordinateSpace, point: MmPoint): UserUnitPoint {
  return {
    x: finite(point.xMm, 'mm.xMm') / space.userUnitToMmX,
    y: finite(point.yMm, 'mm.yMm') / space.userUnitToMmY,
  }
}

/**
 * surface 像素 → 毫米。
 * @param space - 已解析坐标空间。
 * @param point - 屏幕像素点。
 * @returns 毫米点。
 */
export function pxToMm(space: AnnotationCoordinateSpace, point: PxPoint): MmPoint {
  return userUnitToMm(space, pxToUserUnit(space, point))
}

/**
 * 毫米 → surface 像素。
 * @param space - 已解析坐标空间。
 * @param point - 毫米点。
 * @returns 屏幕像素点。
 */
export function mmToPx(space: AnnotationCoordinateSpace, point: MmPoint): PxPoint {
  return userUnitToPx(space, mmToUserUnit(space, point))
}
