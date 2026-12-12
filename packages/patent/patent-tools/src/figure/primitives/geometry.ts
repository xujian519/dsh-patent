/**
 * 附图几何原语：叉积、落段、线段相交与点线距。
 *
 * 引线放置（`leader-line`）与渲染复核（`render-check-findings`）共用同一套判定，
 * 避免修一处交线判定而不带动另一处。包围盒统一用
 * {@link boundsOfPoints}（`mm-primitives.ts`）。
 * @module @deepseek-ai/dsh-patent-tools/figure/primitives/geometry
 */

/** 二维点（毫米或 SVG 用户单位）。 */
export type GeoPoint = readonly [number, number]

/** 端点对表示的有向线段。 */
export type GeoSegment = {
  readonly x1: number
  readonly y1: number
  readonly x2: number
  readonly y2: number
}

/**
 * 闭合多边形的边界线段。
 * @param ring - 隐式闭合的顶点序列。
 * @returns 逐边线段；空数组返回空。
 */
export function ringSegments(ring: readonly GeoPoint[]): GeoSegment[] {
  const segments: GeoSegment[] = []
  for (let index = 0; index < ring.length; index += 1) {
    // 索引由同一数组长度取模得到，顶点必然存在；闭包按段配对。
    const from = ring[index] as GeoPoint
    const to = ring[(index + 1) % ring.length] as GeoPoint
    segments.push({ x1: from[0], y1: from[1], x2: to[0], y2: to[1] })
  }
  return segments
}

/**
 * 点在有向直线 `from→to` 的哪一侧（叉积符号）。
 * @param from - 直线起点。
 * @param to - 直线终点。
 * @param point - 待判定点。
 * @returns 有向面积的两倍：>0 左侧、<0 右侧、=0 共线。
 */
export function sideOf(from: GeoPoint, to: GeoPoint, point: GeoPoint): number {
  return (to[0] - from[0]) * (point[1] - from[1]) - (to[1] - from[1]) * (point[0] - from[0])
}

/**
 * 点是否落在线段上（共线且落在两端之间，含端点）。
 * @param point - 待判定点。
 * @param segment - 线段。
 * @returns 落在段上时为 true。
 */
export function onSegment(point: GeoPoint, segment: GeoSegment): boolean {
  return sideOf([segment.x1, segment.y1], [segment.x2, segment.y2], point) === 0
    && point[0] >= Math.min(segment.x1, segment.x2) && point[0] <= Math.max(segment.x1, segment.x2)
    && point[1] >= Math.min(segment.y1, segment.y2) && point[1] <= Math.max(segment.y1, segment.y2)
}

/**
 * 两线段是否相交（含端点接触与共线重叠）。
 * @param a - 第一条线段。
 * @param b - 第二条线段。
 * @returns 相交时为 true。
 */
export function segmentsIntersect(a: GeoSegment, b: GeoSegment): boolean {
  const a1: GeoPoint = [a.x1, a.y1]
  const a2: GeoPoint = [a.x2, a.y2]
  const b1: GeoPoint = [b.x1, b.y1]
  const b2: GeoPoint = [b.x2, b.y2]
  const d1 = sideOf(a1, a2, b1)
  const d2 = sideOf(a1, a2, b2)
  const d3 = sideOf(b1, b2, a1)
  const d4 = sideOf(b1, b2, a2)
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true
  return onSegment(b1, a) || onSegment(b2, a) || onSegment(a1, b) || onSegment(a2, b)
}

/**
 * 两线段是否真正交叉（引线复核用）。
 *
 * 端点相接与 T 形相接不算交叉：前者是两条引线从同一点出发，后者是一条引线止于
 * 另一条线的中段，都说明不了「两条线互相穿过」。共线重叠算交叉——两条引线压在
 * 同一段上同样读不出各自指向。端点判定带容差，避免坐标舍入把相接判成交叉。
 * @param a - 第一条线段。
 * @param b - 第二条线段。
 * @param epsilonMm - 端点与直线距离的容差（毫米），默认 0.01。
 * @returns 严格交叉或共线重叠时为 true。
 */
