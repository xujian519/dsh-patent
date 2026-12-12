/**
 * 外观设计图片版的旧 SVG 通路。
 *
 * 视图排布由 `primitives/appearance-layout.ts` 求解；本模块只把解好的毫米布局
 * 序列化为 {@link VectorFigureSpec}，并保留原模块的导出路径。
 * @module @deepseek-ai/dsh-patent-tools/figure/appearance-view-sheet
 */

import type { ResolvedStyle } from './primitives/drawing-style.ts'
import { layoutAppearanceViewSheet } from './primitives/appearance-layout.ts'
import type { AppearanceSheetInput, AppearanceSheetResult } from './primitives/appearance-layout.ts'
import { renderVectorLayout } from './primitives/vector-layout.ts'

export * from './primitives/appearance-layout.ts'

/**
 * 构建外观设计图片版面：布局后用共用序列化器生成旧 SVG 规格。
 * @param input - 视图片段、extras 与版面参数。
 * @param style - 已解析的体例；缺省按内置 cnipa 基线解析，仅用于直接库调用。
 * @returns 版面规格、检查提示与逐单元格缩放比。
 * @throws VectorFigureError 布局校验不通过时。
 */
export function buildAppearanceViewSheet(input: AppearanceSheetInput, style?: ResolvedStyle): AppearanceSheetResult {
  const { layout, warnings, scales } = layoutAppearanceViewSheet(input, undefined, style)
  return { spec: renderVectorLayout(layout), warnings, scales }
}
