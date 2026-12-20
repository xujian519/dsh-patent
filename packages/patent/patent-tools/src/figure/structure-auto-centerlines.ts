/**
 * 结构线稿自动中心线的共享后处理：视图显示去重、逐组冲突降级与统计。
 *
 * 工具链路（generate_structure_figure）与 PDIR 正式构建（freecad-pdir）共用这一份
 * 逻辑，保证自动中心线的长度、去重与文字/引线冲突降级一致；Python 只负责按物理
 * 特征输出识别数据与初始/重试候选，不参与冲突判定。
 * @module @deepseek-ai/dsh-patent-tools/figure/structure-auto-centerlines
 */

import { checkFigureRendering } from './render-check.ts'
import { applyStructureCenterlines } from './structure-svg-postprocess.ts'
import type { StructureCenterline } from './structure-svg-postprocess.ts'

/** 圆柱特征角色（与 manifest `cylinders[].role` 同一取值）。 */
export type AutoCenterlineRole = 'through_hole' | 'blind_hole' | 'shaft'

/** 自动中心线所需的圆柱特征字段；结构化兼容 manifest 的 `StructureManifestCylinder`。 */
export type AutoCenterlineCylinder = {
  featureId: string
  role: AutoCenterlineRole
  center2d: readonly number[] | null
  axis2d: readonly number[] | null
  diameter: number
  centerlines: readonly { from: readonly number[]; to: readonly number[] }[]
  retryCenterlines: readonly { from: readonly number[]; to: readonly number[] }[]
  visibleInView?: boolean
}

/** 自动中心线文字净距基准（毫米）；落版前按 `1 / min(1, pageScale)` 放大检查。 */
export const DEFAULT_AUTO_CENTERLINE_TEXT_CLEARANCE_MM = 1.5

/** 自动中心线冲突判据集合（由 `checkFigureRendering` 产出）。 */
export const AUTO_CENTERLINE_CONFLICT_CHECKS = new Set([
  'text-crossed-by-line',
  'text-clearance',
  'centerline-covered',
  'centerline-crosses-leader',
  'centerline-overlap',
  'ink-outside-canvas',
])

/** 一次自动中心线处理的统计。 */
export type AutoCenterlineStats = {
  /** 初始候选一次通过的组数。 */
  drawn: number
  /** 初始冲突、改用缩短候选后通过的组数。 */
  retried: number
  /** 初始与缩短候选都冲突而跳过的组数。 */
  skipped: number
}

/** 共享自动中心线处理的结果。 */
export type AutoCenterlinesResult = AutoCenterlineStats & {
  /** 手工中心线与接受的自动中心线都已写入的 SVG。 */
  svg: string
  /** 已接受的自动中心线段（不含手工中心线），供 PDIR 路径生成 PDIR-G 图元。 */
  accepted: StructureCenterline[]
  /** 逐组降级告警（含图号、视图、featureId、角色、直径与动作）。 */
  warnings: string[]
}

/** 共享自动中心线处理入参。 */
export type AutoCenterlinesArgs = {
  /** 当前视图 SVG 文本。 */
  svg: string
  /** 图号（告警前缀）。 */
  figureNumber: number
  /** 视图名。 */
  viewName: string
  /** 视图条目种类；`detail` 不生成自动中心线。 */
  viewKind: 'view' | 'detail'
  /** 是否分解图；分解图不生成自动中心线。 */
  exploded: boolean
  /** 本次视图已识别出的圆柱特征。 */
  cylinders: readonly AutoCenterlineCylinder[]
  /** 调用方显式提供的手工中心线（画布帧毫米）。 */
  manualCenterlines: readonly StructureCenterline[]
  /** 解析后的自动中心线开关。 */
  autoCenterlines: boolean
  /** 文字净距选项（毫米）；缺省使用 render-check 默认值 1.5。 */
  textClearanceMm?: number
  /** 额外诊断前缀（如组件标签）；缺省 `图N viewName`。 */
  label?: string
}

type NormalizedSegment = { from: [number, number]; to: [number, number] }

