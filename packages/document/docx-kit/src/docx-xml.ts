/**
 * Namespace-aware helpers for OOXML parts. The XML scanner keeps qualified
 * names; this module resolves the WordprocessingML, math, relationship, and
 * Markup Compatibility namespaces those names bind to, and applies the
 * Markup Compatibility branch selection shared by every projection entry.
 */

import {
  buildXmlTree,
  findUnboundPrefix,
  resolveNamespacePrefix,
  scanXml,
  XML_NAMESPACE,
  xmlAttribute,
  type XmlNode,
} from './xml.ts'
import type { DocxProblem } from './types.ts'

/** WordprocessingML main namespace. */
export const WORD_NAMESPACE = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'

/** Office Math namespace. */
export const MATH_NAMESPACE = 'http://schemas.openxmlformats.org/officeDocument/2006/math'

/** Markup Compatibility namespace. */
export const MARKUP_COMPATIBILITY_NAMESPACE = 'http://schemas.openxmlformats.org/markup-compatibility/2006'

/** OfficeDocument relationship attribute namespace. */
export const RELATIONSHIP_ATTRIBUTE_NAMESPACE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

/** Package relationships part namespace. */
export const PACKAGE_RELATIONSHIPS_NAMESPACE = 'http://schemas.openxmlformats.org/package/2006/relationships'

/** Namespaces this projection understands when evaluating `mc:Choice/@Requires`. */
const SUPPORTED_MC_NAMESPACES = new Set([
  WORD_NAMESPACE,
  MATH_NAMESPACE,
  MARKUP_COMPATIBILITY_NAMESPACE,
  RELATIONSHIP_ATTRIBUTE_NAMESPACE,
  XML_NAMESPACE,
])

/** Strict UTF-8 decoder for XML parts; malformed bytes throw instead of becoming U+FFFD. */
const STRICT_UTF8 = new TextDecoder('utf-8', { fatal: true })

/** Outcome of decoding and parsing one XML part. */
export type ParsedXmlPart =
  | { readonly root: XmlNode; readonly problem: undefined }
  | { readonly root: undefined; readonly problem: DocxProblem }

/**
 * Decode one UTF-8 part strictly.
 * @param name - the part name for diagnostics.
 * @param data - the part bytes.
 * @returns the decoded text and `undefined` problem, or a failure problem.
 */
export function decodeUtf8Part(
  name: string,
  data: Uint8Array,
): { readonly text: string; readonly problem: undefined } | { readonly text: undefined; readonly problem: DocxProblem } {
  try {
    return { text: STRICT_UTF8.decode(data), problem: undefined }
  } catch {
    return {
      text: undefined,
      problem: { code: 'invalid-encoding', part: name, detail: 'the part is not valid UTF-8' },
    }
  }
}

/**
 * Decode one XML part strictly and build its namespace-resolved tree.
 * @param name - the part name for diagnostics.
 * @param data - the part bytes.
 * @returns the root and any parse failure; an unreadable part has no root.
 */
export function parseXmlPart(name: string, data: Uint8Array): ParsedXmlPart {
  const decoded = decodeUtf8Part(name, data)
  if (decoded.problem !== undefined) return { root: undefined, problem: decoded.problem }
  const scan = scanXml(decoded.text)
  if (!scan.wellFormed) {
    return {
      root: undefined,
      problem: { code: 'malformed-xml', part: name, detail: 'the part is not well-formed XML' },
    }
  }
  const tree = buildXmlTree(scan.tokens)
  const unbound = findUnboundPrefix(tree)
  if (unbound !== undefined) {
    return {
      root: undefined,
      problem: { code: 'malformed-xml', part: name, detail: `namespace prefix is not bound: ${unbound}` },
    }
  }
  return { root: tree.children[0] ?? tree, problem: undefined }
}

/**
 * Append one problem unless an identical one is already reported.
 * @param problems - problem list to append to.
 * @param problem - the problem to record.
 */
export function addProblem(problems: DocxProblem[], problem: DocxProblem): void {
  const exists = problems.some(existing =>
    existing.code === problem.code && existing.part === problem.part && existing.detail === problem.detail)
  if (!exists) problems.push(problem)
}

/**
 * Whether a node is an element in one namespace with one local name.
 * @param node - the node to test.
 * @param namespace - the required namespace URI.
 * @param localName - the required local name.
 * @returns true when both match.
 */
export function isElement(node: XmlNode, namespace: string, localName: string): boolean {
  return node.namespace === namespace && node.localName === localName
}

/**
 * Whether a node is a WordprocessingML element.
 * @param node - the node to test.
 * @param localName - the local name.
 * @returns true for an element in the WordprocessingML namespace with that name.
 */
export function isWordElement(node: XmlNode, localName: string): boolean {
  return isElement(node, WORD_NAMESPACE, localName)
}

