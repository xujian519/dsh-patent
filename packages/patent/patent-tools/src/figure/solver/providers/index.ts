/**
 * 直绘图型的布局提供方注册表：电路、曲线、剖视、时序与外观。
 *
 * 提供方只从 PDIR-S 求解毫米布局；`solveFigure()` 负责审批、归属校验与
 * PDIR-G 封装。
 * @module @deepseek-ai/dsh-patent-tools/figure/solver/providers/index
 */

import type { DrawingTypeId } from '@deepseek-ai/dsh-patent-core'
import type { FigureLayoutProvider } from '../contracts.ts'
import { APPEARANCE_LAYOUT_PROVIDER, APPEARANCE_TYPE_ID } from './appearance.ts'
import { CIRCUIT_LAYOUT_PROVIDER, CIRCUIT_TYPE_ID } from './circuit.ts'
import { PLOT_LAYOUT_PROVIDER, PLOT_TYPE_ID } from './plot.ts'
import { SECTION_LAYOUT_PROVIDER, SECTION_TYPE_ID } from './section.ts'
import { SEQUENCE_LAYOUT_PROVIDER, SEQUENCE_TYPE_ID } from './sequence.ts'

export {
  APPEARANCE_LAYOUT_PROVIDER,
  APPEARANCE_TYPE_ID,
  CIRCUIT_LAYOUT_PROVIDER,
  CIRCUIT_TYPE_ID,
  PLOT_LAYOUT_PROVIDER,
  PLOT_TYPE_ID,
  SECTION_LAYOUT_PROVIDER,
  SECTION_TYPE_ID,
  SEQUENCE_LAYOUT_PROVIDER,
  SEQUENCE_TYPE_ID,
}

/** 已登记的直绘图型布局提供方。 */
export const VECTOR_LAYOUT_PROVIDERS: readonly FigureLayoutProvider[] = [
  CIRCUIT_LAYOUT_PROVIDER,
  PLOT_LAYOUT_PROVIDER,
  SECTION_LAYOUT_PROVIDER,
  SEQUENCE_LAYOUT_PROVIDER,
  APPEARANCE_LAYOUT_PROVIDER,
]

/** 按图型 id 查找布局提供方。 */
const PROVIDERS: ReadonlyMap<DrawingTypeId, FigureLayoutProvider> = new Map(
  VECTOR_LAYOUT_PROVIDERS.map(provider => [provider.typeId, provider]),
)

/**
 * 取图型的布局提供方。
 * @param typeId - 注册表规范图型 id。
 * @returns 已登记的提供方；未登记时 undefined。
 */
export function layoutProviderFor(typeId: DrawingTypeId): FigureLayoutProvider | undefined {
  return PROVIDERS.get(typeId)
}
