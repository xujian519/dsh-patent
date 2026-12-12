/**
 * 引线端子的唯一求解实现。
 *
 * 端子按材料区域选择：涂黑材料优先用 `blackened` 规则，局部材料厚度不超过
 * `thinWallMaxMm` 时用 `thinWall` 规则，其余用 `default`；规则缺省时用体例的
 * `fallback`。圆点要求圆心落在材料上且不在空腔内，箭头要求箭尖落在材料上、
 * 箭尾离开材料（方向不能反），两者都不得压住其它零件的轮廓或标号文字。
 *
 * 材料厚度取锚点到最近边界的距离：内部点按两倍最近距离估算；落在轮廓或孔边
 * 上的点沿内法向量投射到对侧边界，取射线距离。该估算只用于端子选型，不写回
 * PDIR-G 的几何。
 * @module @deepseek-ai/dsh-patent-tools/figure/primitives/terminal
 */

import type { Point } from '@deepseek-ai/dsh-patent-core'
import { insideRegion } from './material-region.ts'
import {
  pointSegmentDistance,
  raySegmentIntersection,
  ringSegments,
  segmentsIntersect,
} from './geometry.ts'
import { FigureSolverError } from './solver-error.ts'
import type { TerminalMetrics, TerminalRule, TerminalStyle } from './drawing-style.ts'

/** 端点对表示的材料边界线段（与 `geometry.ts` 的线段同一口径）。 */
export type TerminalSegment = {
  readonly x1: number
  readonly y1: number
  readonly x2: number
  readonly y2: number
}

/** 图面矩形；用于避让标号文字。 */
export type TerminalRect = {
  readonly minX: number
  readonly minY: number
  readonly maxX: number
  readonly maxY: number
}

/** 端子所在材料区域；边界按毫米坐标给出。 */
export type TerminalMaterial = {
  /** 材料外轮廓（隐式闭合）。 */
  readonly outline: readonly (readonly [number, number])[]
  /** 孔环（隐式闭合）；孔内是空腔，不是材料。 */
  readonly holes?: readonly (readonly (readonly [number, number])[])[]
  /** 材料是否被涂黑（剖面填充）。 */
  readonly blackened: boolean
}

/** 引线方向：由锚点指向标号的单位向量，箭头的箭尾沿该方向。 */
export type TerminalDirection = {
  readonly x: number
  readonly y: number
}

/** 端子求解请求。 */
export type TerminalRequest = {
  /** 图型端子规则；缺省时只用体例的 `fallback`。 */
  readonly rule?: TerminalRule
  /** 图型未声明规则时使用的端子样式。 */
  readonly fallback: TerminalStyle
  /** 端子尺寸（毫米）。 */
  readonly metrics: TerminalMetrics
  /** 引线端点（图面毫米）。 */
  readonly anchor: Point
  /** 锚点所在材料区域。 */
  readonly material: TerminalMaterial
  /** 锚点指向标号的方向。 */
  readonly direction: TerminalDirection
  /** 需要避让的标号文字框。 */
  readonly labelRects: readonly TerminalRect[]
  /** 需要避让的其它零件轮廓线段。 */
  readonly obstacles: readonly TerminalSegment[]
}

/** 端子几何；`none` 表示引线止于锚点、不画端子。 */
export type TerminalGeometry =
  | { readonly kind: 'none' }
  | { readonly kind: 'dot'; readonly center: Point; readonly radiusMm: number }
  | {
    readonly kind: 'arrow'
    readonly tip: Point
    readonly baseLeft: Point
    readonly baseRight: Point
  }

/** 端子检查失败类别；运行期列表供布局映射在 PDIR-G 边界校验分类。 */
export const TERMINAL_FINDING_CODES = [
  'terminal-outside-material',
  'terminal-in-cavity',
  'terminal-over-outline',
  'terminal-over-label',
  'arrow-reversed',
] as const

/** 端子检查失败类别。 */
export type TerminalFindingCode = (typeof TERMINAL_FINDING_CODES)[number]

