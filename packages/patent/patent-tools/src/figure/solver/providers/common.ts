/**
 * 直绘图型 Solver 提供方的共用映射：把布局中间层的毫米图元转成 PDIR-G，
 * 解析归属、视图与图元 id，并把布局锚点补成逐视图锚点。
 *
 * 映射只读布局结果，不重新计算坐标；渲染所需的样式以 `appearance.stylePointer`
 * 记录，具体线宽与字号由渲染器按体例解析。
 * @module @deepseek-ai/dsh-patent-tools/figure/solver/providers/common
 */

import type {
  AnnotationId,
  ComponentId,
  Geometry,
  GeometryAnchor,
  GeometryOwner,
  PdirFigure,
  RelationId,
  Shape,
  ViewId,
} from '@deepseek-ai/dsh-patent-core'
import { anchorId } from '../anchors.ts'
import { FigureSolverError } from '../contracts.ts'
import type { FigureLayout } from '../contracts.ts'
import { fmt } from '../../vector-figure.ts'
import type {
  LayoutAnchor,
  LayoutOwnerKey,
  LayoutPoint,
  VectorLayout,
  VectorPrimitive,
} from '../../vector-layout.ts'

/** 提供方解析归属所需的 PDIR 引用表。 */
export type LayoutRefs = {
  readonly figure: PdirFigure
  /** 该图的主视图；单视图直绘图型的所有视图内图元都登记到它。 */
  readonly viewId: ViewId
  readonly componentIds: readonly ComponentId[]
  readonly relationIds: readonly RelationId[]
  readonly annotationIds: readonly AnnotationId[]
}

/** 按图元角色选择体例档位；渲染器按指针解析，不在 PDIR-G 复制数值。 */
const STYLE_BY_ROLE: Readonly<Record<Geometry['role'], string>> = {
  outline: '/lineWidthsMm/outline',
  hatch: '/lineWidthsMm/thin',
  centerline: '/lineWidthsMm/thin',
  leader: '/lineWidthsMm/thin',
  numeral: '/fonts/bodyMm',
  symbol: '/lineWidthsMm/outline',
  edge: '/lineWidthsMm/thin',
  caption: '/fonts/captionMm',
  'view-name': '/fonts/viewNameMm',
  axis: '/lineWidthsMm/medium',
  data: '/lineWidthsMm/outline',
  decoration: '/lineWidthsMm/thin',
}

/**
 * 取图的主视图 id。
 * @param figure - PDIR-S 图。
 * @returns 第一个视图的 id。
 * @throws FigureSolverError 图没有视图时。
 */
export function primaryViewId(figure: PdirFigure): ViewId {
  const view = figure.views[0]
  if (view === undefined) {
    throw new FigureSolverError('layout-invalid', `图 ${figure.id} 没有可用于登记几何的视图`)
  }
  return view.id
}

/**
 * 把布局归属键解析为 PDIR 图元 owner。
 * @param key - 布局图元归属。
 * @param refs - 引用表。
 * @returns PDIR 图元归属。
 * @throws FigureSolverError 索引越界时。
 */
function resolveOwner(key: LayoutOwnerKey, refs: LayoutRefs): GeometryOwner {
  switch (key.kind) {
    case 'figure':
      return { kind: 'figure', id: refs.figure.id }
    case 'view': {
      const view = refs.figure.views[key.index]
      if (view === undefined) throw new FigureSolverError('layout-invalid', `布局引用了不存在的视图 #${String(key.index)}`)
      return { kind: 'view', id: view.id }
    }
    case 'component': {
      const id = refs.componentIds[key.index]
      if (id === undefined) throw new FigureSolverError('layout-invalid', `布局引用了不存在的组件 #${String(key.index)}`)
      return { kind: 'component', id }
    }
    case 'relation': {
      const id = refs.relationIds[key.index]
      if (id === undefined) throw new FigureSolverError('layout-invalid', `布局引用了不存在的关系 #${String(key.index)}`)
      return { kind: 'relation', id }
    }
    case 'annotation': {
      const id = refs.annotationIds[key.index]
      if (id === undefined) throw new FigureSolverError('layout-invalid', `布局引用了不存在的标注 #${String(key.index)}`)
      return { kind: 'annotation', id }
    }
  }
}

