/**
 * FreeCAD 结构线稿的逐视图锚点适配器。
 *
 * manifest 的每个视图各自携带锚点、投影点与可见性；本模块把视图名与零件下标
 * 解析为 PDIR 标识，再交给 `buildViewAnchors` 生成按视图独立的锚点 id。视图或
 * 零件映射缺失、锚点未声明归属、投影点非法都 fail loud，不跳过锚点。没有锚点
 * 的视图（如局部放大视图）不要求视图映射。
 * @module @deepseek-ai/dsh-patent-tools/figure/solver/providers/freecad
 */

import type {
  ComponentId,
  GeometryAnchor,
  Point,
  ViewId,
} from '@deepseek-ai/dsh-patent-core'
import { buildViewAnchors } from '../anchors.ts'
import type { ViewAnchorCandidate } from '../anchors.ts'
import { FigureSolverError } from '../contracts.ts'

/** manifest 中一个锚点的最小事实；与 `StructureManifestAnchor` 结构兼容。 */
export type FreeCadAnchorFact = {
  /** 件号，只用于错误定位。 */
  readonly numeral: string
  /** 锚点声明的零件下标；`null` 表示未声明归属。 */
  readonly model: number | null
  /** 该视图帧下的投影点（毫米）。 */
  readonly point2d: readonly number[]
  /** 渲染器回写的逐视图可见性；缺省记 `not_assessed`。 */
  readonly visibility?: GeometryAnchor['visibility']
  /** 锚点来源；manifest 未记录时按 `auto` 处理。 */
  readonly source?: GeometryAnchor['source']
}

/** manifest 中一个视图的锚点事实；与 `StructureManifestView` 结构兼容。 */
export type FreeCadViewFacts = {
  /** manifest 视图名（`iso`、`front` 等）。 */
  readonly name: string
  /** 该视图的锚点。 */
  readonly anchors: readonly FreeCadAnchorFact[]
}

/** 视图名与零件下标的 PDIR 映射。 */
export type FreeCadAnchorRefs = {
  /** manifest 视图名 → PDIR 视图 id；有锚点的视图必须登记。 */
  readonly viewIds: Readonly<Record<string, ViewId>>
  /** 零件下标 → 部件 id；下标与 `callouts[].model` 同一口径。 */
  readonly componentIds: readonly ComponentId[]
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
 * 读取 manifest 锚点的投影点。
 * @param fact - manifest 锚点事实。
 * @param where - 定位文本。
 * @returns 毫米坐标。
 * @throws FigureSolverError `point2d` 不是两个有限数时。
 */
function readPoint(fact: FreeCadAnchorFact, where: string): Point {
  const xMm = fact.point2d[0]
  const yMm = fact.point2d[1]
  if (
    fact.point2d.length !== 2
    || xMm === undefined
    || yMm === undefined
    || !Number.isFinite(xMm)
    || !Number.isFinite(yMm)
  ) {
    invalid(`${where} 的 point2d 必须是两个有限数（毫米）`)
  }
  return { xMm, yMm }
}

/**
 * 解析 manifest 锚点声明的部件。
 * @param fact - manifest 锚点事实。
 * @param where - 定位文本。
 * @param componentIds - 零件下标 → 部件 id。
 * @returns 部件 id。
 * @throws FigureSolverError 未声明归属、下标越界或映射缺失时。
 */
function readComponent(
  fact: FreeCadAnchorFact,
  where: string,
  componentIds: readonly ComponentId[],
): ComponentId {
  if (fact.model === null) invalid(`${where} 没有声明归属零件（model 为 null）`)
  const componentId = componentIds[fact.model]
  if (componentId === undefined) {
    invalid(`${where} 的零件下标 ${String(fact.model)} 没有对应的 PDIR 部件`)
  }
  return componentId
}

/**
 * 把 FreeCAD manifest 的逐视图锚点映射为 PDIR-G 锚点。
 *
 * 每个视图独立生成锚点 id 与可见性；同一个三维点投影到两个视图也只共享坐标
 * 来源，不共享可见性结论。
 * @param views - manifest 视图及其锚点事实。
 * @param refs - 视图与零件的 PDIR 映射。
 * @returns 按 manifest 顺序排列的 PDIR-G 锚点。
 * @throws FigureSolverError 有锚点的视图未登记、零件归属或投影点非法时。
 */
export function freeCadViewAnchors(
  views: readonly FreeCadViewFacts[],
  refs: FreeCadAnchorRefs,
): readonly GeometryAnchor[] {
  const candidates: ViewAnchorCandidate[] = []
  for (const view of views) {
    if (view.anchors.length === 0) continue
    const viewId = refs.viewIds[view.name]
    if (viewId === undefined) invalid(`FreeCAD 视图 ${view.name} 没有对应的 PDIR 视图`)
    for (const fact of view.anchors) {
      const where = `FreeCAD 视图 ${view.name} 的锚点 ${fact.numeral}`
      candidates.push({
        viewId,
        componentId: readComponent(fact, where, refs.componentIds),
        point: readPoint(fact, where),
        source: fact.source ?? 'auto',
        ...(fact.visibility === undefined ? {} : { visibility: fact.visibility }),
      })
    }
  }
  return buildViewAnchors(candidates)
}
