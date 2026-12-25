/**
 * 将 CAD 复核线程投影到 PDIR-G 的共享毫米画布。
 *
 * 投影只查线程自己的 componentId；同视图没有该部件锚点时不会借用其他部件。
 * 坐标始终来自 PDIR-G 坐标系或显式视图提示，不读取 SVG viewBox。
 * @module @deepseek-ai/dsh-patent-tools/figure/cad-review-projection
 */

import type {
  CadReviewLocationHint,
  PdirGeometry,
  Point,
  ViewId,
} from '@deepseek-ai/dsh-patent-core'

type Visibility = 'visible' | 'occluded' | 'not_assessed'

/** 待投影的复核意见。 */
export type CadReviewProjectionOpinion = {
  readonly threadId: string
  readonly componentId: string
  readonly ruleId: string
  readonly locationHint?: CadReviewLocationHint
}

/** 视图到名称和可选视图原点偏移的映射。 */
export type CadReviewViewMapping = {
  readonly viewId: ViewId
  readonly viewName?: string
  readonly offsetXMm?: number
  readonly offsetYMm?: number
}

/** 调用方射线检测得到的逐线程可见性结论。 */
export type CadReviewVisibilityEvidence = {
  readonly threadId: string
  readonly componentId: string
  readonly ruleId: string
  readonly viewId: ViewId
  readonly visibility: Visibility
  /** 精确到该视图中某个锚点的可见性证据；缺省时只允许单锚点回退。 */
  readonly anchorId?: string
}

/** 一条意见在一个视图中的投影。 */
export type CadReviewViewProjection = {
  readonly viewId: ViewId
  readonly viewName?: string
  readonly pointSharedMm?: Point
  readonly visibility: Visibility
  readonly coordinateSpace: 'pdir-shared-mm' | 'unlocalized'
  /** `not-required` 表示锚点已是共享坐标；`view-offset-applied` 表示提示已换算。 */
  readonly canvasConversion: 'not-required' | 'view-offset-applied' | 'offset-required' | 'unavailable'
  readonly reason?: string
}

/** 一条意见的完整视图投影。 */
export type CadReviewProjection = {
  readonly threadId: string
  readonly componentId: string
  readonly ruleId: string
  readonly views: readonly CadReviewViewProjection[]
  readonly unlocatedReason?: 'component-not-in-pdir' | 'component-anchor-missing'
}

/**
 * 投影复核意见到各相关视图。
 * @param input - PDIR-G、意见、视图映射与可选脚本可见性结论。
 * @returns 每条意见的逐视图毫米坐标与可见性。
 */
export function projectCadReviewThreads(input: {
  readonly pdir: PdirGeometry
  readonly opinions: readonly CadReviewProjectionOpinion[]
  readonly views?: readonly CadReviewViewMapping[]
  readonly visibility?: readonly CadReviewVisibilityEvidence[]
}): readonly CadReviewProjection[] {
  return input.opinions.map((opinion) => {
    const ownAnchors = input.pdir.anchors.filter(anchor => String(anchor.componentId) === opinion.componentId)
    const ownElements = input.pdir.elements.filter(element => element.owner.kind === 'component'
      && String(element.owner.id) === opinion.componentId)
    if (ownAnchors.length === 0 && ownElements.length === 0) {
      return {
        threadId: opinion.threadId,
        componentId: opinion.componentId,
        ruleId: opinion.ruleId,
        views: [],
        unlocatedReason: 'component-not-in-pdir',
      }
    }
    const discovered = new Set<ViewId>()
    for (const view of input.views ?? []) discovered.add(view.viewId)
    for (const anchor of ownAnchors) discovered.add(anchor.viewId)
    for (const element of ownElements) {
      if (element.viewId !== undefined) discovered.add(element.viewId)
    }
    const mapping = new Map((input.views ?? []).map(view => [view.viewId, view]))
    const views = [...discovered].map((viewId): CadReviewViewProjection => {
      const view = mapping.get(viewId)
      const script = input.visibility?.find(item => item.threadId === opinion.threadId
        && item.componentId === opinion.componentId
        && item.ruleId === opinion.ruleId
        && item.viewId === viewId)
      const anchors = ownAnchors.filter(anchor => anchor.viewId === viewId)
      const exactAnchor = script?.anchorId === undefined
        ? undefined
        : anchors.find(anchor => String(anchor.id) === script.anchorId)
      if (script?.anchorId !== undefined && exactAnchor === undefined) {
        return {
          viewId,
          ...(view?.viewName === undefined ? {} : { viewName: view.viewName }),
          visibility: script.visibility,
          coordinateSpace: 'unlocalized',
          canvasConversion: 'unavailable',
          reason: '可见性证据指定的锚点不属于该部件与视图',
        }
      }
      const anchor = exactAnchor ?? (anchors.length === 1 ? anchors[0] : undefined)
      if (anchor !== undefined) {
        return {
          viewId,
          ...(view?.viewName === undefined ? {} : { viewName: view.viewName }),
          pointSharedMm: anchor.point,
          visibility: script?.visibility ?? anchor.visibility,
          coordinateSpace: 'pdir-shared-mm',
          canvasConversion: 'not-required',
        }
      }
      if (anchors.length > 1) {
        return {
          viewId,
          ...(view?.viewName === undefined ? {} : { viewName: view.viewName }),
          visibility: script?.visibility ?? 'not_assessed',
          coordinateSpace: 'unlocalized',
          canvasConversion: 'unavailable',
          reason: '同一视图中该部件有多个锚点，需要锚点级可见性证据',
        }
      }
      const hint = opinion.locationHint?.pointMm
      const hintApplies = hint !== undefined
        && (opinion.locationHint?.view === undefined
          || opinion.locationHint.view === viewId
          || opinion.locationHint.view === view?.viewName)
      if (hintApplies) {
        const offset = view?.offsetXMm !== undefined && view.offsetYMm !== undefined
          ? { x: view.offsetXMm, y: view.offsetYMm }
          : undefined
        return {
          viewId,
          ...(view?.viewName === undefined ? {} : { viewName: view.viewName }),
          ...(offset === undefined
            ? {}
            : { pointSharedMm: { xMm: hint[0] + offset.x, yMm: hint[1] + offset.y } }),
          visibility: script?.visibility ?? 'not_assessed',
          coordinateSpace: offset === undefined ? 'unlocalized' : 'pdir-shared-mm',
          canvasConversion: offset === undefined ? 'offset-required' : 'view-offset-applied',
          ...(offset === undefined ? { reason: '视图提示缺少共享画布偏移，坐标尚未换算' } : {}),
        }
      }
      return {
        viewId,
        ...(view?.viewName === undefined ? {} : { viewName: view.viewName }),
        visibility: script?.visibility ?? 'not_assessed',
        coordinateSpace: 'unlocalized',
        canvasConversion: 'unavailable',
        reason: '本视图没有该部件锚点或适用的位置提示',
      }
    })
    return {
      threadId: opinion.threadId,
      componentId: opinion.componentId,
      ruleId: opinion.ruleId,
      views,
      ...(ownAnchors.length === 0 ? { unlocatedReason: 'component-anchor-missing' as const } : {}),
    }
  })
}
