/**
 * 求解结果的结构校验：画布、图元归属、视图一致性与逐视图锚点。
 *
 * 校验只覆盖 TypeScript 类型表达不了的跨对象不变量：引用必须在本图登记、
 * 视图内图元必须有视图、图级图元不得带视图、坐标必须是有限数、图元与锚点
 * 不得重复。它不解释形状语义，也不把候选布局改写成另一套坐标。
 * @module @deepseek-ai/dsh-patent-tools/figure/solver/validate
 */

import type {
  Geometry,
  GeometryAnchor,
  PdirFigure,
  Shape,
} from '@deepseek-ai/dsh-patent-core'
import { FigureSolverError } from './contracts.ts'
import type { FigureLayout } from './contracts.ts'

/**
 * 抛出一个布局不合法错误。
 * @param message - 具体违反项。
 * @throws FigureSolverError 总是抛出。
 */
function invalid(message: string): never {
  throw new FigureSolverError('layout-invalid', message)
}

/**
 * 校验数值为有限数。
 * @param value - 待校验数值。
 * @param what - 定位文本。
 * @throws FigureSolverError 非有限数时。
 */
function assertFinite(value: number, what: string): void {
  if (!Number.isFinite(value)) invalid(`${what} 必须是有限数（毫米）：${String(value)}`)
}

/**
 * 校验点坐标。
 * @param point - 图面点（毫米）。
 * @param what - 定位文本。
 * @throws FigureSolverError 任一坐标非有限数时。
 */
function assertPoint(point: { readonly xMm: number; readonly yMm: number }, what: string): void {
  assertFinite(point.xMm, `${what} 的 xMm`)
  assertFinite(point.yMm, `${what} 的 yMm`)
}

/**
 * 校验成员引用在登记集合内。
 * @param registered - 本图登记的 id。
 * @param id - 被引用的 id。
 * @param what - 定位文本。
 * @throws FigureSolverError 引用未登记时。
 */
function assertRegistered(registered: readonly string[], id: string, what: string): void {
  if (!registered.includes(id)) invalid(`${what} 引用的 ${id} 未在本图登记`)
}

/**
 * 校验视图存在。
 * @param figure - 本图。
 * @param viewId - 视图 id。
 * @param what - 定位文本。
 * @throws FigureSolverError 视图不在本图时。
 */
function assertView(figure: PdirFigure, viewId: string, what: string): void {
  if (!figure.views.some(view => view.id === viewId)) {
    invalid(`${what} 的 viewId ${viewId} 不在图 ${figure.id} 的视图中`)
  }
}

/**
 * 校验图元声明了本图内的视图。
 * @param figure - 本图。
 * @param element - 图元。
 * @param what - 定位文本。
 * @throws FigureSolverError 缺少视图或视图不在本图时。
 */
function assertElementView(figure: PdirFigure, element: Geometry, what: string): void {
  const viewId = element.viewId
  if (viewId === undefined) invalid(`${what} 属于视图内图元，必须声明 viewId`)
  assertView(figure, viewId, what)
}

/**
 * 校验图元归属。
 * @param figure - 本图。
 * @param element - 图元。
 * @throws FigureSolverError owner id 为空或引用未登记时。
 */
function assertOwner(figure: PdirFigure, element: Geometry): void {
  const owner = element.owner
  if (owner.id === '') invalid(`图元 ${element.id} 的 owner id 不能为空`)
  const what = `图元 ${element.id}`
  switch (owner.kind) {
    case 'component':
      assertRegistered(figure.components, owner.id, what)
      assertElementView(figure, element, what)
      return
    case 'relation':
      assertRegistered(figure.relations, owner.id, what)
      assertElementView(figure, element, what)
      return
    case 'view':
      assertView(figure, owner.id, what)
      if (element.viewId !== owner.id) {
        invalid(`${what} 的 viewId 必须等于视图 owner ${owner.id}`)
      }
      return
    case 'figure':
      if (owner.id !== figure.id) invalid(`${what} 的图 owner ${owner.id} 不是本图 ${figure.id}`)
      if (element.viewId !== undefined) invalid(`${what} 属于图级图元，不得声明 viewId`)
      return
    case 'annotation': {
      const annotation = figure.annotations.find(candidate => candidate.id === owner.id)
      if (annotation === undefined) invalid(`${what} 的标注 owner ${owner.id} 未在本图登记`)
      const target = annotation.target
      if (target.kind === 'figure') {
        if (target.figureId !== figure.id) {
          invalid(`${what} 的标注目标图 ${target.figureId} 不是本图 ${figure.id}`)
        }
        if (element.viewId !== undefined) invalid(`${what} 指向图级标注，不得声明 viewId`)
        return
      }
      if (element.viewId !== target.viewId) {
        invalid(`${what} 的 viewId 必须等于标注目标视图 ${target.viewId}`)
      }
      assertView(figure, target.viewId, what)
      return
    }
  }
}

