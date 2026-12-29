/**
 * Pure millimetre highlight-region helpers shared by the workbench Host and browser model.
 * @module @deepseek-ai/dsh-patent-workbench/figure-geometry
 */

import type {
  FigureIssueLocation,
  PdirGeometry,
  Point,
  Shape,
} from '@deepseek-ai/dsh-patent-core/workbench-types'

/** Padding applied around a geometry bounding box in PDIR millimetres. */
const GEOMETRY_REGION_PADDING_MM = 1.5
/** Minimum width or height of a non-empty geometry bounding box. */
const GEOMETRY_REGION_MIN_MM = 0.5

/** Round millimetre coordinates for stable DTO serialization. */
function roundMm(value: number): number {
  return Math.round(value * 1000) / 1000
}

/**
 * Extract the bounding points of one PDIR geometry shape.
 * @param shape - Geometry shape to bound.
 * @returns Point samples; path and raw shapes contribute none.
 */
export function shapePoints(shape: Shape): Point[] {
  switch (shape.kind) {
    case 'line':
      return [shape.from, shape.to]
    case 'polyline':
      return [...shape.points]
    case 'circle':
      return [
        { xMm: shape.center.xMm - shape.radiusMm, yMm: shape.center.yMm - shape.radiusMm },
        { xMm: shape.center.xMm + shape.radiusMm, yMm: shape.center.yMm + shape.radiusMm },
      ]
    case 'text':
      return [shape.origin]
    case 'path':
    case 'raw':
      return []
  }
}

/**
 * Convert collected points into a clamped millimetre highlight rectangle.
 * @param points - Geometry points that belong to the highlighted object.
 * @param widthMm - Canvas width in millimetres.
 * @param heightMm - Canvas height in millimetres.
 * @returns Clamped region, or undefined when no finite points exist.
 */
export function boundsRegion(
  points: readonly Point[],
  widthMm: number,
  heightMm: number,
): FigureIssueLocation['region'] | undefined {
  if (points.length === 0) return undefined
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const point of points) {
    minX = Math.min(minX, point.xMm)
    minY = Math.min(minY, point.yMm)
    maxX = Math.max(maxX, point.xMm)
    maxY = Math.max(maxY, point.yMm)
  }
  if (![minX, minY, maxX, maxY].every(Number.isFinite)) return undefined
  const xMm = Math.max(0, minX - GEOMETRY_REGION_PADDING_MM)
  const yMm = Math.max(0, minY - GEOMETRY_REGION_PADDING_MM)
  const right = Math.min(widthMm, maxX + GEOMETRY_REGION_PADDING_MM)
  const bottom = Math.min(heightMm, maxY + GEOMETRY_REGION_PADDING_MM)
  return {
    xMm: roundMm(xMm),
    yMm: roundMm(yMm),
    widthMm: roundMm(Math.max(GEOMETRY_REGION_MIN_MM, right - xMm)),
    heightMm: roundMm(Math.max(GEOMETRY_REGION_MIN_MM, bottom - yMm)),
  }
}

/**
 * Compute the highlight rectangle of one PDIR component from geometry elements and anchors.
 * @param geometry - PDIR geometry canvas.
 * @param componentId - Component identifier to locate.
 * @param viewId - Optional view filter; omitted searches every view.
 * @returns Clamped region, or undefined when the component has no drawable geometry.
 */
export function componentRegion(
  geometry: PdirGeometry,
  componentId: string,
  viewId?: string,
): FigureIssueLocation['region'] | undefined {
  const points: Point[] = []
  const owned = geometry.elements.filter(element =>
    element.owner.kind === 'component'
    && String(element.owner.id) === componentId
    && (viewId === undefined || element.viewId === undefined || String(element.viewId) === viewId))
  const visible = owned.filter(element => element.role !== 'leader' && element.role !== 'numeral')
  for (const element of visible.length > 0 ? visible : owned) points.push(...shapePoints(element.shape))
  for (const anchor of geometry.anchors) {
    if (String(anchor.componentId) === componentId && (viewId === undefined || String(anchor.viewId) === viewId)) {
      points.push(anchor.point)
    }
  }
  return boundsRegion(points, geometry.widthMm, geometry.heightMm)
}
