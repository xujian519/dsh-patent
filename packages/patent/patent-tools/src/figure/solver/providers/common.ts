/**
 * 直绘图型 Solver 提供方的共用映射：把布局中间层的毫米图元转成 PDIR-G，
 * 解析归属、视图与图元 id，并把布局锚点补成逐视图锚点。
 *
 * 映射只读布局结果，不重新计算坐标；渲染所需的数值以 `appearance.stylePointer`
 * 记录，具体线宽与字号由渲染器按体例解析；填充、线型、文字锚点、方向与可见性
 * 由 {@link primitivePresentation} 与遮挡判定共享同一份推导。
 * @module @deepseek-ai/dsh-patent-tools/figure/solver/providers/common
 */

import type {
  Annotation,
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
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { anchorId } from '../anchors.ts'
import { FigureSolverError } from '../contracts.ts'
import type { FigureLayout } from '../contracts.ts'
import { TERMINAL_FINDING_CODES } from '../../primitives/terminal.ts'
import type { TerminalFinding } from '../../primitives/terminal.ts'
import { fmt } from '../../primitives/vector-figure.ts'
import { viewNameHeader } from '../../primitives/vector-view-name.ts'
import { primitivePresentation } from './presentation.ts'
import type {
  LayoutAnchor,
  LayoutOwnerKey,
  LayoutPoint,
  VectorLayout,
  VectorPrimitive,
} from '../../primitives/vector-layout.ts'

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
): { owner: LayoutOwnerKey; role: Geometry['role']; stylePointer?: string; hatchGroup?: number } {
  const owner = primitive.owner ?? inherited.owner ?? { kind: 'figure' }
  const role = primitive.role ?? inherited.role ?? 'decoration'
  return {
    owner,
    role,
    ...(primitive.stylePointer === undefined ? {} : { stylePointer: primitive.stylePointer }),
    ...(primitive.hatchGroup === undefined ? {} : { hatchGroup: primitive.hatchGroup }),
  }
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
    ...(meta.hatchGroup === undefined ? {} : { hatchGroup: meta.hatchGroup }),
    appearance: { stylePointer: meta.stylePointer ?? STYLE_BY_ROLE[meta.role] },
    ...primitivePresentation(primitive),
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
    case 'raw': {
      // 外观设计视图是不透明片段：原样带入 PDIR-G，渲染器按落版坐标嵌入。
      return { ...base, shape: { kind: 'raw', svg: primitive.svg } }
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
 * 布局锚点来自本次绘制的可见图形；只有被后绘制的实心部件完全盖住时才记
 * `occluded`。闭合轮廓是否实心看 `fill` 属性：`none`/`transparent` 不遮挡，
 * 缺省按 SVG 默认的实心黑处理。id 由视图、部件与部件内序号生成，同一部件在
 * 不同视图不会复用身份。
 * @param anchors - 布局锚点。
 * @param refs - 引用表。
 * @param primitives - 本次布局的图元（按绘制顺序）。
 * @returns PDIR-G 锚点；顺序与布局一致。
 * @throws FigureSolverError 锚点未指向部件或索引越界时。
 */
function toAnchors(
  anchors: readonly LayoutAnchor[] | undefined,
  refs: LayoutRefs,
  primitives: readonly VectorPrimitive[],
): GeometryAnchor[] {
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
      visibility: anchorVisibility(anchor.owner.index, { x: anchor.x, y: anchor.y }, primitives),
      source: 'auto',
    }
  })
}

/**
 * 锚点是否被后绘制的实心部件盖住。
 * @param componentIndex - 锚点所属部件在布局引用表中的索引。
 * @param point - 锚点（毫米）。
 * @param primitives - 布局图元（按绘制顺序）。
 * @returns `visible` 或 `occluded`。
 */
function anchorVisibility(
  componentIndex: number,
  point: LayoutPoint,
  primitives: readonly VectorPrimitive[],
): GeometryAnchor['visibility'] {
  let lastOwn = -1
  let lastOwnCovering = -1
  for (const [index, primitive] of primitives.entries()) {
    if (hiddenPrimitive(primitive)) continue
    if (primitive.owner?.kind !== 'component' || primitive.owner.index !== componentIndex) continue
    lastOwn = index
    if (filledPrimitiveContains(primitive, point)) lastOwnCovering = index
  }
  // 本部件后画的文字、引线或端子不改变本体绘制顺序；以最后一个覆盖锚点的
  // 本部件图元作为本体边界，之后其他部件的闭合图元才会遮住该锚点。
  const boundary = lastOwnCovering >= 0 ? lastOwnCovering : lastOwn
  if (boundary < 0) return 'visible'
  for (let index = boundary + 1; index < primitives.length; index += 1) {
    // oxlint-disable-next-line typescript/no-non-null-assertion -- the loop bounds index inside primitives
    const primitive = primitives[index]!
    if (hiddenPrimitive(primitive)) continue
    if (primitive.owner?.kind !== 'component' || primitive.owner.index === componentIndex) continue
    if (filledPrimitiveContains(primitive, point)) return 'occluded'
  }
  return 'visible'
}