/**
 * 校验一种几何形状。
 * @param shape - 几何形状。
 * @param what - 定位文本。
 * @throws FigureSolverError 坐标非有限、半径非正或文本为空时。
 */
function assertShape(shape: Shape, what: string): void {
  switch (shape.kind) {
    case 'line':
      assertPoint(shape.from, `${what} 的起点`)
      assertPoint(shape.to, `${what} 的终点`)
      return
    case 'polyline':
      if (shape.points.length === 0) invalid(`${what} 的折线至少需要一个点`)
      for (const [index, point] of shape.points.entries()) {
        assertPoint(point, `${what} 的第 ${String(index + 1)} 个点`)
      }
      return
    case 'circle':
      assertPoint(shape.center, `${what} 的圆心`)
      assertFinite(shape.radiusMm, `${what} 的半径`)
      if (shape.radiusMm <= 0) invalid(`${what} 的半径必须为正数：${String(shape.radiusMm)}`)
      return
    case 'path':
      if (shape.d.trim() === '') invalid(`${what} 的路径 d 不能为空`)
      return
    case 'text':
      assertPoint(shape.origin, `${what} 的原点`)
      if (shape.text.trim() === '') invalid(`${what} 的文字不能为空`)
      return
    case 'raw':
      if (shape.svg.trim() === '') invalid(`${what} 的 SVG 片段不能为空`)
      return
  }
}

/**
 * 校验全部图元。
 * @param figure - 本图。
 * @param elements - 候选图元。
 * @throws FigureSolverError 图元为空、id 重复、归属或形状不合法时。
 */
function assertElements(figure: PdirFigure, elements: readonly Geometry[]): void {
  if (elements.length === 0) invalid(`图 ${figure.id} 的布局至少需要一个图元`)
  const ids = new Set<string>()
  for (const element of elements) {
    if (element.id === '') invalid('图元 id 不能为空')
    if (ids.has(element.id)) invalid(`图元 id 重复：${element.id}`)
    ids.add(element.id)
    if (element.appearance.stylePointer === '') {
      invalid(`图元 ${element.id} 的 appearance.stylePointer 不能为空`)
    }
    assertOwner(figure, element)
    assertShape(element.shape, `图元 ${element.id}`)
  }
}

/**
 * 校验逐视图锚点。
 * @param figure - 本图。
 * @param anchors - 候选锚点。
 * @throws FigureSolverError id 为空、视图或部件未登记、坐标非有限或三元组重复时。
 */
function assertAnchors(figure: PdirFigure, anchors: readonly GeometryAnchor[]): void {
  const keys = new Set<string>()
  for (const anchor of anchors) {
    if (anchor.id === '') invalid('锚点 id 不能为空')
    assertView(figure, anchor.viewId, `锚点 ${anchor.id}`)
    assertRegistered(figure.components, anchor.componentId, `锚点 ${anchor.id}`)
    assertPoint(anchor.point, `锚点 ${anchor.id}`)
    const key = `${anchor.viewId}\u0000${anchor.componentId}\u0000${anchor.id}`
    if (keys.has(key)) invalid(`锚点三元组重复：${anchor.viewId} / ${anchor.componentId} / ${anchor.id}`)
    keys.add(key)
  }
}

/**
 * 校验候选布局满足 PDIR-G 的结构不变量。
 *
 * 画布与全部坐标以毫米计；调用方不得在这里做单位换算或缩放。
 * @param figure - 待求解的图。
 * @param layout - 图型插件给出的候选布局。
 * @throws FigureSolverError 画布非法、图元或锚点违反上述不变量时。
 */
export function assertFigureLayout(figure: PdirFigure, layout: FigureLayout): void {
  if (!Number.isFinite(layout.widthMm) || layout.widthMm <= 0) {
    invalid(`图 ${figure.id} 的画布宽必须为正有限数（毫米）：${String(layout.widthMm)}`)
  }
  if (!Number.isFinite(layout.heightMm) || layout.heightMm <= 0) {
    invalid(`图 ${figure.id} 的画布高必须为正有限数（毫米）：${String(layout.heightMm)}`)
  }
  assertElements(figure, layout.elements)
  assertAnchors(figure, layout.anchors)
}
