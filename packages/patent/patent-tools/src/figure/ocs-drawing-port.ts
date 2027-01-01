/**
 * 草稿附图经 Open CAD Studio 绘制的纯函数层：图层角色约定、图元下降、SVG 角色校验与版本钉住。
 *
 * 角色用固定前缀的图层名承载（`DSH-INK`、`DSH-LEADER`、`DSH-NUMERAL` 等），绘制只
 * 往这些图层加实体，不改写客户底图自己的图层。下降把草稿绘制图元翻译为 Open CAD
 * Studio `entities_create` 的线格式定义；出图后置校验在既有 `inspectCadBaseDrawingPlotSvg`
 * 五项之外再核对全部使用的角色图层出现在 SVG 的 `data-layer` 分组里。
 * @module @deepseek-ai/dsh-patent-tools/figure/ocs-drawing-port
 */

import { HarnessError } from '@deepseek-ai/dsh-error'
import { inspectCadBaseDrawingPlotSvg } from './cad-base-drawing-adapter.ts'

/** 钉住的 Open CAD Studio 版本；banner 版本不一致按 `version_mismatch` 拒绝。 */
export const OCS_PINNED_VERSION = '2026.53'

/** 草稿角色图层的前缀；绘制只写这些图层，不改写客户底图原有图层。 */
export const OCS_LAYER_PREFIX = 'DSH-'

/** 草稿绘制角色词表。 */
export const OCS_LAYER_ROLES = ['ink', 'leader', 'numeral', 'centerline', 'hatch', 'annotation', 'caption'] as const

/** 草稿绘制角色：墨线、引线、标号、中心线、剖面线、标注、图号。 */
export type OcsLayerRole = (typeof OCS_LAYER_ROLES)[number]

/** 判断候选值是否为已登记的绘制角色。 */
function isOcsLayerRole(value: unknown): value is OcsLayerRole {
  return typeof value === 'string' && (OCS_LAYER_ROLES as readonly string[]).includes(value)
}

/**
 * 取得角色对应的 DXF 图层名。
 * @param role - 绘制角色。
 * @returns `DSH-` 前缀的大写图层名（如 `DSH-INK`）。
 */
export function ocsLayerName(role: OcsLayerRole): string {
  return `${OCS_LAYER_PREFIX}${role.toUpperCase()}`
}

/** 平面点：`[x, y]`（图面毫米）。 */
export type OcsPoint = readonly [number, number]

/** 草稿绘制图元：每项带一个绘制角色，下降时写入对应 `DSH-` 图层。 */
export type OcsDrawingEntity =
  | {
    /** 直线段。 */
    readonly type: 'line'
    /** 绘制角色。 */
    readonly role: OcsLayerRole
    /** 起点。 */
    readonly from: OcsPoint
    /** 终点。 */
    readonly to: OcsPoint
  }
  | {
    /** 折线。 */
    readonly type: 'polyline'
    /** 绘制角色。 */
    readonly role: OcsLayerRole
    /** 顶点序列（至少两点）。 */
    readonly points: readonly OcsPoint[]
    /** 是否闭合；缺省为 false。 */
    readonly closed?: boolean
  }
  | {
    /** 圆。 */
    readonly type: 'circle'
    /** 绘制角色。 */
    readonly role: OcsLayerRole
    /** 圆心。 */
    readonly center: OcsPoint
    /** 半径（大于 0）。 */
    readonly radius: number
  }
  | {
    /** 圆弧。 */
    readonly type: 'arc'
    /** 绘制角色。 */
    readonly role: OcsLayerRole
    /** 圆心。 */
    readonly center: OcsPoint
    /** 半径（大于 0）。 */
    readonly radius: number
    /** 起始角（度，逆时针）。 */
    readonly startAngleDeg: number
    /** 终止角（度，逆时针）。 */
    readonly endAngleDeg: number
  }
  | {
    /** 文字。 */
    readonly type: 'text'
    /** 绘制角色（标号用 `numeral`，说明文字用 `annotation`）。 */
    readonly role: OcsLayerRole
    /** 文字内容（非空）。 */
    readonly text: string
    /** 文字插入点。 */
    readonly at: OcsPoint
    /** 字高（毫米）；缺省用 Open CAD Studio 默认字高。 */
    readonly heightMm?: number
    /** 旋转角（度）；缺省不旋转。 */
    readonly rotationDeg?: number
  }
  | {
    /** 剖面线填充。 */
    readonly type: 'hatch'
    /** 绘制角色。 */
    readonly role: OcsLayerRole
    /** 闭合边界顶点（至少三点）。 */
    readonly boundary: readonly OcsPoint[]
    /** 是否实心填充；缺省按图案填充。 */
    readonly solid?: boolean
    /** 图案名；缺省 `ANSI31`。 */
    readonly pattern?: string
    /** 图案比例。 */
    readonly patternScale?: number
    /** 图案角度（度）。 */
    readonly patternAngleDeg?: number
  }

