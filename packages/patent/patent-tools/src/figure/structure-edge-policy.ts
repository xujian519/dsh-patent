/**
 * 结构线稿的边类别与轮廓策略。
 *
 * FreeCAD TechDraw 只按线宽把投影边分成可见（粗）与隐藏（细）两组，SVG 本身没有
 * 圆角、样条或接缝类别；脚本在显式策略开启时按模型边的实际几何为 path 写入
 * `data-dsh-edge-kind`，这里只删除策略明确列出的非技术边界类别（目前仅 seam）。
 * 默认不传策略时不加属性、不删边，SVG 与几何保持原样。
 * @module @deepseek-ai/dsh-patent-tools/figure/structure-edge-policy
 */

import { assertSafeSvg, DEFAULT_SVG_MAX_BYTES } from './svg-annotate.ts'

/** 显式边类别；outline/curve 是技术边界，seam 是模型接缝。 */
export const STRUCTURE_EDGE_KINDS = ['outline', 'curve', 'seam'] as const

/** 结构线稿的一条边类别。 */
export type StructureEdgeKind = (typeof STRUCTURE_EDGE_KINDS)[number]

/** 允许策略删除的非技术边类别；技术边界不得被静默删除。 */
export const STRUCTURE_NON_TECHNICAL_EDGE_KINDS = ['seam'] as const

/** 策略可删除的非技术边类别。 */
export type StructureNonTechnicalEdgeKind = (typeof STRUCTURE_NON_TECHNICAL_EDGE_KINDS)[number]

/** 单个视图的轮廓策略；默认空策略保留全部技术边界。 */
export type StructureEdgePolicy = {
  readonly dropEdgeKinds?: readonly StructureNonTechnicalEdgeKind[]
}

/** 策略非法或无法应用时的错误。 */
export class StructureEdgePolicyError extends /* plain-error: 独立纯函数策略校验错误，调用方按类型识别 */ Error {
  /**
   * @param message - 面向调用方的具体原因。
   */
  constructor(message: string) {
    super(message)
    this.name = 'StructureEdgePolicyError'
  }
}

/** 一个策略应用结果。 */
export type StructureEdgePolicyResult = {
  readonly svg: string
  readonly removed: readonly { readonly kind: StructureNonTechnicalEdgeKind; readonly count: number }[]
  readonly keptPathIndices: readonly number[]
  readonly warnings: readonly string[]
}

/**
 * 校验并规范化轮廓策略；只接受明确列出的非技术类别。
 * @param value - 调用方策略。
 * @returns 规范化后的策略。
 * @throws StructureEdgePolicyError 字段或类别非法时。
 */
export function normalizeStructureEdgePolicy(value: unknown): StructureEdgePolicy {
  if (value === undefined) return {}
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new StructureEdgePolicyError('structureEdgePolicy 必须是对象')
  }
  const raw = value as Readonly<Record<string, unknown>>
  const allowedKeys = new Set(['dropEdgeKinds'])
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.has(key)) throw new StructureEdgePolicyError(`structureEdgePolicy.${key} 不是已支持字段`)
  }
  const drop = raw['dropEdgeKinds']
  if (drop === undefined) return {}
  if (!Array.isArray(drop)) throw new StructureEdgePolicyError('structureEdgePolicy.dropEdgeKinds 必须是数组')
  const seen = new Set<StructureNonTechnicalEdgeKind>()
  for (const kind of drop) {
    if (typeof kind !== 'string'
      || !(STRUCTURE_NON_TECHNICAL_EDGE_KINDS as readonly string[]).includes(kind)) {
      throw new StructureEdgePolicyError(
        `structureEdgePolicy 只能删除非技术边类别：${STRUCTURE_NON_TECHNICAL_EDGE_KINDS.join('、')}；收到 ${String(kind)}`,
      )
    }
    seen.add(kind as StructureNonTechnicalEdgeKind)
  }
  return seen.size === 0 ? {} : { dropEdgeKinds: [...seen] }
}

/**
 * 按策略删除带显式边类别属性的 path，并返回每个类别删除数量与保留路径索引。
 * @param svg - 带可选 data-dsh-edge-kind 的单个视图 SVG。
 * @param policy - 已校验或待校验的轮廓策略。
 * @returns 处理后 SVG、按类别统计、原 path 顺序中保留的索引与警告。
 * @throws StructureEdgePolicyError 策略非法时。
 * @throws SvgAnnotateError 输入或产物未通过安全检查时。
 */
export function applyStructureEdgePolicy(
  svg: string,
  policy: StructureEdgePolicy,
): StructureEdgePolicyResult {
  const normalized = normalizeStructureEdgePolicy(policy)
  assertSafeSvg(svg, DEFAULT_SVG_MAX_BYTES)
  const drop = new Set(normalized.dropEdgeKinds ?? [])
  if (drop.size === 0) {
    const keptPathIndices: number[] = []
    let index = 0
    for (const _match of svg.matchAll(/<path\b[^>]*?\/>/gu)) {
      keptPathIndices.push(index)
      index += 1
    }
    return { svg, removed: [], keptPathIndices, warnings: [] }
  }
  const counts = new Map<StructureNonTechnicalEdgeKind, number>()
  const keptPathIndices: number[] = []
  const warnings: string[] = []
  let index = 0
  let missingKind = 0
  const rewritten = svg.replace(/<path\b[^>]*?\/>/gu, (tag) => {
    const current = index
    index += 1
    const kind = /\bdata-dsh-edge-kind="([^"]*)"/u.exec(tag)?.[1]
    if (kind === undefined) {
      missingKind += 1
      keptPathIndices.push(current)
      return tag
    }
    if (drop.has(kind as StructureNonTechnicalEdgeKind)) {
      const dropped = kind as StructureNonTechnicalEdgeKind
      counts.set(dropped, (counts.get(dropped) ?? 0) + 1)
      return ''
    }
    keptPathIndices.push(current)
    return tag
  })
  if (missingKind > 0) warnings.push(`有 ${String(missingKind)} 个 path 缺少 data-dsh-edge-kind，已保留`)
  if (counts.size === 0) warnings.push('轮廓策略未删除任何边：当前视图没有匹配的显式非技术边类别')
  assertSafeSvg(rewritten, DEFAULT_SVG_MAX_BYTES)
  return {
    svg: rewritten,
    removed: [...counts.entries()].map(([kind, count]) => ({ kind, count })),
    keptPathIndices,
    warnings,
  }
}