/** 一条端子检查失败；消息面向调用方，说明改哪一个点或方向。 */
export type TerminalFinding = {
  readonly code: TerminalFindingCode
  readonly message: string
}

/** 端子求解结果；`failed` 仍需交付阻断，几何保留供调用方定位问题。 */
export type TerminalResult = {
  readonly style: TerminalStyle
  readonly status: 'passed' | 'failed' | 'not_applicable'
  /** 用于选型的局部材料厚度（毫米）；`none` 时为 0。 */
  readonly thicknessMm: number
  readonly geometry: TerminalGeometry
  readonly findings: readonly TerminalFinding[]
}

/** 与轮廓边的最短距离不超过该值时视为落在材料边界上（毫米）。 */
const BOUNDARY_EPSILON_MM = 1e-9

/** 从边界点向内试探内法向量的偏移量（毫米）。 */
const INWARD_PROBE_MM = 0.01

/**
 * 抛出一个布局不合法错误。
 * @param message - 具体违反项。
 * @throws FigureSolverError 总是抛出。
 */
function invalid(message: string): never {
  throw new FigureSolverError('layout-invalid', message)
}

/**
 * 校验端子尺寸。
 * @param metrics - 端子尺寸（毫米）。
 * @throws FigureSolverError 任一项不是正有限数时。
 */
function assertMetrics(metrics: TerminalMetrics): void {
  for (const [name, value] of Object.entries(metrics)) {
    if (!Number.isFinite(value) || value <= 0) invalid(`端子尺寸 ${name} 必须是正有限数：${String(value)}`)
  }
}

/**
 * 校验并单位化引线方向。
 * @param direction - 由锚点指向标号的方向。
 * @returns 单位向量。
 * @throws FigureSolverError 方向非有限或长度为零时。
 */
function unitDirection(direction: TerminalDirection): readonly [number, number] {
  if (!Number.isFinite(direction.x) || !Number.isFinite(direction.y)) {
    invalid('端子方向必须是有限数')
  }
  const length = Math.hypot(direction.x, direction.y)
  if (length === 0) invalid('端子方向不能为零向量')
  return [direction.x / length, direction.y / length]
}

/**
 * 材料区域的全部边界线段（外轮廓与孔环）。
 * @param material - 材料区域。
 * @returns 线段列表。
 */
function boundarySegments(material: TerminalMaterial): TerminalSegment[] {
  return [
    ...ringSegments(material.outline),
    ...(material.holes ?? []).flatMap(ringSegments),
  ]
}

/**
 * 取离点最近的边界线段。
 * @param point - 图面点。
 * @param segments - 边界线段。
 * @returns 最近距离与线段；没有线段时为 undefined。
 */
function nearestBoundary(
  point: readonly [number, number],
  segments: readonly TerminalSegment[],
): { readonly distance: number; readonly segment: TerminalSegment } | undefined {
  let nearest: { distance: number; segment: TerminalSegment } | undefined
  for (const segment of segments) {
    const distance = pointSegmentDistance(point, segment)
    if (nearest === undefined || distance < nearest.distance) nearest = { distance, segment }
  }
  return nearest
}

/**
 * 点是否严格落在某个孔内（孔边不算孔内）。
 * @param point - 图面点。
 * @param material - 材料区域。
 * @returns 落在任一孔内时为 true。
 */
function inCavity(point: readonly [number, number], material: TerminalMaterial): boolean {
  return (material.holes ?? []).some(hole => insideRegion(point, { outline: hole }))
}

/**
 * 点是否落在材料上：材料内部或轮廓/孔边上。
 * @param point - 图面点。
 * @param material - 材料区域。
 * @param boundaryDistance - 点到最近边界的距离。
 * @returns 落在材料上时为 true。
 */
function onMaterial(
  point: readonly [number, number],
  material: TerminalMaterial,
  boundaryDistance: number,
): boolean {
  return boundaryDistance <= BOUNDARY_EPSILON_MM || insideRegion(point, material)
}