/**
 * 图元需要声明的视图：部件与关系必须在视图内，视图 owner 取其自身，图级与
 * 图级标注不声明视图。
 * @param owner - 已解析的图元归属。
 * @param refs - 引用表。
 * @returns 图元 `viewId`；不需要时 undefined。
 */
function viewIdFor(owner: GeometryOwner, refs: LayoutRefs): ViewId | undefined {
  switch (owner.kind) {
    case 'component':
    case 'relation':
      return refs.viewId
    case 'view':
      return owner.id
    case 'figure':
      return undefined
    case 'annotation': {
      const annotation = refs.figure.annotations.find(candidate => candidate.id === owner.id)
      if (annotation === undefined) {
        throw new FigureSolverError('layout-invalid', `布局引用了本图未登记的标注 ${owner.id}`)
      }
      return annotation.target.kind === 'figure' ? undefined : annotation.target.viewId
    }
  }
}

/** 绕中心旋转一个点。 */
function rotatePoint(point: LayoutPoint, deg: number, cx: number, cy: number): LayoutPoint {
  const radians = (deg * Math.PI) / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  const dx = point.x - cx
  const dy = point.y - cy
  return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos }
}

/** 矩形拆成闭合折线的四个角点。 */
function rectCorners(x: number, y: number, width: number, height: number): LayoutPoint[] {
  return [
    { x, y },
    { x: x + width, y },
    { x: x + width, y: y + height },
    { x, y: y + height },
  ]
}

/**
 * 把旋转组里的路径改写成旋转后的绝对路径。
 *
 * 目前只有电感的四段相对圆弧会进入旋转组：`M` 起点与每段相对位移按同一旋转
 * 变换，半径与扫掠方向不变。出现其他路径命令时 fail loud，避免把未变换的路径
 * 交给渲染器。
 * @param d - 原始路径。
 * @param deg - 旋转角（度）。
 * @param cx - 旋转中心 x。
 * @param cy - 旋转中心 y。
 * @returns 旋转后的路径。
 * @throws FigureSolverError 路径不是 `M` + 相对圆弧时。
 */
function rotateRelativeArcPath(d: string, deg: number, cx: number, cy: number): string {
  const match = /^M\s+(-?[\d.]+)\s+(-?[\d.]+)((?:\s+a\s+-?[\d.]+\s+-?[\d.]+\s+-?[\d.]+\s+[01]\s+[01]\s+-?[\d.]+\s+-?[\d.]+)+)$/.exec(d)
  if (match === null) {
    throw new FigureSolverError('layout-invalid', `旋转组中的路径不是可变换的相对圆弧：${d.slice(0, 60)}`)
  }
  const start = rotatePoint({ x: Number(match[1]), y: Number(match[2]) }, deg, cx, cy)
  const arcs = [...d.matchAll(/a\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+([01])\s+([01])\s+(-?[\d.]+)\s+(-?[\d.]+)/g)]
  const radians = (deg * Math.PI) / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  const commands = arcs.map((arc) => {
    const rx = Number(arc[1])
    const ry = Number(arc[2])
    const rotation = Number(arc[3])
    const largeArc = Number(arc[4])
    const sweep = Number(arc[5])
    const dx = Number(arc[6])
    const dy = Number(arc[7])
    const movedX = dx * cos - dy * sin
    const movedY = dx * sin + dy * cos
    return `a ${fmt(rx)} ${fmt(ry)} ${fmt(rotation)} ${String(largeArc)} ${String(sweep)} ${fmt(movedX)} ${fmt(movedY)}`
  })
  return `M ${fmt(start.x)} ${fmt(start.y)} ${commands.join(' ')}`
}

/** 容器图元传给子图元的归属与角色。 */
type InheritedMeta = {
  readonly owner?: LayoutOwnerKey
  readonly role?: Geometry['role']
}