export function segmentsCrossProperly(a: GeoSegment, b: GeoSegment, epsilonMm = 0.01): boolean {
  const lengthA = Math.hypot(a.x2 - a.x1, a.y2 - a.y1)
  const lengthB = Math.hypot(b.x2 - b.x1, b.y2 - b.y1)
  // 零长度线段只是点，不构成交叉。
  if (lengthA <= epsilonMm || lengthB <= epsilonMm) return false
  const a1: GeoPoint = [a.x1, a.y1]
  const a2: GeoPoint = [a.x2, a.y2]
  const b1: GeoPoint = [b.x1, b.y1]
  const b2: GeoPoint = [b.x2, b.y2]
  // 有向面积除以线段长度即端点到另一条直线的带符号垂距。
  const sideB1 = sideOf(a1, a2, b1) / lengthA
  const sideB2 = sideOf(a1, a2, b2) / lengthA
  const sideA1 = sideOf(b1, b2, a1) / lengthB
  const sideA2 = sideOf(b1, b2, a2) / lengthB
  if (
    ((sideB1 > epsilonMm && sideB2 < -epsilonMm) || (sideB1 < -epsilonMm && sideB2 > epsilonMm))
    && ((sideA1 > epsilonMm && sideA2 < -epsilonMm) || (sideA1 < -epsilonMm && sideA2 > epsilonMm))
  ) return true
  const collinear = Math.abs(sideB1) <= epsilonMm && Math.abs(sideB2) <= epsilonMm
    && Math.abs(sideA1) <= epsilonMm && Math.abs(sideA2) <= epsilonMm
  if (!collinear) return false
  // 共线时投影到较长的坐标轴上，重叠长度超过容差才算压在同一段上。
  const useX = Math.abs(a.x2 - a.x1) >= Math.abs(a.y2 - a.y1)
  const aMin = useX ? Math.min(a.x1, a.x2) : Math.min(a.y1, a.y2)
  const aMax = useX ? Math.max(a.x1, a.x2) : Math.max(a.y1, a.y2)
  const bMin = useX ? Math.min(b.x1, b.x2) : Math.min(b.y1, b.y2)
  const bMax = useX ? Math.max(b.x1, b.x2) : Math.max(b.y1, b.y2)
  return Math.min(aMax, bMax) - Math.max(aMin, bMin) > epsilonMm
}

/**
 * 点到线段的最短距离。
 * @param point - 待测点。
 * @param segment - 线段。
 * @returns 最短距离（与坐标同单位）；点落在线段上时为 0。
 */
export function pointSegmentDistance(point: GeoPoint, segment: GeoSegment): number {
  const dx = segment.x2 - segment.x1
  const dy = segment.y2 - segment.y1
  const lengthSquared = dx * dx + dy * dy
  const t = lengthSquared === 0
    ? 0
    : Math.max(0, Math.min(1, ((point[0] - segment.x1) * dx + (point[1] - segment.y1) * dy) / lengthSquared))
  return Math.hypot(point[0] - (segment.x1 + dx * t), point[1] - (segment.y1 + dy * t))
}

/**
 * 两线段的最短距离。
 *
 * 相交时为 0；否则取四个端点到对侧线段的最短距离。用于「引线走廊」这类
 * 按距离剔除图元的情形（剖面线避让、文字净距）。
 * @param a - 第一条线段。
 * @param b - 第二条线段。
 * @returns 最短距离（与坐标同单位）。
 */
export function segmentDistance(a: GeoSegment, b: GeoSegment): number {
  if (segmentsIntersect(a, b)) return 0
  return Math.min(
    pointSegmentDistance([a.x1, a.y1], b),
    pointSegmentDistance([a.x2, a.y2], b),
    pointSegmentDistance([b.x1, b.y1], a),
    pointSegmentDistance([b.x2, b.y2], a),
  )
}

