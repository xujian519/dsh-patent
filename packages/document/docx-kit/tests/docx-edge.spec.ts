// DOCX 投影辅助模块的边界回归：命名空间解析、OPC 关系、HTML/RTF 可见文本提取与 ZIP 名称解码。

import { describe, expect, it } from 'vitest'
import { htmlVisibleLines, plainTextLines, rtfVisibleLines } from '../src/docx-altchunk.ts'
import { parseXmlPart } from '../src/docx-xml.ts'
import {
  parseRelationships,
  resolveRelationshipTarget,
  singleRelationship,
  type RelationshipIndex,
} from '../src/docx-relationships.ts'
import {
  buildXmlTree,
  findUnboundPrefix,
  resolveNamespacePrefix,
  scanXml,
  XML_NAMESPACE,
  XMLNS_NAMESPACE,
  xmlAttribute,
} from '../src/xml.ts'
import { readZip, writeZip } from '../src/zip.ts'
import type { DocxProblem, ZipReadLimits } from '../src/types.ts'

const ENC = new TextEncoder()
const LIMITS: ZipReadLimits = { maxArchiveEntries: 100, maxUncompressedBytes: 1 << 20 }
const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships'
const XML_DECL = '<?xml version="1.0" encoding="UTF-8"?>'

/** Build the document element tree from XML source. */
function treeOf(xml: string) {
  return buildXmlTree(scanXml(xml).tokens).children[0] as ReturnType<typeof buildXmlTree>['children'][number]
}

describe('XML namespace helpers', () => {
  it('resolves reserved and bound prefixes and reports unbound ones', () => {
    const namespaces = new Map([['a', 'urn:a']])
    expect(resolveNamespacePrefix(namespaces, 'xml')).toBe(XML_NAMESPACE)
    expect(resolveNamespacePrefix(namespaces, 'xmlns')).toBe(XMLNS_NAMESPACE)
    expect(resolveNamespacePrefix(namespaces, 'a')).toBe('urn:a')
    expect(resolveNamespacePrefix(namespaces, 'missing')).toBeUndefined()
  })

  it('resolves default namespaces, nested rebinding, resets, and malformed names', () => {
    const root = treeOf('<root xmlns="urn:one"><a xmlns=""><b xmlns="urn:two"/></a>'
      + '<x:y xmlns:x="urn:x"/><a:b:c/><p:q xmlns:p="urn:p"><r:s xmlns:r="urn:r"/></p:q></root>')
    expect(root.namespace).toBe('urn:one')
    expect(root.localName).toBe('root')
    expect(root.children[0]?.namespace).toBe('')
    expect(root.children[0]?.children[0]?.namespace).toBe('urn:two')
    const prefixed = root.children[1]
    expect(prefixed?.namespace).toBe('urn:x')
    expect(prefixed?.localName).toBe('y')
    const malformed = root.children[2]
    expect(malformed?.namespace).toBeUndefined()
    expect(malformed?.localName).toBe('a:b:c')
    expect(findUnboundPrefix(root)).toBe('a:b:c')
    expect(findUnboundPrefix(treeOf('<root xmlns="urn:one"><child/></root>'))).toBeUndefined()
    expect(findUnboundPrefix(treeOf('<root xmlns:a="urn:a"><a:child/></root>'))).toBeUndefined()
  })

  it('finds unbound attribute prefixes and skips namespace declarations', () => {
    const bound = treeOf('<root xmlns:a="urn:a" xmlns:xml="http://www.w3.org/XML/1998/namespace" a:x="1" xml:space="preserve"/>')
    expect(findUnboundPrefix(bound)).toBeUndefined()
    const unbound = treeOf('<root a:x="1"/>')
    expect(findUnboundPrefix(unbound)).toBe('a:x')
    const malformedAttr = treeOf('<root a:b:c="1"/>')
    expect(findUnboundPrefix(malformedAttr)).toBeUndefined()
  })

  it('reads namespace-qualified attributes and ignores declarations and malformed names', () => {
    const root = treeOf('<r xmlns="urn:def" xmlns:x="urn:x" x:val="prefixed" val="plain" :bad="1" a:b:c="2" xml:space="preserve"/>')
    expect(xmlAttribute(root, 'urn:x', 'val')).toBe('prefixed')
    expect(xmlAttribute(root, '', 'val')).toBe('plain')
    expect(xmlAttribute(root, XML_NAMESPACE, 'space')).toBe('preserve')
    expect(xmlAttribute(root, 'urn:x', 'missing')).toBeUndefined()
    expect(xmlAttribute(root, 'urn:def', 'xmlns')).toBeUndefined()
  })

  it('returns the synthetic tree when a part has text but no root element', () => {
    const parsed = parseXmlPart('plain.xml', ENC.encode('just text'))
    expect(parsed.problem).toBeUndefined()
    expect(parsed.root?.name).toBe('')
    expect(parsed.root?.text).toBe('just text')
  })
})

