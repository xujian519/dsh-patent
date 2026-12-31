/**
 * Minimal XML reader and writer for OOXML parts. The supported subset is the
 * one Word writes: elements, quoted attributes, character data, comments, CDATA
 * sections, processing instructions, and the DOCTYPE declaration.
 *
 * The escaper is ported from `domains/doctmpl/renderer_docx.go` (`docxXMLEscape`)
 * of the Go project Mady; the reader side has no upstream counterpart because
 * the Go reader unmarshalled through `encoding/xml`.
 */

import { assertNever } from './types.ts'

/** Whether one character counts as XML whitespace for attribute scanning. */
const XML_SPACE = /\s/u

/** Characters that end an attribute name inside a start tag. */
const XML_NAME_END = /[\s=/>]/u

/** One entity reference, named or numeric. */
const ENTITY_REFERENCE = /&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/gu

/** Decimal character reference. */
const DECIMAL_ENTITY = /^&#(\d+);$/u

/** Hexadecimal character reference. */
const HEX_ENTITY = /^&#x([0-9a-fA-F]+);$/u

/** Highest Unicode code point a numeric reference may name. */
const MAX_CODE_POINT = 0x10ffff

/** Numeric character references in XML text or attribute values. */
const ANY_NUMERIC_ENTITY = /&#(x[0-9a-fA-F]+|\d+);/gu

/**
 * Whether one code point is an XML 1.0 character.
 * @param codePoint - the candidate code point.
 * @returns true for tab, line feed, carriage return, and the allowed scalar ranges.
 */
function isXmlCodePoint(codePoint: number): boolean {
  return codePoint === 0x9 || codePoint === 0xa || codePoint === 0xd
    || (codePoint >= 0x20 && codePoint <= 0xd7ff)
    || (codePoint >= 0xe000 && codePoint <= 0xfffd)
    || (codePoint >= 0x10000 && codePoint <= MAX_CODE_POINT)
}

/**
 * Characters XML 1.0 forbids in text and in quoted attribute values.
 * Tab, line feed, and carriage return stay; the rest of the C0 controls, and
 * the two noncharacters at U+FFFE and U+FFFF, do not.
 */
const XML_FORBIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/gu

/** Opening delimiter of a CDATA section. */
const CDATA_OPEN = '<![CDATA['

/** Namespace bound to the reserved `xml` prefix. */
export const XML_NAMESPACE = 'http://www.w3.org/XML/1998/namespace'

/** Namespace bound to the reserved `xmlns` prefix. */
export const XMLNS_NAMESPACE = 'http://www.w3.org/2000/xmlns/'

/**
 * Escaped form of one character of XML text.
 * @param character - one character.
 * @returns the entity reference for the five predefined entities, otherwise the character.
 */
function escapedCharacter(character: string): string {
  switch (character) {
    case '&':
      return '&amp;'
    case '<':
      return '&lt;'
    case '>':
      return '&gt;'
    case '"':
      return '&quot;'
    case "'":
      return '&apos;'
    default:
      return character
  }
}

/**
 * Escape XML text and quoted attribute values.
 * Characters XML 1.0 forbids are dropped before escaping, so a value that
 * contains a NUL or another C0 control still produces well-formed text.
 * @param value - raw text.
 * @returns the text with forbidden characters removed and the five predefined entities escaped.
 */
export function escapeXmlText(value: string): string {
  let escaped = ''
  for (const character of value.replaceAll(XML_FORBIDDEN, '')) escaped += escapedCharacter(character)
  return escaped
}

/**
 * Resolve one numeric character reference.
 * @param entity - the reference, opening `&` through closing `;`.
 * @returns the referenced character, or the reference unchanged when it names no code point.
 */
function decodeNumericEntity(entity: string): string {
  const hex = HEX_ENTITY.exec(entity)
  const decimal = hex === null ? DECIMAL_ENTITY.exec(entity) : null
  const digits = hex === null ? decimal?.[1] : hex[1]
  if (digits === undefined) return entity
  const codePoint = Number.parseInt(digits, hex === null ? 10 : 16)
  return isXmlCodePoint(codePoint) ? String.fromCodePoint(codePoint) : entity
}

/**
 * Whether a raw XML text segment carries a numeric reference naming an illegal XML 1.0 character.
 * @param raw - raw character data or attribute value before entity decoding.
 * @returns true when at least one numeric reference is invalid.
 */
function containsInvalidNumericEntity(raw: string): boolean {
  for (const match of raw.matchAll(ANY_NUMERIC_ENTITY)) {
    const digits = match[1] as string
    const codePoint = digits.startsWith('x') ? Number.parseInt(digits.slice(1), 16) : Number.parseInt(digits, 10)
    if (!isXmlCodePoint(codePoint)) return true
  }
  return false
}

