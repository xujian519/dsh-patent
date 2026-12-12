/**
 * 体例默认值的唯一来源。
 *
 * `style.ts` 的内置基线、`drawing-type.ts` 的图型默认层、各直绘图型的直接库调用
 * 兜底都从这里取值。渲染器收到 `ResolvedStyle` 后必须使用解析值；这里的常量只
 * 服务于缺少解析请求的直接调用与测试，不构成第二套可调配置。
 * @module @deepseek-ai/dsh-patent-tools/figure/style-defaults
 */

import type { DrawingStyle } from './drawing-style.ts'

/** 线宽基线（毫米）：粗实线、细实线、中线。 */
export const DEFAULT_LINE_WIDTHS_MM: DrawingStyle['lineWidthsMm'] = {
  outline: 0.35,
  thin: 0.25,
  medium: 0.35,
}

/** 图型默认字号的公共部分（毫米）；字体族由法域基线给出。 */
export const DEFAULT_TYPE_FONTS: Pick<DrawingStyle['fonts'], 'bodyMm' | 'numeralMm' | 'captionMm' | 'viewNameMm'> = {
  bodyMm: 3.5,
  numeralMm: 3.5,
  captionMm: 4,
  viewNameMm: 3.5,
}

/** 字体基线：正文、标号、图注、视图名与字体族。 */
export const DEFAULT_FONTS: DrawingStyle['fonts'] = {
  ...DEFAULT_TYPE_FONTS,
  family: 'sans-serif',
}

/** 剖面线基线：45°、间距 3 毫米。 */
export const DEFAULT_HATCH: DrawingStyle['hatch'] = {
  angleDeg: 45,
  spacingMm: 3,
}

/** 引线基线：净距 0.5 毫米、外推步长 2 毫米、上限 30 毫米、斜向优先，折线与基准线默认关闭。 */
export const DEFAULT_LEADER: DrawingStyle['leader'] = {
  toleranceMm: 0.2,
  requireLeaderLines: false,
  clearanceMm: 0.5,
  pushStepMm: 2,
  pushLimitMm: 30,
  strategy: 'diagonal-first',
  bend: 'none',
  baseline: 'none',
}