/** GB/T 4457.4 细点划线的长划、间隔与点长（毫米）。 */
const DASH_DOT_PATTERN_MM: readonly number[] = [8, 2, 0.4, 2]

/** 短于该长度的剩余段不画（毫米），避免端点上的浮点噪声成段。 */
const MIN_DASH_SEGMENT_MM = 1e-9

/**
 * 细点划线分段：长划—间隔—点—间隔循环，末段按剩余长度截断。
 *
 * 剖面图的中心线与结构线稿声明的中心线共用这一条绘制规则：中心线是细点划线，
 * 用长划/点分段画出来，阅读器是否有 dasharray 支持不影响线型。
 * @param from - 起点。
 * @param to - 终点。
 * @returns 沿线的线段序列（不含间隙）。
 */
export function dashDotSegments(from: GeoPoint, to: GeoPoint): GeoSegment[] {
  const dx = to[0] - from[0]
  const dy = to[1] - from[1]
  const total = Math.hypot(dx, dy)
  /* v8 ignore next -- callers reject coincident endpoints before segmenting; this guards float noise */
  if (total <= MIN_DASH_SEGMENT_MM) return []
  const unit: GeoPoint = [dx / total, dy / total]
  const at = (distance: number): GeoPoint => [from[0] + unit[0] * distance, from[1] + unit[1] * distance]
  const segments: GeoSegment[] = []
  let cursor = 0
  for (let index = 0; cursor < total; index += 1) {
    const length = DASH_DOT_PATTERN_MM[index % DASH_DOT_PATTERN_MM.length] as number
    const end = Math.min(cursor + length, total)
    // 长划与点都画细实线；间隔不画。下标 0、2 是画线位。
    if (index % 2 === 0 && end - cursor > MIN_DASH_SEGMENT_MM) {
      const start = at(cursor)
      const stop = at(end)
      segments.push({ x1: start[0], y1: start[1], x2: stop[0], y2: stop[1] })
    }
    cursor = end
  }
  return segments
}

/**
 * 射线与线段的交点参数。
 *
 * 射线为 `origin + t · direction`（t > 0），线段为 `a + u · (b - a)`（0 ≤ u ≤ 1）。
 * 用于从节点中心沿候选方向求真实轮廓边上的锚点：斜边形状的包围盒角点落在
 * 轮廓之外，直接用作引线起点会让引线悬空。
 * @param origin - 射线起点。
 * @param direction - 射线方向（无须单位化）。
 * @param segment - 目标线段。
 * @returns 沿 direction 的参数 t（> 0）；平行、共线或交点在线段外时 undefined。
 */
export function raySegmentIntersection(
  origin: GeoPoint,
  direction: GeoPoint,
  segment: GeoSegment,
): number | undefined {
  const edgeX = segment.x2 - segment.x1
  const edgeY = segment.y2 - segment.y1
  const denominator = direction[0] * edgeY - direction[1] * edgeX
  if (denominator === 0) return undefined
  const offsetX = segment.x1 - origin[0]
  const offsetY = segment.y1 - origin[1]
  const t = (offsetX * edgeY - offsetY * edgeX) / denominator
  const u = (offsetX * direction[1] - offsetY * direction[0]) / denominator
  if (t <= 0 || u < 0 || u > 1) return undefined
  return t
}

/**
 * 点在多边形内判定（射线穿越，even-odd）。
 * @param point - 待判定的点。
 * @param polygon - 闭合多边形（隐式闭合）。
 * @returns 点严格落在多边形内部时为 true（落在边界上的判定不确定）。
 */
export function pointInPolygon(point: readonly [number, number], polygon: readonly (readonly [number, number])[]): boolean {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const current = polygon[i] as readonly [number, number]
    const previous = polygon[j] as readonly [number, number]
    if ((current[1] > point[1]) === (previous[1] > point[1])) continue
    const crossingX = current[0] + ((point[1] - current[1]) / (previous[1] - current[1])) * (previous[0] - current[0])
    if (point[0] < crossingX) inside = !inside
  }
  return inside
}
