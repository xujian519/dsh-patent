/**
 * 图型默认层：每个图型声明的线宽、字号、剖面线与端子规则。
 *
 * 体例解析的第二层（内置法域基线 → 图型默认 → 所级 → 案级）由本模块提供；渲染器在
 * M3 收口前仍读各模块常量，收口后只从解析后的 `DrawingStyle` 取值。图型之间必须能
 * 给出不同默认值（剖视粗线 0.5、电路符号 0.35、曲线图字号 3.2），所以这里按图型
 * 分表，没有一张全所通用的线宽表。
 *
 * 数值出处：`vector-figure.ts`（0.35）、`circuit-diagram.ts`（0.25/3）、
 * `section-diagram.ts`（0.5/0.25/3.5/45°/3 毫米）、`plot-diagram.ts`（0.35/0.25/0.15/3.2）、
 * `sequence-diagram.ts`（0.35/0.25/3.5）、`appearance-view-sheet.ts`（3.5）、
 * `submission-page.ts`（图号 4）、`freecad-structure-script.ts`（0.5）。
 * 端子规则见总方案 §4.3；薄壁阈值由制图负责人在 M3-6 前另行冻结，本层不预设。
 * @module @deepseek-ai/dsh-patent-tools/figure/drawing-type
 */

import type { DrawingTypeId } from '@deepseek-ai/dsh-patent-core'
import type { DrawingStyle, TerminalRule } from './drawing-style.ts'

/** 内置图型 id；注册表接入后仍以这些规范 id 为默认层的键。 */
export const DRAWING_TYPE_IDS = [
  'software.flow',
  'software.state',
  'software.sequence',
  'system.block',
  'system.hierarchy',
  'electrical.circuit',
  'mechanical.plot',
  'mechanical.section',
  'mechanical.assembly',
  'mechanical.structure',
  'appearance.view',
  'template.generic',
  'dot.raw',
] as const

/** 内置图型 id 的联合类型。 */
export type BuiltinDrawingTypeId = (typeof DRAWING_TYPE_IDS)[number]

/** 一个图型的默认值；不含体例身份、法域与字体族，这些由上层体例决定。 */
export type DrawingTypeDefaults = {
  readonly lineWidthsMm: DrawingStyle['lineWidthsMm']
  readonly fonts: Pick<DrawingStyle['fonts'], 'bodyMm' | 'numeralMm' | 'captionMm' | 'viewNameMm'>
  readonly hatch?: DrawingStyle['hatch']
  /** 引线端子规则；缺省时由 `DrawingStyle.terminal.fallback` 兜底。 */
  readonly terminal?: TerminalRule
}

/** DOT 图的默认线宽：Graphviz 默认 penwidth 1pt ≈ 0.35 毫米。 */
const DOT_LINE_WIDTHS: DrawingStyle['lineWidthsMm'] = { outline: 0.35, thin: 0.25, medium: 0.35 }

/** DOT 图的默认字号：节点 10pt ≈ 3.5 毫米、边 9pt ≈ 3.2 毫米，统一取节点字号。 */
const DOT_FONTS: DrawingTypeDefaults['fonts'] = { bodyMm: 3.5, numeralMm: 3.5, captionMm: 4, viewNameMm: 3.5 }

/** 流程图、状态图、框图、层级图与 DOT 直出的默认：圆角框线 0.35、无端子。 */
const DOT_DEFAULTS: DrawingTypeDefaults = {
  lineWidthsMm: DOT_LINE_WIDTHS,
  fonts: DOT_FONTS,
  terminal: { default: 'none' },
}

/**
 * 机械剖视/装配/结构的端子规则：材料内圆点，薄壁与涂黑件箭头。
 *
 * 薄壁阈值冻结为 3.0 毫米：直径 1.0 毫米的圆点两侧各留约 1 毫米余量；
 * 低于该值的壁改用箭头指向轮廓。所级体例可覆盖该阈值。
 */
export const MECHANICAL_TERMINAL_RULE: TerminalRule = {
  default: 'dot',
  thinWall: 'arrow',
  blackened: 'arrow',
  thinWallMaxMm: 3,
}

