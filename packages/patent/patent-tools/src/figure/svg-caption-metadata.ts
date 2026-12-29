/**
 * 附图根 `<metadata>` 声明：图号转路径追踪与关联标识映射表共用同一落点。
 *
 * 图号本身是可见的 `<text data-dsh-role="caption">`；文字转路径会把它换成轮廓，
 * 这枚 metadata 只辅助追踪原图号。成文门禁仍要求可见图号与期望图号一致；纯
 * metadata 没有图形证据时失败，带轮廓证据的图须验收绑定与最终图面复核通过。
 *
 * 图号证据只认闭合的真实 `<metadata>` 元素：注释里的示例标签、普通元素上的同名属性
 * 与未闭合的元素都不算证据，剥离时也不改写注释原文。
 * @module @deepseek-ai/dsh-patent-tools/figure/svg-caption-metadata
 */

import { parseMarkupElements } from '@deepseek-ai/dsh-patent-core'
import type { MarkupElement } from '@deepseek-ai/dsh-patent-core'
import { SvgAnnotateError } from './svg-annotate.ts'
import { escapeXmlAttribute } from './vector-figure.ts'

/** 图号证据属性名（大小写不敏感）。 */
const CAPTION_ATTRIBUTE = 'data-dsh-caption'

/** 落版生成的可见图号文本；重复落版时随追踪声明一并剥离，避免出现两行「图1」。 */
const CAPTION_TEXT = /<text\b[^>]*\bdata-dsh-role\s*=\s*["']caption["'][^>]*>[\s\S]*?<\/text>/gi

/** 一枚真实图号证据：闭合的 `<metadata>` 元素及其属性值原文。 */
type CaptionEvidence = { readonly element: MarkupElement; readonly value: string }

/**
 * 读出 SVG 里全部图号证据，按文档顺序。
 * @param svg - SVG 文本。
 * @returns 证据列表；注释与 CDATA 里的标签、普通元素上的同名属性都不算。
 */
function captionEvidence(svg: string): CaptionEvidence[] {
  const found: CaptionEvidence[] = []
  for (const element of parseMarkupElements(svg)) {
    if (!element.closed || element.name.toLowerCase() !== 'metadata') continue
    for (const [name, value] of Object.entries(element.attributes)) {
      if (name.toLowerCase() !== CAPTION_ATTRIBUTE) continue
      found.push({ element, value })
      break
    }
  }
  return found
}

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
  const first = captionEvidence(svg)[0]
  return first === undefined ? undefined : svg.slice(first.element.start, first.element.end)
}

/**
 * 删除全部图号证据元素，保证重复落版或补写时不累积；注释原文不动。
 * @param svg - SVG 文本。
 * @returns 不含图号证据的文本。
 */
export function stripCaptionMetadata(svg: string): string {
  const evidence = captionEvidence(svg)
  if (evidence.length === 0) return svg
  let kept = ''
  let cursor = 0
  for (const { element } of evidence) {
    const from = Math.max(cursor, element.start)
    kept += svg.slice(cursor, from)
    cursor = Math.max(cursor, element.end)
  }
  return kept + svg.slice(cursor)
}

/**
 * 读取 SVG 中全部图号 metadata 文本，按文档顺序返回。
 * @param svg - SVG 文本。
 * @returns 已解码的图号文本列表；没有时为空。
 */
export function captionMetadataValues(svg: string): string[] {
  const captions: string[] = []
  for (const { value } of captionEvidence(svg)) {
    const text = value.trim()
    if (text !== '') captions.push(decodeCaptionEntities(text))
  }
  return captions
}

/** 解码图号属性中的常见 XML 实体。 */
function decodeCaptionEntities(value: string): string {
  return value
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&')
}

/**
 * 删除转路径后的图号轮廓：Inkscape 把 `<text>` 换成带 `aria-label` 的 `<path>`。
 * 只删除 `aria-label` 与图号 metadata 完全一致的路径，保留其它带标签路径。
 * @param svg - 含图号 metadata 的 SVG 文本。
 * @returns 删除图号轮廓后的文本。
 */
export function stripOutlinedCaption(svg: string): string {
  const captions = captionMetadataValues(svg)
  if (captions.length === 0) return svg
  return svg.replace(
    /<path\b[^>]*\baria-label\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*\/?>/gi,
    (tag, double: string | undefined, single: string | undefined) => {
      const label = decodeCaptionEntities(String(double ?? single).trim())
      return captions.includes(label) ? '' : tag
    },
  )
}

/**
 * 剥离一次 SVG 中全部图号承载：可见 `<text>`、转路径轮廓与图号 metadata。
 * @param svg - SVG 文本。
 * @returns 不含图号承载的文本。
 */
export function stripCaptionEvidence(svg: string): string {
  return stripCaptionMetadata(stripOutlinedCaption(stripCaptionText(svg)))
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