type CandidateGroup = {
  kind: 'circle' | 'axis'
  featureIds: string[]
  featureId: string
  role: AutoCenterlineRole
  diameter: number
  initial: StructureCenterline[]
  retry: StructureCenterline[]
}

function isFinitePoint(value: readonly number[]): value is readonly [number, number] {
  return value.length === 2 && Number.isFinite(value[0]) && Number.isFinite(value[1])
}

function normalizeSegments(lines: readonly { from: readonly number[]; to: readonly number[] }[]): NormalizedSegment[] {
  const out: NormalizedSegment[] = []
  for (const line of lines) {
    if (!isFinitePoint(line.from) || !isFinitePoint(line.to)) continue
    if (line.from[0] === line.to[0] && line.from[1] === line.to[1]) continue
    out.push({ from: [line.from[0], line.from[1]], to: [line.to[0], line.to[1]] })
  }
  return out
}

function sameSegments(left: readonly StructureCenterline[], right: readonly StructureCenterline[]): boolean {
  if (left.length !== right.length) return false
  return left.every((line, index) => {
    const other = right[index] as StructureCenterline
    return line.from[0] === other.from[0] && line.from[1] === other.from[1]
      && line.to[0] === other.to[0] && line.to[1] === other.to[1]
  })
}

function roundCoordinate(value: number): number {
  return Math.round(value * 10000) / 10000
}

function makeCenterline(from: readonly [number, number], to: readonly [number, number]): StructureCenterline {
  return {
    from: [roundCoordinate(from[0]), roundCoordinate(from[1])],
    to: [roundCoordinate(to[0]), roundCoordinate(to[1])],
  }
}

function circleGroups(cylinders: readonly AutoCenterlineCylinder[]): CandidateGroup[] {
  const buckets: { x: number; y: number; members: AutoCenterlineCylinder[] }[] = []
  for (const cylinder of cylinders) {
    if (cylinder.visibleInView === false) continue
    if (cylinder.axis2d !== null) continue
    if (cylinder.center2d === null || !isFinitePoint(cylinder.center2d)) continue
    const initial = normalizeSegments(cylinder.centerlines)
    if (initial.length === 0) continue
    const [x, y] = cylinder.center2d
    let bucket = buckets.find(item => Math.hypot(item.x - x, item.y - y) < 0.01)
    if (bucket === undefined) {
      bucket = { x, y, members: [] }
      buckets.push(bucket)
    }
    bucket.members.push(cylinder)
  }
  const groups: CandidateGroup[] = []
  for (const bucket of buckets) {
    const sorted = [...bucket.members].sort((left, right) => left.featureId.localeCompare(right.featureId))
    const representative = sorted.reduce((best, current) => (
      current.diameter > best.diameter
        || (current.diameter === best.diameter && current.featureId.localeCompare(best.featureId) < 0)
        ? current
        : best
    ))
    const initial = normalizeSegments(representative.centerlines)
    const retry = normalizeSegments(representative.retryCenterlines)
    if (initial.length === 0) continue
    groups.push({
      kind: 'circle',
      featureIds: sorted.map(item => item.featureId),
      featureId: representative.featureId,
      role: representative.role,
      diameter: Math.max(...sorted.map(item => item.diameter)),
      initial,
      retry,
    })
  }
  return groups
}

type AxisBucket = {
  directionX: number
  directionY: number
  normalX: number
  normalY: number
  offset: number
  members: AutoCenterlineCylinder[]
  initialIntervals: [number, number][]
  retryIntervals: [number, number][]
}

function axisLineOf(segment: NormalizedSegment): { dx: number; dy: number; nx: number; ny: number; offset: number } | undefined {
  const dx = segment.to[0] - segment.from[0]
  const dy = segment.to[1] - segment.from[1]
  const length = Math.hypot(dx, dy)
  if (length <= 1e-9) return undefined
  let ux = dx / length
  let uy = dy / length
  if (ux < -1e-9 || (Math.abs(ux) <= 1e-9 && uy < 0)) {
    ux = -ux
    uy = -uy
  }
  const nx = -uy
  const ny = ux
  return {
    dx: ux,
    dy: uy,
    nx,
    ny,
    offset: nx * segment.from[0] + ny * segment.from[1],
  }
}

