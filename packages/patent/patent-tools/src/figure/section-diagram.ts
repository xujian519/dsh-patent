/**
 * 剖视图的旧 SVG 通路。
 *
 * 坐标、剖面线与端子由 `primitives/section-layout.ts` 求解；本模块只把解好的
 * 毫米布局序列化为 {@link VectorFigureSpec}，并保留原模块的导出路径。
 * @module @deepseek-ai/dsh-patent-tools/figure/section-diagram
 */

import type { ResolvedStyle } from './primitives/drawing-style.ts'
import { layoutSectionDiagram } from './primitives/section-layout.ts'
import type { SectionDiagramInput } from './primitives/section-layout.ts'
import type { VectorFigureSpec } from './primitives/vector-figure.ts'
import { renderVectorLayout } from './primitives/vector-layout.ts'

export * from './primitives/section-layout.ts'

/**
 * 构建剖视图矢量片段：布局后用共用序列化器生成旧 SVG 规格。
 * @param input - 剖视图输入。
 * @param style - 已解析的体例；缺省按内置 cnipa 基线解析，仅用于直接库调用。
 * @returns 毫米画布尺寸、黑色 SVG 片段与图面词语。
 * @throws VectorFigureError 布局校验不通过时。
 */
export function buildSectionDiagram(input: SectionDiagramInput, style?: ResolvedStyle): VectorFigureSpec {
  return renderVectorLayout(layoutSectionDiagram(input, undefined, style))
}
