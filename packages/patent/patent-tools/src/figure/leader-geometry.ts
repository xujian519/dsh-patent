/**
 * 引线角度判据：绘制与复核共用的方向计算。
 *
 * GB/T 4457.2-2003（等同 ISO 128-22:1999）要求指引线与相应图线成一定角度，
 * 与相邻图线的夹角大于 15°，且不得与剖面线等相邻图线平行。这里只放纯几何，
 * 阈值由调用方按标准给出。
 * @module @deepseek-ai/dsh-patent-tools/figure/leader-geometry
 */

import type { GeoSegment } from './geometry.ts'

/**
 * 线段方向的归一化角度。
 * @param segment - 待量测的线段。
 * @returns 线段取向（度，`[0, 180)`）；零长线段按 0 处理。
 */
export function angleFromHorizontal(segment: GeoSegment): number {
  const degrees = (Math.atan2(segment.y2 - segment.y1, segment.x2 - segment.x1) * 180) / Math.PI
  return ((degrees % 180) + 180) % 180
}

/**
 * 线段方向与最近水平轴或垂直轴的夹角（0–45 度）。
 * @param angleDeg - {@link angleFromHorizontal} 的取向。
 * @returns 与 0°、90° 或 180° 中最近一条轴线的夹角。
 */
export function axisDeviationDeg(angleDeg: number): number {
  return Math.min(angleDeg, 180 - angleDeg, Math.abs(angleDeg - 90))
}

/**
 * 两条线段是否近平行（锐角方向差小于容差）。
 * @param a - 第一条线段。
 * @param b - 第二条线段。
 * @param toleranceDeg - 允许的方向差（度）。
 * @returns 方向差小于容差时 true。
 */
export function isNearParallel(a: GeoSegment, b: GeoSegment, toleranceDeg: number): boolean {
  const difference = Math.abs(angleFromHorizontal(a) - angleFromHorizontal(b))
  return Math.min(difference, 180 - difference) < toleranceDeg
}
