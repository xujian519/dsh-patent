/**
 * 视图名页眉的版式：在绘图区上方居中加一行图名，并在文字比图宽时扩宽画布。
 *
 * 坐标、字号与画布尺寸都在本模块决定；`vector-figure.ts` 只把已给出的毫米值
 * 序列化为 SVG。视图名是剖视图的必需词语（《专利审查指南》第一部分第一章
 * 4.3 允许附图中的必需词语），角色写在 `<text>` 自身的
 * `data-dsh-role="view-name"` 上，交付复核据此把它排除在「非必需注释」判据之外。
 *
 * @module @deepseek-ai/dsh-patent-tools/figure/primitives/vector-view-name
 */

import { textWidthMm } from './glyph-box.ts'
import { escapeXmlAttribute } from './svg-identity.ts'
import { fmt } from './vector-figure.ts'
import type { VectorFigureSpec } from './vector-figure.ts'
import { DEFAULT_TYPE_FONTS } from '../style-defaults.ts'

/** 视图名上图时的默认字号（毫米），与剖视图标号默认字号一致。 */
export const DEFAULT_VIEW_NAME_FONT_MM = DEFAULT_TYPE_FONTS.viewNameMm

/** 视图名文字与下方绘图区之间的间距（相对字号）。 */
const VIEW_NAME_GAP_RATIO = 0.5

/** 视图名页眉的毫米版式：文字基线、页眉高与画布扩宽量。 */
export type ViewNameHeader = {
  /** 页眉高（毫米）：字号 + 间距。 */
  readonly heightMm: number
  /** 加页眉后的画布宽（毫米）；文字更宽时扩宽。 */
  readonly widthMm: number
  /** 原图在新画布中的横向偏移（毫米）。 */
  readonly shiftXMm: number
  /** 文字基线的横向位置（毫米，画布坐标）。 */
  readonly textXMm: number
  /** 文字基线的纵向位置（毫米，相对页眉顶边）。 */
  readonly textYMm: number
  /** 字号（毫米）。 */
  readonly fontMm: number
}

/**
 * 计算一行视图名页眉的毫米版式。
 *
 * 渲染路径（旧 SVG 片段）与 Solver 路径共用这一份计算：文字比图宽时画布横向
 * 扩宽、原图随之居中平移，保证文字落在画布内。
 * @param text - 视图名（已去空白、非空）。
 * @param widthMm - 原画布宽（毫米）。
 * @param fontMm - 字号（毫米）；缺省取 3.5。
 * @returns 页眉版式。
 */
export function viewNameHeader(text: string, widthMm: number, fontMm?: number): ViewNameHeader {
  const size = fontMm ?? DEFAULT_VIEW_NAME_FONT_MM
  const heightMm = size * (1 + VIEW_NAME_GAP_RATIO)
  const widthMmWithText = Math.max(widthMm, textWidthMm(text, size) + size * 2)
  return {
    heightMm,
    widthMm: widthMmWithText,
    shiftXMm: (widthMmWithText - widthMm) / 2,
    textXMm: widthMmWithText / 2,
    textYMm: size,
    fontMm: size,
  }
}

/**
 * 在绘图区上方居中加一行视图名（如 `A-A`）。
 *
 * 文字比图宽时画布横向扩宽、绘图区随之居中平移，保证文字落在画布内。
 * @param spec - 图形规格（毫米画布）。
 * @param viewName - 视图名；缺失或空白时不加任何内容。
 * @param fontMm - 字号（毫米）；缺省取 3.5。
 * @returns 加上视图名后的规格；未给视图名时原样返回。
 */
export function withViewName(spec: VectorFigureSpec, viewName: string | undefined, fontMm?: number): VectorFigureSpec {
  const text = viewName?.trim() ?? ''
  if (text === '') return spec
  const header = viewNameHeader(text, spec.widthMm, fontMm)
  const body = [
    `<text x="${fmt(header.textXMm)}" y="${fmt(header.textYMm)}" font-size="${fmt(header.fontMm)}" font-family="sans-serif" text-anchor="middle" fill="#000000" stroke="none" data-dsh-role="view-name">${escapeXmlAttribute(text)}</text>`,
    `<g transform="translate(${fmt(header.shiftXMm)},${fmt(header.heightMm)})">`,
    `  ${spec.body.trim()}`,
    '</g>',
  ].join('\n')
  return {
    widthMm: header.widthMm,
    heightMm: spec.heightMm + header.heightMm,
    strokeWidthMm: spec.strokeWidthMm,
    body,
    labels: spec.labels,
  }
}
