/**
 * 附图根 `<metadata>` 声明：图号转路径追踪与关联标识映射表共用同一落点。
 *
 * 图号本身是可见的 `<text data-dsh-role="caption">`；文字转路径会把它换成轮廓，
 * 这枚 metadata 只辅助追踪原图号。成文门禁仍要求可见图号与期望图号一致；纯
 * metadata 没有图形证据时失败，带轮廓证据的图须验收绑定与最终图面复核通过。
 * @module @deepseek-ai/dsh-patent-tools/figure/svg-caption-metadata
 */

import { SvgAnnotateError } from './svg-annotate.ts'
import { escapeXmlAttribute } from './vector-figure.ts'

/** 一枚图号证据 metadata；自闭合与成对写法都覆盖。 */
const CAPTION_METADATA = /<metadata\b[^>]*\bdata-dsh-caption\s*=\s*(?:"[^"]*"|'[^']*')[^>]*?(?:\/>|>[\s\S]*?<\/metadata>)/gi

/** 落版生成的可见图号文本；重复落版时随追踪声明一并剥离，避免出现两行「图1」。 */
const CAPTION_TEXT = /<text\b[^>]*\bdata-dsh-role\s*=\s*["']caption["'][^>]*>[\s\S]*?<\/text>/gi

/**
 * 构造图号证据元素。
 * @param caption - 图号文字，如「图1」。
 * @returns 自闭合的 `<metadata>` 元素。
 */
export function captionMetadataElement(caption: string): string {
  return `<metadata data-dsh-caption="${escapeXmlAttribute(caption)}"/>`
}

/**
 * 取第一枚图号证据元素（含标签本身）。
 * @param svg - SVG 文本。
 * @returns 证据元素；没有时 undefined。
 */
export function findCaptionMetadata(svg: string): string | undefined {
  return svg.match(CAPTION_METADATA)?.[0]
}

/**
 * 删除全部图号证据元素，保证重复落版或补写时不累积。
 * @param svg - SVG 文本。
 * @returns 不含图号证据的文本。
 */
export function stripCaptionMetadata(svg: string): string {
  return svg.replace(CAPTION_METADATA, '')
}

/**
 * 删除落版生成的可见图号文本，保证重复落版只有一行图号。
 * @param svg - SVG 文本。
 * @returns 不含可见图号文本的文本。
 */
export function stripCaptionText(svg: string): string {
  return svg.replace(CAPTION_TEXT, '')
}

/**
 * 把元素插到根 `<svg>` 开标签之后；图号与关联标识映射表共用这个落点。
 * @param svg - 已通过 {@link assertSafeSvg} 的 SVG 文本。
 * @param element - 待插入的元素（可含多个同级元素）。
 * @returns 插入后的文本。
 * @throws SvgAnnotateError 缺少根 `<svg>` 开标签时。
 */
export function insertRootElement(svg: string, element: string): string {
  const open = /<svg\b[^>]*>/i.exec(svg)
  if (open === null) throw new SvgAnnotateError('invalid_svg', '非 SVG 文档：缺少 <svg> 根元素')
  const end = open.index + open[0].length
  return `${svg.slice(0, end)}\n  ${element}${svg.slice(end)}`
}

/**
 * 把图号证据插到根 `<svg>` 开标签之后。
 * @param svg - 已通过 {@link assertSafeSvg} 的 SVG 文本。
 * @param element - 待插入的图号证据元素。
 * @returns 插入后的文本。
 * @throws SvgAnnotateError 缺少根 `<svg>` 开标签时。
 */
export function insertCaptionMetadata(svg: string, element: string): string {
  return insertRootElement(svg, element)
}
