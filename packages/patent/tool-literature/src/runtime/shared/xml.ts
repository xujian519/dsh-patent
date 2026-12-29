/**
 * Dependency-free XML/Atom extraction helpers, ported from the Sati literature layer.
 *
 * Covers the routine XML needs of academic APIs (Atom entry extraction for arXiv,
 * PubMed EFetch) without a full XML parser. Elements come from the shared markup
 * scanner: comments, processing instructions, declarations and CDATA sections never
 * yield elements, a tag ends at the first `>` outside quoted attribute values, and an
 * end tag pairs with the nearest same-name start tag by depth, case-insensitively.
 * All defensive: malformed input returns `undefined` / empty arrays rather than throwing.
 * Known limits: entity references are decoded only in the values these helpers return,
 * and tag and attribute names are matched literally, with no namespace resolution.
 * @module @deepseek-ai/dsh-tool-literature/runtime/shared/xml
 */
import { parseMarkupElements } from '@deepseek-ai/dsh-patent-core'
import type { MarkupElement } from '@deepseek-ai/dsh-patent-core'
import { decodeEntities } from './text.ts'

/** Every closed `<tag>…</tag>` element of the document, in document order. */
function closedElements(xml: string, tag: string): MarkupElement[] {
  return parseMarkupElements(xml).filter(element => element.name === tag && element.closed)
}

/** Entity-decode every attribute value. */
function decodeAttributes(attributes: Readonly<Record<string, string>>): Record<string, string> {
  const decoded: Record<string, string> = {}
  for (const [name, value] of Object.entries(attributes)) decoded[name] = decodeEntities(value)
  return decoded
}

/**
 * Inner text of the first `<tag>…</tag>`, entity-decoded.
 * @param xml - the XML text.
 * @param tag - the tag name.
 * @returns the inner text, or undefined when absent.
 */
export function xmlText(xml: string, tag: string): string | undefined {
  const element = closedElements(xml, tag)[0]
  if (element === undefined) return undefined
  const text = decodeEntities(xml.slice(element.contentStart, element.contentEnd))
    .replace(/\s+/g, ' ')
    .trim()
  return text.length ? text : undefined
}

/**
 * Inner text of every `<tag>…</tag>` block.
 * @param xml - the XML text.
 * @param tag - the tag name.
 * @returns the inner text of every matching block.
 */
export function xmlBlocks(xml: string, tag: string): string[] {
  return closedElements(xml, tag).map(element => xml.slice(element.contentStart, element.contentEnd))
}

/**
 * Value of `attr` on the first `<tag …>` that carries it.
 * @param xml - the XML text.
 * @param tag - the tag name.
 * @param attr - the attribute name.
 * @returns the attribute value, or undefined when no element carries it.
 */
export function xmlAttr(xml: string, tag: string, attr: string): string | undefined {
  for (const element of parseMarkupElements(xml)) {
    if (element.name !== tag) continue
    const value = element.attributes[attr]
    if (value !== undefined) return decodeEntities(value)
  }
  return undefined
}

/** One self-closing element: attribute map + raw text. */
interface SelfClosing {
  attrs: Record<string, string>
  raw: string
}

/**
 * Every self-closing `<tag … />` element with its attributes. `xmlBlocks` only matches
 * paired `<tag>…</tag>`, so self-closing tags (Atom `<link …/>`, `<category …/>`) are
 * invisible to it while `xmlAttr` matches the opening — a trap. This helper returns each
 * occurrence's attribute map, callable by any attribute (e.g. arXiv's `title="pdf"` links),
 * independent of attribute order.
 * @param xml - the XML text.
 * @param tag - the tag name.
 * @returns the self-closing elements (attribute map + raw text).
 */
export function xmlSelfClosing(xml: string, tag: string): SelfClosing[] {
  return parseMarkupElements(xml)
    .filter(element => element.name === tag && element.empty)
    .map(element => ({ attrs: decodeAttributes(element.attributes), raw: xml.slice(element.start, element.end) }))
}