/**
 * 图元是否隐藏而不参与绘制顺序。
 * @param primitive - 布局图元。
 * @returns 隐藏时 true。
 */
function hiddenPrimitive(primitive: VectorPrimitive): boolean {
  if (primitive.kind === 'group' || primitive.kind === 'inline') return primitive.visibility === 'hidden'
  return primitivePresentation(primitive).visibility === 'hidden'
}

/**
 * 实心闭合图元是否包含一个点。
 *
 * 只有与渲染共享的 `fill: 'solid'` 图元遮挡后续锚点；空心轮廓、线、折线、
 * 路径、文字、隐藏图元与 raw 片段都不遮挡。
 * @param primitive - 布局图元。
 * @param point - 待判定点。
 * @returns 包含时 true。
 */
function filledPrimitiveContains(primitive: VectorPrimitive, point: LayoutPoint): boolean {
  switch (primitive.kind) {
    case 'circle':
      return primitivePresentation(primitive).fill === 'solid'
        && Math.hypot(primitive.cx - point.x, primitive.cy - point.y) <= primitive.r
    case 'rect':
      return primitivePresentation(primitive).fill === 'solid'
        && point.x >= primitive.x && point.x <= primitive.x + primitive.width
        && point.y >= primitive.y && point.y <= primitive.y + primitive.height
    case 'polygon':
      return primitivePresentation(primitive).fill === 'solid'
        && pointInPolygon(primitive.points, point)
    case 'path':
      return primitivePresentation(primitive).fill === 'solid'
        && primitive.fillRule === 'evenodd'
        && pointInEvenOddPath(primitive.d, point)
    case 'group':
    case 'inline':
      return primitive.children.some(child => !hiddenPrimitive(child) && filledPrimitiveContains(child, point))
    case 'line':
    case 'polyline':
    case 'text':
    case 'raw':
      return false
    /* v8 ignore next 2 -- closed union; the switch already handles every kind */
    default:
      return assertNever(primitive, 'figure primitive')
  }
}

/**
 * 点是否在多边形内（射线法，边界算在内）。
 * @param points - 多边形顶点。
 * @param point - 待判定点。
 * @returns 在内时 true。
 */
function pointInPolygon(points: readonly LayoutPoint[], point: LayoutPoint): boolean {
  let inside = false
  for (let index = 0, previous = points.length - 1; index < points.length; previous = index, index += 1) {
    // oxlint-disable-next-line typescript/no-non-null-assertion -- both indexes stay inside points
    const current = points[index]!
    // oxlint-disable-next-line typescript/no-non-null-assertion -- previous stays inside points
    const prior = points[previous]!
    const crosses = (current.y > point.y) !== (prior.y > point.y)
      && point.x < ((prior.x - current.x) * (point.y - current.y)) / (prior.y - current.y) + current.x
    if (crosses) inside = !inside
  }
  return inside
}

/** 绝对坐标的路径命令与其坐标参数个数。 */
const ABSOLUTE_PATH_ARITY: Readonly<Record<string, number>> = { M: 2, L: 2, C: 6, Q: 4 }

/**
 * 把只含 M/L/Z 的闭合路径拆成环，供 even-odd 点包含判定使用。
 * @param d - 路径数据。
 * @returns 闭合子路径列表；遇到其他命令时返回空列表。
 */