describe('OPC relationship helpers', () => {
  const indexOf = (entries: string): { index: RelationshipIndex; problems: DocxProblem[] } => {
    const problems: DocxProblem[] = []
    const parsed = parseXmlPart('document.xml.rels', ENC.encode(
      `${XML_DECL}<Relationships xmlns="${REL_NS}">${entries}</Relationships>`,
    ))
    return { index: parseRelationships('document.xml.rels', parsed.root as NonNullable<typeof parsed.root>, problems), problems }
  }

  it('parses relationships, skips foreign children, and reports malformed or duplicate entries', () => {
    const { index, problems } = indexOf(
      '<Other/>'
      + '<Relationship Id="a" Type="http://x/footnotes" Target="a.xml"/>'
      + '<Relationship Id="b" Type="http://x/footnotes" Target="b.xml"/>'
      + '<Relationship Id="c" Type="http://x/broken"/>'
      + '<Relationship Id="d" Type="http://x/styles" Target="d.xml"/>'
      + '<Relationship Id="d" Type="http://x/styles" Target="d2.xml"/>'
      + '<Relationship Id="e" Type="http://x/ext" Target="e.xml" TargetMode="External"/>',
    )
    expect(index.byId.get('a')?.target).toBe('a.xml')
    expect(index.byKind.get('footnotes')?.map(item => item.id)).toEqual(['a', 'b'])
    expect(problems.map(problem => problem.detail)).toEqual([
      'a relationship lacks Id, Type, or Target',
      'relationship id "d" is declared more than once',
    ])
  })

  it('selects single relationships and reports duplicate, external, and empty kinds', () => {
    const { index, problems } = indexOf(
      '<Relationship Id="a" Type="http://x/dup" Target="a.xml"/>'
      + '<Relationship Id="b" Type="http://x/dup" Target="b.xml"/>'
      + '<Relationship Id="c" Type="http://x/ext" Target="c.xml" TargetMode="External"/>'
      + '<Relationship Id="d" Type="http://x/ok" Target="d.xml"/>',
    )
    expect(singleRelationship(index, 'missing', 'rels', problems)).toBeUndefined()
    expect(singleRelationship(index, 'dup', 'rels', problems)).toBeUndefined()
    expect(singleRelationship(index, 'ext', 'rels', problems)).toBeUndefined()
    expect(singleRelationship(index, 'ok', 'rels', problems)?.id).toBe('d')
    expect(problems.map(problem => problem.detail)).toEqual([
      'the package declares 2 "dup" relationships',
      'the "ext" relationship targets an external resource',
    ])
    const empty: RelationshipIndex = { byId: new Map(), byKind: new Map([['empty', []]]) }
    expect(singleRelationship(empty, 'empty', 'rels', [])).toBeUndefined()
  })

  it('resolves relative, absolute, dot-segment, and escaping targets', () => {
    expect(resolveRelationshipTarget('word/document.xml', 'footnotes.xml')).toBe('word/footnotes.xml')
    expect(resolveRelationshipTarget('word/document.xml', '/word/styles.xml')).toBe('word/styles.xml')
    expect(resolveRelationshipTarget('word/document.xml', './sub/../x.xml')).toBe('word/x.xml')
    expect(resolveRelationshipTarget('word/document.xml', '../../x.xml')).toBeUndefined()
    expect(resolveRelationshipTarget('word/document.xml', '/')).toBeUndefined()
  })
})