function intervalOnLine(segment: NormalizedSegment, ux: number, uy: number): [number, number] | undefined {
  const first = ux * segment.from[0] + uy * segment.from[1]
  const second = ux * segment.to[0] + uy * segment.to[1]
  return first <= second ? [first, second] : [second, first]
}

function axisGroups(cylinders: readonly AutoCenterlineCylinder[]): CandidateGroup[] {
  const buckets: AxisBucket[] = []
  for (const cylinder of cylinders) {
    if (cylinder.visibleInView === false) continue
    if (cylinder.axis2d === null) continue
    const initial = normalizeSegments(cylinder.centerlines)
    if (initial.length === 0) continue
    const firstLine = axisLineOf(initial[0] as NormalizedSegment)
    if (firstLine === undefined) continue
    let bucket = buckets.find(item =>
      Math.abs(item.directionX * firstLine.dx + item.directionY * firstLine.dy) >= 0.9999
      && Math.abs(item.offset - firstLine.offset) <= 0.01)
    if (bucket === undefined) {
      bucket = {
        directionX: firstLine.dx,
        directionY: firstLine.dy,
        normalX: firstLine.nx,
        normalY: firstLine.ny,
        offset: firstLine.offset,
        members: [],
        initialIntervals: [],
        retryIntervals: [],
      }
      buckets.push(bucket)
    }
    bucket.members.push(cylinder)
    for (const segment of initial) {
      const interval = intervalOnLine(segment, bucket.directionX, bucket.directionY)
      if (interval !== undefined) bucket.initialIntervals.push(interval)
    }
    for (const segment of normalizeSegments(cylinder.retryCenterlines)) {
      const interval = intervalOnLine(segment, bucket.directionX, bucket.directionY)
      if (interval !== undefined) bucket.retryIntervals.push(interval)
    }
  }
  const groups: CandidateGroup[] = []
  for (const bucket of buckets) {
    const sorted = [...bucket.members].sort((left, right) => left.featureId.localeCompare(right.featureId))
    const makeSegments = (intervals: readonly [number, number][]): StructureCenterline[] => {
      if (intervals.length === 0) return []
      const start = Math.min(...intervals.map(interval => interval[0]))
      const end = Math.max(...intervals.map(interval => interval[1]))
      const baseX = bucket.normalX * bucket.offset
      const baseY = bucket.normalY * bucket.offset
      return [makeCenterline(
        [baseX + bucket.directionX * start, baseY + bucket.directionY * start],
        [baseX + bucket.directionX * end, baseY + bucket.directionY * end],
      )]
    }
    const initial = makeSegments(bucket.initialIntervals)
    if (initial.length === 0) continue
    const representative = sorted[0] as AutoCenterlineCylinder
    groups.push({
      kind: 'axis',
      featureIds: sorted.map(item => item.featureId),
      featureId: representative.featureId,
      role: representative.role,
      diameter: Math.max(...sorted.map(item => item.diameter)),
      initial,
      retry: makeSegments(bucket.retryIntervals),
    })
  }
  return groups
}

