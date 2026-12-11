/**
 * 电路图的旧 SVG 通路。
 *
 * 坐标与图元由 `primitives/circuit-layout.ts` 求解；本模块只把解好的毫米布局
 * 序列化为 {@link VectorFigureSpec}，并保留原模块的导出路径。
 * @module @deepseek-ai/dsh-patent-tools/figure/circuit-diagram
 */

import type { ResolvedStyle } from './primitives/drawing-style.ts'
import { layoutCircuitDiagram } from './primitives/circuit-layout.ts'
import type { CircuitDiagramInput } from './primitives/circuit-layout.ts'
import type { VectorFigureSpec } from './primitives/vector-figure.ts'
import { renderVectorLayout } from './primitives/vector-layout.ts'

export * from './primitives/circuit-layout.ts'

/**
 * 构建电路图矢量片段：布局后用共用序列化器生成旧 SVG 规格。
 * @param input - 元件、连线与单元格尺寸。
 * @param style - 已解析的体例；缺省按内置 cnipa 基线解析，仅用于直接库调用。
 * @returns 毫米画布尺寸、黑色 SVG 片段与图面词语。
 * @throws VectorFigureError 布局校验不通过时。
 */
export function buildCircuitDiagram(input: CircuitDiagramInput, style?: ResolvedStyle): VectorFigureSpec {
  return renderVectorLayout(layoutCircuitDiagram(input, undefined, style))
}