describe('HTML and RTF visible-text edge cases', () => {
  it('handles text without tags, literal angle brackets, and unclosed comments or tags', () => {
    expect(htmlVisibleLines('plain text &amp; end')).toEqual(['plain text & end'])
    expect(htmlVisibleLines('a < b and <p')).toEqual(['a < b and'])
    expect(htmlVisibleLines('before <!-- open')).toEqual(['before'])
    expect(htmlVisibleLines('before <script>abc')).toEqual(['before'])
    expect(htmlVisibleLines('before <p')).toEqual(['before'])
  })

  it('decodes numeric entities and leaves unknown or out-of-range references literal', () => {
    expect(htmlVisibleLines('<p>&#65;&#x42;&unknown;&#x110000;&#xZZ;&amp;&#999999999999999999999999999999;</p>'))
      .toEqual(['AB&unknown;&#x110000;&#xZZ;&&#999999999999999999999999999999;'])
    expect(htmlVisibleLines('<!DOCTYPE html><p>x</p></>')).toEqual(['x'])
  })

  it('decodes RTF escapes, unicode control words, fallback skipping, and ignored destinations', () => {
    expect(rtfVisibleLines('{\\rtf1\\uc1\\u20013?X}')).toEqual(['中X'])
    expect(rtfVisibleLines('{\\rtf1\\uc0\\u20013X}')).toEqual(['中X'])
    expect(rtfVisibleLines('\\uc \\u20013?end')).toEqual(['中end'])
    expect(rtfVisibleLines("caf\\'e9 bad\\'ZZok")).toEqual(['café badZZok'])
    expect(rtfVisibleLines('\\\\ \\{ \\} \\~ \\_ \\- \\9 \\\\')).toEqual(['\\ { } ‑ \\'])
    expect(rtfVisibleLines('{\\*\\unknown hidden} Visible')).toEqual(['Visible'])
  })

  it('handles RTF newlines, tabs, control-word delimiters, and unmatched braces', () => {
    expect(rtfVisibleLines('line1\r\nline2')).toEqual(['line1line2'])
    expect(rtfVisibleLines('a\\par b\\line c\\sect d\\page e')).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(rtfVisibleLines('a\\tab b')).toEqual(['a b'])
    expect(rtfVisibleLines('a\\fs24  b')).toEqual(['a b'])
    expect(rtfVisibleLines('}\\u X')).toEqual(['X'])
    expect(rtfVisibleLines('x\\u-255?Y')).toEqual(['x！Y'])
  })

  it('splits plain text on every newline form', () => {
    expect(plainTextLines('a\r\nb\rc\nd')).toEqual(['a', 'b', 'c', 'd'])
  })
})

describe('ZIP entry-name decoding', () => {
  /** Offset of the central directory. */
  function centralOffset(bytes: Uint8Array): number {
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(bytes.length - 22 + 16, true)
  }

  it('decodes legacy names without the UTF-8 flag as CP437', () => {
    const bytes = writeZip([{ name: 'word/document.xml', data: ENC.encode('x') }], { compression: 'store' })
    const central = centralOffset(bytes)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    view.setUint16(central + 8, 0, true)
    bytes[central + 46] = 0x82
    const archive = readZip(bytes, LIMITS)
    expect(archive.problems).toEqual([])
    expect(archive.entries[0]?.name).toBe('éord/document.xml')
  })

  it('rejects a UTF-8 flagged name with invalid bytes instead of inserting U+FFFD', () => {
    const bytes = writeZip([{ name: 'word/document.xml', data: ENC.encode('x') }], { compression: 'store' })
    const central = centralOffset(bytes)
    bytes[central + 46] = 0xff
    const archive = readZip(bytes, LIMITS)
    expect(archive.entries).toEqual([])
    expect(archive.problems).toEqual([
      expect.objectContaining({ code: 'corrupt-entry', detail: 'an entry name declares UTF-8 but is not valid UTF-8' }),
    ])
  })
})