/**
 * Resolve one entity reference.
 * @param entity - the reference, opening `&` through closing `;`.
 * @returns the referenced character, or the reference unchanged when it is unknown.
 */
function decodeXmlEntity(entity: string): string {
  switch (entity) {
    case '&amp;':
      return '&'
    case '&lt;':
      return '<'
    case '&gt;':
      return '>'
    case '&quot;':
      return '"'
    case '&apos;':
      return "'"
    default:
      return decodeNumericEntity(entity)
  }
}

/**
 * Resolve the entity references of XML text and quoted attribute values.
 * @param value - text carrying entity references.
 * @returns the text with named and numeric references resolved; unknown references survive verbatim.
 */
export function decodeXmlText(value: string): string {
  return value.replace(ENTITY_REFERENCE, decodeXmlEntity)
}

/** An opening tag. */
interface XmlStartTag {
  /** Element name, namespace prefix included. */
  readonly kind: 'start'
  readonly name: string
  /** Quoted attributes; malformed attribute syntax fails the enclosing scan instead of ending parsing early. */
  readonly attributes: ReadonlyMap<string, string>
  /** Whether the tag closed itself with `/>`. */
  readonly selfClosing: boolean
}

/** A closing tag. */
interface XmlEndTag {
  /** Element name, namespace prefix included. */
  readonly kind: 'end'
  readonly name: string
}

/** Character data between tags, with entity references already resolved. */
interface XmlTextNode {
  readonly kind: 'text'
  /** Decoded character data. */
  readonly value: string
}

/** One lexical token of an XML document. */
export type XmlToken = XmlStartTag | XmlEndTag | XmlTextNode

/** One scanned document. */
interface XmlScan {
  /** Tokens in document order. */
  readonly tokens: readonly XmlToken[]
  /** Whether the whole source parsed and every element it opened was closed. */
  readonly wellFormed: boolean
}

/**
 * Append decoded character data, dropping empty runs.
 * @param tokens - token list under construction.
 * @param raw - raw character data.
 */
function pushTextNode(tokens: XmlToken[], raw: string): void {
  if (raw === '') return
  tokens.push({ kind: 'text', value: decodeXmlText(raw) })
}

/**
 * Read the quoted attributes of one start tag.
 * @param body - the tag between its angle brackets, without a trailing `/`.
 * @returns the attributes, or `undefined` when the attribute syntax is not well formed.
 */
function parseAttributes(body: string): ReadonlyMap<string, string> | undefined {
  const attributes = new Map<string, string>()
  let cursor = 0
  while (cursor < body.length) {
    while (cursor < body.length && XML_SPACE.test(body.charAt(cursor))) cursor += 1
    if (cursor >= body.length) break
    const nameStart = cursor
    while (cursor < body.length && !XML_NAME_END.test(body.charAt(cursor))) cursor += 1
    if (cursor === nameStart) return undefined
    const name = body.slice(nameStart, cursor)
    while (cursor < body.length && XML_SPACE.test(body.charAt(cursor))) cursor += 1
    if (body.charAt(cursor) !== '=') return undefined
    cursor += 1
    while (cursor < body.length && XML_SPACE.test(body.charAt(cursor))) cursor += 1
    const quote = body.charAt(cursor)
    if (quote !== '"' && quote !== "'") return undefined
    const end = body.indexOf(quote, cursor + 1)
    /* v8 ignore next -- findTagEnd closes the tag only after every quote before it is paired. */
    if (end < 0) return undefined
    const raw = body.slice(cursor + 1, end)
    if (containsInvalidNumericEntity(raw) || attributes.has(name)) return undefined
    attributes.set(name, decodeXmlText(raw))
    cursor = end + 1
    if (cursor < body.length && !XML_SPACE.test(body.charAt(cursor))) return undefined
  }
  return attributes
}

/**
 * Locate the `>` ending one tag without counting `>` inside quoted attribute values.
 * @param source - the XML text.
 * @param start - offset of the opening `<`.
 * @returns the closing offset, or `-1` when the tag never closes outside quotes.
 */