function closedPathRings(d: string): readonly (readonly LayoutPoint[])[] {
  const tokens = d.trim().match(/[A-Za-z]|-?\d*\.?\d+(?:[eE][-+]?\d+)?/g) ?? []
  const rings: LayoutPoint[][] = []
  let ring: LayoutPoint[] = []
  let index = 0
  let command = ''
  while (index < tokens.length) {
    const token = tokens[index] as string
    if (/^[A-Za-z]$/u.test(token)) {
      command = token
      index += 1
      if (command === 'Z' || command === 'z') {
        if (ring.length >= 3) rings.push(ring)
        ring = []
      } else if (command !== 'M' && command !== 'L') {
        return []
      }
      continue
    }
    if (command !== 'M' && command !== 'L') return []
    const x = Number(tokens[index])
    const y = Number(tokens[index + 1])
    if (!Number.isFinite(x) || !Number.isFinite(y)) return []
    ring.push({ x, y })
    index += 2
  }
  if (ring.length >= 3) rings.push(ring)
  return rings
}

/** 判断点是否在 even-odd 闭合路径内。 */
function pointInEvenOddPath(d: string, point: LayoutPoint): boolean {
  const rings = closedPathRings(d)
  if (rings.length === 0) return false
  let inside = false
  for (const ring of rings) {
    if (pointInPolygon(ring, point)) inside = !inside
  }
  return inside
}

/**
 * 平移一段路径：绝对命令 M/L/C/Q 的坐标逐对加偏移，相对圆弧 `a` 只随起点移动。
 * @param d - 路径 d。
 * @param dx - 横向偏移（毫米）。
 * @param dy - 纵向偏移（毫米）。
 * @returns 平移后的路径。
 * @throws FigureSolverError 出现未登记的命令或参数不足时。
 */
function translatePath(d: string, dx: number, dy: number): string {
  const tokens = d.trim().match(/[A-Za-z]|-?\d*\.?\d+(?:[eE][-+]?\d+)?/g) ?? []
  const parts: string[] = []
  let index = 0
  const numbers = (count: number, command: string): number[] => {
    const values: number[] = []
    for (let offset = 0; offset < count; offset += 1) {
      const token = tokens[index]
      const value = token === undefined ? Number.NaN : Number(token)
      if (!Number.isFinite(value)) {
        throw new FigureSolverError('layout-invalid', `路径命令 ${command} 的参数不完整，无法随视图名页眉整体平移`)
      }
      values.push(value)
      index += 1
    }
    return values
  }
  while (index < tokens.length) {
    const command = tokens[index] as string
    index += 1
    if (command === 'a') {
      const params = numbers(7, command)
      parts.push(`a ${params.map(value => fmt(value)).join(' ')}`)
      continue
    }
    const arity = ABSOLUTE_PATH_ARITY[command]
    if (arity === undefined) {
      throw new FigureSolverError('layout-invalid', `路径命令 ${command} 不支持随视图名页眉整体平移`)
    }
    const params = numbers(arity, command)
    for (let offset = 0; offset < params.length; offset += 2) {
      params[offset] = (params[offset] as number) + dx
      params[offset + 1] = (params[offset + 1] as number) + dy
    }
    parts.push(`${command} ${params.map(value => fmt(value)).join(' ')}`)
  }
  return parts.join(' ')
}

/**
 * 平移一个布局图元。
 * @param primitive - 布局图元。
 * @param dx - 横向偏移（毫米）。
 * @param dy - 纵向偏移（毫米）。
 * @returns 平移后的图元。
 * @throws FigureSolverError 不透明 SVG 片段无法整体平移时。
 */
function translatePrimitive(primitive: VectorPrimitive, dx: number, dy: number): VectorPrimitive {
  switch (primitive.kind) {
    case 'line':
      return { ...primitive, x1: primitive.x1 + dx, y1: primitive.y1 + dy, x2: primitive.x2 + dx, y2: primitive.y2 + dy }
    case 'rect':
      return { ...primitive, x: primitive.x + dx, y: primitive.y + dy }
    case 'circle':
      return { ...primitive, cx: primitive.cx + dx, cy: primitive.cy + dy }
    case 'polygon':
    case 'polyline':
      return { ...primitive, points: primitive.points.map(point => ({ x: point.x + dx, y: point.y + dy })) }
    case 'path':
      return { ...primitive, d: translatePath(primitive.d, dx, dy) }
    case 'text':
      return { ...primitive, x: primitive.x + dx, y: primitive.y + dy }
    case 'inline':
      return { ...primitive, children: primitive.children.map(child => translatePrimitive(child, dx, dy)) }
    case 'group':
      return {
        ...primitive,
        cx: primitive.cx + dx,
        cy: primitive.cy + dy,
        children: primitive.children.map(child => translatePrimitive(child, dx, dy)),
      }
    case 'raw':
      throw new FigureSolverError('layout-invalid', '不透明 SVG 片段不能随视图名页眉整体平移')
  }
}

