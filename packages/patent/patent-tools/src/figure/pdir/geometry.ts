/**
 * PDIR-G 的 JSON 读取与图内引用校验。
 *
 * `geometryContent` 是文件边界上的 canonical JSON，不能按 TypeScript 类型直接信任。
 * 解析器只校验类型表达不了的形状与引用：图元 id 与锚点三元组唯一、坐标有限、
 * 归属与视图在本图登记。体例数值不在这里解释，形状语义也不改写。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir/geometry
 */

import type {
  ComponentId,
  FigureId,
  Geometry,
  GeometryAnchor,
  GeometryOwner,
  PdirGeometry,
  PdirSemantic,
  Point,
  Shape,
  ViewId,
} from '@deepseek-ai/dsh-patent-core'

/** PDIR-G 正文不符合已发布形状，或引用了本图未登记的对象。 */
export class PdirGeometryError extends Error {
  /** 稳定分类；引用错误可用于区分篡改与形状漂移。 */
  readonly code: 'shape-invalid' | 'reference-mismatch'

  /**
   * @param code - 稳定分类。
   * @param message - 面向调用方的具体原因。
   */
  constructor(code: PdirGeometryError['code'], message: string) {
    super(message)
    this.name = 'PdirGeometryError'
    this.code = code
  }
}

const OWNER_KINDS: ReadonlySet<string> = new Set(['component', 'relation', 'view', 'figure', 'annotation'])
const ROLES: ReadonlySet<string> = new Set([
  'outline',
  'hatch',
  'centerline',
  'leader',
  'numeral',
  'symbol',
  'edge',
  'caption',
  'view-name',
  'axis',
  'data',
  'decoration',
])
const VISIBILITIES: ReadonlySet<string> = new Set(['visible', 'occluded', 'not_assessed'])
const ANCHOR_SOURCES: ReadonlySet<string> = new Set(['auto', 'explicit'])

/** 判断值是否为非数组对象。 */
function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 读取必填非空字符串。 */
function requireText(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new PdirGeometryError('shape-invalid', `${path} 必须是非空字符串`)
  }
  return value
}

/** 读取可选非空字符串。 */
function optionalText(value: unknown, path: string): string | undefined {
  if (value === undefined) return undefined
  return requireText(value, path)
}

/** 读取必填有限数。 */
function requireFinite(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new PdirGeometryError('shape-invalid', `${path} 必须是有限数字`)
  }
  return value
}

/** 读取必填正有限数。 */
function requirePositive(value: unknown, path: string): number {
  const number: number = requireFinite(value, path)
  if (number <= 0) throw new PdirGeometryError('shape-invalid', `${path} 必须是正数`)
  return number
}

/** 读取必填枚举值。 */
function requireEnum(value: unknown, allowed: ReadonlySet<string>, path: string): string {
  if (typeof value !== 'string' || !allowed.has(value)) {
    throw new PdirGeometryError('shape-invalid', `${path} 必须是 ${[...allowed].join('、')} 之一`)
  }
  return value
}

/** 读取点坐标。 */
function requirePoint(value: unknown, path: string): Point {
  if (!isRecord(value)) throw new PdirGeometryError('shape-invalid', `${path} 必须是 JSON 对象`)
  return {
    xMm: requireFinite(value['xMm'], `${path}.xMm`),
    yMm: requireFinite(value['yMm'], `${path}.yMm`),
  }
}

/** 读取图元归属。 */
function requireOwner(value: unknown, path: string): GeometryOwner {
  if (!isRecord(value)) throw new PdirGeometryError('shape-invalid', `${path} 必须是 JSON 对象`)
  const kind = requireEnum(value['kind'], OWNER_KINDS, `${path}.kind`) as GeometryOwner['kind']
  return { kind, id: requireText(value['id'], `${path}.id`) } as GeometryOwner
}

/** 读取图元形状。 */
function requireShape(value: unknown, path: string): Shape {
  if (!isRecord(value)) throw new PdirGeometryError('shape-invalid', `${path} 必须是 JSON 对象`)
  const kind = value['kind']
  switch (kind) {
    case 'line':
      return {
        kind,
        from: requirePoint(value['from'], `${path}.from`),
        to: requirePoint(value['to'], `${path}.to`),
      }
    case 'polyline': {
      const raw = value['points']
      if (!Array.isArray(raw)) throw new PdirGeometryError('shape-invalid', `${path}.points 必须是数组`)
      if (raw.length < 2) throw new PdirGeometryError('shape-invalid', `${path}.points 至少需要两个点`)
      if (typeof value['closed'] !== 'boolean') {
        throw new PdirGeometryError('shape-invalid', `${path}.closed 必须是布尔值`)
      }
      return {
        kind,
        points: raw.map((point, index) => requirePoint(point, `${path}.points[${String(index)}]`)),
        closed: value['closed'],
      }
    }
    case 'circle':
      return {
        kind,
        center: requirePoint(value['center'], `${path}.center`),
        radiusMm: requirePositive(value['radiusMm'], `${path}.radiusMm`),
      }
    case 'path':
      return { kind, d: requireText(value['d'], `${path}.d`) }
    case 'text':
      return {
        kind,
        origin: requirePoint(value['origin'], `${path}.origin`),
        text: requireText(value['text'], `${path}.text`),
      }
    case 'raw':
      return { kind, svg: requireText(value['svg'], `${path}.svg`) }
    default:
      throw new PdirGeometryError(
        'shape-invalid',
        `${path}.kind 必须是 line、polyline、circle、path、text 或 raw 之一`,
      )
  }
}