/**
 * 取边界点指向材料内部的内法向量。
 * @param point - 落在边界上的点。
 * @param segment - 最近的边界线段。
 * @param material - 材料区域。
 * @returns 单位内法向量；两侧都不在材料内时为 undefined。
 */
function inwardNormal(
  point: readonly [number, number],
  segment: TerminalSegment,
  material: TerminalMaterial,
): readonly [number, number] | undefined {
  const dx = segment.x2 - segment.x1
  const dy = segment.y2 - segment.y1
  const length = Math.hypot(dx, dy)
  if (length === 0) return undefined
  const normals: readonly (readonly [number, number])[] = [
    [-dy / length, dx / length],
    [dy / length, -dx / length],
  ]
  for (const normal of normals) {
    const probe: [number, number] = [
      point[0] + normal[0] * INWARD_PROBE_MM,
      point[1] + normal[1] * INWARD_PROBE_MM,
    ]
    if (insideRegion(probe, material)) return normal
  }
  return undefined
}

/**
 * 估算锚点处的局部材料厚度（毫米）。
 *
 * 内部点取两倍最近边界距离；边界点沿内法向量投射到对侧边界，取第一个正交点
 * 的距离。点不在材料上、法向量退化或厚度小于试探偏移时返回 0。
 * @param anchor - 锚点（图面毫米）。
 * @param material - 锚点所在材料区域。
 * @returns 局部材料厚度；无法判定时为 0。
 */
export function materialThicknessMm(anchor: Point, material: TerminalMaterial): number {
  const point: [number, number] = [anchor.xMm, anchor.yMm]
  const segments = boundarySegments(material)
  const nearest = nearestBoundary(point, segments)
  if (nearest === undefined) return 0
  if (nearest.distance > BOUNDARY_EPSILON_MM) {
    return insideRegion(point, material) ? nearest.distance * 2 : 0
  }
  const normal = inwardNormal(point, nearest.segment, material)
  if (normal === undefined) return 0
  let thickness = 0
  for (const segment of segments) {
    const t = raySegmentIntersection(point, normal, segment)
    if (t === undefined || t <= INWARD_PROBE_MM) continue
    thickness = thickness === 0 ? t : Math.min(thickness, t)
  }
  return thickness
}

/**
 * 按材料状态与厚度选择端子样式。
 * @param request - 端子求解请求。
 * @param thicknessMm - 局部材料厚度。
 * @returns 涂黑规则、薄壁规则或缺省样式。
 */
function chooseStyle(request: TerminalRequest, thicknessMm: number): TerminalStyle {
  const rule = request.rule
  if (rule === undefined) return request.fallback
  if (request.material.blackened && rule.blackened !== undefined) return rule.blackened
  if (
    rule.thinWall !== undefined
    && rule.thinWallMaxMm !== undefined
    && thicknessMm <= rule.thinWallMaxMm
  ) return rule.thinWall
  return rule.default
}

/**
 * 圆点与矩形是否重叠。
 * @param center - 圆心。
 * @param radiusMm - 半径。
 * @param rect - 矩形。
 * @returns 有重叠时为 true。
 */
function circleHitsRect(center: Point, radiusMm: number, rect: TerminalRect): boolean {
  const x = Math.max(rect.minX, Math.min(center.xMm, rect.maxX))
  const y = Math.max(rect.minY, Math.min(center.yMm, rect.maxY))
  return Math.hypot(center.xMm - x, center.yMm - y) <= radiusMm
}

/**
 * 点是否落在三角形内（含边）。
 * @param point - 图面点。
 * @param a - 三角形顶点。
 * @param b - 三角形顶点。
 * @param c - 三角形顶点。
 * @returns 落在三角形内时为 true。
 */