/** 一条待补的视图名页眉。 */
type ViewNamePlacement = {
  readonly annotation: Annotation
  readonly ownerIndex: number
  /** 视图名文字。 */
  readonly text: string
  /** 文字基线 y（毫米，画布坐标）。 */
  readonly textY: number
}

/**
 * 给显式视图名标注补上 PDIR-G 图元。
 *
 * 视图名在 PDIR-S 里是一条 `view-name` 标注，但各图型的布局只画图形本身；
 * 布局已有同视图的视图名文字（外观设计单元格名）时直接改挂到该标注上，否则按
 * 旧通路的页眉版式在绘图区上方加一行并整体下移图面——两者共用
 * {@link viewNameHeader} 的毫米计算，避免同一版式出现两份实现。
 * @param layout - 图型布局。
 * @param refs - 引用表。
 * @returns 补好页眉的布局与含视图名标注 id 的引用表。
 * @throws FigureSolverError 需要整体平移却遇到不透明片段或未登记路径命令时。
 */
function attachViewNames(layout: VectorLayout, refs: LayoutRefs): { layout: VectorLayout; refs: LayoutRefs } {
  const candidates = refs.figure.annotations.filter(annotation =>
    annotation.kind === 'view-name' && annotation.target.kind === 'view')
  if (candidates.length === 0) return { layout, refs }
  let primitives = [...layout.primitives]
  const annotationIds = [...refs.annotationIds]
  const placements: ViewNamePlacement[] = []
  let widthMm = layout.widthMm
  let headerMm = 0
  for (const annotation of candidates) {
    const target = annotation.target
    /* v8 ignore next -- 上面的过滤条件保证 target 是视图。 */
    if (target.kind !== 'view') continue
    const text = annotation.text?.trim() ?? ''
    if (text === '') {
      throw new FigureSolverError('layout-invalid', `视图名标注 ${annotation.id} 没有文字，无法生成视图名图元`)
    }
    const viewIndex = refs.figure.views.findIndex(view => view.id === target.viewId)
    const captionIndex = primitives.findIndex(primitive =>
      primitive.role === 'view-name' && primitive.owner !== undefined
      && primitive.owner.kind === 'view' && primitive.owner.index === viewIndex)
    const ownerIndex = annotationIds.length
    annotationIds.push(annotation.id)
    if (captionIndex >= 0) {
      primitives = primitives.map((primitive, index) => index === captionIndex
        ? { ...primitive, owner: { kind: 'annotation' as const, index: ownerIndex } }
        : primitive)
      continue
    }
    const header = viewNameHeader(text, widthMm)
    widthMm = header.widthMm
    headerMm += header.heightMm
    placements.push({ annotation, ownerIndex, text, textY: headerMm - header.heightMm + header.textYMm })
  }
  const shiftX = (widthMm - layout.widthMm) / 2
  if (placements.length > 0) {
    primitives = primitives.map(primitive => translatePrimitive(primitive, shiftX, headerMm))
    for (const placement of placements) {
      primitives.push({
        kind: 'text',
        x: widthMm / 2,
        y: placement.textY,
        text: placement.text,
        extra: 'text-anchor="middle" fill="#000000" stroke="none"',
        owner: { kind: 'annotation', index: placement.ownerIndex },
        role: 'view-name',
      })
    }
  }
  return {
    layout: {
      ...layout,
      widthMm,
      heightMm: layout.heightMm + headerMm,
      primitives,
      ...(layout.anchors === undefined
        ? {}
        : { anchors: layout.anchors.map(anchor => ({ ...anchor, x: anchor.x + shiftX, y: anchor.y + headerMm })) }),
    },
    refs: { ...refs, annotationIds },
  }
}

/** 已登记的端子检查分类，供布局给出的裸字符串收窄。 */
const TERMINAL_FINDING_CODE_SET: ReadonlySet<string> = new Set(TERMINAL_FINDING_CODES)

/** 布局给出的分类是否已登记。 */
function isTerminalFindingCode(code: string): code is TerminalFinding['code'] {
  return TERMINAL_FINDING_CODE_SET.has(code)
}

/**
 * 校验并收窄布局的端子失败项：PDIR-G 只接受登记过的分类。
 * @param findings - 布局给出的端子失败项（分类是裸字符串）。
 * @returns 带登记分类的端子失败项。
 * @throws FigureSolverError 分类未登记时。
 */
