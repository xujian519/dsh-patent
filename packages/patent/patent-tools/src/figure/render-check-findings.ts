/**
 * 附图渲染复核的判据：在 {@link scanSvg} 量测出的图面事实上判定可读性缺陷。
 * 公开入口 {@link checkFigureRendering} 与 {@link measureInkBounds} 由
 * `render-check.ts` 再导出，调用方仍从该模块导入。
 * @module @deepseek-ai/dsh-patent-tools/figure/render-check-findings
 */

import { aggregateFigureStatus } from '@deepseek-ai/dsh-patent-core'
import type {
  FigureAssessmentIssue,
  FigureCheckOutcome,
  FigureCheckReport,
  FigureFinding,
} from '@deepseek-ai/dsh-patent-core'
import { segmentDistance, segmentsCrossProperly } from './geometry.ts'
import { angleFromHorizontal, axisDeviationDeg, isNearParallel } from './leader-geometry.ts'
import { boundsOfPoints } from './mm-primitives.ts'
import { inflateQuad, quadCrossedBySegment } from './glyph-box.ts'
import type { GlyphQuad } from './glyph-box.ts'
import { DEFAULT_SVG_MAX_BYTES, assertSafeSvg } from './svg-annotate.ts'
import {
  CENTERLINE_ROLE,
  LEADER_ROLE,
  quadCorners,
  scanSvg,
  TERMINAL_ROLE,
  textQuad,
} from './render-check-scan.ts'
import type { BoundsBox, DrawnSegment, Occluder, Point, Poly, Scan, ScannedText, Segment, SubPath } from './render-check-scan.ts'
import type { RenderCheckFindingCode } from './render-finding.ts'

/** 复核发现的问题类别（稳定标识，供调用方分类）。 */
export type RenderCheckKind = RenderCheckFindingCode

/**
 * 一条复核发现；与 `FigureFinding` 同形，类别收窄到 SVG 量测与构造层级。
 */
export type RenderCheckFinding = {
  /** 问题类别。 */
  readonly check: RenderCheckKind
  /** 模型可见的一句话结论。 */
  readonly message: string
  /**
   * 提示级：报告但不当成图面缺陷阻断交付。
   *
   * 版面利用率属于这一类——阈值随图型与落版幅面变化，低于阈值只说明这张图
   * 可能「撑不满纸面」，不说明它画错了；断线、穿字、压叠才是缺陷。缺省为
   * 阻断级（undefined 即阻断）。
   */
  readonly advisory?: boolean
}

/** 图面墨迹的包围盒（毫米，根坐标系）。 */
export type InkBounds = {
  /** 最小 X。 */
  readonly minX: number
  /** 最小 Y。 */
  readonly minY: number
  /** 最大 X。 */
  readonly maxX: number
  /** 最大 Y。 */
  readonly maxY: number
}

/**
 * 一条引线的源图净距量测：非部件端到同组标号文字框边的最短距离（毫米）。
 *
 * 引线与标号按 `data-annotation-id` 配对；同一组里的文字都参与取最近。没有该属性
 * 的外部 SVG 不猜测配对，量测为空。
 */
export type LabelGapMeasurement = {
  /** 关联到的标号文字内容。 */
  readonly text: string
  /** 引线端到该文字占位框边的最短距离（毫米，源图口径）。 */
  readonly gapMm: number
}

/** 内部量测：带标注组，用于折线两段合并；不进入公开报告。 */
type MeasuredLabelGap = LabelGapMeasurement & { readonly annotationId: string }

/** 复核报告：量测值 + 发现的问题。 */
export type RenderCheckReport = {
  /** 画布宽（毫米或用户单位）；根元素未声明时为 undefined。 */
  readonly widthMm?: number
  /** 画布高（毫米或用户单位）；根元素未声明时为 undefined。 */
  readonly heightMm?: number
  /** 文字元素数。 */
  readonly textCount: number
  /** 描边图形的线宽分布（毫米 → 元素数，跳过 `stroke: none` 的填充图元），升序。 */
  readonly strokeWidthMm: readonly { readonly widthMm: number; readonly count: number }[]
  /** 线段取向分布（0–180°，点划线/引线/剖面线一并统计），按线段数降序。 */
  readonly orientationDeg: readonly { readonly orientationDeg: number; readonly count: number }[]
  /** 最小字高（毫米，根坐标系下文字占位框的高；无文字时 undefined）。 */
  readonly minFontMm?: number
  /** 每条引线到最近标号文字框边的源图净距（毫米）；无引线时为空数组。 */
  readonly labelGaps: readonly LabelGapMeasurement[]
  /** 发现的问题（无问题为空数组）。 */
  readonly findings: readonly RenderCheckFinding[]
}

/** 相邻判定：两轮廓包围盒间隙不超过此值（毫米）视为相邻零件。 */
const ADJACENT_GAP_MM = 1
/** 相邻零件剖面线取向差下限（度）：小于它则两件难以区分。 */
const ADJACENT_ORIENTATION_LIMIT_DEG = 30
/**
 * 相邻零件剖面线间距比上限：两件的实测间距之比（大／小）不超过它即视为「间距相近」。
 * GB/T 4457.5 只说「间距不等」，未给数值；取 1.5 倍是因为低于此比例的两档疏密在缩印到
 * 三分之二后仍读作同一种密度。
 */
const ADJACENT_SPACING_RATIO_LIMIT = 1.5
/**
 * 剖面线间距量测的最小投影差（毫米）：小于它的相邻投影差是同一条线的重复片段
 * （虚线展开、共线拼接），不参与间距计算。
 */
const HATCH_SPACING_MIN_GAP_MM = 0.1
/**
 * 图元叠压判定的最小相交尺寸（毫米）：包围盒相交区在任一轴上不超过它，视为擦边接触
 * （相邻零件共边、轮廓恰好相接）而非叠压。
 */
const OVERLAP_MIN_MM = 0.2
/**
 * 标号净距默认值（毫米）：文字占位框外扩这么多之后仍与图元相交即报。
 *
 * 取 1.5 毫米的依据是实测案例：A6 案（浅土层供热管道防腐蚀阴极保护装置）自建的净距
 * 判据在同批图上抓出 3 处「标号贴图线」缺陷，而只判「线条压进字身」的判据一处未报；
 * 1.5 毫米约为 3.5 毫米字号下字身与图线之间可读空白的下限。
 */
const DEFAULT_TEXT_CLEARANCE_MM = 1.5
/**
 * 源图标号净距的默认容差（毫米）：配置 1.0 毫米时允许 0.8–1.2 毫米。
 *
 * 容差覆盖 SVG 三位小数取整与字形宽度估算的少量偏差，不用于放宽排版目标。
 */
export const DEFAULT_LABEL_GAP_TOLERANCE_MM = 0.2
/**
 * 引线交叉复核的引线数上限：超过它就不再两两判定，改报 `not-measured`。
 *
 * 两两比较是 O(n²)；实测图面引线通常少于 50 条，200 条对应 19 900 对，仍在
 * 毫秒量级，再大说明这张图已不是正常附图，应改为分图而非让复核卡住。
 */
const LEADER_CROSSING_LIMIT = 200
/**
 * 闭合轮廓两两比较的上限（剖面线碰撞与轮廓叠压）。
 *
 * 实测正常附图远低于此数；超过说明图面已不是单幅附图，继续比较会让复核在
 * 大图上退化，改报未量测并交给人工。
 */
const PAIRWISE_OUTLINE_LIMIT = 200
/**
 * 引线与水平/垂直轴的最小偏离角（度）：GB/T 4457.2-2003 §4 要求指引线与相应图线
 * 所成角度大于 15°，实务中即指向段不得呈纯水平或纯垂直。
 */
const LEADER_MIN_AXIS_DEVIATION_DEG = 15
/** 引线与邻近图线的近平行容差（度）：GB/T 4457.2-2003 §4「不能与相邻图线平行」。 */
const LEADER_PARALLEL_TOLERANCE_DEG = 3
/** 近平行判定的邻近距离（毫米）：只比较引线附近可能造成误读的图线。 */
const LEADER_PARALLEL_PROBE_MM = 3
/**
 * 渲染复核的曲线折线化弦高上限（毫米）。
 *
 * 取 0.05：远小于叠压判定的 0.2 毫米与默认文字净距 1.5 毫米，折线误差不会改变任何
 * 判据的结论；TechDraw 的圆弧与字形轮廓按此折线化后点数仍在数十量级。凡按墨迹范围
 * 下判断的调用方（交付检查的图号豁免）都传同一个值：弦近似会低估弧的最低点。
 */
export const RENDER_CURVE_TOLERANCE_MM = 0.05
/**
 * 按图型分档的净距下限（毫米）。各图型按自己的合法排版间距取值：阈值只抓真正的
 * 贴靠与重叠，不把工具自己的正确输出判负。
 *
 * 实测（本机，2026-10-26，现有 fixture 与 WASM 渲染）：电路图 0.8、曲线图 1.0、
 * 时序图 0.8；Graphviz 图中，内嵌标号的流程图 4.9、状态图 2.3，而默认开引线标号的
 * 框图最小 0.6（标号本就贴在节点框外）。节点内标签 0.3–0.9、边标签与其自身的边
 * 同组，已由 {@link sameGroup} 豁免。故矢量图型取实测下界再减 0.1；内嵌标号的
 * Graphviz 图型取 1.5，引线标号/原始 DOT 取 0.5。`appearance_view` 是外部 SVG 片段，
 * 语义分组未知，本轮不判净距（穿字仍判）。
 */
export const RENDER_CLEARANCE_MM: Readonly<Record<string, number>> = {
  cross_section: 1.5,
  structure: 1.5,
  flowchart: 1.5,
  state_diagram: 1.5,
  block_diagram: 0.5,
  component_hierarchy: 0.5,
  raw_dot: 0.5,
  template: 0.5,
  circuit: 0.7,
  plot: 0.9,
  sequence_diagram: 0.7,
  appearance_view: 0,
}

/**
 * 图型对应的净距下限；未知图型返回 0（只判穿字）。
 * @param figureType - 生成或分析侧的图型名。
 * @returns 净距（毫米），0 表示不判净距。
 */
export function clearanceMmForFigure(figureType: string): number {
  return RENDER_CLEARANCE_MM[figureType] ?? 0
}