function pointInTriangle(point: Point, a: Point, b: Point, c: Point): boolean {
  const side = (from: Point, to: Point): number =>
    (to.xMm - from.xMm) * (point.yMm - from.yMm) - (to.yMm - from.yMm) * (point.xMm - from.xMm)
  const ab = side(a, b)
  const bc = side(b, c)
  const ca = side(c, a)
  return (ab >= 0 && bc >= 0 && ca >= 0) || (ab <= 0 && bc <= 0 && ca <= 0)
}

/**
 * 三角形的三条边。
 * @param a - 顶点。
 * @param b - 顶点。
 * @param c - 顶点。
 * @returns 三条线段。
 */
function triangleEdges(a: Point, b: Point, c: Point): TerminalSegment[] {
  return [
    { x1: a.xMm, y1: a.yMm, x2: b.xMm, y2: b.yMm },
    { x1: b.xMm, y1: b.yMm, x2: c.xMm, y2: c.yMm },
    { x1: c.xMm, y1: c.yMm, x2: a.xMm, y2: a.yMm },
  ]
}

/**
 * 三角形与线段是否接触。
 * @param a - 三角形顶点。
 * @param b - 三角形顶点。
 * @param c - 三角形顶点。
 * @param segment - 目标线段。
 * @returns 边相交或线段端点在三角形内时为 true。
 */
function triangleHitsSegment(a: Point, b: Point, c: Point, segment: TerminalSegment): boolean {
  const edges = triangleEdges(a, b, c)
  if (edges.some(edge => segmentsIntersect(edge, segment))) return true
  // 没有边相交时线段与三角形同侧：两端都在内才算整段落在箭头里。
  return pointInTriangle({ xMm: segment.x1, yMm: segment.y1 }, a, b, c)
    && pointInTriangle({ xMm: segment.x2, yMm: segment.y2 }, a, b, c)
}

/**
 * 点是否落在矩形内（含边）。
 * @param point - 图面点。
 * @param rect - 矩形。
 * @returns 落在矩形内时为 true。
 */
function pointInRect(point: Point, rect: TerminalRect): boolean {
  return point.xMm >= rect.minX && point.xMm <= rect.maxX
    && point.yMm >= rect.minY && point.yMm <= rect.maxY
}

/**
 * 三角形与矩形是否重叠。
 * @param a - 三角形顶点。
 * @param b - 三角形顶点。
 * @param c - 三角形顶点。
 * @param rect - 矩形。
 * @returns 顶点落入对方或边相交时为 true。
 */
function triangleHitsRect(a: Point, b: Point, c: Point, rect: TerminalRect): boolean {
  const corners: Point[] = [
    { xMm: rect.minX, yMm: rect.minY },
    { xMm: rect.maxX, yMm: rect.minY },
    { xMm: rect.maxX, yMm: rect.maxY },
    { xMm: rect.minX, yMm: rect.maxY },
  ]
  if (corners.some(corner => pointInTriangle(corner, a, b, c))) return true
  if ([a, b, c].some(vertex => pointInRect(vertex, rect))) return true
  const edges: TerminalSegment[] = [
    { x1: rect.minX, y1: rect.minY, x2: rect.maxX, y2: rect.minY },
    { x1: rect.maxX, y1: rect.minY, x2: rect.maxX, y2: rect.maxY },
    { x1: rect.maxX, y1: rect.maxY, x2: rect.minX, y2: rect.maxY },
    { x1: rect.minX, y1: rect.maxY, x2: rect.minX, y2: rect.minY },
  ]
  return edges.some(edge => triangleHitsSegment(a, b, c, edge))
}

/**
 * 记录一条端子失败项；每个类别在一次求解里最多出现一次。
 * @param findings - 已收集的失败项。
 * @param code - 本次失败类别。
 * @param message - 面向调用方的消息。
 */
function addFinding(
  findings: TerminalFinding[],
  code: TerminalFindingCode,
  message: string,
): void {
  findings.push({ code, message })
}

/**
 * 求解一条引线的端子。
 *
 * 先按材料状态与厚度选型；`none` 返回 `not_applicable`，圆点与箭头分别做材料、
 * 空腔、方向、其它轮廓与标号文字检查。失败不抛错：调用方据 `status` 阻断交付，
 * 并保留几何用于定位。
 * @param request - 端子求解请求。
 * @returns 端子样式、状态、厚度、几何与失败项。
 * @throws FigureSolverError 端子尺寸或方向非法时。
 */