/** 取图元的归属与角色；缺省时按继承值、图级与装饰处理。 */
function metaOf(
  primitive: VectorPrimitive,
  inherited: InheritedMeta,
): { owner: LayoutOwnerKey; role: Geometry['role']; stylePointer?: string } {
  const owner = primitive.owner ?? inherited.owner ?? { kind: 'figure' }
  const role = primitive.role ?? inherited.role ?? 'decoration'
  return { owner, role, ...(primitive.stylePointer === undefined ? {} : { stylePointer: primitive.stylePointer }) }
}

/** 合并容器的继承标记。 */
function inherit(primitive: VectorPrimitive, inherited: InheritedMeta): InheritedMeta {
  const owner = primitive.owner ?? inherited.owner
  const role = primitive.role ?? inherited.role
  return {
    ...(owner === undefined ? {} : { owner }),
    ...(role === undefined ? {} : { role }),
  }
}

/** 可直接映射为 PDIR-G 的叶子图元（容器由调用方先展开）。 */
type LeafPrimitive = Exclude<VectorPrimitive, { kind: 'inline' } | { kind: 'group' }>

/** 把单个叶子图元（可含旋转）转换为 PDIR-G 图元。 */
function geometryOf(
  primitive: LeafPrimitive,
  nextId: (owner: LayoutOwnerKey, role: Geometry['role']) => string,
  refs: LayoutRefs,
  transform: { readonly deg: number; readonly cx: number; readonly cy: number } | undefined,
  inherited: InheritedMeta,
): Geometry | undefined {
  const meta = metaOf(primitive, inherited)
  const owner = resolveOwner(meta.owner, refs)
  const viewId = viewIdFor(owner, refs)
  const base = {
    id: nextId(meta.owner, meta.role),
    owner,
    ...(viewId === undefined ? {} : { viewId }),
    role: meta.role,
    appearance: { stylePointer: meta.stylePointer ?? STYLE_BY_ROLE[meta.role] },
  }
  const rotate = (point: LayoutPoint): LayoutPoint =>
    transform === undefined ? point : rotatePoint(point, transform.deg, transform.cx, transform.cy)
  switch (primitive.kind) {
    case 'line': {
      const from = rotate({ x: primitive.x1, y: primitive.y1 })
      const to = rotate({ x: primitive.x2, y: primitive.y2 })
      return { ...base, shape: lineShape(from, to) }
    }
    case 'rect': {
      const corners = rectCorners(primitive.x, primitive.y, primitive.width, primitive.height).map(rotate)
      return { ...base, shape: closedPolyline(corners) }
    }
    case 'circle': {
      const center = rotate({ x: primitive.cx, y: primitive.cy })
      return { ...base, shape: { kind: 'circle', center: point(center), radiusMm: primitive.r } }
    }
    case 'polygon': {
      return { ...base, shape: closedPolyline(primitive.points.map(rotate)) }
    }
    case 'polyline': {
      return { ...base, shape: { kind: 'polyline', points: primitive.points.map(p => point(rotate(p))), closed: false } }
    }
    case 'path': {
      const d = transform === undefined
        ? primitive.d
        : rotateRelativeArcPath(primitive.d, transform.deg, transform.cx, transform.cy)
      return { ...base, shape: { kind: 'path', d } }
    }
    case 'text': {
      const origin = rotate({ x: primitive.x, y: primitive.y })
      return { ...base, shape: { kind: 'text', origin: point(origin), text: primitive.text } }
    }
    case 'raw': {      if (primitive.frame === undefined) return undefined
      const corners = rectCorners(
        primitive.frame.x,
        primitive.frame.y,
        primitive.frame.widthMm,
        primitive.frame.heightMm,
      )
      return { ...base, shape: closedPolyline(corners) }
    }
  }
}

/** 把布局点转为 PDIR 点。 */
function point(value: LayoutPoint): { xMm: number; yMm: number } {
  return { xMm: value.x, yMm: value.y }
}

