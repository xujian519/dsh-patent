/**
 * 布局图元到 PDIR-G 呈现属性的唯一映射。
 *
 * 现有直绘布局用 `extra` 记录旧 SVG 通路的样式属性，Solver 必须从同一份
 * 属性推导填充、线型、文字锚点、文字方向与可见性，使旧 SVG、正式 SVG 与
 * 遮挡判定共享同一绘制依据。没有 `extra` 的提供方可用类型化字段直接声明。
 * @module @deepseek-ai/dsh-patent-tools/figure/solver/providers/presentation
 */

import type {
  GeometryFill,
  GeometryFillRule,
  GeometryLineStyle,
  GeometryTextAnchor,
  GeometryTextDirection,
  GeometryVisibility,
} from '@deepseek-ai/dsh-patent-core'
import type { VectorPrimitive } from '../../primitives/vector-layout.ts'
import { FigureSolverError } from '../contracts.ts'

/** PDIR-G 图元的类型化呈现属性；`raw` 只记录可见性。 */
export type PrimitivePresentation = {
  readonly fill?: GeometryFill
  readonly fillRule?: GeometryFillRule
  readonly lineStyle?: GeometryLineStyle
  readonly textAnchor?: GeometryTextAnchor
  readonly textDirection?: GeometryTextDirection
  readonly visibility: GeometryVisibility
}

/** 可直接映射为 PDIR-G 的叶子图元（容器由调用方先展开）。 */
type LeafPrimitive = Exclude<VectorPrimitive, { kind: 'inline' } | { kind: 'group' }>

/** 取值与 SVG 表现属性一致：未声明返回 undefined。 */
function attribute(primitive: LeafPrimitive, name: string): string | undefined {
  if (primitive.kind === 'raw' || primitive.extra === undefined) return undefined
  return new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(primitive.extra)?.[1]
}

/** 读取可见性；旧布局缺省为可见。 */
function visibilityOf(primitive: LeafPrimitive): GeometryVisibility {
  if (primitive.visibility !== undefined) return primitive.visibility
  const raw = attribute(primitive, 'visibility')?.trim().toLowerCase()
  if (raw === undefined || raw === 'visible') return 'visible'
  if (raw === 'hidden' || raw === 'collapse') return 'hidden'
  throw new FigureSolverError('layout-invalid', `图元可见性 ${raw} 不受支持；只接受 visible 或 hidden`)
}

/** 读取填充；旧布局缺省继承外壳 `fill="none"`，文字缺省为实心黑。 */
function fillOf(primitive: LeafPrimitive): GeometryFill {
  if (primitive.fill !== undefined) return primitive.fill
  const raw = attribute(primitive, 'fill')?.trim().toLowerCase()
  if (raw === undefined) return primitive.kind === 'text' ? 'solid' : 'none'
  if (raw === '#000000' || raw === 'black') return 'solid'
  if (raw === 'none' || raw === 'transparent') return 'none'
  throw new FigureSolverError('layout-invalid', `图元填充 ${raw} 不受支持；只接受黑色、none 或 transparent`)
}

/** 读取线型；文字不描边，`stroke="none"` 的实心符号不描边。 */
function lineStyleOf(primitive: LeafPrimitive): GeometryLineStyle {
  if (primitive.lineStyle !== undefined) return primitive.lineStyle
  if (primitive.kind === 'text') return 'none'
  if (attribute(primitive, 'stroke')?.trim().toLowerCase() === 'none') return 'none'
  const dash = attribute(primitive, 'stroke-dasharray')?.trim().toLowerCase()
  if (dash !== undefined && dash !== '' && dash !== 'none') return 'dashed'
  return 'solid'
}

/** 读取文字锚点；非文字不携带。 */
function textAnchorOf(primitive: LeafPrimitive): GeometryTextAnchor | undefined {
  if (primitive.kind !== 'text') return undefined
  if (primitive.textAnchor !== undefined) return primitive.textAnchor
  const raw = attribute(primitive, 'text-anchor')?.trim()
  if (raw === undefined) return 'start'
  if (raw === 'start' || raw === 'middle' || raw === 'end') return raw
  throw new FigureSolverError('layout-invalid', `文字锚点 ${raw} 不受支持；只接受 start、middle 或 end`)
}

/** 读取文字方向；只支持绕文字原点逆时针旋转 90° 的竖排标目。 */
function textDirectionOf(primitive: LeafPrimitive): GeometryTextDirection | undefined {
  if (primitive.kind !== 'text') return undefined
  if (primitive.textDirection !== undefined) return primitive.textDirection
  const transform = attribute(primitive, 'transform')?.trim()
  if (transform === undefined) return 'horizontal'
  const match = /^rotate\(-90\s+(-?(?:\d+\.?\d*|\.\d+))\s+(-?(?:\d+\.?\d*|\.\d+))\)$/.exec(transform)
  if (match === null) {
    throw new FigureSolverError('layout-invalid', `文字变换 ${transform} 不受支持；只支持绕文字原点 rotate(-90 x y)`)
  }
  const centerX = Number(match[1])
  const centerY = Number(match[2])
  if (Math.abs(centerX - primitive.x) > 1e-3 || Math.abs(centerY - primitive.y) > 1e-3) {
    throw new FigureSolverError('layout-invalid', `文字变换 ${transform} 的旋转中心必须与文字原点一致`)
  }
  return 'vertical-up'
}

/**
 * 从布局图元推导 PDIR-G 呈现属性。
 * @param primitive - 已展开的叶子布局图元。
 * @returns 类型化呈现属性；`raw` 只带可见性。
 * @throws FigureSolverError 填充、线型、文字锚点或文字方向无法映射时。
 */
export function primitivePresentation(primitive: LeafPrimitive): PrimitivePresentation {
  const visibility = visibilityOf(primitive)
  if (primitive.kind === 'raw') return { visibility }
  const textAnchor = textAnchorOf(primitive)
  const textDirection = textDirectionOf(primitive)
  return {
    fill: fillOf(primitive),
    ...(primitive.fillRule === undefined ? {} : { fillRule: primitive.fillRule }),
    lineStyle: lineStyleOf(primitive),
    visibility,
    ...(textAnchor === undefined ? {} : { textAnchor }),
    ...(textDirection === undefined ? {} : { textDirection }),
  }
}
