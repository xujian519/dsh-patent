/**
 * 时序图的旧 SVG 通路。
 *
 * 坐标与图元由 `primitives/sequence-layout.ts` 求解；本模块只把解好的毫米布局
 * 序列化为 {@link VectorFigureSpec}，并保留原模块的导出路径。
 * @module @deepseek-ai/dsh-patent-tools/figure/sequence-diagram
 */

import type { ResolvedStyle } from './primitives/drawing-style.ts'
import { layoutSequenceDiagram } from './primitives/sequence-layout.ts'
import type { SequenceDiagramInput } from './primitives/sequence-layout.ts'
import type { VectorFigureSpec } from './primitives/vector-figure.ts'
import { renderVectorLayout } from './primitives/vector-layout.ts'

export * from './primitives/sequence-layout.ts'

/**
 * 构建时序图矢量片段：布局后用共用序列化器生成旧 SVG 规格。
 * @param input - 参与者、消息与画布选项。
 * @param style - 已解析的体例；缺省按内置 cnipa 基线解析，仅用于直接库调用。
 * @returns 毫米画布尺寸、SVG 片段与图面词语。
 * @throws VectorFigureError 布局校验不通过时。
 */
export function buildSequenceDiagram(input: SequenceDiagramInput, style?: ResolvedStyle): VectorFigureSpec {
  return renderVectorLayout(layoutSequenceDiagram(input, undefined, style))
}