/** 构造线段形状。 */
function lineShape(from: LayoutPoint, to: LayoutPoint): Shape {
  return { kind: 'line', from: point(from), to: point(to) }
}

/** 构造闭合折线形状。 */
function closedPolyline(points: readonly LayoutPoint[]): Shape {
  return { kind: 'polyline', points: points.map(point), closed: true }
}

/**
 * 展开旋转组并按图面顺序转换为 PDIR-G 图元。
 * @param primitives - 布局图元。
 * @param refs - 引用表。
 * @returns 带唯一 id 的 PDIR-G 图元。
 */
function toGeometry(primitives: readonly VectorPrimitive[], refs: LayoutRefs): Geometry[] {
  const counters = new Map<string, number>()
  const nextId = (owner: LayoutOwnerKey, role: Geometry['role']): string => {
    const key = `${owner.kind}:${'index' in owner ? String(owner.index) : 'self'}:${role}`
    const count = (counters.get(key) ?? 0) + 1
    counters.set(key, count)
    const ownerLabel = 'index' in owner ? `${owner.kind}:${String(owner.index)}` : owner.kind
    return `${ownerLabel}:${role}:${String(count)}`
  }
  const elements: Geometry[] = []
  const visit = (
    primitive: VectorPrimitive,
    transform: { readonly deg: number; readonly cx: number; readonly cy: number } | undefined,
    inherited: InheritedMeta,
  ): void => {
    if (primitive.kind === 'inline') {
      const next = inherit(primitive, inherited)
      for (const child of primitive.children) visit(child, transform, next)
      return
    }
    if (primitive.kind === 'group') {
      const next = inherit(primitive, inherited)
      for (const child of primitive.children) {
        visit(child, { deg: primitive.rotateDeg, cx: primitive.cx, cy: primitive.cy }, next)
      }
      return
    }
    const element = geometryOf(primitive, nextId, refs, transform, inherited)
    if (element !== undefined) elements.push(element)
  }
  for (const primitive of primitives) visit(primitive, undefined, {})
  return elements
}

/**
 * 把布局锚点补成逐视图锚点。
 *
 * 布局锚点来自本次绘制的可见图形，因而记 `visible`；id 由视图、部件与部件内
 * 序号生成，同一部件在不同视图不会复用身份。
 * @param anchors - 布局锚点。
 * @param refs - 引用表。
 * @returns PDIR-G 锚点；顺序与布局一致。
 * @throws FigureSolverError 锚点未指向部件或索引越界时。
 */
function toAnchors(anchors: readonly LayoutAnchor[] | undefined, refs: LayoutRefs): GeometryAnchor[] {
  if (anchors === undefined) return []
  const ordinals = new Map<string, number>()
  return anchors.map((anchor) => {
    if (anchor.owner.kind !== 'component') {
      throw new FigureSolverError('layout-invalid', '布局锚点必须指向部件')
    }
    const componentId = refs.componentIds[anchor.owner.index]
    if (componentId === undefined) {
      throw new FigureSolverError('layout-invalid', `布局锚点引用了不存在的组件 #${String(anchor.owner.index)}`)
    }
    const ordinal = ordinals.get(componentId) ?? 0
    ordinals.set(componentId, ordinal + 1)
    return {
      id: anchorId(refs.viewId, componentId, ordinal),
      viewId: refs.viewId,
      componentId,
      point: { xMm: anchor.x, yMm: anchor.y },
      visibility: 'visible',
      source: 'auto',
    }
  })
}

/**
 * 把图型布局转换为 Solver 合同要求的 {@link FigureLayout}。
 * @param layout - 图型布局。
 * @param refs - 引用表。
 * @returns 毫米画布、PDIR-G 图元与逐视图锚点。
 */
export function toFigureLayout(layout: VectorLayout, refs: LayoutRefs): FigureLayout {
  return {
    widthMm: layout.widthMm,
    heightMm: layout.heightMm,
    elements: toGeometry(layout.primitives, refs),
    anchors: toAnchors(layout.anchors, refs),
  }
}
