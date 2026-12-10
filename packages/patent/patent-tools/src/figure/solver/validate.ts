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
 * 画布边界容差（毫米）：坐标按三位小数写出，边界上的图元可能带 0.0005 毫米的舍入误差。
 */
const CANVAS_TOLERANCE_MM = 0.001

/** 轴对齐包围盒（毫米）。 */
type Bounds = {
  readonly minX: number
  readonly minY: number
  readonly maxX: number
  readonly maxY: number
}

/**
 * 图元的轴对齐包围盒。
 *
 * `path` 取 `d` 中全部数值的极值；对二次/三次贝塞尔，控制点包住曲线，故不会漏报。
 * 圆弧的半径与端点也参与极值，属于保守近似。`text` 只取原点（字号在体例里，
 * 不在 Shape 上）；`raw` 是不透明片段，跳过。
 * @param shape - 几何形状。
 * @returns 包围盒；无法量测时为 undefined。
 */
function shapeBounds(shape: Shape): Bounds | undefined {
  switch (shape.kind) {
    case 'line':
      return boundsOfPoints([shape.from, shape.to])
    case 'polyline':
      return boundsOfPoints(shape.points)
    case 'circle':
      return {
        minX: shape.center.xMm - shape.radiusMm,
        minY: shape.center.yMm - shape.radiusMm,
        maxX: shape.center.xMm + shape.radiusMm,
        maxY: shape.center.yMm + shape.radiusMm,
      }
    case 'path': {
      const numbers = shape.d.match(/-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g)
      if (numbers === null) return undefined
      const values = numbers.map(Number).filter(Number.isFinite)
      if (values.length < 2) return undefined
      const xs = values.filter((_, index) => index % 2 === 0)
      const ys = values.filter((_, index) => index % 2 === 1)
      return boundsOfPoints(xs.map((x, index) => ({ xMm: x, yMm: ys[index] ?? x })))
    }
    case 'text':
      return { minX: shape.origin.xMm, minY: shape.origin.yMm, maxX: shape.origin.xMm, maxY: shape.origin.yMm }
    case 'raw':
      return undefined
  }
}

/** 一组点的包围盒。 */
function boundsOfPoints(points: readonly { readonly xMm: number; readonly yMm: number }[]): Bounds | undefined {
  const first = points[0]
  if (first === undefined) return undefined
  let minX = first.xMm
  let minY = first.yMm
  let maxX = first.xMm
  let maxY = first.yMm
  for (const point of points) {
    if (point.xMm < minX) minX = point.xMm
    if (point.yMm < minY) minY = point.yMm
    if (point.xMm > maxX) maxX = point.xMm
    if (point.yMm > maxY) maxY = point.yMm
  }
  return { minX, minY, maxX, maxY }
}

/**
 * 校验点完全落在画布内。
 * @param value - 点或包围盒（毫米）。
 * @param what - 定位文本。
 * @param widthMm - 画布宽。
 * @param heightMm - 画布高。
 * @throws FigureSolverError 越出画布时。
 */
function assertContainedInsideCanvas(
  value: Bounds | { readonly xMm: number; readonly yMm: number },
  what: string,
  widthMm: number,
  heightMm: number,
): void {
  const bounds = toBounds(value)
  if (bounds.minX < -CANVAS_TOLERANCE_MM || bounds.minY < -CANVAS_TOLERANCE_MM
    || bounds.maxX > widthMm + CANVAS_TOLERANCE_MM || bounds.maxY > heightMm + CANVAS_TOLERANCE_MM) {
    invalid(
      `${what} 越出画布 ${String(widthMm)}×${String(heightMm)} 毫米：`
      + `x ${String(bounds.minX)}–${String(bounds.maxX)}，y ${String(bounds.minY)}–${String(bounds.maxY)}`,
    )
  }
}

/**
 * 校验图元至少与画布相交。
 *
 * Graphviz 的 `bb` 与节点轮廓可以部分超出，字面裁剪属于既有输出；完全落在画布外
 * 则说明该图元在任何页面上都看不见，按布局缺陷拒绝。锚点仍要求完全在画布内
 * （{@link assertContainedInsideCanvas}），因为它们是可移动与引线的实际落点。
 * @param bounds - 图元包围盒（毫米）。
 * @param what - 定位文本。
 * @param widthMm - 画布宽。
 * @param heightMm - 画布高。
 * @throws FigureSolverError 图元完全落在画布外时。
 */
function assertIntersectsCanvas(bounds: Bounds, what: string, widthMm: number, heightMm: number): void {
  const disjoint = bounds.maxX < -CANVAS_TOLERANCE_MM
    || bounds.maxY < -CANVAS_TOLERANCE_MM
    || bounds.minX > widthMm + CANVAS_TOLERANCE_MM
    || bounds.minY > heightMm + CANVAS_TOLERANCE_MM
  if (disjoint) {
    invalid(
      `${what} 完全落在画布 ${String(widthMm)}×${String(heightMm)} 毫米之外：`
      + `x ${String(bounds.minX)}–${String(bounds.maxX)}，y ${String(bounds.minY)}–${String(bounds.maxY)}`,
    )
  }
}

/** 把点或包围盒统一成包围盒。 */
function toBounds(value: Bounds | { readonly xMm: number; readonly yMm: number }): Bounds {
  return 'minX' in value
    ? value
    : { minX: value.xMm, minY: value.yMm, maxX: value.xMm, maxY: value.yMm }
}

/**
 * 校验全部图元。
 * @param figure - 本图。
 * @param elements - 候选图元。
 * @param widthMm - 画布宽。
 * @param heightMm - 画布高。
 * @throws FigureSolverError 图元为空、id 重复、归属或形状不合法，或图元越出画布时。
 */
function assertElements(figure: PdirFigure, elements: readonly Geometry[], widthMm: number, heightMm: number): void {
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
    const bounds = shapeBounds(element.shape)
    if (bounds !== undefined) assertIntersectsCanvas(bounds, `图元 ${element.id}`, widthMm, heightMm)
  }
}

/**
 * 校验逐视图锚点。
 * @param figure - 本图。
 * @param anchors - 候选锚点。
 * @param widthMm - 画布宽。
 * @param heightMm - 画布高。
 * @throws FigureSolverError id 为空、视图或部件未登记、坐标非有限、越出画布或三元组重复时。
 */
function assertAnchors(figure: PdirFigure, anchors: readonly GeometryAnchor[], widthMm: number, heightMm: number): void {
  const keys = new Set<string>()
  for (const anchor of anchors) {
    if (anchor.id === '') invalid('锚点 id 不能为空')
    assertView(figure, anchor.viewId, `锚点 ${anchor.id}`)
    assertRegistered(figure.components, anchor.componentId, `锚点 ${anchor.id}`)
    assertPoint(anchor.point, `锚点 ${anchor.id}`)
    assertContainedInsideCanvas(anchor.point, `锚点 ${anchor.id}`, widthMm, heightMm)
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
  assertElements(figure, layout.elements, layout.widthMm, layout.heightMm)
  assertAnchors(figure, layout.anchors, layout.widthMm, layout.heightMm)
}
