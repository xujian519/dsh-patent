/**
 * 矢量图型的布局中间层：以毫米图元描述图形，再由 {@link renderVectorLayout}
 * 序列化为现有 SVG 片段。
 *
 * 直绘图型（电路、曲线、剖视、时序、外观）的坐标计算集中在本层产出的
 * {@link VectorLayout}：同一份图元既供旧 SVG 通路序列化，也供 Solver 映射为
 * PDIR-G。图元只描述几何与图面样式片段；`owner`/`role` 是可选的语义标记，
 * 旧通路不填，Solver 通路按图型关联表补齐。
 * @module @deepseek-ai/dsh-patent-tools/figure/primitives/vector-layout
 */

import type {
  Geometry,
  GeometryFill,
  GeometryFillRule,
  GeometryLineStyle,
  GeometryTextAnchor,
  GeometryTextDirection,
  GeometryVisibility,
} from '@deepseek-ai/dsh-patent-core'
import { escapeXmlAttribute, fmt } from './vector-figure.ts'
import type { VectorFigureSpec } from './vector-figure.ts'

/** 布局图元归属：按图型输入顺序索引，Solver 提供方解析为 branded id。 */
export type LayoutOwnerKey =
  | { readonly kind: 'figure' }
  | { readonly kind: 'view'; readonly index: number }
  | { readonly kind: 'component'; readonly index: number }
  | { readonly kind: 'relation'; readonly index: number }
  | { readonly kind: 'annotation'; readonly index: number }

/** 布局图元的可选语义标记。 */
export type LayoutElementMeta = {
  /** 图元归属；缺省时旧通路只序列化、不声明归属。 */
  readonly owner?: LayoutOwnerKey
  /** PDIR-G 图元角色；缺省时渲染器按形状推断。 */
  readonly role?: Geometry['role']
  /** 同一零件轮廓分组号；供 PDIR 路径写出 `data-dsh-hatch-group`（剖视布局填写）。 */
  readonly hatchGroup?: number
  /** 体例档位；缺省时按角色取向量图型默认档位。 */
  readonly stylePointer?: string
  /** 类型化呈现属性；缺省时由 `extra` 的 SVG 属性推导，供无 `extra` 的提供方直接声明。 */
  readonly fill?: GeometryFill
  readonly fillRule?: GeometryFillRule
  readonly lineStyle?: GeometryLineStyle
  readonly textAnchor?: GeometryTextAnchor
  readonly textDirection?: GeometryTextDirection
  readonly visibility?: GeometryVisibility
}

/** 布局毫米坐标点。 */
export type LayoutPoint = { readonly x: number; readonly y: number }

/** 已求解的图面矩形（毫米）。 */
export type LayoutFrame = {
  readonly x: number
  readonly y: number
  readonly widthMm: number
  readonly heightMm: number
}

/** 矢量图元；坐标单位毫米，`extra` 是原样拼入开标签的属性片段。 */
export type VectorPrimitive =
  | ({ readonly kind: 'line'; readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number; readonly extra?: string } & LayoutElementMeta)
  | ({ readonly kind: 'rect'; readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly extra?: string } & LayoutElementMeta)
  | ({ readonly kind: 'circle'; readonly cx: number; readonly cy: number; readonly r: number; readonly extra?: string } & LayoutElementMeta)
  | ({ readonly kind: 'polygon'; readonly points: readonly LayoutPoint[]; readonly extra?: string } & LayoutElementMeta)
  | ({ readonly kind: 'polyline'; readonly points: readonly LayoutPoint[]; readonly extra?: string } & LayoutElementMeta)
  | ({ readonly kind: 'path'; readonly d: string; readonly extra?: string } & LayoutElementMeta)
  | ({
    readonly kind: 'text'
    readonly x: number
    readonly y: number
    /** 未转义的文字原文，供 PDIR-G 使用。 */
    readonly text: string
    /** 已按当前图型转义规则生成的文本节点内容；缺省时按 XML 属性规则转义。 */
    readonly markup?: string
    readonly extra: string
  } & LayoutElementMeta)
  | ({
    readonly kind: 'inline'
    /** 同一符号的连续片段：序列化时不插入换行，保持旧通路的字节输出。 */
    readonly children: readonly VectorPrimitive[]
  } & LayoutElementMeta)
  | ({
    readonly kind: 'group'
    /** 绕中心旋转（度）；纵向电路符号用。 */
    readonly rotateDeg: number
    readonly cx: number
    readonly cy: number
    readonly children: readonly VectorPrimitive[]
  } & LayoutElementMeta)
  | ({
    readonly kind: 'raw'
    /** 原样输出的 SVG 片段（外观设计视图的调用方视图）。 */
    readonly svg: string
    /** 片段落版后的毫米外框；Solver 据此产出视图占位图元。 */
    readonly frame?: LayoutFrame
  } & LayoutElementMeta)