/** 规范图型 id 到净距下限的映射；与 {@link RENDER_CLEARANCE_MM} 同一口径。 */
const DRAWING_TYPE_CLEARANCE_MM: Readonly<Record<string, number>> = {
  'mechanical.section': 1.5,
  'mechanical.assembly': 1.5,
  'mechanical.structure': 1.5,
  'software.flow': 1.5,
  'software.state': 1.5,
  'system.block': 0.5,
  'system.hierarchy': 0.5,
  'dot.raw': 0.5,
  'template.generic': 0.5,
  'electrical.circuit': 0.7,
  'electrical.plot': 0.9,
  'software.sequence': 0.7,
  'appearance.view': 0,
}

/**
 * 规范图型 id 对应的净距下限；未知图型返回 0。
 * @param typeId - 注册表规范图型 id。
 * @returns 净距（毫米），0 表示不判净距。
 */
export function clearanceMmForDrawingType(typeId: string): number {
  return DRAWING_TYPE_CLEARANCE_MM[typeId] ?? 0
}
/** 判定线段同一位置时的坐标容差（毫米，遮挡切分用）。 */
const SPLIT_TOLERANCE = 1e-9
/** 点划线签名：短于此值的线段是「点」（毫米）。 */
const DOT_MAX_LENGTH_MM = 1
/** 点划线签名：长于此值的线段是「长划」（毫米）。 */
const DASH_MIN_LENGTH_MM = 3
/** 点划线签名下限：同一行至少这么多个「点」与「长划」才按点划线判定。 */
const DASH_DOT_MIN_DOTS = 3
const DASH_DOT_MIN_DASHES = 2
/** 点划线签名下限：整行跨度不得小于此值（毫米），排除零件轮廓的零碎短边。 */
const DASH_DOT_MIN_SPAN_MM = 20
/**
 * 点划线长划的长度上界（毫米）：标准中心线的长划约 8 毫米（本包 `dashDotSegments`
 * 即 8 毫米）。同一行合并后若出现更长的连续墨迹，说明该行另有压在点划线上的实线
 * ——这是「点划线被实线覆盖」的判据，而不是把点划线自己的间隔当成实线。
 */
const DASH_DOT_MAX_DASH_MM = 10
/** 行内可见间隙下限（毫米）：整行合并后无此宽度的空隙即视为「间隔不可见」。 */
const VISIBLE_GAP_MM = 1
/** 同一直线上的坐标容差（毫米）。 */
const AXIS_TOLERANCE_MM = 0.05
/** 判定两条轮廓互为镜像的顶点坐标容差（毫米）。 */
const MIRROR_TOLERANCE_MM = 0.01
/**
 * 剖面线判定的最少平行线段数：零件内至少要这么多条同取向的线才算打了剖面线。
 * 取这些线是为了把「零件内的偶发线条」（电气符号的笔画、穿过零件的走线）排除在取向
 * 比较之外——它们的取向由符号画法决定，与剖面线无关。
 */
const HATCH_MIN_LINES = 3
/** SVG 未声明 `stroke-width` 时的初值（用户单位）。 */
/** 二维点（用户单位）。 */


/** 读取标签属性（第一个匹配的 `name="…"`）。 */
function subpathSegments(subpath: SubPath): Segment[] {
  const segments: Segment[] = []
  for (let index = 0; index + 1 < subpath.points.length; index += 1) {
    const from = subpath.points[index] as Point
    const to = subpath.points[index + 1] as Point
    segments.push({ x1: from[0], y1: from[1], x2: to[0], y2: to[1] })
  }
  if (subpath.closed) {
    const first = subpath.points[0] as Point
    const last = subpath.points[subpath.points.length - 1] as Point
    segments.push({ x1: last[0], y1: last[1], x2: first[0], y2: first[1] })
  }
  return segments
}

/** 线段长度。 */
function length(segment: Segment): number {
  return Math.hypot(segment.x2 - segment.x1, segment.y2 - segment.y1)
}

/** 包围盒。 */
/**
 * Axis-aligned bounding box of a point set.
 * @param points - polygon vertices in the same coordinate system.
 * @returns the bounding box.
 */
export function polyBounds(points: Poly): BoundsBox {
  return boundsOfPoints(points)
}

/** 点是否在多边形内（even-odd 射线法）。 */
function insidePolygon(point: Point, points: Poly): boolean {
  let inside = false
  for (let index = 0, previous = points.length - 1; index < points.length; previous = index, index += 1) {
    const a = points[index] as Point
    const b = points[previous] as Point
    if ((a[1] > point[1]) === (b[1] > point[1])) continue
    const x = ((b[0] - a[0]) * (point[1] - a[1])) / (b[1] - a[1]) + a[0]
    if (point[0] < x) inside = !inside
  }
  return inside
}

/**
 * 线段与遮挡面的交点参数：`t` 落在线段内、`u` 落在遮挡边内时才计入。
 * @param segment - 线段。
 * @param from - 遮挡边起点。
 * @param to - 遮挡边终点。
 * @returns 交点参数 `t`；不相交或平行时为 undefined。
 */
function crossingParameter(segment: Segment, from: Point, to: Point): number | undefined {
  const segmentX = segment.x2 - segment.x1
  const segmentY = segment.y2 - segment.y1
  const edgeX = to[0] - from[0]
  const edgeY = to[1] - from[1]
  const determinant = segmentX * edgeY - segmentY * edgeX
  if (determinant === 0) return undefined
  const offsetX = from[0] - segment.x1
  const offsetY = from[1] - segment.y1
  const t = (offsetX * edgeY - offsetY * edgeX) / determinant
  const u = (offsetX * segmentY - offsetY * segmentX) / determinant
  if (t <= 0 || t >= 1 || u < 0 || u > 1) return undefined
  return t
}

/**
 * 线段在图面上可见的部分：被遮挡面（更晚绘制的不透明填充）盖住的段不可见，不参与文字判定。
 *
 * 沿与遮挡面各边的交点把线段切开，逐段取中点判定是否落在某个遮挡面内——直线段的
 * 「在面内／面外」只会在与边界相交处改变，故按交点切分即得精确结果（凹多边形同样成立）。
 * 没有更晚绘制的遮挡面时原样返回（本包两条绘制通路都不写填充，故缺省零开销）。
 * @param drawn - 线段及其文档序。
 * @param occluders - 遮挡面（闭合轮廓 + 文档序）。
 * @returns 可见片段（至少……切分后可能为空数组）。
 */
function visiblePieces(drawn: DrawnSegment, occluders: readonly Occluder[]): readonly Segment[] {
  const covers = occluders.filter(occluder => occluder.order > drawn.order)
  if (covers.length === 0) return [drawn.segment]
  const { segment } = drawn
  const cuts: number[] = []
  for (const occluder of covers) {
    for (let index = 0; index < occluder.points.length; index += 1) {
      const from = occluder.points[index] as Point
      const to = occluder.points[(index + 1) % occluder.points.length] as Point
      const t = crossingParameter(segment, from, to)
      if (t !== undefined && !cuts.some(value => Math.abs(value - t) <= SPLIT_TOLERANCE)) cuts.push(t)
    }
  }
  const stops = [0, ...cuts.sort((left, right) => left - right), 1]
  const pieces: Segment[] = []
  for (let index = 0; index + 1 < stops.length; index += 1) {
    const from = stops[index] as number
    const to = stops[index + 1] as number
    const at = (t: number): Point => [
      segment.x1 + (segment.x2 - segment.x1) * t,
      segment.y1 + (segment.y2 - segment.y1) * t,
    ]
    const middle = at((from + to) / 2)
    if (covers.some(occluder => insidePolygon(middle, occluder.points))) continue
    const start = at(from)
    const end = at(to)
    pieces.push({ x1: start[0], y1: start[1], x2: end[0], y2: end[1] })
  }
  return pieces
}

/** 文字与其线段是否属于同一语义分组（同一 `<g class="node|edge">`）。 */
function sameGroup(text: ScannedText, item: DrawnSegment): boolean {
  return text.group !== undefined && item.group !== undefined && text.group.id === item.group.id
}

/** 仿射矩形到线段的最短距离（毫米）：取四条边各自到该线段的最短距离。 */
function quadSegmentDistance(quad: GlyphQuad, segment: Segment): number {
  const corners = quadCorners(quad)
  let best = Number.POSITIVE_INFINITY
  for (let index = 0; index < corners.length; index += 1) {
    const from = corners[index] as Point
    const to = corners[(index + 1) % corners.length] as Point
    best = Math.min(best, segmentDistance({ x1: from[0], y1: from[1], x2: to[0], y2: to[1] }, segment))
  }
  return best
}

/** 点是否落在仿射矩形内（含边界）。 */
function quadContains(quad: GlyphQuad, point: Point): boolean {
  const { origin, edgeWidth: width, edgeHeight: height } = quad
  const determinant = width[0] * height[1] - width[1] * height[0]
  if (determinant === 0) return false
  const dx = point[0] - origin[0]
  const dy = point[1] - origin[1]
  const alpha = (dx * height[1] - dy * height[0]) / determinant
  const beta = (width[0] * dy - width[1] * dx) / determinant
  return alpha >= 0 && alpha <= 1 && beta >= 0 && beta <= 1
}

/** 点到仿射矩形边的最短距离（毫米）；点在框内时为 0。 */
function pointQuadDistance(quad: GlyphQuad, point: Point): number {
  if (quadContains(quad, point)) return 0
  const corners = quadCorners(quad)
  let best = Number.POSITIVE_INFINITY
  for (let index = 0; index < corners.length; index += 1) {
    const from = corners[index] as Point
    const to = corners[(index + 1) % corners.length] as Point
    const degenerate = { x1: point[0], y1: point[1], x2: point[0], y2: point[1] }
    best = Math.min(best, segmentDistance(degenerate, { x1: from[0], y1: from[1], x2: to[0], y2: to[1] }))
  }
  return best
}

/**
 * 量测每条引线非部件端到同组标号文字框边的源图净距。
 *
 * 引线两端里靠近文字的一端就是非部件端：另一端落在零件轮廓上，按放置几何离标号
 * 更远。引线与标号按 `data-annotation-id` 配对，同组文字都参与取最近；没有该属性
 * 的外部 SVG 不猜测配对。折线引线的指向段与收尾段共享一个标注组，量测按标注组合并，
 * 取离文字框最近的一端，每条标注只产生一条结果。
 * @param texts - 图面上的文字。
 * @param drawn - 图元线段及其来源。
 * @returns 每条可关联标注组一条量测；没有同组文字时为空数组。
 */