function findingCounts(
  findings: readonly { readonly check: string; readonly message: string }[],
): Map<string, number> {
  const counts = new Map<string, number>()
  for (const finding of findings) {
    if (!AUTO_CENTERLINE_CONFLICT_CHECKS.has(finding.check)) continue
    const key = `${finding.check}\u0000${finding.message}`
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}

function newConflictChecks(
  candidate: readonly { readonly check: string; readonly message: string }[],
  baseline: ReadonlyMap<string, number>,
): string[] {
  const remaining = new Map(baseline)
  const conflicts: string[] = []
  for (const finding of candidate) {
    if (!AUTO_CENTERLINE_CONFLICT_CHECKS.has(finding.check)) continue
    const key = `${finding.check}\u0000${finding.message}`
    const count = remaining.get(key) ?? 0
    if (count > 0) {
      remaining.set(key, count - 1)
      continue
    }
    conflicts.push(finding.check)
  }
  return [...new Set(conflicts)]
}

function formatDiameter(value: number): string {
  return String(Math.round(value * 100) / 100)
}

/**
 * 为单个视图的可见圆柱特征生成自动中心线，并逐组执行冲突降级。
 *
 * 手工中心线先写入并作为冲突比较基准；每个去重组先试初始候选，出现新增冲突时
 * 改试缩短候选，仍冲突则整组跳过并写 warning。旧无 `cylinders` 的视图或关闭自动
 * 中心线时只返回写入手工中心线后的 SVG，与原行为逐字节一致。
 * @param args - 视图 SVG、手工/自动候选、开关与告警上下文。
 * @returns 改写后的 SVG、已接受自动线段、统计与警告。
 */
export function resolveAutoViewCenterlines(args: AutoCenterlinesArgs): AutoCenterlinesResult {
  const base = applyStructureCenterlines(args.svg, args.manualCenterlines)
  const empty: AutoCenterlinesResult = {
    svg: base.svg,
    accepted: [],
    warnings: [],
    drawn: 0,
    retried: 0,
    skipped: 0,
  }
  if (!args.autoCenterlines) return empty
  if (args.viewKind !== 'view' || args.exploded || args.viewName === 'iso') return empty
  if (args.cylinders.length === 0) return empty

  const groups = [...circleGroups(args.cylinders), ...axisGroups(args.cylinders)]
  if (groups.length === 0) return empty

  const renderOptions = args.textClearanceMm === undefined ? {} : { textClearanceMm: args.textClearanceMm }
  let currentSvg = base.svg
  let baseline = findingCounts(checkFigureRendering(base.svg, renderOptions).findings)
  const accepted: StructureCenterline[] = []
  const warnings: string[] = []
  const prefix = args.label ?? `图${String(args.figureNumber)} ${args.viewName}`
  const stats = { drawn: 0, retried: 0, skipped: 0 }

  for (const group of groups) {
    const featureLabel = group.featureIds.length > 1
      ? `${group.featureId}（合并 ${String(group.featureIds.length)} 个特征）`
      : group.featureId
    const initialSvg = applyStructureCenterlines(currentSvg, group.initial)
    const initialFindings = checkFigureRendering(initialSvg.svg, renderOptions)
    const initialConflicts = newConflictChecks(initialFindings.findings, baseline)
    if (initialConflicts.length === 0) {
      currentSvg = initialSvg.svg
      baseline = findingCounts(initialFindings.findings)
      accepted.push(...group.initial)
      stats.drawn += 1
      continue
    }
    const canRetry = group.retry.length > 0 && !sameSegments(group.retry, group.initial)
    if (canRetry) {
      const retrySvg = applyStructureCenterlines(currentSvg, group.retry)
      const retryFindings = checkFigureRendering(retrySvg.svg, renderOptions)
      const retryConflicts = newConflictChecks(retryFindings.findings, baseline)
      if (retryConflicts.length === 0) {
        currentSvg = retrySvg.svg
        baseline = findingCounts(retryFindings.findings)
        accepted.push(...group.retry)
        stats.retried += 1
        warnings.push(
          `${prefix} 自动中心线已缩短：featureId=${featureLabel}，角色=${group.role}，直径=${formatDiameter(group.diameter)}毫米；`
          + `初始候选与图面冲突（${[...new Set(initialConflicts)].join('、')}），已改用缩短候选`,
        )
        continue
      }
      stats.skipped += 1
      warnings.push(
        `${prefix} 自动中心线已跳过：featureId=${featureLabel}，角色=${group.role}，直径=${formatDiameter(group.diameter)}毫米；`
        + `初始与缩短候选均与图面冲突（${[...new Set([...initialConflicts, ...retryConflicts])].join('、')}）`,
      )
      continue
    }
    stats.skipped += 1
    warnings.push(
      `${prefix} 自动中心线已跳过：featureId=${featureLabel}，角色=${group.role}，直径=${formatDiameter(group.diameter)}毫米；`
      + `候选与图面冲突（${[...new Set(initialConflicts)].join('、')}）且无可用缩短候选`,
    )
  }
  return { svg: currentSvg, accepted, warnings, ...stats }
}