/** 布局期间得到的部件锚点（毫米）；Solver 提供方补视图与部件 id。 */
export type LayoutAnchor = {
  readonly owner: LayoutOwnerKey
  readonly x: number
  readonly y: number
}

/** 一张图的毫米布局；`labels` 是图面词语，供用语检查。 */
export type VectorLayout = {
  readonly widthMm: number
  readonly heightMm: number
  /** 根组描边宽度（毫米）；未自带描边的图元继承该值。 */
  readonly strokeWidthMm: number
  readonly primitives: readonly VectorPrimitive[]
  readonly labels: readonly string[]
  /** 图型直接给出的部件锚点；旧 SVG 通路忽略。 */
  readonly anchors?: readonly LayoutAnchor[]
  /** 端子检查失败项；旧 SVG 通路转成生成警告，Solver 通路交给验收记录。 */
  readonly terminalFindings?: readonly {
    readonly code: string
    readonly message: string
  }[]
}

/** 拼入开标签的属性片段；缺省或空白时返回空串。 */
function attrFragment(extra: string | undefined): string {
  return extra === undefined || extra === '' ? '' : ` ${extra}`
}

/** 点列表格式化为 SVG `points` 属性值。 */
function pointList(points: readonly LayoutPoint[]): string {
  return points.map(point => `${fmt(point.x)},${fmt(point.y)}`).join(' ')
}

/**
 * 序列化单个图元。
 * @param primitive - 毫米图元。
 * @returns SVG 片段（无换行）。
 */
function serializePrimitive(primitive: VectorPrimitive): string {
  switch (primitive.kind) {
    case 'line':
      return `<line x1="${fmt(primitive.x1)}" y1="${fmt(primitive.y1)}" x2="${fmt(primitive.x2)}" y2="${fmt(primitive.y2)}"${attrFragment(primitive.extra)}/>`
    case 'rect':
      return `<rect x="${fmt(primitive.x)}" y="${fmt(primitive.y)}" width="${fmt(primitive.width)}" height="${fmt(primitive.height)}"${attrFragment(primitive.extra)}/>`
    case 'circle':
      return `<circle cx="${fmt(primitive.cx)}" cy="${fmt(primitive.cy)}" r="${fmt(primitive.r)}"${attrFragment(primitive.extra)}/>`
    case 'polygon':
      return `<polygon points="${pointList(primitive.points)}"${attrFragment(primitive.extra)}/>`
    case 'polyline':
      return `<polyline points="${pointList(primitive.points)}"${attrFragment(primitive.extra)}/>`
    case 'path':
      return `<path d="${primitive.d}"${attrFragment(primitive.extra)}/>`
    case 'text': {
      const content = primitive.markup ?? escapeXmlAttribute(primitive.text)
      return `<text x="${fmt(primitive.x)}" y="${fmt(primitive.y)}"${attrFragment(primitive.extra)}>${content}</text>`
    }
    case 'inline':
      return primitive.children.map(serializePrimitive).join('')
    case 'group':
      return `<g transform="rotate(${fmt(primitive.rotateDeg)} ${fmt(primitive.cx)} ${fmt(primitive.cy)})">${primitive.children.map(serializePrimitive).join('')}</g>`
    case 'raw':
      return primitive.svg
  }
}

/**
 * 把毫米布局序列化为现有矢量图规格。
 * @param layout - 图型布局。
 * @returns 交给 `vectorFigureSvg` 的画布尺寸、SVG 片段与图面词语。
 */
export function renderVectorLayout(layout: VectorLayout): VectorFigureSpec {
  return {
    widthMm: layout.widthMm,
    heightMm: layout.heightMm,
    strokeWidthMm: layout.strokeWidthMm,
    body: layout.primitives.map(serializePrimitive).join('\n'),
    labels: layout.labels,
  }
}