function labelGapMeasurements(
  texts: readonly ScannedText[],
  drawn: readonly DrawnSegment[],
): LabelGapMeasurement[] {
  const textsByAnnotation = new Map<string, [ScannedText, ...ScannedText[]]>()
  for (const text of texts) {
    if (text.annotationId === undefined) continue
    const bucket = textsByAnnotation.get(text.annotationId)
    if (bucket === undefined) textsByAnnotation.set(text.annotationId, [text])
    else bucket.push(text)
  }
  // 折线引线的指向段与运行段共享标注组：按 annotationId 合并，取离文字框最近的一端。
  const measurements = new Map<string, MeasuredLabelGap>()
  for (const item of drawn) {
    if (!item.leader || item.annotationId === undefined) continue
    const group = textsByAnnotation.get(item.annotationId)
    if (group === undefined) continue
    const { x1, y1, x2, y2 } = item.segment
    const measure = (text: ScannedText): MeasuredLabelGap => {
      const quad = textQuad(text)
      return {
        text: text.content,
        gapMm: Math.min(pointQuadDistance(quad, [x1, y1]), pointQuadDistance(quad, [x2, y2])),
        annotationId: item.annotationId as string,
      }
    }
    const [first, ...rest] = group
    let nearest = measure(first)
    for (const text of rest) {
      const candidate = measure(text)
      if (candidate.gapMm < nearest.gapMm) nearest = candidate
    }
    const existing = measurements.get(item.annotationId)
    if (existing === undefined || nearest.gapMm < existing.gapMm) measurements.set(item.annotationId, nearest)
  }
  return [...measurements.values()].map(({ text, gapMm }) => ({ text, gapMm }))
}

/**
 * 源图标号净距超出容差的发现。
 * @param measurements - 各引线的源图净距。
 * @param labelGapMm - 配置的源图净距（毫米）。
 * @param toleranceMm - 容差（毫米）。
 * @returns 超出容差的发现，一项对应一条引线。
 */
function labelGapFindings(
  measurements: readonly LabelGapMeasurement[],
  labelGapMm: number,
  toleranceMm: number,
): RenderCheckFinding[] {
  return measurements
    .filter(measurement => Math.abs(measurement.gapMm - labelGapMm) > toleranceMm)
    .map(measurement => ({
      check: 'label-gap',
      message: `标号「${measurement.text}」的引线非部件端距文字框边 ${String(Math.round(measurement.gapMm * 100) / 100)} 毫米，`
        + `超出源图净距 ${String(labelGapMm)} ± ${String(toleranceMm)} 毫米的容差：调整标号位置或引线长度`,
    }))
}

/**
 * 文字与图线的净距不足：占位框外扩 `clearanceMm` 后仍与图元线段相交即报，并给出两者
 * 的实测最短距离（毫米，一位小数）。
 *
 * 不参与判定的两类线段：**引线**（绘图侧标注 {@link ROLE_ATTRIBUTE}——引线本来就止于
 * 文字外框，把它算进来等于判工具自己画的每条引线都不合格）；**被遮挡面盖住的线段**
 * （更晚绘制的不透明填充之下，图面上看不见，见 {@link visiblePieces}）。
 *
 * 已被判为 `text-crossed-by-line` 的文字不再另报净距：线条压进字身时净距必然不足，
 * 重复报同一条缺陷只会淹没真正需要处理的那条。
 * @param texts - 图面上的文字。
 * @param drawn - 图元线段及其来源。
 * @param occluders - 遮挡面。
 * @param clearanceMm - 净距（毫米）；不大于 0 时不判。
 * @param crossed - 已判为被线条贯穿的文字下标集合。
 * @returns 发现的问题。
 */
function textClearanceFindings(
  texts: readonly ScannedText[],
  drawn: readonly DrawnSegment[],
  occluders: readonly Occluder[],
  clearanceMm: number,
  crossed: ReadonlySet<number>,
): RenderCheckFinding[] {
  if (!(clearanceMm > 0)) return []
  const findings: RenderCheckFinding[] = []
  texts.forEach((text, index) => {
    if (crossed.has(index)) return
    const quad = textQuad(text)
    const inflated = inflateQuad(quad, clearanceMm)
    let nearest = Number.POSITIVE_INFINITY
    for (const item of drawn) {
      if (item.leader) continue
      // 同组文字与线段是同一语义元素的两个部分：节点标签本就排在节点框内
      // （实测距框 0.3–0.9 毫米），边标签本就贴着它自己的边。把这类排版贴靠
      // 判成净距不足会让每张 Graphviz 图都恒报。
      if (sameGroup(text, item)) continue
      for (const piece of visiblePieces(item, occluders)) {
        if (!quadCrossedBySegment(inflated, [piece.x1, piece.y1], [piece.x2, piece.y2])) continue
        nearest = Math.min(nearest, quadSegmentDistance(quad, piece))
      }
    }
    if (!Number.isFinite(nearest)) return
    findings.push({
      check: 'text-clearance',
      message: `图面文字「${text.content}」距最近的图线仅 ${String(Math.round(nearest * 10) / 10)} 毫米，不足 ${String(clearanceMm)} 毫米净距：`
        + '标号与元件名周围要留出可读的空白，不与零件轮廓、剖面线或中心线贴靠',
    })
  })
  return findings
}

/** 一块涂黑实心区域：闭合环与填充规则。 */
type SolidFillRegion = {
  readonly rings: readonly Poly[]
  readonly evenOdd: boolean
}

/** 点是否落在一块涂黑实心区域内（even-odd 或任一闭合环）。 */
function insideSolidFill(point: Point, region: SolidFillRegion): boolean {
  if (region.evenOdd) {
    let inside = false
    for (const ring of region.rings) {
      if (insidePolygon(point, ring)) inside = !inside
    }
    return inside
  }
  return region.rings.some(ring => insidePolygon(point, ring))
}

/** 文字占位框是否被涂黑实心区域覆盖。 */
function textCoveredBySolid(text: ScannedText, regions: readonly SolidFillRegion[]): boolean {
  if (regions.length === 0) return false
  const corners = quadCorners(textQuad(text))
  const center: Point = [
    corners.reduce((sum, point) => sum + point[0], 0) / 4,
    corners.reduce((sum, point) => sum + point[1], 0) / 4,
  ]
  return regions.some(region => [center, ...corners].some(point => insideSolidFill(point, region)))
}

/**
 * 两多边形是否为镜像（关于某条水平线或竖直线对称，且尺寸相同）：同一零件的上下或
 * 左右两半用同一剖面线取向，不应被判成「相邻零件取向过近」。
 *
 * 对称轴必须落在两个包围盒的**外边界**上（两半沿轴相接），否则会把并排的两个相同
 * 矩形误认成镜像（矩形关于自身中线也是对称的）。
 * @param a - 多边形 A 的顶点。
 * @param b - 多边形 B 的顶点。
 * @returns 互为镜像时 true。
 */
function isMirrorPair(a: Poly, b: Poly): boolean {
  if (a.length !== b.length) return false
  const key = (points: Poly): string => points
    .map(point => `${String(Math.round(point[0] * 1000))}:${String(Math.round(point[1] * 1000))}`)
    .sort()
    .join('|')
  const boxA = polyBounds(a)
  const boxB = polyBounds(b)
  const sameSize = Math.abs((boxA.maxX - boxA.minX) - (boxB.maxX - boxB.minX)) <= MIRROR_TOLERANCE_MM
    && Math.abs((boxA.maxY - boxA.minY) - (boxB.maxY - boxB.minY)) <= MIRROR_TOLERANCE_MM
  if (!sameSize) return false
  /** 对称轴是否落在两盒之外（允许贴边）：落在盒内说明是同一侧的图形。 */
  const axisOutside = (axis: number, from: number, to: number): boolean =>
    axis <= from + MIRROR_TOLERANCE_MM || axis >= to - MIRROR_TOLERANCE_MM
  const horizontalAxis = (boxA.minY + boxA.maxY + boxB.minY + boxB.maxY) / 4
  if (axisOutside(horizontalAxis, boxA.minY, boxA.maxY) && axisOutside(horizontalAxis, boxB.minY, boxB.maxY)) {
    const reflected = b.map(point => [point[0], 2 * horizontalAxis - point[1]] as const)
    if (key(reflected) === key(a)) return true
  }
  const verticalAxis = (boxA.minX + boxA.maxX + boxB.minX + boxB.maxX) / 4
  if (axisOutside(verticalAxis, boxA.minX, boxA.maxX) && axisOutside(verticalAxis, boxB.minX, boxB.maxX)) {
    const reflected = b.map(point => [2 * verticalAxis - point[0], point[1]] as const)
    if (key(reflected) === key(a)) return true
  }
  return false
}

/**
 * 一个零件内剖面线的可辨别特征：取向（0.1° 分桶里重复最多的一条）与同取向平行线的
 * 相邻间距；没有任何取向达到 {@link HATCH_MIN_LINES} 条时 undefined（该零件没有剖面线）。
 * @param segments - 归入该零件的线段。
 * @returns 剖面线取向与间距；无剖面线时 undefined。
 */