/** 读取一个已求解图元。 */
function requireGeometry(value: unknown, path: string, seen: Set<string>): Geometry {
  if (!isRecord(value)) throw new PdirGeometryError('shape-invalid', `${path} 必须是 JSON 对象`)
  const id = requireText(value['id'], `${path}.id`)
  if (seen.has(id)) throw new PdirGeometryError('shape-invalid', `${path}.id ${id} 重复`)
  seen.add(id)
  const viewId = optionalText(value['viewId'], `${path}.viewId`)
  const appearance = value['appearance']
  if (!isRecord(appearance)) throw new PdirGeometryError('shape-invalid', `${path}.appearance 必须是 JSON 对象`)
  const hatchGroup = value['hatchGroup']
  if (hatchGroup !== undefined && (typeof hatchGroup !== 'number' || !Number.isInteger(hatchGroup) || hatchGroup < 0)) {
    throw new PdirGeometryError('shape-invalid', `${path}.hatchGroup 必须是非负整数`)
  }
  return {
    id,
    owner: requireOwner(value['owner'], `${path}.owner`),
    ...(viewId === undefined ? {} : { viewId: viewId as ViewId }),
    role: requireEnum(value['role'], ROLES, `${path}.role`) as Geometry['role'],
    ...(hatchGroup === undefined ? {} : { hatchGroup }),
    shape: requireShape(value['shape'], `${path}.shape`),
    appearance: { stylePointer: requireText(appearance['stylePointer'], `${path}.appearance.stylePointer`) },
  }
}

/**
 * 读取一个逐视图锚点。
 *
 * 锚点 id 只在同一视图与部件内唯一；同一 id 可以在不同视图重复，因此这里不做
 * 全局 id 去重，由调用方按三元组判定。
 */
function requireAnchor(value: unknown, path: string): GeometryAnchor {
  if (!isRecord(value)) throw new PdirGeometryError('shape-invalid', `${path} 必须是 JSON 对象`)
  const id = requireText(value['id'], `${path}.id`)
  return {
    id,
    viewId: requireText(value['viewId'], `${path}.viewId`) as ViewId,
    componentId: requireText(value['componentId'], `${path}.componentId`) as ComponentId,
    point: requirePoint(value['point'], `${path}.point`),
    visibility: requireEnum(value['visibility'], VISIBILITIES, `${path}.visibility`) as GeometryAnchor['visibility'],
    source: requireEnum(value['source'], ANCHOR_SOURCES, `${path}.source`) as GeometryAnchor['source'],
  } as GeometryAnchor
}

/**
 * 解析 PDIR-G JSON 正文。
 * @param text - `geometryContent` 的正文。
 * @returns 已通过形状校验的 PDIR-G。
 * @throws PdirGeometryError JSON 非法、字段缺失或类型不符。
 */
export function parsePdirGeometryJson(text: string): PdirGeometry {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new PdirGeometryError('shape-invalid', 'PDIR-G 正文不是合法 JSON')
  }
  if (!isRecord(parsed)) throw new PdirGeometryError('shape-invalid', 'PDIR-G 必须是 JSON 对象')
  const figureId = requireText(parsed['figureId'], 'figureId')
  const widthMm = requirePositive(parsed['widthMm'], 'widthMm')
  const heightMm = requirePositive(parsed['heightMm'], 'heightMm')
  const rawElements = parsed['elements']
  if (!Array.isArray(rawElements)) throw new PdirGeometryError('shape-invalid', 'elements 必须是数组')
  const rawAnchors = parsed['anchors']
  if (!Array.isArray(rawAnchors)) throw new PdirGeometryError('shape-invalid', 'anchors 必须是数组')
  const elementIds = new Set<string>()
  const anchorKeys = new Set<string>()
  const anchors = rawAnchors.map((anchor, index) => {
    const parsedAnchor = requireAnchor(anchor, `anchors[${String(index)}]`)
    const key = `${parsedAnchor.viewId}\u0000${parsedAnchor.componentId}\u0000${parsedAnchor.id}`
    if (anchorKeys.has(key)) {
      throw new PdirGeometryError(
        'shape-invalid',
        `anchors[${String(index)}] 的视图、部件与锚点 id 三元组重复`,
      )
    }
    anchorKeys.add(key)
    return parsedAnchor
  })
  return {
    figureId: figureId as FigureId,
    widthMm,
    heightMm,
    elements: rawElements.map((element, index) =>
      requireGeometry(element, `elements[${String(index)}]`, elementIds)),
    anchors,
  }
}

