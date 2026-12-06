/**
 * 材料区域归属：把零件的闭合外轮廓减去孔环，判断一个图面点是否落在材料上。
 *
 * 两个调用点共用同一套点—多边形判定：`sections.source` 的区域锚点要求点严格落在材料内部
 * （{@link insideRegion}）；剖视图的显式引线起点允许落在轮廓或孔边上（引线本就
 * 起自零件表面），但必须唯一属于一个零件（{@link locateMaterialRegion}）。
 *
 * 锚点与区域的配对（{@link matchRegions}）也在这里：Solver 与剖切来源共用同一套
 * 「一个锚点认领一个区域」规则，返回失败原因而不是直接抛错，调用方按自己的错误码翻译。
 * @module @deepseek-ai/dsh-patent-tools/figure/material-region
 */

import { pointInPolygon } from './freecad-section-geometry.ts'
import { pointSegmentDistance } from './geometry.ts'

/** 可判定材料归属的区域形状：外轮廓与可选孔环（图面毫米坐标）。 */
export type RegionShape = {
  /** 材料外轮廓（隐式闭合）。 */
  readonly outline: readonly (readonly [number, number])[]
  /** 孔环（隐式闭合）；缺省表示无孔。 */
  readonly holes?: readonly (readonly (readonly [number, number])[])[]
}

/** 材料区域：外轮廓与孔环（图面毫米坐标）。 */
export type MaterialRegion = RegionShape & {
  /** 孔环（隐式闭合）；材料区域按定义带孔列表。 */
  readonly holes: readonly (readonly (readonly [number, number])[])[]
}

/** 边界判定容差（毫米）：与轮廓边的最短距离不大于它即视为落在轮廓上。 */
const BOUNDARY_EPSILON_MM = 1e-9

/**
 * 点是否严格落在材料区域内（轮廓内且不在孔内）。
 * @param point - 图面毫米坐标点。
 * @param region - 材料区域。
 * @returns 落在材料内部时为 true；落在轮廓或孔边上时为 false。
 */
export function insideRegion(point: readonly [number, number], region: RegionShape): boolean {
  if (!pointInPolygon(point, region.outline)) return false
  return !(region.holes ?? []).some(hole => pointInPolygon(point, hole))
}

/**
 * 引线起点的区域归属结果。
 *
 * `material` 是唯一可用的归属；`hole` 表示点落在某些零件的孔内（孔里没有材料）；
 * `outside` 表示不在任何零件轮廓内；`ambiguous` 表示同时属于多个零件（轮廓重叠或共边）。
 */
export type MaterialRegionLocation =
  | { readonly kind: 'material'; readonly index: number }
  | { readonly kind: 'hole'; readonly indexes: readonly number[] }
  | { readonly kind: 'outside' }
  | { readonly kind: 'ambiguous'; readonly indexes: readonly number[] }

/**
 * 解析一个点唯一所属的材料区域：轮廓边与孔边都算材料边界。
 *
 * 引线起点常落在零件表面（轮廓边）上；孔边同样是材料边界。严格按射线法判内外会把
 * 边界点判到区域外或孔内，故先单独识别边界。
 * @param point - 图面毫米坐标点。
 * @param regions - 与零件同序的材料区域。
 * @returns 唯一归属、孔内、区域外或跨多个区域。
 */
export function locateMaterialRegion(
  point: readonly [number, number],
  regions: readonly RegionShape[],
): MaterialRegionLocation {
  const outlineHits: { readonly index: number; readonly inHole: boolean }[] = []
  regions.forEach((region, index) => {
    if (!pointInPolygon(point, region.outline) && !onPolygonBoundary(point, region.outline)) return
    const inHole = (region.holes ?? []).some(hole => pointInPolygon(point, hole) && !onPolygonBoundary(point, hole))
    outlineHits.push({ index, inHole })
  })
  const material = outlineHits.filter(hit => !hit.inHole)
  if (material.length === 1) return { kind: 'material', index: (material[0] as { index: number }).index }
  if (material.length > 1) return { kind: 'ambiguous', indexes: material.map(hit => hit.index) }
  if (outlineHits.length > 0) return { kind: 'hole', indexes: outlineHits.map(hit => hit.index) }
  return { kind: 'outside' }
}

/** 锚点与区域配对失败的原因；调用方按自己的错误码翻译。 */
export type RegionMatchFailure =
  | { readonly kind: 'count'; readonly regionCount: number; readonly anchorCount: number }
  | { readonly kind: 'outside'; readonly anchorIndex: number; readonly anchor: readonly [number, number] }
  | { readonly kind: 'ambiguous'; readonly anchorIndex: number; readonly regionPositions: readonly number[] }
  | { readonly kind: 'claimed'; readonly regionPosition: number; readonly firstAnchorIndex: number; readonly anchorIndex: number }

/** 锚点与区域配对的结果；失败时按位置（0 起）指回输入，不依赖区域的业务序号。 */
export type RegionMatchResult<Region extends RegionShape> =
  | { readonly ok: true; readonly matches: readonly Region[] }
  | { readonly ok: false; readonly failure: RegionMatchFailure }

/**
 * 按锚点把区域与调用项配成一对一。
 *
 * 每个锚点必须严格落在唯一一个区域的材料内（孔内不算），且一个区域只能被一个锚点
 * 认领。区域顺序由外部几何决定，不能按序号配对；锚点落错区域是当场可判的。
 * @param regions - 待认领的区域。
 * @param anchors - 与调用项同序的锚点（图面毫米坐标）。
 * @returns 与 `anchors` 同序的区域，或失败原因。
 */
export function matchRegions<Region extends RegionShape>(
  regions: readonly Region[],
  anchors: readonly (readonly [number, number])[],
): RegionMatchResult<Region> {
  if (regions.length !== anchors.length) {
    return { ok: false, failure: { kind: 'count', regionCount: regions.length, anchorCount: anchors.length } }
  }
  const claimed = new Map<number, number>()
  const matches: Region[] = []
  for (const [anchorIndex, anchor] of anchors.entries()) {
    const found = regions.flatMap((region, position) => insideRegion(anchor, region) ? [position] : [])
    if (found.length === 0) return { ok: false, failure: { kind: 'outside', anchorIndex, anchor } }
    if (found.length > 1) return { ok: false, failure: { kind: 'ambiguous', anchorIndex, regionPositions: found } }
    const position = found[0] as number
    const firstAnchorIndex = claimed.get(position)
    if (firstAnchorIndex !== undefined) {
      return { ok: false, failure: { kind: 'claimed', regionPosition: position, firstAnchorIndex, anchorIndex } }
    }
    claimed.set(position, anchorIndex)
    matches.push(regions[position] as Region)
  }
  return { ok: true, matches }
}

/**
 * 点是否落在多边形边上（含顶点）。
 * @param point - 图面毫米坐标点。
 * @param polygon - 闭合多边形（隐式闭合）。
 * @returns 与任一条边的距离不大于 {@link BOUNDARY_EPSILON_MM} 时为 true。
 */
function onPolygonBoundary(point: readonly [number, number], polygon: readonly (readonly [number, number])[]): boolean {
  for (let index = 0; index < polygon.length; index += 1) {
    const from = polygon[index] as readonly [number, number]
    const to = polygon[(index + 1) % polygon.length] as readonly [number, number]
    const edge = { x1: from[0], y1: from[1], x2: to[0], y2: to[1] }
    if (pointSegmentDistance([point[0], point[1]], edge) <= BOUNDARY_EPSILON_MM) return true
  }
  return false
}