/** 下降后的 Open CAD Studio `entities_create` 线格式定义。 */
export type OcsWireEntity = Readonly<Record<string, unknown>>

/** 绘制输入不合法。 */
export class OcsDrawingError extends HarnessError {
  /** 稳定错误分类。 */
  declare readonly code: 'invalid-drawing'

  /**
   * @param message - 面向调用方的具体原因。
   */
  constructor(message: string) {
    super(message, 'invalid-drawing')
  }
}

/**
 * 校验候选点是有限的二元数值数组。
 * @param value - 候选坐标。
 * @param label - 错误消息里的字段路径。
 * @returns 规范化的 `[x, y]`。
 * @throws OcsDrawingError 不是两个有限数（`invalid-drawing`）。
 */
function readPoint(value: unknown, label: string): OcsPoint {
  if (!Array.isArray(value) || value.length !== 2) {
    throw new OcsDrawingError(`${label} 必须是 [x, y] 坐标`)
  }
  const first: unknown = value[0]
  const second: unknown = value[1]
  if (typeof first !== 'number' || typeof second !== 'number' || !Number.isFinite(first) || !Number.isFinite(second)) {
    throw new OcsDrawingError(`${label} 必须是有限的 [x, y] 坐标`)
  }
  return [first, second]
}

/**
 * 校验点序列。
 * @param value - 候选点列表。
 * @param label - 错误消息里的字段路径。
 * @param minimum - 最少点数。
 * @returns 规范化后的点序列。
 * @throws OcsDrawingError 点数不足或任一点不合法（`invalid-drawing`）。
 */
function readPoints(value: unknown, label: string, minimum: number): OcsPoint[] {
  if (!Array.isArray(value) || value.length < minimum) {
    throw new OcsDrawingError(`${label} 至少需要 ${String(minimum)} 个点`)
  }
  return value.map((point, index) => readPoint(point, `${label}[${String(index)}]`))
}

/**
 * 校验有限数值，可选要求大于零。
 * @param value - 候选数值。
 * @param label - 错误消息里的字段路径。
 * @param opts - 是否要求为正数。
 * @returns 原数值。
 * @throws OcsDrawingError 不是有限数或不满足正数要求（`invalid-drawing`）。
 */
function readNumber(value: unknown, label: string, opts: { positive?: boolean } = {}): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new OcsDrawingError(`${label} 必须是有限数`)
  }
  if (opts.positive === true && value <= 0) {
    throw new OcsDrawingError(`${label} 必须大于 0：${String(value)}`)
  }
  return value
}

/**
 * 把坐标补成 Open CAD Studio 线格式的三维点。
 * @param point - 平面点。
 * @returns `[x, y, 0]`。
 */
function wirePoint(point: OcsPoint): [number, number, 0] {
  return [point[0], point[1], 0]
}

/**
 * 校验一条绘制图元并下降到 Open CAD Studio 的 `entities_create` 定义。
 * @param value - 候选图元（模型 JSON 边界，逐字段校验）。
 * @param index - 在列表中的位置，用于错误消息。
 * @returns 线格式图元定义。
 * @throws OcsDrawingError 图元类型、角色、坐标或数值不合法（`invalid-drawing`）。
 */