/**
 * Read one WordprocessingML attribute value.
 * @param node - the element holding the attribute.
 * @param localName - the attribute's local name.
 * @returns the attribute value, or `undefined` when absent.
 */
export function wordAttribute(node: XmlNode, localName: string): string | undefined {
  return xmlAttribute(node, WORD_NAMESPACE, localName)
}

/**
 * Read the in-scope namespace URI bound to one prefix.
 * @param node - an element in the scope to inspect.
 * @param prefix - the namespace prefix.
 * @returns the bound URI, or `undefined` when the prefix is unbound.
 */
export function namespaceOfPrefix(node: XmlNode, prefix: string): string | undefined {
  return resolveNamespacePrefix(node.namespaces, prefix)
}

/**
 * Whether an `mc:Choice/@Requires` list names only supported namespaces.
 * @param choice - the `mc:Choice` element.
 * @returns true when every required prefix binds to a supported namespace.
 */
function choiceSupported(choice: XmlNode): boolean {
  const requires = xmlAttribute(choice, '', 'Requires') ?? xmlAttribute(choice, MARKUP_COMPATIBILITY_NAMESPACE, 'Requires')
  if (requires === undefined) return false
  const prefixes = requires.trim().split(/\s+/u).filter(prefix => prefix !== '')
  return prefixes.every((prefix) => {
    const namespace = namespaceOfPrefix(choice, prefix)
    return namespace !== undefined && SUPPORTED_MC_NAMESPACES.has(namespace)
  })
}

/**
 * Select the single effective branch of one `mc:AlternateContent` block.
 * @param alternate - the `mc:AlternateContent` element.
 * @returns the first supported `mc:Choice`, else the `mc:Fallback`, else `undefined`.
 */
function selectAlternateBranch(alternate: XmlNode): XmlNode | undefined {
  let fallback: XmlNode | undefined
  for (const child of alternate.children) {
    if (isElement(child, MARKUP_COMPATIBILITY_NAMESPACE, 'Choice') && choiceSupported(child)) return child
    if (fallback === undefined && isElement(child, MARKUP_COMPATIBILITY_NAMESPACE, 'Fallback')) fallback = child
  }
  return fallback
}

/**
 * Read an element's children after Markup Compatibility branch selection.
 * `mc:AlternateContent` children become the children of their selected branch;
 * nested AlternateContent blocks at the same level are selected too.
 * @param node - the parent element.
 * @returns the effective children in document order.
 */
export function resolvedChildren(node: XmlNode): readonly XmlNode[] {
  if (!node.children.some(child => isElement(child, MARKUP_COMPATIBILITY_NAMESPACE, 'AlternateContent'))) {
    return node.children
  }
  const result: XmlNode[] = []
  const pending: XmlNode[] = []
  for (let index = node.children.length - 1; index >= 0; index -= 1) pending.push(node.children[index] as XmlNode)
  while (pending.length > 0) {
    const child = pending.pop() as XmlNode
    if (isElement(child, MARKUP_COMPATIBILITY_NAMESPACE, 'AlternateContent')) {
      const branch = selectAlternateBranch(child)
      if (branch !== undefined) {
        for (let index = branch.children.length - 1; index >= 0; index -= 1) pending.push(branch.children[index] as XmlNode)
      }
      continue
    }
    result.push(child)
  }
  return result
}

/**
 * Read the child elements of one node carrying a namespace and local name.
 * @param node - the parent element.
 * @param namespace - the required namespace URI.
 * @param localName - the required local name.
 * @returns the matching effective children in document order.
 */
export function childElements(node: XmlNode, namespace: string, localName: string): readonly XmlNode[] {
  return resolvedChildren(node).filter(child => isElement(child, namespace, localName))
}

/**
 * Read the first child element of one node carrying a namespace and local name.
 * @param node - the parent element.
 * @param namespace - the required namespace URI.
 * @param localName - the required local name.
 * @returns the first match, or `undefined`.
 */
export function firstChildElement(node: XmlNode, namespace: string, localName: string): XmlNode | undefined {
  return resolvedChildren(node).find(child => isElement(child, namespace, localName))
}

/**
 * Read the children of one element sharing a WordprocessingML local name.
 * @param node - the parent element.
 * @param localName - the WordprocessingML local name.
 * @returns the matching effective children in document order.
 */
export function wordChildren(node: XmlNode, localName: string): readonly XmlNode[] {
  return childElements(node, WORD_NAMESPACE, localName)
}

/**
 * Read the first child of one element sharing a WordprocessingML local name.
 * @param node - the parent element.
 * @param localName - the WordprocessingML local name.
 * @returns the first match, or `undefined`.
 */
export function firstWordChild(node: XmlNode, localName: string): XmlNode | undefined {
  return firstChildElement(node, WORD_NAMESPACE, localName)
}