function toTerminalFindings(
  findings: readonly { readonly code: string; readonly message: string }[],
): TerminalFinding[] {
  return findings.map((finding) => {
    if (!isTerminalFindingCode(finding.code)) {
      throw new FigureSolverError('layout-invalid', `布局给出了未登记的端子检查分类 ${finding.code}`)
    }
    return { code: finding.code, message: finding.message }
  })
}

/**
 * 按标注补丁写入的落点平移标注图元，使标注与 `solveAnnotationPatch` 的结果一致。
 *
 * `anchorHintMm` 是文字图元原点的画布毫米落点，优先于目标锚点；没有提示时，
 * 目标部件带 `anchorId` 的标注让引线起点（无引线时为文字原点）落到该可见锚点。
 * 非标注图元与画布尺寸保持不变；视图名页眉已先由 {@link attachViewNames} 加入，
 * 因此这里平移的坐标就是最终画布坐标。
 * @param primitivesInput - 含视图名页眉的布局图元。
 * @param refs - 引用表；`annotationIds` 按布局 owner 序号排列。
 * @param anchors - 已解析的逐视图锚点，供目标锚点落位使用。
 * @returns 平移后的图元。
 * @throws FigureSolverError 标注的目标锚点缺失或不可见时。
 */
function applyAnnotationPlacements(
  primitivesInput: readonly VectorPrimitive[],
  refs: LayoutRefs,
  anchors: readonly GeometryAnchor[],
): readonly VectorPrimitive[] {
  const annotations = new Map(refs.figure.annotations.map(annotation => [annotation.id as string, annotation]))
  let primitives = primitivesInput
  for (const [index, id] of refs.annotationIds.entries()) {
    const annotation = annotations.get(id)
    if (annotation === undefined) continue
    const hint = annotation.anchorHintMm
    const targetAnchorId = annotation.target.kind === 'component' ? annotation.target.anchorId : undefined
    if (hint === undefined && targetAnchorId === undefined) continue
    let text: Extract<VectorPrimitive, { kind: 'text' }> | undefined
    let leader: VectorPrimitive | undefined
    for (const primitive of primitives) {
      if (primitive.owner?.kind !== 'annotation' || primitive.owner.index !== index) continue
      if (primitive.kind === 'text') text = primitive
      if (primitive.role === 'leader') leader = primitive
    }
    const leaderStart = leader?.kind === 'line' ? { x: leader.x1, y: leader.y1 } : undefined
    const textOrigin = text === undefined ? undefined : { x: text.x, y: text.y }
    let destination: { readonly xMm: number; readonly yMm: number }
    if (hint !== undefined) {
      destination = hint
    } else {
      const anchor = anchors.find(candidate => candidate.id === targetAnchorId)
      if (anchor === undefined || anchor.visibility !== 'visible') {
        throw new FigureSolverError('layout-invalid', `标注 ${annotation.id} 的目标锚点 ${String(targetAnchorId)} 不可用`)
      }
      destination = anchor.point
    }
    // oxlint-disable-next-line typescript/no-non-null-assertion -- 标注至少含文字或引线图元
    const origin = (hint !== undefined ? (textOrigin ?? leaderStart) : (leaderStart ?? textOrigin))!
    const dx = destination.xMm - origin.x
    const dy = destination.yMm - origin.y
    primitives = primitives.map(primitive =>
      primitive.owner?.kind === 'annotation' && primitive.owner.index === index
        ? translatePrimitive(primitive, dx, dy)
        : primitive)
  }
  return primitives
}

/**
 * 把图型布局转换为 Solver 合同要求的 {@link FigureLayout}。
 * @param layout - 图型布局。
 * @param refs - 引用表。
 * @returns 毫米画布、PDIR-G 图元与逐视图锚点。
 */
export function toFigureLayout(layout: VectorLayout, refs: LayoutRefs): FigureLayout {
  const attached = attachViewNames(layout, refs)
  const anchors = toAnchors(attached.layout.anchors, attached.refs, attached.layout.primitives)
  const primitives = applyAnnotationPlacements(attached.layout.primitives, attached.refs, anchors)
  return {
    widthMm: attached.layout.widthMm,
    heightMm: attached.layout.heightMm,
    elements: toGeometry(primitives, attached.refs),
    anchors,
    ...(attached.layout.terminalFindings === undefined
      ? {}
      : { terminalFindings: toTerminalFindings(attached.layout.terminalFindings) }),
  }
}