function lowerEntity(value: unknown, index: number): OcsWireEntity {
  const label = `entities[${String(index)}]`
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new OcsDrawingError(`${label} 必须是对象`)
  }
  const record = value as Readonly<Record<string, unknown>>
  const role = record['role']
  if (!isOcsLayerRole(role)) {
    throw new OcsDrawingError(`${label}.role 必须是 ${OCS_LAYER_ROLES.join('/')} 之一：${String(role)}`)
  }
  const layer = ocsLayerName(role)
  const type = record['type']
  switch (type) {
    case 'line':
      return {
        type: 'Line',
        start: wirePoint(readPoint(record['from'], `${label}.from`)),
        end: wirePoint(readPoint(record['to'], `${label}.to`)),
        layer,
      }
    case 'polyline': {
      const closed = record['closed']
      if (closed !== undefined && typeof closed !== 'boolean') {
        throw new OcsDrawingError(`${label}.closed 必须是布尔值`)
      }
      return {
        type: 'LwPolyline',
        vertices: readPoints(record['points'], `${label}.points`, 2),
        closed: closed === true,
        layer,
      }
    }
    case 'circle':
      return {
        type: 'Circle',
        center: wirePoint(readPoint(record['center'], `${label}.center`)),
        radius: readNumber(record['radius'], `${label}.radius`, { positive: true }),
        layer,
      }
    case 'arc':
      return {
        type: 'Arc',
        center: wirePoint(readPoint(record['center'], `${label}.center`)),
        radius: readNumber(record['radius'], `${label}.radius`, { positive: true }),
        start_angle_deg: readNumber(record['startAngleDeg'], `${label}.startAngleDeg`),
        end_angle_deg: readNumber(record['endAngleDeg'], `${label}.endAngleDeg`),
        layer,
      }
    case 'text': {
      const text = record['text']
      if (typeof text !== 'string' || text.trim() === '') {
        throw new OcsDrawingError(`${label}.text 必须是非空字符串`)
      }
      const height = record['heightMm']
      const rotation = record['rotationDeg']
      return {
        type: 'Text',
        value: text,
        position: wirePoint(readPoint(record['at'], `${label}.at`)),
        ...(height === undefined ? {} : { height: readNumber(height, `${label}.heightMm`, { positive: true }) }),
        ...(rotation === undefined ? {} : { rotation_deg: readNumber(rotation, `${label}.rotationDeg`) }),
        layer,
      }
    }
    case 'hatch': {
      const solid = record['solid']
      if (solid !== undefined && typeof solid !== 'boolean') {
        throw new OcsDrawingError(`${label}.solid 必须是布尔值`)
      }
      const pattern = record['pattern']
      if (pattern !== undefined && (typeof pattern !== 'string' || pattern.trim() === '')) {
        throw new OcsDrawingError(`${label}.pattern 必须是非空字符串`)
      }
      const scale = record['patternScale']
      const angle = record['patternAngleDeg']
      const hatch: Record<string, unknown> = {
        type: 'Hatch',
        boundary: readPoints(record['boundary'], `${label}.boundary`, 3),
        layer,
      }
      if (solid === true) {
        hatch['solid'] = true
      } else {
        hatch['pattern'] = pattern ?? 'ANSI31'
        if (scale !== undefined) hatch['pattern_scale'] = readNumber(scale, `${label}.patternScale`, { positive: true })
        if (angle !== undefined) hatch['pattern_angle_deg'] = readNumber(angle, `${label}.patternAngleDeg`)
      }
      return hatch
    }
    default:
      throw new OcsDrawingError(`${label}.type 不是受支持的图元类型：${String(type)}`)
  }
}

/**
 * 把草稿绘制图元下降为 Open CAD Studio `entities_create` 的定义数组。
 * @param entities - 草稿绘制图元（≥1 项）。
 * @returns 线格式图元定义，顺序与输入一致。
 * @throws OcsDrawingError 任一图元不合法（`invalid-drawing`）。
 */
export function lowerOcsDrawing(entities: readonly OcsDrawingEntity[]): readonly OcsWireEntity[] {
  if (!Array.isArray(entities) || entities.length === 0) {
    throw new OcsDrawingError('entities 至少需要一项绘制图元')
  }
  return entities.map((entity, index) => lowerEntity(entity, index))
}

/**
 * 列出绘制图元用到的角色图层（按首次出现顺序去重）。
 * @param entities - 草稿绘制图元。
 * @returns `DSH-` 图层名列表。
 * @throws OcsDrawingError 任一图元不合法（`invalid-drawing`）。
 */
export function ocsDrawingLayerNames(entities: readonly OcsDrawingEntity[]): readonly string[] {
  lowerOcsDrawing(entities)
  const names: string[] = []
  for (const entity of entities) {
    const name = ocsLayerName(entity.role)
    if (!names.includes(name)) names.push(name)
  }
  return names
}

/** 草稿出图 SVG 的后置校验项：基础五项加角色图层齐全。 */
export type OcsDrawingSvgCheck = {
  /** 检查项名。 */
  readonly name: string
  /** 是否通过。 */
  readonly ok: boolean
  /** 量测值或失败说明。 */
  readonly detail: string
}

/** 草稿出图 SVG 的后置校验结果：基础五项加角色图层齐全。 */
export type OcsDrawingSvgInspection = {
  /** 全部检查项通过时为 true。 */
  readonly ok: boolean
  /** 各检查项的结果。 */
  readonly checks: readonly OcsDrawingSvgCheck[]
}

/**
 * 校验草稿出图 SVG：复用底图出图的基础校验，并核对每个用到的角色图层都留在 `data-layer` 分组里。
 * @param svg - 出图 SVG 文本。
 * @param requiredLayers - 本次绘制用到的 `DSH-` 图层名（通常取自 {@link ocsDrawingLayerNames}）。
 * @returns 校验结果与逐项检查。
 */
export function inspectOcsDrawingSvg(svg: string, requiredLayers: readonly string[]): OcsDrawingSvgInspection {
  const base = inspectCadBaseDrawingPlotSvg(svg)
  const missing = requiredLayers.filter(layer => !svg.includes(`data-layer="${layer}"`))
  const layersCheck: OcsDrawingSvgCheck = {
    name: 'svg-role-layers',
    ok: missing.length === 0,
    detail: missing.length === 0
      ? `角色图层齐全：${requiredLayers.join('、')}`
      : `SVG 缺少角色图层分组：${missing.join('、')}`,
  }
  const checks: OcsDrawingSvgCheck[] = [...base.checks, layersCheck]
  return { ok: checks.every(check => check.ok), checks }
}