/** 图型默认表；键必须是 {@link DRAWING_TYPE_IDS} 中的规范 id。 */
const DEFAULTS: Readonly<Record<BuiltinDrawingTypeId, DrawingTypeDefaults>> = {
  'software.flow': DOT_DEFAULTS,
  'software.state': DOT_DEFAULTS,
  'software.sequence': {
    // 时序图直绘：框线 0.35、生命线 0.25、文字 3.5（sequence-diagram.ts）。
    lineWidthsMm: { outline: 0.35, thin: 0.25, medium: 0.35 },
    fonts: { bodyMm: 3.5, numeralMm: 3.5, captionMm: 4, viewNameMm: 3.5 },
    terminal: { default: 'none' },
  },
  'system.block': DOT_DEFAULTS,
  'system.hierarchy': DOT_DEFAULTS,
  'electrical.circuit': {
    // 符号轮廓 0.35、导线 0.25、元件名 3（circuit-diagram.ts）。
    lineWidthsMm: { outline: 0.35, thin: 0.25, medium: 0.35 },
    fonts: { bodyMm: 3, numeralMm: 3, captionMm: 4, viewNameMm: 3.5 },
    terminal: { default: 'none' },
  },
  'mechanical.plot': {
    // 轴线 0.35、刻度与折线 0.25、网格 0.15、字号 3.2（plot-diagram.ts）。
    lineWidthsMm: { outline: 0.35, thin: 0.15, medium: 0.25 },
    fonts: { bodyMm: 3.2, numeralMm: 3.2, captionMm: 4, viewNameMm: 3.5 },
    terminal: { default: 'none' },
  },
  'mechanical.section': {
    // 剖视粗实线 0.5、细实线 0.25、剖面线 45°/3 毫米、字号 3.5（section-diagram.ts）。
    lineWidthsMm: { outline: 0.5, thin: 0.25, medium: 0.35 },
    fonts: { bodyMm: 3.5, numeralMm: 3.5, captionMm: 4, viewNameMm: 3.5 },
    hatch: { angleDeg: 45, spacingMm: 3 },
    terminal: MECHANICAL_TERMINAL_RULE,
  },
  'mechanical.assembly': {
    lineWidthsMm: { outline: 0.5, thin: 0.25, medium: 0.35 },
    fonts: { bodyMm: 3.5, numeralMm: 3.5, captionMm: 4, viewNameMm: 3.5 },
    terminal: MECHANICAL_TERMINAL_RULE,
  },
  'mechanical.structure': {
    // TechDraw 片段描边 0.5；件号字高由片段按 6 用户单位给出，这里只声明落版缺省。
    lineWidthsMm: { outline: 0.5, thin: 0.25, medium: 0.35 },
    fonts: { bodyMm: 3.5, numeralMm: 3.5, captionMm: 4, viewNameMm: 3.5 },
    terminal: MECHANICAL_TERMINAL_RULE,
  },
  'appearance.view': {
    // 视图名与图注 3.5（appearance-view-sheet.ts）；轮廓沿用矢量默认 0.35。
    lineWidthsMm: { outline: 0.35, thin: 0.25, medium: 0.35 },
    fonts: { bodyMm: 3.5, numeralMm: 3.5, captionMm: 3.5, viewNameMm: 3.5 },
    terminal: { default: 'none' },
  },
  'template.generic': DOT_DEFAULTS,
  'dot.raw': DOT_DEFAULTS,
}

/** 按图型 id 取默认值；未登记 id 返回 undefined，由注册表 fail loud。 */
const DEFAULTS_BY_ID = new Map<string, DrawingTypeDefaults>(Object.entries(DEFAULTS))

/**
 * 取一个图型的默认体例层。
 * @param typeId - 注册表图型 id（规范 id）。
 * @returns 该图型的默认线宽、字号、剖面线与端子规则；未登记 id 返回 undefined。
 */
export function drawingTypeDefaults(typeId: DrawingTypeId): DrawingTypeDefaults | undefined {
  return DEFAULTS_BY_ID.get(typeId)
}
