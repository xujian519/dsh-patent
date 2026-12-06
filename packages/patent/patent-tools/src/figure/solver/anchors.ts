/**
 * 逐视图锚点的身份与可见性解析。
 *
 * 锚点身份由视图、部件与该部件在本视图内的候选序号组成：同一部件在两个视图
 * 得到不同 id，各自保存自己的可见性结论。候选保留渲染器的观测值；没有证据的
 * 候选记 `not_assessed`，被遮挡的候选不能被读成可见。需要为标注选点时，
 * `selectVisibleAnchor` 只在同一视图、同一部件的候选里取第一个可见锚点，
 * 没有可见候选就明确返回 `not_assessed`。
 * @module @deepseek-ai/dsh-patent-tools/figure/solver/anchors
 */

import { brandString } from '@deepseek-ai/dsh-brand'
import type {
  AnchorId,
  ComponentId,
  GeometryAnchor,
  Point,
  ViewId,
} from '@deepseek-ai/dsh-patent-core'
import { FigureSolverError } from './contracts.ts'

/** 锚点可见性；与 PDIR-G 的 `GeometryAnchor.visibility` 同一取值。 */
export type AnchorVisibility = GeometryAnchor['visibility']

/** 同一视图内的一个候选锚点。 */
export type ViewAnchorCandidate = {
  /** 候选所在的 PDIR 视图。 */
  readonly viewId: ViewId
  /** 候选指向的部件。 */
  readonly componentId: ComponentId
  /** 图面毫米坐标。 */
  readonly point: Point
  /** 锚点来源：求解器自动选点或调用方显式给出。 */
  readonly source: GeometryAnchor['source']
  /** 渲染器观测；缺省表示没有证据，解析为 `not_assessed`。 */
  readonly visibility?: AnchorVisibility
}

/** 一个部件在一张视图里的可见锚点选择结果。 */
export type ViewAnchorSelection =
  | { readonly status: 'visible'; readonly anchor: GeometryAnchor }
  | {
    readonly status: 'not_assessed'
    readonly viewId: ViewId
    readonly componentId: ComponentId
  }

/**
 * 抛出一个布局不合法错误。
 * @param message - 具体违反项。
 * @throws FigureSolverError 总是抛出。
 */
function invalid(message: string): never {
  throw new FigureSolverError('layout-invalid', message)
}

/**
 * 生成逐视图锚点 id。
 *
 * id 同时含视图与部件，因此同一部件在不同视图不会共享身份；序号区分同一部件
 * 在同一视图内的多个候选点。
 * @param viewId - 锚点所属视图。
 * @param componentId - 锚点所属部件。
 * @param ordinal - 该部件在该视图内的候选序号（0 起）。
 * @returns 品牌化的锚点 id。
 * @throws FigureSolverError 序号不是非负整数时。
 */
export function anchorId(viewId: ViewId, componentId: ComponentId, ordinal: number): AnchorId {
  if (!Number.isInteger(ordinal) || ordinal < 0) {
    invalid(`锚点序号必须是非负整数：${String(ordinal)}`)
  }
  return brandString<AnchorId>(`anchor:${viewId}:${componentId}:${String(ordinal)}`)
}

/**
 * 把候选锚点解析为 PDIR-G 的逐视图锚点。
 *
 * 每个候选都保留为一条锚点，锚点 id 在所属视图与部件内按出现顺序编号。观测值
 * 原样保留；缺省观测记 `not_assessed`，遮挡与未评估都不会被改写为可见。
 * @param candidates - 按图面顺序给出的候选锚点。
 * @returns PDIR-G 锚点；顺序与输入一致。
 * @throws FigureSolverError 视图或部件 id 为空、坐标非有限时。
 */
export function buildViewAnchors(
  candidates: readonly ViewAnchorCandidate[],
): readonly GeometryAnchor[] {
  const ordinals = new Map<string, number>()
  return candidates.map((candidate) => {
    const { viewId, componentId, point } = candidate
    if (viewId === '') invalid('锚点的 viewId 不能为空')
    if (componentId === '') invalid(`视图 ${viewId} 的锚点 componentId 不能为空`)
    if (!Number.isFinite(point.xMm) || !Number.isFinite(point.yMm)) {
      invalid(`视图 ${viewId} 的部件 ${componentId} 的锚点坐标必须是有限数（毫米）`)
    }
    const group = `${viewId}\u0000${componentId}`
    const ordinal = ordinals.get(group) ?? 0
    ordinals.set(group, ordinal + 1)
    return {
      id: anchorId(viewId, componentId, ordinal),
      viewId,
      componentId,
      point: { xMm: point.xMm, yMm: point.yMm },
      visibility: candidate.visibility ?? 'not_assessed',
      source: candidate.source,
    }
  })
}

/**
 * 为一张视图里的部件选择可见锚点。
 *
 * 只在给定视图与部件的候选里查找：另一个视图里的可见锚点不能证明本视图可见。
 * 第一个 `visible` 候选胜出；没有可见候选时返回 `not_assessed`，调用方不得
 * 改用遮挡点继续出图。
 * @param anchors - PDIR-G 锚点集合。
 * @param viewId - 目标视图。
 * @param componentId - 目标部件。
 * @returns 可见锚点或未评估结果。
 */
export function selectVisibleAnchor(
  anchors: readonly GeometryAnchor[],
  viewId: ViewId,
  componentId: ComponentId,
): ViewAnchorSelection {
  const anchor = anchors.find(candidate =>
    candidate.viewId === viewId
    && candidate.componentId === componentId
    && candidate.visibility === 'visible')
  if (anchor === undefined) return { status: 'not_assessed', viewId, componentId }
  return { status: 'visible', anchor }
}