function hatchSignature(
  segments: readonly Segment[],
): { readonly orientationDeg: number; readonly spacingMm: number | undefined } | undefined {
  const counts = new Map<number, number>()
  for (const segment of segments) {
    const key = Math.round(angleFromHorizontal(segment) * 10) / 10
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  let best: number | undefined
  let bestCount = 0
  for (const [value, count] of counts) {
    if (count > bestCount) {
      best = value
      bestCount = count
    }
  }
  if (best === undefined || bestCount < HATCH_MIN_LINES) return undefined
  return { orientationDeg: best, spacingMm: hatchSpacing(segments, best) }
}

/**
 * 同取向剖面线的相邻间距（毫米）：把各线段中点投影到该取向的法线上排序，取**升序**相邻
 * 投影差的中位数（小于 {@link HATCH_SPACING_MIN_GAP_MM} 的差是同一条线的重复片段，跳过）。
 * 线段被轮廓裁短后中点仍落在自己那条线上，投影位置不受裁切影响；中位数对个别落单的线段
 * 稳健，等距剖面线上它与逐段间距同值。
 * @param segments - 归入该零件的线段。
 * @param orientationDeg - 剖面线取向（度），取自 {@link hatchSignature} 的众数分桶。
 * @returns 间距（毫米）；同取向线段不足两条或投影位置全部重合时 undefined。
 */
function hatchSpacing(segments: readonly Segment[], orientationDeg: number): number | undefined {
  const radians = (orientationDeg * Math.PI) / 180
  const normalX = -Math.sin(radians)
  const normalY = Math.cos(radians)
  const offsets = segments
    .filter(segment => Math.round(angleFromHorizontal(segment) * 10) / 10 === orientationDeg)
    .map(segment => ((segment.x1 + segment.x2) / 2) * normalX + ((segment.y1 + segment.y2) / 2) * normalY)
    .sort((left, right) => left - right)
  const gaps = offsets
    .slice(1)
    .map((offset, index) => offset - (offsets[index] as number))
    .filter(gap => gap >= HATCH_SPACING_MIN_GAP_MM)
    .sort((left, right) => left - right)
  if (gaps.length === 0) return undefined
  const half = Math.floor(gaps.length / 2)
  const middle = gaps.slice(gaps.length % 2 === 1 ? half : half - 1, half + 1)
  return middle.reduce((sum, gap) => sum + gap, 0) / middle.length
}

/**
 * 两件的剖面线间距是否分不清：任一侧量不出间距时无法证明可区分，按分不清处理
 * （本判据只放宽、不收紧）。
 * @param left - 左件间距（毫米）；undefined 表示量不出。
 * @param right - 右件间距（毫米）；undefined 表示量不出。
 * @returns 间距相近时为 true。
 */
function spacingIndistinguishable(left: number | undefined, right: number | undefined): boolean {
  if (left === undefined || right === undefined) return true
  return Math.max(left, right) / Math.min(left, right) <= ADJACENT_SPACING_RATIO_LIMIT
}

/** 轴对齐分组：同一行/列的线段集合（用于点划线覆盖判定）。 */
type AxisGroup = { readonly axis: 'x' | 'y'; readonly line: number; readonly segments: readonly Segment[] }

/** 按轴分组：同一坐标（容差 {@link AXIS_TOLERANCE_MM}）上的水平或竖直线段归为一组。 */
function intervalsByAxis(segments: readonly Segment[]): AxisGroup[] {
  const groups = new Map<string, { axis: 'x' | 'y'; line: number; segments: Segment[] }>()
  for (const segment of segments) {
    const horizontal = Math.abs(segment.y2 - segment.y1) <= AXIS_TOLERANCE_MM
    const vertical = Math.abs(segment.x2 - segment.x1) <= AXIS_TOLERANCE_MM
    if (!horizontal && !vertical) continue
    const axis: 'x' | 'y' = horizontal ? 'x' : 'y'
    const line = horizontal ? (segment.y1 + segment.y2) / 2 : (segment.x1 + segment.x2) / 2
    const key = `${axis}@${String(Math.round(line * 20) / 20)}`
    const group = groups.get(key) ?? { axis, line, segments: [] }
    group.segments.push(segment)
    groups.set(key, group)
  }
  return [...groups.values()]
}

/** 合并区间并按坐标排序。 */
function mergeRanges(ranges: readonly (readonly [number, number])[]): [number, number][] {
  const sorted = [...ranges].sort((left, right) => left[0] - right[0])
  const merged: [number, number][] = []
  for (const range of sorted) {
    const last = merged[merged.length - 1]
    if (last !== undefined && range[0] <= last[1] + AXIS_TOLERANCE_MM) {
      last[1] = Math.max(last[1], range[1])
      continue
    }
    merged.push([range[0], range[1]])
  }
  return merged
}

/**
 * 把一个线段按虚线段长切成「画」出的片段（间隔不产出线段）。
 *
 * 相位自线段起点起算：SVG 的虚线段沿子路径连续推进、由 `stroke-dashoffset` 起相，本模块
 * 对每段各自起算作近似——片段只用于点划线签名与覆盖判定，不用于坐标断言。
 * @param segment - 线段（毫米）。
 * @param patternMm - 虚线段长（毫米，画/空交替）。
 * @returns 画出的片段。
 */
function dashSegments(segment: Segment, patternMm: readonly number[]): Segment[] {
  const dx = segment.x2 - segment.x1
  const dy = segment.y2 - segment.y1
  const total = Math.hypot(dx, dy)
  if (total === 0) return []
  const unit: Point = [dx / total, dy / total]
  const at = (distance: number): Point => [segment.x1 + unit[0] * distance, segment.y1 + unit[1] * distance]
  const pieces: Segment[] = []
  let cursor = 0
  let index = 0
  while (cursor < total) {
    const end = Math.min(cursor + (patternMm[index % patternMm.length] as number), total)
    if (index % 2 === 0 && end > cursor) {
      const from = at(cursor)
      const to = at(end)
      pieces.push({ x1: from[0], y1: from[1], x2: to[0], y2: to[1] })
    }
    cursor = end
    index += 1
  }
  return pieces
}

/**
 * 把同一子路径里首尾相接且共线的线段并成一段；TechDraw 会把一条圆柱轮廓线
 * 离散成许多首尾相接的短段，不合并就会把连续实线误读成被覆盖的点划线。
 * @param segments - 同一子路径按绘制顺序切出的线段。
 * @returns 合并后的线段。
 */
function mergeContinuousCollinear(segments: readonly Segment[]): Segment[] {
  const out: Segment[] = []
  for (const segment of segments) {
    const previous = out[out.length - 1]
    if (previous === undefined) { out.push(segment); continue }
    const previousX = previous.x2 - previous.x1
    const previousY = previous.y2 - previous.y1
    const nextX = segment.x2 - segment.x1
    const nextY = segment.y2 - segment.y1
    const previousLength = Math.hypot(previousX, previousY)
    const nextLength = Math.hypot(nextX, nextY)
    if (previousLength <= SPLIT_TOLERANCE || nextLength <= SPLIT_TOLERANCE) { out.push(segment); continue }
    const connected = Math.hypot(segment.x1 - previous.x2, segment.y1 - previous.y2) <= SPLIT_TOLERANCE
    const cross = Math.abs((previousX * nextY - previousY * nextX) / (previousLength * nextLength))
    const dot = (previousX * nextX + previousY * nextY) / (previousLength * nextLength)
    if (!connected || cross > 1e-9 || dot <= 0) { out.push(segment); continue }
    out[out.length - 1] = { x1: previous.x1, y1: previous.y1, x2: segment.x2, y2: segment.y2 }
  }
  return out
}

/**
 * 点划线被实线覆盖：同一行（或列）既有点划签名（≥{@link DASH_DOT_MIN_DOTS} 个「点」与
 * ≥{@link DASH_DOT_MIN_DASHES} 个「长划」，整行跨度 ≥{@link DASH_DOT_MIN_SPAN_MM}），
 * 合并后没有 {@link VISIBLE_GAP_MM} 宽的可见空隙，且其中有一段长于
 * {@link DASH_DOT_MAX_DASH_MM} 的连续墨迹——点划线自己的长划不会那么长，故只可能来自
 * 压在同一位置的实线（上下两半剖的公共边正是如此）。
 *
 * 只按「间隔不可见」判定会把点划线自身间隔很小的图也报成实线覆盖，故必须有那段超长连续
 * 墨迹作依据；`stroke-dasharray` 画出的点划线已按虚线段展开（{@link dashSegments}），
 * 否则整条虚线只是一条长线段，签名与覆盖都看不出来。
 * @param pieces - 全部线段量测片段（虚线元素已展开成虚线段）。
 * @returns 发现的问题。
 */
function coveredCenterlines(pieces: readonly Segment[]): RenderCheckFinding[] {
  const findings: RenderCheckFinding[] = []
  for (const group of intervalsByAxis(pieces)) {
    const lengths = group.segments.map(length)
    const dots = lengths.filter(value => value <= DOT_MAX_LENGTH_MM).length
    const dashes = lengths.filter(value => value >= DASH_MIN_LENGTH_MM).length
    if (dots < DASH_DOT_MIN_DOTS || dashes < DASH_DOT_MIN_DASHES) continue
    const ranges = group.segments.map(segment => (group.axis === 'x'
      ? [Math.min(segment.x1, segment.x2), Math.max(segment.x1, segment.x2)] as const
      : [Math.min(segment.y1, segment.y2), Math.max(segment.y1, segment.y2)] as const))
    const merged = mergeRanges(ranges)
    const span = (merged[merged.length - 1] as [number, number])[1] - (merged[0] as [number, number])[0]
    if (span < DASH_DOT_MIN_SPAN_MM) continue
    const gaps = merged.slice(1).map((range, index) => range[0] - (merged[index] as [number, number])[1])
    // 合并后只剩一段 = 整行没有可见空隙：点与长划被实线连成一条线。
    const largestGap = gaps.length === 0 ? 0 : Math.max(...gaps)
    if (largestGap >= VISIBLE_GAP_MM) continue
    const longestRun = Math.max(...merged.map(range => range[1] - range[0]))
    if (longestRun < DASH_DOT_MAX_DASH_MM) continue
    findings.push({
      check: 'centerline-covered',
      message: `图面 ${group.axis === 'x' ? `y=${String(group.line)}` : `x=${String(group.line)}`} 处的点划线被同位置的实线覆盖`
        + `（该行有一段 ${String(Math.round(longestRun * 10) / 10)} 毫米的连续墨迹、间隔不可见）：`
        + '该行另有压在同一位置的实线边（例如上下两半剖的公共边），请改为一条闭合轮廓并只画中心线',
    })
  }
  return findings
}

/**
 * 中心线与引线/端子相交：只检查带 `data-dsh-role="centerline"` 的线段（含虚线展开后的
 * 片段）是否与引线或端子实心符号相交。中心线穿过圆轮廓是正常形态，不在此判据内。
 * @param centerlines - 中心线线段（已展开虚线段）。
 * @param leaders - 引线线段。
 * @param terminalSegments - 端子轮廓线段。
 * @param terminalPolys - 端子闭合轮廓（用于端点落入端子的检查）。
 * @returns 一条汇总发现；无相交时 undefined。
 */
function centerlineCrossesLeaderFinding(
  centerlines: readonly Segment[],
  leaders: readonly Segment[],
  terminalSegments: readonly Segment[],
  terminalPolys: readonly Poly[],
): RenderCheckFinding | undefined {
  let count = 0
  let sample: Segment | undefined
  for (const line of centerlines) {
    const hitLeader = leaders.some(leader => segmentsCrossProperly(line, leader))
    const hitTerminal = terminalSegments.some(segment => segmentsCrossProperly(line, segment))
      || terminalPolys.some(poly => [0, 0.25, 0.5, 0.75, 1].some((ratio) => {
        const x = line.x1 + (line.x2 - line.x1) * ratio
        const y = line.y1 + (line.y2 - line.y1) * ratio
        return insidePolygon([x, y], poly)
      }))
    if (!hitLeader && !hitTerminal) continue
    count += 1
    sample ??= line
  }
  if (sample === undefined) return undefined
  return {
    check: 'centerline-crosses-leader',
    message: `中心线与引线或端子相交：${String(count)} 处（如 ${segmentText(sample)}）；`
      + '中心线应避让标号引线与端子，自动中心线会缩短重试或跳过该组',
  }
}

/** 两条线段共线重叠的长度（毫米）；不平行或间距超过容差时为 0。 */
function collinearOverlapLength(first: Segment, second: Segment, axisToleranceMm: number): number {
  const firstX = first.x2 - first.x1
  const firstY = first.y2 - first.y1
  const firstLength = Math.hypot(firstX, firstY)
  const secondX = second.x2 - second.x1
  const secondY = second.y2 - second.y1
  const secondLength = Math.hypot(secondX, secondY)
  if (firstLength <= SPLIT_TOLERANCE || secondLength <= SPLIT_TOLERANCE) return 0
  const unitX = firstX / firstLength
  const unitY = firstY / firstLength
  const otherX = secondX / secondLength
  const otherY = secondY / secondLength
  if (Math.abs(unitX * otherY - unitY * otherX) > 1e-3) return 0
  const perpendicular = (x: number, y: number): number => Math.abs((x - first.x1) * unitY - (y - first.y1) * unitX)
  if (perpendicular(second.x1, second.y1) > axisToleranceMm
    || perpendicular(second.x2, second.y2) > axisToleranceMm) return 0
  const along = (x: number, y: number): number => (x - first.x1) * unitX + (y - first.y1) * unitY
  const secondStart = along(second.x1, second.y1)
  const secondEnd = along(second.x2, second.y2)
  const overlap = Math.min(firstLength, Math.max(secondStart, secondEnd))
    - Math.max(0, Math.min(secondStart, secondEnd))
  return Math.max(0, overlap)
}

/**
 * 中心线与已有描边线段共线重叠：按角色识别 `data-dsh-role="centerline"` 的线段，
 * 不依赖点划签名阈值，能覆盖短中心线被实线覆盖的情况。中心线与轮廓的垂直/斜向
 * 相交不算重叠。
 * @param centerlines - 中心线线段（已展开虚线段）。
 * @param solids - 非中心线、非端子的描边线段。
 * @param overlapScale - 后续缩放倍数（如落版 pageScale）：重叠长度与共线间距阈值按 1/该值折算。
 * @returns 一条汇总发现；无重叠时 undefined。
 */
function centerlineOverlapFinding(
  centerlines: readonly Segment[],
  solids: readonly Segment[],
  overlapScale: number,
): RenderCheckFinding | undefined {
  const minOverlapMm = OVERLAP_MIN_MM / overlapScale
  const axisToleranceMm = AXIS_TOLERANCE_MM / overlapScale
  let count = 0
  let sample: readonly [Segment, Segment] | undefined
  for (const line of centerlines) {
    for (const solid of solids) {
      if (collinearOverlapLength(line, solid, axisToleranceMm) <= minOverlapMm) continue
      count += 1
      sample ??= [line, solid]
      break
    }
  }
  if (sample === undefined) return undefined
  return {
    check: 'centerline-overlap',
    message: `中心线与已有图线共线重叠：${String(count)} 处（如 ${segmentText(sample[0])} 与 ${segmentText(sample[1])}）；`
      + '中心线应与实线分离，自动中心线会缩短重试或跳过该组',
  }
}

/**
 * 按「线段中点落在哪个多边形内」把开放线段归到轮廓。
 *
 * 同一线段可同时落在多个轮廓内（型腔套零件时内层轮廓的边也落在外层轮廓内），
 * 故每个轮廓各自保留一份，不做互斥分配。
 * @param outlines - 闭合轮廓。
 * @param segments - 开放子路径线段（剖面线、引线、中心线；轮廓边不入内）。
 * @returns 与 `outlines` 一一对应的线段分组。
 */
function segmentsByOutline(outlines: readonly Poly[], segments: readonly Segment[]): Segment[][] {
  const byPoly: Segment[][] = outlines.map(() => [])
  for (const segment of segments) {
    const midpoint: Point = [(segment.x1 + segment.x2) / 2, (segment.y1 + segment.y2) / 2]
    outlines.forEach((poly, index) => {
      if (insidePolygon(midpoint, poly)) (byPoly[index] as Segment[]).push(segment)
    })
  }
  return byPoly
}

/**
 * 识别图面上的剖面线段：零件内取向达到 {@link HATCH_MIN_LINES} 条的那一族平行线。
 *
 * 与 {@link hatchCollisions} 共用同一识别口径（{@link segmentsByOutline} +
 * {@link hatchSignature}），避免「相邻零件剖面线可区分」与「引线是否压在剖面线上」
 * 两套判据对同一张图给出不同的剖面线集合。
 * @param outlines - 闭合轮廓。
 * @param segments - 开放子路径线段（调用方已排除引线与中心线：它们不该投进取向众数）。
 * @returns 剖面线段集合（按对象身份比较）。
 */
function hatchSegments(outlines: readonly Poly[], segments: readonly Segment[]): ReadonlySet<Segment> {
  const lines = new Set<Segment>()
  for (const bucket of segmentsByOutline(outlines, segments)) {
    const signature = hatchSignature(bucket)
    if (signature === undefined) continue
    for (const segment of bucket) {
      if (Math.round(angleFromHorizontal(segment) * 10) / 10 === signature.orientationDeg) lines.add(segment)
    }
  }
  return lines
}

/**
 * 相邻零件剖面线难以区分：按「线段中点落在哪个多边形内」把剖面线归到零件，再对
 * 相邻（间隙 ≤ {@link ADJACENT_GAP_MM}）且非镜像对的多边形比较取向差与间距。只有两侧
 * 都真的带剖面线（{@link hatchSignature} 判定）时才比较，且**方向与间距都分不清**才报：
 * GB/T 4457.5 的判据是「方向相反或间距不等」，两项有一项可区分即不报。
 *
 * 带同一分组号（{@link HATCH_GROUP_ATTRIBUTE}）的两个轮廓是同一零件的轮廓与孔环，不比较；
 * 不同零件各自成组，即使剖面线参数相同也照常比较（相邻零件必须方向相反或间距不等）。
 * @param outlines - 闭合轮廓。
 * @param segments - 剖面线段集合（调用方传入 {@link hatchSegments} 结果，已排除引线与中心线）。
 * @param groups - 与 `outlines` 一一对应的分组号；undefined 表示该轮廓自成一组。
 * @returns 发现的问题。
 */
function hatchCollisions(
  outlines: readonly Poly[],
  segments: readonly Segment[],
  groups: readonly (number | undefined)[],
): RenderCheckFinding[] {
  const byPoly = segmentsByOutline(outlines, segments)
  const findings: RenderCheckFinding[] = []
  const spacingText = (mm: number | undefined): string =>
    mm === undefined ? '间距未测出' : `间距 ${String(Math.round(mm * 10) / 10)} 毫米`
  for (let left = 0; left < outlines.length; left += 1) {
    for (let right = left + 1; right < outlines.length; right += 1) {
      const group = groups[left]
      if (group !== undefined && group === groups[right]) continue
      const a = outlines[left] as Poly
      const b = outlines[right] as Poly
      const boxA = polyBounds(a)
      const boxB = polyBounds(b)
      const gap = Math.max(
        Math.max(boxA.minX, boxB.minX) - Math.min(boxA.maxX, boxB.maxX),
        Math.max(boxA.minY, boxB.minY) - Math.min(boxA.maxY, boxB.maxY),
      )
      if (gap > ADJACENT_GAP_MM) continue
      if (isMirrorPair(a, b)) continue
      const hatchA = hatchSignature(byPoly[left] as Segment[])
      const hatchB = hatchSignature(byPoly[right] as Segment[])
      if (hatchA === undefined || hatchB === undefined) continue
      const difference = Math.abs(hatchA.orientationDeg - hatchB.orientationDeg)
      const visual = Math.min(difference, 180 - difference)
      if (visual > ADJACENT_ORIENTATION_LIMIT_DEG) continue
      if (!spacingIndistinguishable(hatchA.spacingMm, hatchB.spacingMm)) continue
      findings.push({
        check: 'hatch-orientation-collision',
        message: `相邻零件 #${String(left + 1)}（${String(hatchA.orientationDeg)}°／${spacingText(hatchA.spacingMm)}）`
          + `与 #${String(right + 1)}（${String(hatchB.orientationDeg)}°／${spacingText(hatchB.spacingMm)}）的剖面线方向仅差 ${String(Math.round(visual * 10) / 10)}°、间距也相近：`
          + '相邻零件的剖面线应方向相反或间距不等（GB/T 4457.5），否则读成一个零件',
      })
    }
  }
  return findings
}

/**
 * 严格包含：`outer` 的包围盒含住 `inner` 且至少一轴真的更大。
 * 只在「有意嵌套」的排除上要求严格：两个完全重合的轮廓不是嵌套，是同一图元画了两遍。
 * @param outer - 外层包围盒。
 * @param inner - 内层包围盒。
 * @returns 是否严格包含。
 */
function strictlyContains(outer: BoundsBox, inner: BoundsBox): boolean {
  const contains = outer.minX <= inner.minX && outer.maxX >= inner.maxX
    && outer.minY <= inner.minY && outer.maxY >= inner.maxY
  if (!contains) return false
  return outer.minX < inner.minX || outer.maxX > inner.maxX || outer.minY < inner.minY || outer.maxY > inner.maxY
}

/**
 * 两个图元叠压：闭合轮廓的包围盒部分相交——相交区两轴都不小于 {@link OVERLAP_MIN_MM}，
 * 且任一方的包围盒都不严格包含另一方。
 *
 * 用包围盒而不是轮廓本身：包围盒相交是「同一块图面被两个图元占用」的最小证据，也正是人工
 * 复核时按 SVG 坐标算的判据；包围盒已相交的两个图元在图上一定互相叠压。只擦边接触（相邻
 * 零件共边）与有意嵌套（型腔内画零件、模块内画子模块）都不报，后者是包含关系。
 *
 * 带同一 {@link HATCH_GROUP_ATTRIBUTE} 分组号的轮廓是同一零件的轮廓与孔环，不互相判叠压；
 * 不同零件各自成组。
 *
 * 两侧都不是描边图元（`stroke: none` 的纯填充）时也不判：纯填充图的轮廓不是画出来的线，
 * 两个实心色块叠放是「后来的盖住先前的」——把实心标记、符号画在已有着色区域上正是这样
 * 做的；本判据针对的是两条**画出来的**轮廓线占用同一块图面。文字转路径后的字形轮廓正是
 * 纯填充路径（Inkscape `--export-text-to-path` 的产物不带 `stroke`），若不排除，同一行
 * 的数字会互相报成叠压。
 * @param outlines - 闭合轮廓（按文档序）。
 * @param groups - 与 `outlines` 一一对应的材料分组号；undefined 表示该轮廓自成一组。
 * @param stroked - 与 `outlines` 一一对应的描边标记。
 * @returns 发现的问题。
 */
function outlineOverlaps(
  outlines: readonly Poly[],
  groups: readonly (number | undefined)[],
  stroked: readonly boolean[],
): RenderCheckFinding[] {
  const boxes = outlines.map(polyBounds)
  const round = (value: number): string => String(Math.round(value * 10) / 10)
  const findings: RenderCheckFinding[] = []
  for (let left = 0; left < outlines.length; left += 1) {
    for (let right = left + 1; right < outlines.length; right += 1) {
      const group = groups[left]
      if (group !== undefined && group === groups[right]) continue
      if (stroked[left] !== true && stroked[right] !== true) continue
      const a = boxes[left] as BoundsBox
      const b = boxes[right] as BoundsBox
      const minX = Math.max(a.minX, b.minX)
      const maxX = Math.min(a.maxX, b.maxX)
      const minY = Math.max(a.minY, b.minY)
      const maxY = Math.min(a.maxY, b.maxY)
      if (maxX - minX <= OVERLAP_MIN_MM || maxY - minY <= OVERLAP_MIN_MM) continue
      if (strictlyContains(a, b) || strictlyContains(b, a)) continue
      findings.push({
        check: 'element-overlap',
        message: `图元 #${String(left + 1)} 与 #${String(right + 1)} 叠压：两个闭合轮廓的包围盒相交 ${round(maxX - minX)}×${round(maxY - minY)} 毫米`
          + `（相交区 x ${round(minX)}–${round(maxX)}／y ${round(minY)}–${round(maxY)}）：`
          + '同一块图面被两个图元占用，其中一个的位置或尺寸有误，或该处本不该有第二个图元；有意嵌套应改为包含关系',
      })
    }
  }
  return findings
}

/**
 * 字高低于下限的发现：法条只要求「缩小到三分之二时仍能清晰地分辨」（审查指南第一部分第一章
 * 4.3），下限本身是本部署的内控口径，由调用方给出毫米数。低于下限的文字逐处列出，模型据此
 * 调大字号或减少图面内容，不必靠反复出图试字号。
 * @param texts - 文字元素（按文档序）。
 * @param heightsMm - 与 `texts` 一一对应的字高（毫米）。
 * @param floorMm - 字高下限（毫米）；undefined 表示不判该判据。
 * @returns 发现的问题；无低于下限的文字时为 undefined。
 */
function fontBelowMinimum(
  texts: readonly ScannedText[],
  heightsMm: readonly number[],
  floorMm: number | undefined,
): RenderCheckFinding | undefined {
  if (floorMm === undefined) return undefined
  const offenders = texts
    .map((text, index) => ({ content: text.content, mm: heightsMm[index] as number }))
    .filter(item => item.mm < floorMm)
  if (offenders.length === 0) return undefined
  const shown = offenders.slice(0, 4).map(item => `「${item.content}」${String(item.mm)} 毫米`).join('、')
  return {
    check: 'font-below-minimum',
    message: `${String(offenders.length)} 处图面文字的字高低于 ${String(floorMm)} 毫米（最小 ${String(Math.min(...offenders.map(item => item.mm)))} 毫米）：${shown}`
      + `${offenders.length > 4 ? ' 等' : ''}。下限是本部署的内控口径（法条只要求缩小到三分之二仍能分辨）：调大字号或减少图面内容后重出`,
  }
}

/**
 * 图面墨迹的包围盒：全部子路径顶点与文字占位框四角的并集。
 * @param scan - 遍历结果。
 * @returns 墨迹包围盒；没有可量测图元时 undefined。
 */
function inkBounds(scan: Scan): InkBounds | undefined {
  const points: Point[] = [
    ...scan.shapes.flatMap(shape => shape.subpaths.flatMap(subpath => subpath.points)),
    ...scan.texts.flatMap(text => [...quadCorners(textQuad(text))]),
  ]
  return points.length === 0 ? undefined : polyBounds(points)
}

/**
 * 墨迹越出画布：全部子路径顶点与文字占位框四角中，有落在 [0, 画布] 之外的（容差
 * {@link AXIS_TOLERANCE_MM}）。根元素未声明两个尺寸时不做此判定。
 * @param scan - 遍历结果。
 * @returns 发现的问题；无法判定时 undefined。
 */
function inkOutsideCanvas(scan: Scan): RenderCheckFinding | undefined {
  const { widthMm, heightMm } = scan
  if (widthMm === undefined || heightMm === undefined) return undefined
  const ink = inkBounds(scan)
  if (ink === undefined) return undefined
  if (ink.minX >= -AXIS_TOLERANCE_MM && ink.minY >= -AXIS_TOLERANCE_MM
    && ink.maxX <= widthMm + AXIS_TOLERANCE_MM && ink.maxY <= heightMm + AXIS_TOLERANCE_MM) return undefined
  return {
    check: 'ink-outside-canvas',
    message: `图面内容越出画布 ${String(widthMm)}×${String(heightMm)}：墨迹范围 (${String(ink.minX)}, ${String(ink.minY)})-(${String(ink.maxX)}, ${String(ink.maxY)})；越界部分不会渲染出来`,
  }
}

/**
 * 量测一张 SVG 的墨迹包围盒（毫米，根坐标系）：全部子路径顶点与文字占位框的并集。
 * 曲线按 0.05 毫米弦高折线化，弧顶等外凸部分计入包围盒。
 *
 * 供「转换/改写后几何是否走样」的护栏使用（文字转轮廓路径后墨迹必须仍落在原范围内）；
 * 与 {@link checkFigureRendering} 共用同一遍历，故两处口径一致。
 * @param svg - 完整 SVG 文本。
 * @param options - 安全校验上限（字节）；缺省沿用 {@link DEFAULT_SVG_MAX_BYTES}。
 * @returns 墨迹包围盒；没有可量测图元时 undefined。
 * @throws SvgAnnotateError 输入未通过 {@link assertSafeSvg} 时。
 */
export function measureInkBounds(svg: string, options: { maxBytes?: number } = {}): InkBounds | undefined {
  assertSafeSvg(svg, options.maxBytes ?? DEFAULT_SVG_MAX_BYTES)
  return inkBounds(scanSvg(svg, { curveToleranceMm: RENDER_CURVE_TOLERANCE_MM }))
}

/**
 * 阻断级发现：除 `not-measured` 与提示级（`advisory`）以外的全部 findings。
 * `not-measured` 是诚实降级（声明哪些事实没量测），提示级是随图型与幅面变化的
 * 软指标；两者都不是图面缺陷，不阻断交付。
 * @param report - 复核报告。
 * @returns 应阻断交付的发现。
 */
export function blockingFindings(report: RenderCheckReport): RenderCheckFinding[] {
  return report.findings.filter(finding => finding.check !== 'not-measured' && finding.advisory !== true)
}

/**
 * 把渲染复核报告投影为四态报告：`blocking` 判 `failed`，`advisory` 不改变状态，
 * `not-measured` 记入评估缺口并判 `not_assessed`。
 *
 * `not-measured` 只声明哪些事实没有量测，不是图面缺陷，因此不进入 `findings`，
 * 也不按 `blocking` 阻断生成；但它同样不能当作通过——报告里没有 `not-measured`
 * 时，「未发现缺陷」才等于逐类量测过。`manual` 由 `aggregateFigureStatus` 统一
 * 映射为 `not_assessed`，本函数不产生该档发现。
 * @param report - 渲染复核报告。
 * @returns 四态报告；状态是门禁唯一读取的结论。
 */
export function renderCheckReport(report: RenderCheckReport): FigureCheckReport {
  const findings: FigureFinding[] = []
  const assessmentIssues: FigureAssessmentIssue[] = []
  for (const finding of report.findings) {
    if (finding.check === 'not-measured' && finding.advisory !== true) {
      assessmentIssues.push({ code: 'not-measured', check: finding.check, message: finding.message })
      continue
    }
    findings.push({
      check: finding.check,
      severity: finding.advisory === true ? 'advisory' : 'blocking',
      message: finding.message,
    })
  }
  const outcomes: FigureCheckOutcome[] = [{
    check: 'render-check',
    status: assessmentIssues.length === 0 ? 'passed' : 'not_assessed',
  }]
  const status = aggregateFigureStatus(outcomes, findings)
  const blocking = findings.filter(finding => finding.severity === 'blocking').length
  const advisory = findings.length - blocking
  const notes: string[] = []
  if (blocking > 0) notes.push(`发现 ${String(blocking)} 个阻断级图面问题`)
  if (assessmentIssues.length > 0) notes.push(`${String(assessmentIssues.length)} 项事实未量测或只作近似`)
  if (advisory > 0) notes.push(`${String(advisory)} 条提示级发现`)
  return {
    status,
    findings,
    assessmentIssues,
    summary: notes.length === 0 ? '未发现图面缺陷。' : `${notes.join('；')}。`,
  }
}

/** 线段端点的模型可读写法（毫米，两位小数）。 */
function segmentText(segment: Segment): string {
  return `(${segment.x1.toFixed(2)}, ${segment.y1.toFixed(2)})→(${segment.x2.toFixed(2)}, ${segment.y2.toFixed(2)})`
}

/**
 * 引线角度：只判带 `data-dsh-role="leader"` 的线段。
 *
 * 两部分判据都来自 GB/T 4457.2-2003 §4：指向段与水平/垂直轴的夹角小于 15° 时，
 * 它会与所指零件的轮廓线平行或垂直；引线与 3 毫米内另一条图线的方向差小于 3°
 * 时，缩印后两线会被读成一条。轴线偏离部分只约束指向段：折线的收尾段与共享基准线
 * 的指向段按构造轴向，跳过该部分；近平行与剖面线判据仍覆盖每一段。近平行的邻线
 * 若是剖面线，改报 `leader-over-hatch` 并引《专利审查指南》第一部分第一章 4.3
 * （剖面线不得妨碍附图标记线的识别）与 GB/T 4458.2-2003 §4.4（通过剖面线区域时
 * 不应与剖面线平行）——同一几何不再同时报两条。全部只报提示级，留人工复核余地。
 * @param drawn - 图元线段及其来源。
 * @param hatchLines - 识别出的剖面线段（{@link hatchSegments}）。
 * @returns 角度、近平行或压剖面线的提示级发现。
 */
function leaderAngleFindings(
  drawn: readonly DrawnSegment[],
  hatchLines: ReadonlySet<Segment>,
): RenderCheckFinding[] {
  const leaders = drawn.filter(item => item.leader)
  const context = drawn.filter(item => !item.leader)
  const findings: RenderCheckFinding[] = []
  for (const leader of leaders) {
    const segment = leader.segment
    const segmentLength = length(segment)
    if (segmentLength === 0) continue
    const deviation = axisDeviationDeg(angleFromHorizontal(segment))
    // 折线的收尾段（L4 沿共享基准线、L3 水平尾段）按构造轴向；共享基准线的指向段
    // 垂直于离开的轮廓边，轴线偏离判据同样不适用。近平行与剖面线判据仍覆盖两者。
    if (leader.leaderPart !== 'run' && leader.leaderBaseline !== true && deviation < LEADER_MIN_AXIS_DEVIATION_DEG) {
      findings.push({
        check: 'leader-angle',
        advisory: true,
        message: `引线接近水平或垂直方向：与最近轴线仅差 ${String(Math.round(deviation * 10) / 10)}°，小于 ${String(LEADER_MIN_AXIS_DEVIATION_DEG)}°；`
          + '指向段应与所指图线成一定角度，避免与轮廓线平行或垂直（GB/T 4457.2-2003）',
      })
      continue
    }
    const parallel = context.find(item =>
      segmentDistance(segment, item.segment) <= LEADER_PARALLEL_PROBE_MM
      && isNearParallel(segment, item.segment, LEADER_PARALLEL_TOLERANCE_DEG))
    if (parallel === undefined) continue
    if (hatchLines.has(parallel.segment)) {
      const gap = Math.round(segmentDistance(segment, parallel.segment) * 10) / 10
      findings.push({
        check: 'leader-over-hatch',
        advisory: true,
        message: `引线与 ${String(gap)} 毫米内的剖面线近平行（方向差小于 ${String(LEADER_PARALLEL_TOLERANCE_DEG)}°）：`
          + '剖面线不得妨碍附图标记线的清楚识别（《专利审查指南》第一部分第一章 4.3），指引线通过剖面线区域时也不应与剖面线平行（GB/T 4458.2-2003）；请在引线两侧留出空白',
      })
      continue
    }
    findings.push({
      check: 'leader-angle',
      advisory: true,
      message: `引线与 ${String(LEADER_PARALLEL_PROBE_MM)} 毫米内的图线近平行（方向差小于 ${String(LEADER_PARALLEL_TOLERANCE_DEG)}°）；`
        + '指引线不得与相邻图线平行，否则缩印后容易被读成同一条线（GB/T 4457.2-2003）',
    })
  }
  return findings
}

/**
 * 引线穿过剖面线：只判带引线角色的线段与识别出的剖面线段。
 *
 * 《专利审查指南》第一部分第一章 4.3 要求剖面线不得妨碍附图标记线的清楚识别；
 * 引线横穿剖面线时两者叠在同一个像素行上，缩印后引线读不出来。生成侧已在引线
 * 走廊内剔除剖面线段（`section-diagram` 的 `leaderClearanceMm`），本判据兜住外部
 * SVG 与未避让的旧产物。只报提示级：是否必须留白由代理师按图面判断。
 * @param drawn - 图元线段及其来源。
 * @param hatchLines - 识别出的剖面线段（{@link hatchSegments}）。
 * @returns 提示级发现列表。
 */
function leaderOverHatchFindings(
  drawn: readonly DrawnSegment[],
  hatchLines: ReadonlySet<Segment>,
): RenderCheckFinding[] {
  if (hatchLines.size === 0) return []
  const hatch = [...hatchLines]
  const findings: RenderCheckFinding[] = []
  for (const leader of drawn) {
    if (!leader.leader) continue
    const crossed = hatch.filter(line => segmentsCrossProperly(leader.segment, line)).length
    if (crossed === 0) continue
    findings.push({
      check: 'leader-over-hatch',
      advisory: true,
      message: `引线 ${segmentText(leader.segment)} 穿过 ${String(crossed)} 条剖面线：`
        + '剖面线不得妨碍附图标记线的清楚识别（《专利审查指南》第一部分第一章 4.3），请在引线两侧留出空白或调整引线走向',
    })
  }
  return findings
}

/** 两段收尾段是否共线（L4 同一基准线，L3 同一水平尾线）。 */
function collinearRuns(a: Segment, b: Segment): boolean {
  const vertical = a.x1 === a.x2 && b.x1 === b.x2 && Math.abs(a.x1 - b.x1) <= 0.01
  const horizontal = a.y1 === a.y2 && b.y1 === b.y2 && Math.abs(a.y1 - b.y1) <= 0.01
  return vertical || horizontal
}

/**
 * 引线交叉：只判带 `data-dsh-role="leader"` 的线段，两条相交即一条发现。
 *
 * 少于两条引线时不报——没有可比较的对象，交叉判据空真，不该给每张图加一条噪声。
 * 共线重叠的两条收尾段不报：它们画在同一条线上，相邻槽位与同一行的水平尾段都是正常形态。
 * 不带角色的引线（客户来图、旧图）不参与，也不广播 `not-measured`：角色是生成侧
 * 的承诺，缺角色只说明这张图不在自动判定范围内。超过 {@link LEADER_CROSSING_LIMIT}
 * 条引线段时改报 `not-measured` 并跳过，避免大图把复核拖住。
 * @param drawn - 图元线段及其来源。
 * @returns 交叉或未量测的发现。
 */
function leaderCrossingFindings(drawn: readonly DrawnSegment[]): RenderCheckFinding[] {
  const leaders = drawn.filter(item => item.leader)
  if (leaders.length < 2) return []
  if (leaders.length > LEADER_CROSSING_LIMIT) {
    return [{
      check: 'not-measured',
      message: `引线段 ${String(leaders.length)} 条，超过 ${String(LEADER_CROSSING_LIMIT)} 条引线段的复核上限：未做引线交叉判定，请人工复核`,
    }]
  }
  const findings: RenderCheckFinding[] = []
  for (const [index, a] of leaders.entries()) {
    for (const [other, b] of leaders.entries()) {
      if (other <= index) continue
      // 两条收尾段共线重叠是相邻槽位或同一行水平尾段的正常形态，不是引线交叉。
      if (a.leaderPart === 'run' && b.leaderPart === 'run' && collinearRuns(a.segment, b.segment)) continue
      if (!segmentsCrossProperly(a.segment, b.segment)) continue
      findings.push({
        check: 'leader-crossing',
        message: `引线交叉：第 ${String(index + 1)} 条 ${segmentText(a.segment)} 与第 ${String(other + 1)} 条 ${segmentText(b.segment)} 互相穿过；引线应各自沿不相交的路径连到标号`,
      })
    }
  }
  return findings
}

/**
 * 量测一张已生成的附图并报告渲染层面才可见的问题。
 *
 * 元素按嵌套逐层继承变换与样式（见模块文档的量测范围）；曲线命令按 0.05 毫米弦高
 * 折线化后参与量测，不再只取端点。凡不在范围内的结构，报告
 * `not-measured` 而不是略过。本模块只读文本、不解析实体也不执行任何内容，输入仍过
 * {@link assertSafeSvg} 的实体/CDATA、体量与根元素检查，被拒时抛出。
 *
 * 同一零件的轮廓与孔环靠绘图侧写的 {@link HATCH_GROUP_ATTRIBUTE} 识别：带同一分组号的
 * 轮廓不互相比较剖面线取向（见 {@link hatchCollisions}）。没有该标注时每个闭合轮廓
 * 各自成组，与标注存在前的判定一致。
 * @param svg - 完整 SVG 文本。
 * @param options - 安全校验上限（字节）；`textClearanceMm` 为标号净距（毫米，默认
 * {@link DEFAULT_TEXT_CLEARANCE_MM}，`0` 关闭该判据）；`minSheetFillRatio` 为版面
 * 利用率下限（0–1，省略或 `0` 关闭该判据，命中只报提示级发现）；`labelGapMm` 为
 * 引线端到标号文字框边的源图净距（毫米），给出后按 `labelGapToleranceMm`
 * （缺省 {@link DEFAULT_LABEL_GAP_TOLERANCE_MM}）判定并报告 `label-gap`；
 * `centerlineOverlapScale` 为预落版检查模拟的后续缩放倍数（缺省 1），中心线共线
 * 重叠与共线间距阈值按 1/该值折算。
 * @returns 量测值与发现的问题。
 * @throws SvgAnnotateError 输入未通过 {@link assertSafeSvg} 时。
 */
export function checkFigureRendering(
  svg: string,
  options: {
    maxBytes?: number
    textClearanceMm?: number
    minFontMm?: number
    minSheetFillRatio?: number
    labelGapMm?: number
    labelGapToleranceMm?: number
    centerlineOverlapScale?: number
  } = {},
): RenderCheckReport {
  assertSafeSvg(svg, options.maxBytes ?? DEFAULT_SVG_MAX_BYTES)
  const scan = scanSvg(svg, { curveToleranceMm: RENDER_CURVE_TOLERANCE_MM })
  const outlines: Poly[] = []
  const outlineGroups: (number | undefined)[] = []
  const outlineStroked: boolean[] = []
  const openSegments: Segment[] = []
  // 剖面线识别不把引线或中心线投进取向众数：引线方向由标号位置决定，中心线是点划线
  // 且按长划/点切段，混进来会抢占取向众数或冒充剖面线。
  const openNonLeader: Segment[] = []
  const drawn: DrawnSegment[] = []
  const occluders: Occluder[] = []
  const solidFills: SolidFillRegion[] = []
  // 点划线判定用的片段：虚线元素按虚线段展开，其余按整段——`stroke-dasharray` 画出的
  // 中心线不展开就只是一条长线段，点划签名与「被实线覆盖」都看不出来。
  const pieces: Segment[] = []
  const centerlinePieces: Segment[] = []
  const leaderSegments: Segment[] = []
  const terminalSegments: Segment[] = []
  const terminalPolys: Poly[] = []
  const solidSegments: Segment[] = []
  for (const shape of scan.shapes) {
    const terminal = shape.role === TERMINAL_ROLE
    for (const subpath of shape.subpaths) {
      const segments = subpathSegments(subpath)
      if (shape.role === CENTERLINE_ROLE) {
        if (shape.dashPatternMm === undefined) centerlinePieces.push(...segments)
        else for (const segment of segments) centerlinePieces.push(...dashSegments(segment, shape.dashPatternMm))
      } else if (terminal) {
        terminalSegments.push(...segments)
        if (subpath.closed) terminalPolys.push(subpath.points)
      } else {
        if (shape.role === LEADER_ROLE) leaderSegments.push(...segments)
        if (shape.stroked) solidSegments.push(...segments)
      }
      drawn.push(...segments.map(segment => ({
        segment,
        order: shape.order,
        leader: shape.role === LEADER_ROLE,
        terminal,
        ...(shape.leaderPart === undefined ? {} : { leaderPart: shape.leaderPart }),
        ...(shape.leaderBaseline ? { leaderBaseline: true } : {}),
        ...(shape.annotationId === undefined ? {} : { annotationId: shape.annotationId }),
        ...(shape.group === undefined ? {} : { group: shape.group }),
      })))
      // 端子是实心符号，不算图线：不参与遮挡、轮廓叠压与剖面线分组判定。
      if (terminal) continue
      // 不透明填充的闭合轮廓遮挡更早绘制的图元；开放子路径的填充按闭合处理，故不列入。
      if (shape.occludes && subpath.closed) occluders.push({ points: subpath.points, order: shape.order })
      if (subpath.closed) {
        outlines.push(subpath.points)
        outlineGroups.push(shape.hatchGroup)
        outlineStroked.push(shape.stroked)
      } else {
        openSegments.push(...segments)
        if (shape.role !== LEADER_ROLE && shape.role !== CENTERLINE_ROLE) openNonLeader.push(...segments)
      }
      if (shape.dashPatternMm === undefined) {
        pieces.push(...mergeContinuousCollinear(segments))
      } else {
        for (const segment of segments) pieces.push(...dashSegments(segment, shape.dashPatternMm))
      }
    }
  }

  for (const shape of scan.shapes) {
    if (!shape.solidInk || !shape.regionFill) continue
    const rings = shape.subpaths.filter(subpath => subpath.closed).map(subpath => subpath.points)
    if (rings.length > 0) solidFills.push({ rings, evenOdd: shape.fillRule === 'evenodd' })
  }
  // 端子是实心圆点或箭头：它的折线轮廓不是图线，不能参与引线角度、净距与贯穿判定。
  const lineDrawn = drawn.filter(item => !item.terminal)
  const labelGaps = labelGapMeasurements(scan.texts, lineDrawn)
  const findings: RenderCheckFinding[] = []
  if (scan.unmeasured.length > 0) {
    findings.push({
      check: 'not-measured',
      message: `以下事实未量测或只作近似：${scan.unmeasured.join('；')}。这些范围内的缺陷不会出现在本报告里，近似项为估计值`,
    })
  }
  const hatchLines = hatchSegments(outlines, openNonLeader)
  findings.push(...leaderCrossingFindings(lineDrawn))
  findings.push(...leaderAngleFindings(lineDrawn, hatchLines))
  findings.push(...leaderOverHatchFindings(lineDrawn, hatchLines))
  const labelGapMm = options.labelGapMm
  if (labelGapMm !== undefined && Number.isFinite(labelGapMm) && labelGapMm >= 0) {
    const tolerance = options.labelGapToleranceMm
    const toleranceMm = tolerance !== undefined && Number.isFinite(tolerance) && tolerance >= 0
      ? tolerance
      : DEFAULT_LABEL_GAP_TOLERANCE_MM
    findings.push(...labelGapFindings(labelGaps, labelGapMm, toleranceMm))
  }
  const crossed = new Set<number>()
  const solidCovered = new Set<number>()
  scan.texts.forEach((text, index) => {
    if (!textCoveredBySolid(text, solidFills)) return
    solidCovered.add(index)
    findings.push({
      check: 'text-clearance',
      message: `图面文字「${text.content}」落在涂黑实心区域内：黑底覆盖文字，无法清楚识别；应将文字移到空白区域或缩小涂黑区域`,
    })
  })
  scan.texts.forEach((text, index) => {
    if (solidCovered.has(index)) return
    const quad = textQuad(text)
    // 边标签与它自己的边同组：Graphviz 把边标签放在边旁，二者共用一段文字框，
    // 这不是「标签压到别的线」的缺陷。跨组仍判——那才是真正的压线。
    const hit = lineDrawn.some(item => !(sameGroup(text, item) && item.group?.kind === 'edge')
      && visiblePieces(item, occluders)
        .some(piece => quadCrossedBySegment(quad, [piece.x1, piece.y1], [piece.x2, piece.y2])))
    if (!hit) return
    crossed.add(index)
    findings.push({
      check: 'text-crossed-by-line',
      message: `图面文字「${text.content}」被线条贯穿：引线或轮廓线穿过了文字外框；文字应落在零件轮廓或元件符号之外，引线应止于文字外框之外`,
    })
  })
  findings.push(...textClearanceFindings(
    scan.texts,
    lineDrawn,
    occluders,
    options.textClearanceMm ?? DEFAULT_TEXT_CLEARANCE_MM,
    new Set([...crossed, ...solidCovered]),
  ))
  findings.push(...coveredCenterlines(pieces))
  const centerlineCrossing = centerlineCrossesLeaderFinding(
    centerlinePieces,
    leaderSegments,
    terminalSegments,
    terminalPolys,
  )
  if (centerlineCrossing !== undefined) findings.push(centerlineCrossing)
  const centerlineOverlap = centerlineOverlapFinding(
    centerlinePieces,
    solidSegments,
    options.centerlineOverlapScale ?? 1,
  )
  if (centerlineOverlap !== undefined) findings.push(centerlineOverlap)
  const ink = inkOutsideCanvas(scan)
  if (ink !== undefined) findings.push(ink)
  // 两两比较是 O(n²)：超过上限时整组跳过并报未量测，避免大图把复核拖住。
  if (outlines.length > PAIRWISE_OUTLINE_LIMIT) {
    findings.push({
      check: 'not-measured',
      message: `闭合轮廓 ${String(outlines.length)} 个，超过 ${String(PAIRWISE_OUTLINE_LIMIT)} 个的两两比较上限：未做剖面线碰撞与轮廓叠压判定，请人工复核`,
    })
  } else {
    // 两处都用同一份剖面线集合：引线与中心线不是填充线，混进来会把它们报成相邻零件的剖面线。
    findings.push(...hatchCollisions(outlines, [...hatchLines], outlineGroups))
    findings.push(...outlineOverlaps(outlines, outlineGroups, outlineStroked))
  }
  // 字高按文字占位框的高（`O→O+e2` 的模）量：它已经是字号换算到根坐标系的结果，
  // 与「文字被贯穿」「标号净距」同一口径。
  const fontHeightsMm = scan.texts.map((text) => {
    const corners = quadCorners(textQuad(text))
    const up = corners[3]
    const origin = corners[0]
    return Math.round(Math.hypot(up[0] - origin[0], up[1] - origin[1]) * 100) / 100
  })
  const smallestFont = fontBelowMinimum(scan.texts, fontHeightsMm, options.minFontMm)
  if (smallestFont !== undefined) findings.push(smallestFont)

  const strokeCounts = new Map<number, number>()
  for (const shape of scan.shapes) {
    if (!shape.stroked) continue
    const width = Math.round(shape.strokeWidthMm * 1000) / 1000
    strokeCounts.set(width, (strokeCounts.get(width) ?? 0) + 1)
  }
  const orientationCounts = new Map<number, number>()
  for (const item of lineDrawn) {
    const key = Math.round(angleFromHorizontal(item.segment) * 10) / 10
    orientationCounts.set(key, (orientationCounts.get(key) ?? 0) + 1)
  }

  // 版面利用率：只在调用方给了下限、且画布尺寸可换算成毫米时才判。分母是**这张图
  // 自己的画布**，不是与金样或标准图对比——两边的画布来源不同（生成图是落版纸面、
  // 标准图是从附图页裁过的），跨图比它没有意义。
  const minSheetFillRatio = options.minSheetFillRatio
  if (minSheetFillRatio !== undefined && minSheetFillRatio > 0
    && scan.widthMm !== undefined && scan.heightMm !== undefined) {
    const bounds = inkBounds(scan)
    if (bounds !== undefined) {
      const canvasArea = scan.widthMm * scan.heightMm
      const contentArea = (bounds.maxX - bounds.minX) * (bounds.maxY - bounds.minY)
      const ratio = canvasArea > 0 ? contentArea / canvasArea : 0
      if (ratio < minSheetFillRatio) {
        findings.push({
          check: 'sheet-underfill',
          advisory: true,
          message: `图面内容只占画布的 ${(ratio * 100).toFixed(1)}%（下限 ${(minSheetFillRatio * 100).toFixed(0)}%）：图形可能撑不满纸面，缩小复制后细节更难辨认；调整投影比例或改用更紧凑的视图`,
        })
      }
    }
  }

  return {
    ...(scan.widthMm === undefined ? {} : { widthMm: scan.widthMm }),
    ...(scan.heightMm === undefined ? {} : { heightMm: scan.heightMm }),
    textCount: scan.texts.length,
    ...(fontHeightsMm.length === 0 ? {} : { minFontMm: Math.min(...fontHeightsMm) }),
    labelGaps,
    strokeWidthMm: [...strokeCounts]
      .map(([stroke, count]) => ({ widthMm: stroke, count }))
      .sort((left, right) => left.widthMm - right.widthMm),
    orientationDeg: [...orientationCounts]
      .map(([value, count]) => ({ orientationDeg: value, count }))
      .sort((left, right) => right.count - left.count),
    findings,
  }
}