function findTagEnd(source: string, start: number): number {
  const pattern = /["'>]/gu
  pattern.lastIndex = start + 1
  let quote: string | undefined
  for (let match = pattern.exec(source); match !== null; match = pattern.exec(source)) {
    const char = match[0]
    if (quote !== undefined) {
      if (char === quote) quote = undefined
      continue
    }
    if (char === '>') return match.index
    quote = char
  }
  return -1
}

/**
 * Scan XML source into tokens.
 * @param source - the XML text.
 * @returns the tokens read before any malformed markup, and whether the whole source is well formed.
 */
export function scanXml(source: string): XmlScan {
  const tokens: XmlToken[] = []
  const open: string[] = []
  let wellFormed = true
  let cursor = 0
  while (cursor < source.length) {
    const tag = source.indexOf('<', cursor)
    if (tag < 0) {
      const trailing = source.slice(cursor)
      if (containsInvalidNumericEntity(trailing)) {
        wellFormed = false
        break
      }
      pushTextNode(tokens, trailing)
      break
    }
    const beforeTag = source.slice(cursor, tag)
    if (containsInvalidNumericEntity(beforeTag)) {
      wellFormed = false
      break
    }
    pushTextNode(tokens, beforeTag)
    if (source.startsWith('<!--', tag)) {
      const end = source.indexOf('-->', tag + 4)
      if (end < 0) {
        wellFormed = false
        break
      }
      cursor = end + 3
      continue
    }
    if (source.startsWith(CDATA_OPEN, tag)) {
      const end = source.indexOf(']]>', tag + CDATA_OPEN.length)
      if (end < 0) {
        wellFormed = false
        break
      }
      tokens.push({ kind: 'text', value: source.slice(tag + CDATA_OPEN.length, end) })
      cursor = end + 3
      continue
    }
    if (source.startsWith('<?', tag)) {
      const end = source.indexOf('?>', tag + 2)
      if (end < 0) {
        wellFormed = false
        break
      }
      cursor = end + 2
      continue
    }
    if (source.startsWith('<!', tag)) {
      const end = source.indexOf('>', tag + 2)
      if (end < 0) {
        wellFormed = false
        break
      }
      cursor = end + 1
      continue
    }
    const close = findTagEnd(source, tag)
    if (close < 0) {
      wellFormed = false
      break
    }
    const body = source.slice(tag + 1, close)
    if (body.startsWith('/')) {
      const name = body.slice(1).trim()
      if (open.pop() !== name) {
        wellFormed = false
        break
      }
      tokens.push({ kind: 'end', name })
      cursor = close + 1
      continue
    }
    const selfClosing = body.endsWith('/')
    const inner = selfClosing ? body.slice(0, -1) : body
    const nameEnd = inner.search(XML_NAME_END)
    const name = nameEnd < 0 ? inner : inner.slice(0, nameEnd)
    if (name === '') {
      wellFormed = false
      break
    }
    const attributes = parseAttributes(nameEnd < 0 ? '' : inner.slice(nameEnd))
    if (attributes === undefined) {
      wellFormed = false
      break
    }
    tokens.push({ kind: 'start', name, attributes, selfClosing })
    if (!selfClosing) open.push(name)
    cursor = close + 1
  }
  if (open.length > 0) wellFormed = false
  return { tokens, wellFormed }
}

/** One element of a scanned document. */
export interface XmlNode {
  /** Element name, namespace prefix included. */
  readonly name: string
  /** Resolved namespace URI; `''` for no namespace and `undefined` for an unbound prefix. */
  readonly namespace: string | undefined
  /** Local element name without its namespace prefix. */
  readonly localName: string
  /** Namespace bindings in scope at this element, keyed by prefix with `''` for the default. */
  readonly namespaces: ReadonlyMap<string, string>
  /** Quoted attributes, keyed by qualified name. */
  readonly attributes: ReadonlyMap<string, string>
  /** Character data directly inside the element, with entity references resolved. */
  readonly text: string
  /** Child elements in document order. */
  readonly children: readonly XmlNode[]
}

/** A node under construction, linked to the element that holds it. */
interface MutableXmlNode extends XmlNode {
  readonly parent: MutableXmlNode | undefined
  text: string
  readonly children: MutableXmlNode[]
}

/** A qualified name split into its namespace prefix and local name. */
interface QualifiedName {
  readonly prefix: string | undefined
  readonly localName: string
}

/**
 * Split one qualified name into prefix and local name.
 * @param name - the qualified name.
 * @returns the parts, or `undefined` when the name uses a malformed prefix.
 */
function splitQualifiedName(name: string): QualifiedName | undefined {
  const colon = name.indexOf(':')
  if (colon < 0) return { prefix: undefined, localName: name }
  if (colon === 0 || colon === name.length - 1) return undefined
  if (name.indexOf(':', colon + 1) >= 0) return undefined
  return { prefix: name.slice(0, colon), localName: name.slice(colon + 1) }
}

/**
 * Resolve one namespace prefix against the bindings in scope.
 * @param namespaces - bindings in scope.
 * @param prefix - the prefix to resolve; `xml` and `xmlns` are reserved.
 * @returns the namespace URI, or `undefined` when the prefix is unbound.
 */
export function resolveNamespacePrefix(
  namespaces: ReadonlyMap<string, string>,
  prefix: string,
): string | undefined {
  if (prefix === 'xml') return XML_NAMESPACE
  if (prefix === 'xmlns') return XMLNS_NAMESPACE
  return namespaces.get(prefix)
}

/**
 * Extend one element's inherited namespace bindings with its declarations.
 * @param parent - bindings in scope at the parent element.
 * @param attributes - the element's raw attributes.
 * @returns the parent bindings, or a new map when the element declares a binding.
 */
function elementNamespaces(
  parent: ReadonlyMap<string, string>,
  attributes: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> {
  let extended: Map<string, string> | undefined
  for (const [name, value] of attributes) {
    if (name === 'xmlns') {
      extended ??= new Map(parent)
      extended.set('', value)
      continue
    }
    if (name.startsWith('xmlns:')) {
      extended ??= new Map(parent)
      extended.set(name.slice('xmlns:'.length), value)
    }
  }
  return extended ?? parent
}

/**
 * Resolve one element name against its in-scope bindings.
 * @param name - the qualified element name.
 * @param namespaces - bindings in scope at the element.
 * @returns the resolved namespace and local name.
 */
function elementName(name: string, namespaces: ReadonlyMap<string, string>): QualifiedName & { namespace: string | undefined } {
  const split = splitQualifiedName(name)
  if (split === undefined) return { prefix: undefined, localName: name, namespace: undefined }
  const namespace = split.prefix === undefined
    ? namespaces.get('') ?? ''
    : resolveNamespacePrefix(namespaces, split.prefix)
  return { ...split, namespace }
}

/**
 * Read one namespace-qualified attribute value.
 * @param node - the element holding the attribute.
 * @param namespace - the required namespace URI; `''` selects an unprefixed attribute.
 * @param localName - the attribute's local name.
 * @returns the decoded value, or `undefined` when the element has no such attribute.
 */
export function xmlAttribute(node: XmlNode, namespace: string, localName: string): string | undefined {
  for (const [name, value] of node.attributes) {
    if (name === 'xmlns' || name.startsWith('xmlns:')) continue
    const split = splitQualifiedName(name)
    if (split === undefined || split.localName !== localName) continue
    const uri = split.prefix === undefined ? '' : resolveNamespacePrefix(node.namespaces, split.prefix)
    if (uri === namespace) return value
  }
  return undefined
}

/**
 * Find the first element or attribute whose namespace prefix has no binding.
 * @param root - the synthetic root returned by {@link buildXmlTree}.
 * @returns the offending qualified name, or `undefined` when every prefix is bound.
 */
export function findUnboundPrefix(root: XmlNode): string | undefined {
  const pending: XmlNode[] = [root]
  while (pending.length > 0) {
    const node = pending.pop() as XmlNode
    if (node.namespace === undefined && node.name !== '') return node.name
    for (const name of node.attributes.keys()) {
      if (name === 'xmlns' || name.startsWith('xmlns:')) continue
      const split = splitQualifiedName(name)
      if (split?.prefix !== undefined && resolveNamespacePrefix(node.namespaces, split.prefix) === undefined) return name
    }
    for (let index = node.children.length - 1; index >= 0; index -= 1) pending.push(node.children[index] as XmlNode)
  }
  return undefined
}

/**
 * Build the element tree of a token stream.
 * @param tokens - tokens of one document.
 * @returns the synthetic root element; a stray closing tag is ignored and an unclosed element keeps its children.
 */
export function buildXmlTree(tokens: readonly XmlToken[]): XmlNode {
  const root: MutableXmlNode = {
    name: '',
    namespace: '',
    localName: '',
    namespaces: new Map(),
    attributes: new Map(),
    text: '',
    children: [],
    parent: undefined,
  }
  let current = root
  for (const token of tokens) {
    switch (token.kind) {
      case 'text':
        current.text += token.value
        break
      case 'end':
        if (current.parent !== undefined) current = current.parent
        break
      case 'start': {
        const namespaces = elementNamespaces(current.namespaces, token.attributes)
        const resolved = elementName(token.name, namespaces)
        const node: MutableXmlNode = {
          name: token.name,
          namespace: resolved.namespace,
          localName: resolved.localName,
          namespaces,
          attributes: token.attributes,
          text: '',
          children: [],
          parent: current,
        }
        current.children.push(node)
        if (!token.selfClosing) current = node
        break
      }
      /* v8 ignore next 2 -- XmlToken is closed and every variant is handled above. */
      default:
        assertNever(token)
    }
  }
  return root
}