export function solveTerminal(request: TerminalRequest): TerminalResult {
  assertMetrics(request.metrics)
  const [unitX, unitY] = unitDirection(request.direction)
  const thicknessMm = materialThicknessMm(request.anchor, request.material)
  const style = chooseStyle(request, thicknessMm)
  if (style === 'none') {
    return {
      style,
      status: 'not_applicable',
      thicknessMm,
      geometry: { kind: 'none' },
      findings: [],
    }
  }

  const findings: TerminalFinding[] = []
  const anchor: [number, number] = [request.anchor.xMm, request.anchor.yMm]
  const segments = boundarySegments(request.material)
  const nearest = nearestBoundary(anchor, segments)
  const boundaryDistance = nearest === undefined ? Number.POSITIVE_INFINITY : nearest.distance
  if (inCavity(anchor, request.material)) {
    addFinding(findings, 'terminal-in-cavity', '端子落在空腔或孔内：请把引线端点移到材料上')
  } else if (!onMaterial(anchor, request.material, boundaryDistance)) {
    addFinding(findings, 'terminal-outside-material', '端子落在材料区域之外：请把引线端点移到目标零件上')
  }

  if (style === 'dot') {
    const radiusMm = request.metrics.dotDiameterMm / 2
    const center: Point = { xMm: anchor[0], yMm: anchor[1] }
    if (request.obstacles.some(segment => pointSegmentDistance(anchor, segment) < radiusMm)) {
      addFinding(findings, 'terminal-over-outline', '圆点压到其它零件的轮廓：请换一个锚点或缩小圆点')
    }
    if (request.labelRects.some(rect => circleHitsRect(center, radiusMm, rect))) {
      addFinding(findings, 'terminal-over-label', '圆点与标号文字重叠：请把标号移开或换一个锚点')
    }
    return {
      style,
      status: findings.length === 0 ? 'passed' : 'failed',
      thicknessMm,
      geometry: { kind: 'dot', center, radiusMm },
      findings,
    }
  }

  const tip: Point = { xMm: anchor[0], yMm: anchor[1] }
  const baseCenter: Point = {
    xMm: anchor[0] + unitX * request.metrics.arrowLengthMm,
    yMm: anchor[1] + unitY * request.metrics.arrowLengthMm,
  }
  const halfWidth = request.metrics.arrowWidthMm / 2
  const perpendicular: readonly [number, number] = [-unitY, unitX]
  const baseLeft: Point = {
    xMm: baseCenter.xMm + perpendicular[0] * halfWidth,
    yMm: baseCenter.yMm + perpendicular[1] * halfWidth,
  }
  const baseRight: Point = {
    xMm: baseCenter.xMm - perpendicular[0] * halfWidth,
    yMm: baseCenter.yMm - perpendicular[1] * halfWidth,
  }
  if (insideRegion([baseCenter.xMm, baseCenter.yMm], request.material)) {
    addFinding(findings, 'arrow-reversed', '箭头方向反了：箭尾仍落在材料内，请让箭头指向零件轮廓')
  }
  if (request.obstacles.some(segment => triangleHitsSegment(tip, baseLeft, baseRight, segment))) {
    addFinding(findings, 'terminal-over-outline', '箭头压到其它零件的轮廓：请换一个锚点或缩短箭头')
  }
  if (request.labelRects.some(rect => triangleHitsRect(tip, baseLeft, baseRight, rect))) {
    addFinding(findings, 'terminal-over-label', '箭头与标号文字重叠：请把标号移开或换一个锚点')
  }
  return {
    style,
    status: findings.length === 0 ? 'passed' : 'failed',
    thicknessMm,
    geometry: { kind: 'arrow', tip, baseLeft, baseRight },
    findings,
  }
}