/**
 * 校验 PDIR-G 的引用与视图归属。
 *
 * 图元 owner 必须是本图登记过的部件、关系、视图或标注；视图内图元必须声明本图
 * 视图，图级图元不得声明视图。锚点只能指向本图部件与本图视图。
 * @param geometry - 已通过形状校验的 PDIR-G。
 * @param pdir - 案件级 PDIR-S。
 * @param figureId - artifact 声明的图 id。
 * @throws PdirGeometryError 引用缺失、视图不一致或图 id 不符。
 */
export function assertGeometryMatchesPdir(
  geometry: PdirGeometry,
  pdir: PdirSemantic,
  figureId: string,
): void {
  if (geometry.figureId !== figureId) {
    throw new PdirGeometryError(
      'reference-mismatch',
      `PDIR-G 的 figureId ${geometry.figureId} 与 artifact ${figureId} 不符`,
    )
  }
  const figure = pdir.figures.find(candidate => candidate.id === figureId)
  if (figure === undefined) {
    throw new PdirGeometryError('reference-mismatch', `PDIR 中没有附图 ${figureId}`)
  }
  const viewIds = new Set(figure.views.map(view => view.id as string))
  const componentIds = new Set(figure.components.map(id => id as string))
  const relationIds = new Set(figure.relations.map(id => id as string))
  const annotations = new Map(figure.annotations.map(annotation => [annotation.id as string, annotation]))
  const requireView = (viewId: string, what: string): void => {
    if (!viewIds.has(viewId)) {
      throw new PdirGeometryError('reference-mismatch', `${what} 引用的视图 ${viewId} 不在图 ${figureId} 中`)
    }
  }
  for (const element of geometry.elements) {
    const what = `图元 ${element.id}`
    switch (element.owner.kind) {
      case 'component':
        if (!componentIds.has(element.owner.id)) {
          throw new PdirGeometryError('reference-mismatch', `${what} 引用的部件 ${element.owner.id} 不在本图登记`)
        }
        requireElementView(element, what, requireView)
        break
      case 'relation':
        if (!relationIds.has(element.owner.id)) {
          throw new PdirGeometryError('reference-mismatch', `${what} 引用的关系 ${element.owner.id} 不在本图登记`)
        }
        requireElementView(element, what, requireView)
        break
      case 'view':
        requireView(element.owner.id, what)
        if (element.viewId !== element.owner.id) {
          throw new PdirGeometryError('reference-mismatch', `${what} 的 viewId 必须等于视图 owner ${element.owner.id}`)
        }
        break
      case 'figure':
        if (element.owner.id !== figureId) {
          throw new PdirGeometryError('reference-mismatch', `${what} 的图 owner ${element.owner.id} 不是本图 ${figureId}`)
        }
        if (element.viewId !== undefined) {
          throw new PdirGeometryError('reference-mismatch', `${what} 属于图级图元，不得声明 viewId`)
        }
        break
      case 'annotation': {
        const annotation = annotations.get(element.owner.id)
        if (annotation === undefined) {
          throw new PdirGeometryError('reference-mismatch', `${what} 引用的标注 ${element.owner.id} 未在本图登记`)
        }
        if (annotation.target.kind === 'figure') {
          if (element.viewId !== undefined) {
            throw new PdirGeometryError('reference-mismatch', `${what} 属于图级标注，不得声明 viewId`)
          }
        } else {
          requireElementView(element, what, requireView)
          if (element.viewId !== annotation.target.viewId) {
            throw new PdirGeometryError(
              'reference-mismatch',
              `${what} 的 viewId ${String(element.viewId)} 与标注目标视图 ${annotation.target.viewId} 不符`,
            )
          }
        }
        break
      }
    }
  }
  for (const anchor of geometry.anchors) {
    const what = `锚点 ${anchor.id}`
    requireView(anchor.viewId, what)
    if (!componentIds.has(anchor.componentId)) {
      throw new PdirGeometryError('reference-mismatch', `${what} 引用的部件 ${anchor.componentId} 不在本图登记`)
    }
  }
}

/**
 * 校验视图内图元声明了本图视图。
 * @param element - 待校验图元。
 * @param what - 定位文本。
 * @param requireView - 本图视图校验函数。
 * @throws PdirGeometryError 缺少视图或视图不在本图时。
 */
function requireElementView(
  element: Geometry,
  what: string,
  requireView: (viewId: string, what: string) => void,
): void {
  if (element.viewId === undefined) {
    throw new PdirGeometryError('reference-mismatch', `${what} 属于视图内图元，必须声明 viewId`)
  }
  requireView(element.viewId, what)
}
