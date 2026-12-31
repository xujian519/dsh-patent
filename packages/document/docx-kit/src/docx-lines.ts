/**
 * Internal projected-line shape shared by the DOCX projection helpers.
 */

import type { DocxSection } from './types.ts'
import type { XmlNode } from './xml.ts'

/** One projected line before paragraph-mark merging. */
export interface RawLine extends DocxSection {
  /** Block category deciding whether a deleted paragraph mark merges across it. */
  readonly kind: 'paragraph' | 'table' | 'block'
  /** Whether this paragraph's mark is deleted and merges with the next paragraph. */
  readonly mergeNext: boolean
}

/**
 * Push children onto a stack so they pop in document order.
 * @param stack - the stack to extend.
 * @param children - children in document order.
 */
export function pushReversed(stack: XmlNode[], children: readonly XmlNode[]): void {
  for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index] as XmlNode)
}
