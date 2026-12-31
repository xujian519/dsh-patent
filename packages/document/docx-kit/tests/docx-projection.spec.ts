// 90 天审阅 P2-DOC 的 DOCX 投影批次回归：F-DOC-076～082、100、102、105、107、155。
// 夹具直接构造真实 OPC 部件与 writeZip 包，经公开的 extractDocxText 验收。

import { describe, expect, it } from 'vitest'
import { extractDocxText } from '../src/docx-read.ts'
import { writeZip } from '../src/zip.ts'
import type { DocxExtractOptions, DocxProblemCode, DocxTextResult, ZipEntryInput, ZipReadLimits } from '../src/types.ts'

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math'
const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006'
const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships'
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml'

const XML_DECL = '<?xml version="1.0" encoding="UTF-8"?>'
const CODEC = new TextEncoder()
const LIMITS: ZipReadLimits = { maxArchiveEntries: 2_000, maxUncompressedBytes: 16 << 20 }

const ROOT_NS = `xmlns:w="${W}" xmlns:r="${R}" xmlns:m="${M}" xmlns:mc="${MC}" xmlns:w14="${W14}"`

/** Build an archive entry from text or bytes. */
function part(name: string, data: string | Uint8Array): ZipEntryInput {
  return { name, data: typeof data === 'string' ? CODEC.encode(data) : data }
}

/** Wrap a body fragment into a WordprocessingML document part. */
function documentXml(body: string, rootAttributes = ROOT_NS): string {
  return `${XML_DECL}<w:document ${rootAttributes}><w:body>${body}</w:body></w:document>`
}

/** Build package bytes from entries. */
function packageOf(parts: readonly ZipEntryInput[]): Uint8Array {
  return writeZip(parts)
}

/** Extract from an explicit part list. */
function extract(parts: readonly ZipEntryInput[], options?: DocxExtractOptions): DocxTextResult {
  return extractDocxText(packageOf(parts), LIMITS, options)
}

/** Extract from one document body plus optional extra parts. */
function bodyResult(body: string, extras: readonly ZipEntryInput[] = [], options?: DocxExtractOptions): DocxTextResult {
  return extract([part('word/document.xml', documentXml(body)), ...extras], options)
}

/** Section texts of one body projection. */
function bodyLines(body: string, extras: readonly ZipEntryInput[] = [], options?: DocxExtractOptions): string[] {
  return bodyResult(body, extras, options).sections.map(section => section.text)
}

/** Problem codes of one result. */
function codes(result: DocxTextResult): DocxProblemCode[] {
  return result.problems.map(problem => problem.code)
}

/** Build one relationships part. */
function relationshipsXml(entries: readonly (readonly [id: string, type: string, target: string, mode?: string])[]): string {
  return `${XML_DECL}<Relationships xmlns="${REL_NS}">`
    + entries.map(([id, type, target, mode]) => `<Relationship Id="${id}" Type="${R}/${type}" Target="${target}"`
      + (mode === undefined ? '' : ` TargetMode="${mode}"`) + '/>').join('')
    + '</Relationships>'
}

/** Build one styles part. */
function stylesXml(body: string): string {
  return `${XML_DECL}<w:styles xmlns:w="${W}">${body}</w:styles>`
}

/** Build one numbering part. */
function numberingXml(body: string): string {
  return `${XML_DECL}<w:numbering xmlns:w="${W}">${body}</w:numbering>`
}

/** Build one notes part. */
function notesXml(root: 'footnotes' | 'endnotes', body: string): string {
  return `${XML_DECL}<w:${root} xmlns:w="${W}">${body}</w:${root}>`
}

/** Reference to a standard styles part. */
function stylesPart(body = ''): ZipEntryInput {
  return part('word/styles.xml', stylesXml(body))
}

/** Standard main-document relationships part. */
function relsPart(entries: readonly (readonly [id: string, type: string, target: string, mode?: string])[]): ZipEntryInput {
  return part('word/_rels/document.xml.rels', relationshipsXml(entries))
}

/** Wrap one paragraph around a run. */
function paragraph(text: string, properties = ''): string {
  return `<w:p>${properties}<w:r><w:t>${text}</w:t></w:r></w:p>`
}

/** A run carrying raw XML content. */
function run(content: string, properties = ''): string {
  return `<w:r>${properties}${content}</w:r>`
}

describe('F-DOC-076 deep XML nesting stays iterative', () => {
  it('projects text inside 8000- and 20000-level block nesting without a stack overflow', () => {
    for (const depth of [8_000, 20_000]) {
      const nested = '<w:x>'.repeat(depth) + run('<w:t>deep text</w:t>') + '</w:x>'.repeat(depth)
      const result = bodyResult(`<w:p>${nested}</w:p>`)
      expect(result.text).toBe('deep text')
      expect(result.problems).toEqual([])
    }
  })

  it('projects a paragraph whose descendants are deeply nested', () => {
    const depth = 8_000
    const paragraphXml = `<w:p>${'<w:x>'.repeat(depth)}${run('<w:t>inside</w:t>')}${'</w:x>'.repeat(depth)}</w:p>`
    expect(bodyResult(paragraphXml).text).toBe('inside')
  })

  it('projects text in deeply nested table cells', () => {
    const depth = 8_000
    const cell = `<w:tc>${'<w:x>'.repeat(depth)}<w:p>${run('<w:t>cell</w:t>')}${run('<w:t> text</w:t>')}</w:p>${'</w:x>'.repeat(depth)}</w:tc>`
    expect(bodyLines(`<w:tbl><w:tr>${cell}</w:tr></w:tbl>`)).toEqual(['| cell text |'])
  })

  it('keeps document order across deep sibling branches and headings', () => {
    const depth = 4_000
    const first = '<w:x>'.repeat(depth) + paragraph('First') + '</w:x>'.repeat(depth)
    const second = '<w:p><w:pPr><w:outlineLvl w:val="1"/></w:pPr><w:r><w:t>Second</w:t></w:r></w:p>'
    expect(bodyLines(first + second)).toEqual(['First', '## Second'])
  })

  it('reports deeply nested unclosed XML as malformed instead of overflowing', () => {
    const result = bodyResult('<w:x>'.repeat(12_000))
    expect(codes(result)).toEqual(['malformed-xml', 'no-text'])
  })
})

describe('F-DOC-077 Markup Compatibility branch selection', () => {
  const alternate = (choices: string, fallback = '') =>
    `<mc:AlternateContent>${choices}${fallback === '' ? '' : `<mc:Fallback>${fallback}</mc:Fallback>`}</mc:AlternateContent>`

  it('projects the first supported choice and not the fallback', () => {
    const body = paragraph('Before')
      + alternate(`<mc:Choice Requires="w">${paragraph('Modern choice')}</mc:Choice>`, paragraph('Legacy fallback'))
      + paragraph('After')
    expect(bodyLines(body)).toEqual(['Before', 'Modern choice', 'After'])
  })

  it('selects the fallback when no choice requires only supported namespaces', () => {
    const body = paragraph('Before')
      + alternate(`<mc:Choice Requires="w14">${paragraph('Modern choice')}</mc:Choice>`, paragraph('Legacy fallback'))
      + paragraph('After')
    expect(bodyLines(body)).toEqual(['Before', 'Legacy fallback', 'After'])
  })

  it('accepts multiple supported requirements and skips to a later supported choice', () => {
    const multi = alternate(
      `<mc:Choice Requires="w m">${paragraph('Multi')}</mc:Choice>`,
    )
    expect(bodyLines(multi)).toEqual(['Multi'])
    const second = alternate(
      `<mc:Choice Requires="w14">${paragraph('Unsupported')}</mc:Choice>`
      + `<mc:Choice Requires="w">${paragraph('Second supported')}</mc:Choice>`,
    )
    expect(bodyLines(second)).toEqual(['Second supported'])
  })

  it('selects only one branch inside one paragraph run sequence', () => {
    const inline = `<w:p>${run('<w:t>Before </w:t>')}`
      + alternate('<mc:Choice Requires="w"><w:r><w:t>choice run</w:t></w:r></mc:Choice>',
        '<w:r><w:t>fallback run</w:t></w:r>')
      + `${run('<w:t> after</w:t>')}</w:p>`
    expect(bodyLines(inline)).toEqual(['Before choice run after'])
  })

  it('applies selection recursively to nested AlternateContent blocks', () => {
    const nested = alternate(
      `<mc:Choice Requires="w">${alternate(
        `<mc:Choice Requires="w14">${paragraph('Inner modern')}</mc:Choice>`,
        paragraph('Inner fallback'),
      )}</mc:Choice>`,
      paragraph('Outer fallback'),
    )
    expect(bodyLines(nested)).toEqual(['Inner fallback'])
  })

  it('accepts a fallback-only block and skips an empty AlternateContent', () => {
    expect(bodyLines(paragraph('A') + alternate('', paragraph('Only fallback')))).toEqual(['A', 'Only fallback'])
    expect(bodyLines(paragraph('A') + alternate('') + paragraph('B'))).toEqual(['A', 'B'])
  })

  it('uses namespace URIs rather than the mc prefix and accepts an mc-qualified Requires', () => {
    const custom = `<p:document xmlns:p="${W}" xmlns:compat="${MC}" xmlns:r="${R}" xmlns:m="${M}">`
      + '<p:body><compat:AlternateContent>'
      + '<compat:Choice compat:Requires="p"><p:p><p:r><p:t>Custom prefix</p:t></p:r></p:p></compat:Choice>'
      + '<compat:Fallback><p:p><p:r><p:t>Fallback</p:t></p:r></p:p></compat:Fallback>'
      + '</compat:AlternateContent></p:body></p:document>'
    const result = extract([part('word/document.xml', custom)])
    expect(result.text).toBe('Custom prefix')
    expect(result.problems).toEqual([])
  })

  it('treats missing, empty, and unbound Requires as unsupported choices', () => {
    const missing = alternate(`<mc:Choice>${paragraph('No attr')}</mc:Choice>`, paragraph('Fallback one'))
    expect(bodyLines(missing)).toEqual(['Fallback one'])
    const empty = alternate('<mc:Choice Requires="  ">' + paragraph('Empty') + '</mc:Choice>', paragraph('Fallback two'))
    expect(bodyLines(empty)).toEqual(['Empty'])
    const unbound = alternate(`<mc:Choice Requires="nope">${paragraph('Unbound')}</mc:Choice>`, paragraph('Fallback three'))
    expect(bodyLines(unbound)).toEqual(['Fallback three'])
  })

  it('projects tables and content controls inside the selected branch only', () => {
    const table = '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Chosen cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
    const body = alternate(`<mc:Choice Requires="w">${table}</mc:Choice>`, paragraph('Other'))
    expect(bodyLines(body)).toEqual(['| Chosen cell |'])
    const sdt = `<w:sdt><w:sdtContent>${alternate(`<mc:Choice Requires="w">${paragraph('Inside sdt')}</mc:Choice>`)}</w:sdtContent></w:sdt>`
    expect(bodyLines(sdt)).toEqual(['Inside sdt'])
  })

  it('ignores foreign namespace elements and bare math elements inside inline text and cells', () => {
    const inline = '<w:p><f:r xmlns:f="urn:f"><f:t>hidden</f:t></f:r><m:r><m:t>ignored</m:t></m:r>'
      + '<w:r><w:t>Visible</w:t></w:r></w:p>'
    expect(bodyLines(inline)).toEqual(['Visible'])
    const cell = '<w:tc><f:p xmlns:f="urn:f"><f:r><f:t>hidden</f:t></f:r></f:p>'
      + '<w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc>'
    expect(bodyLines(`<w:tbl><w:tr>${cell}<w:tc/></w:tr></w:tbl>`)).toEqual(['| Cell |  |'])
  })

  it('ignores foreign markup-compatibility children of other namespaces', () => {
    const body = alternate(`<mc:Choice Requires="w">${paragraph('Real')}</mc:Choice>`
      + `<x:Fallback xmlns:x="urn:other">${paragraph('Wrong namespace')}</x:Fallback>`)
    expect(bodyLines(body)).toEqual(['Real'])
  })
})

describe('F-DOC-078 namespace-aware element and attribute matching', () => {
  it('projects documents using the default namespace, custom prefixes, and mixed prefixes', () => {
    const defaultNs = `${XML_DECL}<document xmlns="${W}"><body><p><r><t>Default ns</t></r></p></body></document>`
    expect(extract([part('word/document.xml', defaultNs)]).text).toBe('Default ns')
    const custom = `${XML_DECL}<x:document xmlns:x="${W}"><x:body><x:p><x:r><x:t>Custom</x:t></x:r></x:p></x:body></x:document>`
    expect(extract([part('word/document.xml', custom)]).text).toBe('Custom')
    const mixed = `${XML_DECL}<document xmlns="${W}" xmlns:x="${W}"><body><p><x:r><t>Mixed</t></x:r></p></body></document>`
    expect(extract([part('word/document.xml', mixed)]).text).toBe('Mixed')
  })

  it('follows nested rebinding and default-namespace reset', () => {
    const xml = `${XML_DECL}<w:document xmlns:w="${W}" xmlns:f="urn:foreign"><w:body>`
      + '<w:p><w:r><w:t>One</w:t></w:r></w:p>'
      + `<x:wrap xmlns:x="${W}">${paragraph('Two')}</x:wrap>`
      + '<div xmlns=""><p><t>No namespace</t></p></div>'
      + '<f:p><f:r><f:t>Foreign</f:t></f:r></f:p>'
      + '<div xmlns="urn:foreign"><p><t>Foreign default</t></p></div>'
      + '</w:body></w:document>'
    expect(extract([part('word/document.xml', xml)]).text).toBe('One\n\nTwo')
  })

  it('reads namespaced attributes and does not apply the default namespace to unprefixed attributes', () => {
    const xml = `${XML_DECL}<document xmlns="${W}"><body>`
      + '<p><pPr><outlineLvl val="0"/></pPr><r><t>Unprefixed attribute is not namespaced</t></r></p>'
      + '<p><pPr><outlineLvl x:val="0" xmlns:x="urn:other"/></pPr><r><t>Foreign attribute</t></r></p>'
      + '</body></document>'
    const result = extract([part('word/document.xml', xml)])
    expect(result.text).toBe('Unprefixed attribute is not namespaced\n\nForeign attribute')
    const bound = `${XML_DECL}<document xmlns="${W}" xmlns:x="${W}"><body>`
      + '<p><pPr><outlineLvl x:val="0"/></pPr><r><t>Named attribute</t></r></p></body></document>'
    expect(extract([part('word/document.xml', bound)]).text).toBe('# Named attribute')
  })

  it('reads xml:space and validates unbound element and attribute prefixes', () => {
    const xml = `${XML_DECL}<w:document xmlns:w="${W}"><w:body>`
      + '<w:p><w:r><w:t xml:space="preserve"> spaced </w:t></w:r></w:p></w:body></w:document>'
    expect(extract([part('word/document.xml', xml)]).text).toBe('spaced')
    const unboundElement = `${XML_DECL}<w:document xmlns:w="${W}"><w:body><x:p><w:r><w:t>lost</w:t></w:r></x:p></w:body></w:document>`
    const unboundAttr = `${XML_DECL}<w:document xmlns:w="${W}"><w:body><w:p r:id="rId1"><w:r><w:t>lost</w:t></w:r></w:p></w:body></w:document>`
    for (const xmlPart of [unboundElement, unboundAttr]) {
      const result = extract([part('word/document.xml', xmlPart)])
      expect(codes(result)).toEqual(['malformed-xml', 'no-text'])
      expect(result.problems[0]?.detail).toContain('namespace prefix is not bound')
    }
    const malformedQName = `${XML_DECL}<w:document xmlns:w="${W}"><w:body><:p/></w:body></w:document>`
    expect(codes(extract([part('word/document.xml', malformedQName)]))).toContain('malformed-xml')
  })
})

describe('F-DOC-079 accepted-revision projection', () => {
  it('omits inline moveFrom and keeps moveTo once', () => {
    const body = `<w:p>${run('<w:t>Start </w:t>')}`
      + `<w:moveFrom>${run('<w:t>Some moved text.</w:t>')}</w:moveFrom>`
      + `<w:moveTo>${run('<w:t>Some moved text.</w:t>')}</w:moveTo>`
      + `${run('<w:t> end</w:t>')}</w:p>`
    expect(bodyLines(body)).toEqual(['Start Some moved text. end'])
  })

  it('skips moved-from paragraphs and keeps moved-to paragraphs', () => {
    const source = paragraph('Source paragraph', '<w:pPr><w:rPr><w:moveFrom/></w:rPr></w:pPr>')
    const target = paragraph('Moved paragraph', '<w:pPr><w:rPr><w:moveTo/></w:rPr></w:pPr>')
    const unpaired = paragraph('Unpaired moved-from', '<w:pPr><w:rPr><w:moveFrom/></w:rPr></w:pPr>')
    const onlyTarget = paragraph('Only moved-to', '<w:pPr><w:rPr><w:moveTo/></w:rPr></w:pPr>')
    expect(bodyLines(source + target + unpaired + onlyTarget)).toEqual(['Moved paragraph', 'Only moved-to'])
  })

  it('drops deleted table rows and rows moved from while keeping inserted rows', () => {
    const row = (text: string, props = '') => `<w:tr>${props}<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc></w:tr>`
    const table = '<w:tbl>'
      + row('Keep row')
      + row('Deleted row', '<w:trPr><w:del/></w:trPr>')
      + row('Inserted row', '<w:trPr><w:ins/></w:trPr>')
      + row('Moved-from row', '<w:trPr><w:moveFrom/></w:trPr>')
      + row('Moved-to row', '<w:trPr><w:moveTo/></w:trPr>')
      + '</w:tbl>'
    expect(bodyLines(table)).toEqual(['| Keep row |', '| Inserted row |', '| Moved-to row |'])
  })

  it('merges a deleted paragraph mark with the following paragraph and keeps inserted marks as boundaries', () => {
    const deletedMark = paragraph('First', '<w:pPr><w:rPr><w:del/></w:rPr></w:pPr>')
    const second = paragraph('Second')
    expect(bodyLines(deletedMark + second)).toEqual(['FirstSecond'])
    const insertedMark = paragraph('First', '<w:pPr><w:rPr><w:ins/></w:rPr></w:pPr>')
    expect(bodyLines(insertedMark + second)).toEqual(['First', 'Second'])
    const chained = paragraph('A', '<w:pPr><w:rPr><w:del/></w:rPr></w:pPr>')
      + paragraph('B', '<w:pPr><w:rPr><w:del/></w:rPr></w:pPr>')
      + paragraph('C')
    expect(bodyLines(chained)).toEqual(['ABC'])
    expect(bodyLines(paragraph('Last', '<w:pPr><w:rPr><w:del/></w:rPr></w:pPr>'))).toEqual(['Last'])
  })

  it('merges deleted paragraph marks inside table cells', () => {
    const cell = '<w:tc>'
      + paragraph('Cell ', '<w:pPr><w:rPr><w:del/></w:rPr></w:pPr>')
      + paragraph('one')
      + '</w:tc>'
    expect(bodyLines(`<w:tbl><w:tr>${cell}</w:tr></w:tbl>`)).toEqual(['| Cell one |'])
  })

  it('does not deduplicate genuinely repeated paragraphs and keeps inserted or drops deleted runs', () => {
    const repeated = paragraph('Same') + paragraph('Same')
    expect(bodyLines(repeated)).toEqual(['Same', 'Same'])
    const mixed = `<w:p>${run('<w:t>Kept</w:t>')}<w:ins>${run('<w:t> inserted</w:t>')}</w:ins>`
      + `<w:del>${run('<w:t> deleted</w:t>')}</w:del>${run('<w:delText>gone</w:delText>')}</w:p>`
    expect(bodyLines(mixed)).toEqual(['Kept inserted'])
  })

  it('keeps the first paragraph heading level through a deleted paragraph mark', () => {
    const head = paragraph('Head', '<w:pPr><w:rPr><w:del/></w:rPr><w:outlineLvl w:val="0"/></w:pPr>')
    expect(bodyResult(head + paragraph(' body')).sections).toEqual([
      { text: '# Head body', headingLevel: 1 },
    ])
  })
})

describe('F-DOC-080 visible symbols and hyphen elements', () => {
  it('maps Symbol and Wingdings characters into readable Unicode', () => {
    const symbol = (font: string, char: string) => `<w:sym w:font="${font}" w:char="${char}"/>`
    expect(bodyLines(`<w:p>${run('<w:t>A</w:t>')}${run(symbol('Symbol', 'F0A3'))}${run('<w:t>B</w:t>')}</w:p>`))
      .toEqual(['A≤B'])
    expect(bodyLines(`<w:p>${run(symbol('Wingdings', 'F03A'))}</w:p>`)).toEqual(['🖥'])
    expect(bodyLines(`<w:p>${run(symbol('Symbol', '61'))}</w:p>`)).toEqual(['α'])
    expect(bodyLines(`<w:p>${run(symbol('Wingdings', '6C'))}</w:p>`)).toEqual(['●'])
  })

  it('projects non-breaking and soft hyphens instead of gluing text together', () => {
    const body = `<w:p>${run('<w:t>CN</w:t><w:noBreakHyphen/><w:t>2026-0001</w:t>')}</w:p>`
    expect(bodyLines(body)).toEqual(['CN‑2026-0001'])
    const soft = `<w:p>${run('<w:t>extra</w:t><w:softHyphen/><w:t>ordinary</w:t>')}</w:p>`
    expect(bodyLines(soft)).toEqual(['extra­ordinary'])
  })

  it('reports unmappable fonts, codes, and malformed attributes while keeping other text', () => {
    const sym = (attrs: string) => `<w:p>${run('<w:t>before </w:t>')}${run(`<w:sym ${attrs}/>`)}${run('<w:t> after</w:t>')}</w:p>`
    for (const attrs of [
      'w:font="Webdings" w:char="F041"',
      'w:font="Symbol" w:char="F0"',
      'w:font="Symbol" w:char="FF"',
      'w:font="Symbol" w:char="10"',
      'w:font="Symbol" w:char="ZZ"',
      'w:font="Symbol" w:char="10000"',
      'w:char="F0A3"',
      'w:font="Symbol"',
    ]) {
      const result = bodyResult(sym(attrs))
      expect(result.text).toBe('before  after')
      expect(codes(result)).toEqual(['unsupported-content'])
    }
  })

  it('keeps symbol-only paragraphs and ignores symbols inside deleted revisions', () => {
    const result = bodyResult(`<w:p>${run('<w:sym w:font="Symbol" w:char="F0A3"/>')}</w:p>`)
    expect(result.text).toBe('≤')
    expect(result.problems).toEqual([])
    const deleted = `<w:p>${run('<w:t>Keep</w:t>')}<w:del>${run('<w:sym w:font="Symbol" w:char="F0A3"/>')}</w:del></w:p>`
    expect(bodyLines(deleted)).toEqual(['Keep'])
  })

  it('maps a Symbol space and a Wingdings symbol in a header and table cell', () => {
    const table = `<w:tbl><w:tr><w:tc><w:p>${run('<w:sym w:font="Symbol" w:char="20"/>')}${run('<w:t>x</w:t>')}</w:p></w:tc></w:tr></w:tbl>`
    expect(bodyLines(table)).toEqual(['| x |'])
    const header = part('word/header1.xml', documentXml(`<w:p>${run('<w:sym w:font="Wingdings" w:char="6E"/>')}</w:p>`))
    const result = extract([part('word/document.xml', documentXml(paragraph('Body'))), header])
    expect(result.text).toContain('■')
  })
})

describe('F-DOC-081 visible text excludes vanished runs', () => {
  it('drops directly hidden runs and honors every false/true value spelling', () => {
    const hidden = run('<w:t>隐藏</w:t>', '<w:rPr><w:vanish/></w:rPr>')
    const body = `<w:p>${run('<w:t>公开</w:t>')}${hidden}${run('<w:t>正文</w:t>')}</w:p>`
    expect(bodyLines(body)).toEqual(['公开正文'])
    for (const value of ['0', 'false', 'off']) {
      const visible = run('<w:t>可见</w:t>', `<w:rPr><w:vanish w:val="${value}"/></w:rPr>`)
      expect(bodyLines(`<w:p>${visible}</w:p>`)).toEqual(['可见'])
    }
    for (const value of ['1', 'true', 'on']) {
      const hiddenRun = run('<w:t>不可见</w:t>', `<w:rPr><w:vanish w:val="${value}"/></w:rPr>`)
      expect(bodyResult(`<w:p>${hiddenRun}</w:p>`)).toMatchObject({ text: '', problems: [expect.objectContaining({ code: 'no-text' })] })
    }
  })

  it('inherits vanish from character and paragraph styles, basedOn chains, and docDefaults', () => {
    const styles = stylesPart(
      '<w:docDefaults><w:rPrDefault><w:rPr><w:vanish w:val="0"/></w:rPr></w:rPrDefault></w:docDefaults>'
      + '<w:style w:styleId="Hidden"><w:rPr><w:vanish/></w:rPr></w:style>'
      + '<w:style w:styleId="HiddenChild"><w:basedOn w:val="Hidden"/></w:style>'
      + '<w:style w:styleId="ShownChild"><w:basedOn w:val="Hidden"/><w:rPr><w:vanish w:val="0"/></w:rPr></w:style>'
      + '<w:style w:styleId="ParaHidden"><w:rPr><w:vanish/></w:rPr></w:style>'
      + '<w:style w:styleId="NoVanish"><w:rPr><w:b/></w:rPr></w:style>'
      + '<w:style/>',
    )
    const charHidden = `<w:p>${run('<w:t>gone</w:t>', '<w:rPr><w:rStyle w:val="Hidden"/></w:rPr>')}</w:p>`
    expect(bodyLines(charHidden, [styles])).toEqual([])
    const childHidden = `<w:p>${run('<w:t>gone</w:t>', '<w:rPr><w:rStyle w:val="HiddenChild"/></w:rPr>')}</w:p>`
    expect(bodyLines(childHidden, [styles])).toEqual([])
    const childShown = `<w:p>${run('<w:t>shown</w:t>', '<w:rPr><w:rStyle w:val="ShownChild"/></w:rPr>')}</w:p>`
    expect(bodyLines(childShown, [styles])).toEqual(['shown'])
    const paraHidden = paragraph('gone', '<w:pPr><w:pStyle w:val="ParaHidden"/></w:pPr>')
    expect(bodyLines(paraHidden, [styles])).toEqual([])
    const directOverride = `<w:p>${run('<w:t>shown</w:t>', '<w:rPr><w:vanish w:val="0"/></w:rPr>')}</w:p>`
    expect(bodyLines(directOverride, [styles])).toEqual(['shown'])
    const unchanged = paragraph('plain', '<w:pPr><w:pStyle w:val="NoVanish"/></w:pPr>')
    expect(bodyLines(unchanged, [styles])).toEqual(['plain'])
    const defaults = stylesPart('<w:docDefaults><w:rPrDefault><w:rPr><w:vanish/></w:rPr></w:rPrDefault></w:docDefaults>')
    expect(bodyLines(paragraph('gone'), [defaults])).toEqual([])
    const emptyDefaults = stylesPart('<w:docDefaults/><w:docDefaults><w:rPrDefault/></w:docDefaults>'
      + '<w:style w:styleId="Plain"><w:rPr><w:b/></w:rPr></w:style>')
    const plainRun = `<w:p>${run('<w:t>shown</w:t>', '<w:rPr><w:rStyle w:val="Plain"/></w:rPr>')}</w:p>`
    expect(bodyLines(plainRun, [emptyDefaults])).toEqual(['shown'])
  })

  it('reports broken or cyclic style references and fails closed', () => {
    const styles = stylesPart(
      '<w:style w:styleId="CycleA"><w:basedOn w:val="CycleB"/></w:style>'
      + '<w:style w:styleId="CycleB"><w:basedOn w:val="CycleA"/></w:style>'
      + '<w:style w:styleId="Dangling"><w:basedOn w:val="Missing"/></w:style>',
    )
    const missingChar = bodyResult(`<w:p>${run('<w:t>x</w:t>', '<w:rPr><w:rStyle w:val="Nope"/></w:rPr>')}</w:p>`, [styles])
    expect(missingChar.text).toBe('')
    expect(codes(missingChar)).toContain('invalid-reference')
    const cyclic = bodyResult(`<w:p>${run('<w:t>x</w:t>', '<w:rPr><w:rStyle w:val="CycleA"/></w:rPr>')}</w:p>`, [styles])
    expect(cyclic.text).toBe('')
    expect(cyclic.problems[0]?.detail).toContain('cyclic')
    const dangling = bodyResult(`<w:p>${run('<w:t>x</w:t>', '<w:rPr><w:rStyle w:val="Dangling"/></w:rPr>')}</w:p>`, [styles])
    expect(dangling.text).toBe('')
    expect(dangling.problems[0]?.detail).toContain('inherits from undefined style')
  })

  it('includes hidden text only when requested and keeps hidden content out of table cells and headers', () => {
    const hidden = run('<w:t>hidden</w:t>', '<w:rPr><w:vanish/></w:rPr>')
    const visible = run('<w:t>visible</w:t>')
    expect(bodyLines(`<w:p>${visible}${hidden}</w:p>`, [], { includeHidden: true })).toEqual(['visiblehidden'])
    const table = `<w:tbl><w:tr><w:tc><w:p>${visible}${hidden}</w:p></w:tc></w:tr></w:tbl>`
    expect(bodyLines(table)).toEqual(['| visible |'])
    const header = part('word/header1.xml', documentXml(`<w:p>${visible}${hidden}</w:p>`))
    const result = extract([part('word/document.xml', documentXml(paragraph('Body'))), header])
    expect(result.text).toBe('[页眉]\n\nvisible\n\nBody')
  })

  it('lets hidden-only documents surface no-text and hidden forbidden words stay unchecked', () => {
    const hidden = run('<w:t>{{placeholder}}</w:t>', '<w:rPr><w:vanish/></w:rPr>')
    const result = bodyResult(`<w:p>${run('<w:t>公开正文</w:t>')}${hidden}</w:p>`)
    expect(result.text).toBe('公开正文')
    expect(result.problems).toEqual([])
  })
})

describe('F-DOC-082 strict UTF-8 in XML parts and ZIP names', () => {
  it.each([
    ['FF', [0xff]],
    ['truncated Chinese lead bytes', [0xe4, 0xb8]],
    ['overlong encoding', [0xc0, 0xaf]],
  ])('rejects %s instead of inserting replacement characters', (_name, invalid) => {
    const head = CODEC.encode(`${XML_DECL}<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>甲`)
    const tail = CODEC.encode('乙</w:t></w:r></w:p></w:body></w:document>')
    const bytes = new Uint8Array(head.length + invalid.length + tail.length)
    bytes.set(head)
    bytes.set(invalid, head.length)
    bytes.set(tail, head.length + invalid.length)
    const result = extract([{ name: 'word/document.xml', data: bytes }])
    expect(codes(result)).toEqual(['invalid-encoding', 'no-text'])
    expect(result.text).not.toContain('�')
  })

  it('accepts valid CJK, emoji, and a UTF-8 BOM', () => {
    const xml = `${XML_DECL}<w:document xmlns:w="${W}"><w:body>${paragraph('甲😀乙')}</w:body></w:document>`
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...CODEC.encode(xml)])
    const result = extract([{ name: 'word/document.xml', data: bom }])
    expect(result.text).toBe('甲😀乙')
    expect(result.problems).toEqual([])
  })

  it('reports invalid UTF-8 in an auxiliary or header part and keeps other content', () => {
    const badHeader = part('word/header1.xml', new Uint8Array([0xff]))
    const result = extract([part('word/document.xml', documentXml(paragraph('Body'))), badHeader])
    expect(result.text).toBe('Body')
    expect(codes(result)).toEqual(['invalid-encoding'])
    expect(result.problems[0]?.part).toBe('word/header1.xml')
  })
})

describe('F-DOC-100 footnotes and endnotes', () => {
  const footnotesPart = (body: string, root = 'footnotes') =>
    part(`word/${root}.xml`, notesXml(root as 'footnotes' | 'endnotes', body))

  it('projects referenced footnotes and endnotes with inline markers and labeled blocks', () => {
    const body = `<w:p>${run('<w:t>Main claim relies on evidence</w:t>')}`
      + run('<w:footnoteReference w:id="1"/>')
      + run('<w:t>.</w:t>')
      + run('<w:endnoteReference w:id="1"/>')
      + '</w:p>'
    const result = extract([
      part('word/document.xml', documentXml(body)),
      relsPart([['rIdFn', 'footnotes', 'footnotes.xml'], ['rIdEn', 'endnotes', 'endnotes.xml']]),
      footnotesPart(`<w:footnote w:id="1">${paragraph('Footnote cites Exhibit A.')}</w:footnote>`),
      footnotesPart(`<w:endnote w:id="1">${paragraph('Endnote limits the claim.')}</w:endnote>`, 'endnotes'),
    ])
    expect(result.problems).toEqual([])
    expect(result.sections.map(section => section.text)).toEqual([
      'Main claim relies on evidence[脚注 1].[尾注 1]',
      '[脚注]',
      '1. Footnote cites Exhibit A.',
      '[尾注]',
      '1. Endnote limits the claim.',
    ])
  })

  it('skips separators, continuation notices, and orphan definitions', () => {
    const notes = '<w:footnote w:id="-1" w:type="separator"><w:p><w:r><w:t>sep</w:t></w:r></w:p></w:footnote>'
      + '<w:footnote w:id="0" w:type="continuationSeparator"><w:p><w:r><w:t>cont</w:t></w:r></w:p></w:footnote>'
      + '<w:footnote w:id="7" w:type="continuationNotice"><w:p><w:r><w:t>notice</w:t></w:r></w:p></w:footnote>'
      + '<w:footnote w:id="bad">' + paragraph('bad id') + '</w:footnote>'
      + `<w:footnote w:id="9">${paragraph('Orphan note')}</w:footnote>`
      + `<w:footnote w:id="1">${paragraph('Referenced note')}</w:footnote>`
    const body = `<w:p>${run('<w:footnoteReference w:id="1"/>')}</w:p>`
    const result = extract([
      part('word/document.xml', documentXml(body)),
      relsPart([['rIdFn', 'footnotes', 'footnotes.xml']]),
      footnotesPart(notes),
    ])
    expect(result.problems).toEqual([])
    expect(result.sections.map(section => section.text)).toEqual(['[脚注 1]', '[脚注]', '1. Referenced note'])
  })

  it('reuses one number for repeated references and supports notes citing other notes', () => {
    const notes = `<w:footnote w:id="1">${paragraph('Note one')}</w:footnote>`
      + `<w:footnote w:id="2"><w:p><w:r><w:t>First paragraph</w:t></w:r></w:p>${paragraph('Second paragraph')}</w:footnote>`
      + `<w:footnote w:id="3"><w:p>${run('<w:t>Cites </w:t>')}${run('<w:footnoteReference w:id="2"/>')}</w:p></w:footnote>`
    const body = `<w:p>${run('<w:t>A</w:t>')}${run('<w:footnoteReference w:id="1"/>')}`
      + `${run('<w:t>B</w:t>')}${run('<w:footnoteReference w:id="1"/>')}`
      + `${run('<w:t>C</w:t>')}${run('<w:footnoteReference w:id="2"/>')}</w:p>`
    const result = extract([
      part('word/document.xml', documentXml(body)),
      relsPart([['rIdFn', 'footnotes', 'footnotes.xml']]),
      footnotesPart(notes),
    ])
    expect(result.problems).toEqual([])
    expect(result.text).toBe('A[脚注 1]B[脚注 1]C[脚注 2]\n\n[脚注]\n\n1. Note one\n\n2. First paragraph Second paragraph')
    const nested = extract([
      part('word/document.xml', documentXml(`<w:p>${run('<w:footnoteReference w:id="3"/>')}</w:p>`)),
      relsPart([['rIdFn', 'footnotes', 'footnotes.xml']]),
      footnotesPart(notes),
    ])
    expect(nested.sections.map(section => section.text)).toEqual([
      '[脚注 1]',
      '[脚注]',
      '1. Cites [脚注 2]',
      '2. First paragraph Second paragraph',
    ])
  })

  it('reports missing targets, duplicate or external relationships, bad XML, wrong roots, and duplicate ids', () => {
    const body = `<w:p>${run('<w:footnoteReference w:id="1"/>')}</w:p>`
    const base = (relationships: ZipEntryInput, extra: ZipEntryInput[] = []) =>
      extract([part('word/document.xml', documentXml(body)), relationships, ...extra])
    const missingTarget = base(relsPart([['rIdFn', 'footnotes', 'missing.xml']]))
    expect(codes(missingTarget)).toContain('invalid-reference')
    expect(missingTarget.problems.some(problem => problem.detail.includes('is missing'))).toBe(true)
    const duplicateRel = base(relsPart([['rId1', 'footnotes', 'a.xml'], ['rId2', 'footnotes', 'b.xml']]))
    expect(duplicateRel.problems.some(problem => problem.detail.includes('declares 2'))).toBe(true)
    const external = base(relsPart([['rIdFn', 'footnotes', 'a.xml', 'External']]))
    expect(external.problems.some(problem => problem.detail.includes('external resource'))).toBe(true)
    const escape = base(relsPart([['rIdFn', 'footnotes', '../../a.xml']]))
    expect(escape.problems.some(problem => problem.detail.includes('escapes the package'))).toBe(true)
    const badXml = base(relsPart([['rIdFn', 'footnotes', 'footnotes.xml']]), [part('word/footnotes.xml', '<w:footnotes>')])
    expect(codes(badXml)).toContain('malformed-xml')
    const wrongRoot = base(relsPart([['rIdFn', 'footnotes', 'footnotes.xml']]), [
      part('word/footnotes.xml', `<w:footnotes xmlns:w="urn:other">${paragraph('x')}</w:footnotes>`),
    ])
    expect(codes(wrongRoot)).toContain('invalid-structure')
    const duplicateId = base(relsPart([['rIdFn', 'footnotes', 'footnotes.xml']]), [
      footnotesPart(`<w:footnote w:id="1">${paragraph('First definition')}</w:footnote>`
        + `<w:footnote w:id="1">${paragraph('Second definition')}</w:footnote>`),
    ])
    expect(codes(duplicateId)).toContain('invalid-reference')
    expect(duplicateId.text).toContain('1. First definition')
    const missingId = base(relsPart([['rIdFn', 'footnotes', 'footnotes.xml']]), [
      footnotesPart(`<w:footnote w:id="1">${paragraph('Note')}</w:footnote>`),
      part('word/document.xml', documentXml(`<w:p>${run('<w:footnoteReference/>')}</w:p>`)),
    ])
    expect(missingId.problems.some(problem => problem.detail.includes('reference id "" is not defined'))).toBe(true)
  })

  it('omits the note line when a referenced note is empty', () => {
    const result = extract([
      part('word/document.xml', documentXml(`<w:p>${run('<w:footnoteReference w:id="1"/>')}</w:p>`)),
      relsPart([['rIdFn', 'footnotes', 'footnotes.xml']]),
      part('word/footnotes.xml', notesXml('footnotes', '<w:footnote w:id="1"/>')),
    ])
    expect(result.problems).toEqual([])
    expect(result.sections.map(section => section.text)).toEqual(['[脚注 1]', '[脚注]'])
  })

  it('reports missing note relationships only as references require them', () => {
    const result = bodyResult(`<w:p>${run('<w:t>No refs</w:t>')}</w:p>`)
    expect(result.problems).toEqual([])
    const unreferenced = extract([
      part('word/document.xml', documentXml(paragraph('Body'))),
      relsPart([['rIdEn', 'endnotes', 'endnotes.xml']]),
      footnotesPart(`<w:endnote w:id="1">${paragraph('Endnote')}</w:endnote>`, 'endnotes'),
    ])
    expect(unreferenced.text).toBe('Body')
    expect(unreferenced.problems).toEqual([])
  })
})

describe('F-DOC-102 Office Math linear projection', () => {
  const mathText = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`
  const body = (inner: string) => `<w:p>${inner}</w:p>`

  it('keeps inline and display formulas, fractions, and operators in order', () => {
    const inline = body(
      `${run('<w:t>Energy: </w:t>')}<m:oMath>${mathText('1')}`
      + `<m:f><m:num>${mathText('1')}</m:num><m:den>${mathText('2')}</m:den></m:f>${mathText('+x')}</m:oMath>`
      + run('<w:t>.</w:t>'),
    )
    expect(bodyLines(inline)).toEqual(['Energy: 1(1)/(2)+x.'])
    const display = body(`<m:oMathPara><m:oMath>${mathText('x&lt;y')}</m:oMath></m:oMathPara>`)
    const result = bodyResult(display)
    expect(result.text).toBe('x<y')
    expect(result.problems).toEqual([])
  })

  it.each([
    ['fraction', `<m:f><m:num>${mathText('a')}</m:num><m:den>${mathText('b')}</m:den></m:f>`, '(a)/(b)'],
    ['superscript', `<m:sSup><m:e>${mathText('x')}</m:e><m:sup>${mathText('2')}</m:sup></m:sSup>`, 'x^(2)'],
    ['subscript', `<m:sSub><m:e>${mathText('x')}</m:e><m:sub>${mathText('i')}</m:sub></m:sSub>`, 'x_(i)'],
    ['sub-superscript', `<m:sSubSup><m:e>${mathText('x')}</m:e><m:sub>${mathText('i')}</m:sub><m:sup>${mathText('n')}</m:sup></m:sSubSup>`, 'x_(i)^(n)'],
    ['radical', `<m:rad><m:deg/><m:e>${mathText('x')}</m:e></m:rad>`, '√(x)'],
    ['degree radical', `<m:rad><m:deg>${mathText('3')}</m:deg><m:e>${mathText('x')}</m:e></m:rad>`, '√[3](x)'],
    ['delimiter', `<m:d><m:e>${mathText('x')}</m:e></m:d>`, '(x)'],
    ['function', `<m:func><m:fName>${mathText('sin')}</m:fName><m:e>${mathText('x')}</m:e></m:func>`, 'sin(x)'],
    ['lower limit', `<m:limLow><m:e>${mathText('x')}</m:e><m:lim>${mathText('y')}</m:lim></m:limLow>`, 'x_(y)'],
    ['upper limit', `<m:limUpp><m:e>${mathText('x')}</m:e><m:lim>${mathText('y')}</m:lim></m:limUpp>`, 'x^(y)'],
    ['matrix', `<m:m><m:mr><m:e>${mathText('a')}</m:e><m:e>${mathText('b')}</m:e></m:mr>`
      + `<m:mr><m:e>${mathText('c')}</m:e><m:e>${mathText('d')}</m:e></m:mr></m:m>`, '[a, b; c, d]'],
  ])('linearizes %s', (_name, formula, expected) => {
    expect(bodyLines(body(`<m:oMath>${formula}</m:oMath>`))).toEqual([expected])
  })

  it('supports custom delimiter characters and n-ary signs with optional limits', () => {
    const custom = '<m:d><m:dPr><m:begChr m:val="["/><m:endChr w:val="]"/></m:dPr>'
      + `<m:e>${mathText('a')}</m:e><m:e>${mathText('b')}</m:e></m:d>`
    expect(bodyLines(body(`<m:oMath>${custom}</m:oMath>`))).toEqual(['[a, b]'])
    const fallback = `<m:d><m:dPr><m:begChr/><m:endChr/></m:dPr><m:e>${mathText('x')}</m:e></m:d>`
    expect(bodyLines(body(`<m:oMath>${fallback}</m:oMath>`))).toEqual(['(x)'])
    const nary = `<m:nary><m:naryPr><m:chr m:val="∑"/></m:naryPr><m:sub>${mathText('i')}</m:sub>`
      + `<m:sup>${mathText('n')}</m:sup><m:e>${mathText('x')}</m:e></m:nary>`
    expect(bodyLines(body(`<m:oMath>${nary}</m:oMath>`))).toEqual(['∑_(i)^(n)(x)'])
    const bare = `<m:nary><m:naryPr><m:chr/></m:naryPr><m:sub/><m:sup/><m:e>${mathText('x')}</m:e></m:nary>`
    expect(bodyLines(body(`<m:oMath>${bare}</m:oMath>`))).toEqual(['∫(x)'])
    const defaultNary = `<m:nary><m:e>${mathText('x')}</m:e></m:nary>`
    expect(bodyLines(body(`<m:oMath>${defaultNary}</m:oMath>`))).toEqual(['∫(x)'])
  })

  it('falls back through unknown containers and skips deleted math content', () => {
    const boxed = `<m:box><m:e>${mathText('z')}</m:e></m:box>`
    expect(bodyLines(body(`<m:oMath>${boxed}</m:oMath>`))).toEqual(['z'])
    const mixed = `<m:oMath><w:del>${mathText('gone')}</w:del><w:moveFrom>${mathText('moved')}</w:moveFrom>`
      + `<w:rPr><w:b/></w:rPr><w:ins>${mathText('ok')}</w:ins></m:oMath>`
    expect(bodyLines(body(mixed))).toEqual(['ok'])
    const empty = '<m:oMath><m:f/><m:m/></m:oMath>'
    expect(bodyLines(body(empty))).toEqual(['()/()[]'])
  })

  it('uses custom prefixes and Markup Compatibility branches inside formulas', () => {
    const custom = `<w:p><mm:oMath xmlns:mm="${M}"><mm:r><mm:t xmlns:mm="${M}">y</mm:t></mm:r></mm:oMath></w:p>`
    expect(bodyLines(custom)).toEqual(['y'])
    const compat = '<m:oMath><mc:AlternateContent>'
      + '<mc:Choice Requires="w"><m:r><m:t>chosen</m:t></m:r></mc:Choice>'
      + '<mc:Fallback><m:r><m:t>fallback</m:t></m:r></mc:Fallback>'
      + '</mc:AlternateContent></m:oMath>'
    expect(bodyLines(body(compat))).toEqual(['chosen'])
    const missing = '<m:oMath><m:func/><m:limLow/><m:limUpp/></m:oMath>'
    expect(bodyLines(body(missing))).toEqual(['()_()^()'])
  })

  it('supports empty matrix rows and missing fraction/script operands', () => {
    expect(bodyLines(body('<m:oMath><m:m/></m:oMath>'))).toEqual(['[]'])
    expect(bodyLines(body('<m:oMath><m:sSup/><m:sSub/></m:oMath>'))).toEqual(['^()_()'])
  })
})

describe('F-DOC-105 table grid projection', () => {
  const cell = (text: string, props = '') => `<w:tc>${props}<w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`
  const grid3 = '<w:tblGrid><w:gridCol/><w:gridCol/><w:gridCol/></w:tblGrid>'

  it('aligns spanned cells and gridBefore offsets onto logical columns', () => {
    const table = `<w:tbl>${grid3}`
      + '<w:tr><w:tc><w:tcPr><w:gridSpan w:val="3"/></w:tcPr><w:p><w:r><w:t>Patent Parameters</w:t></w:r></w:p></w:tc></w:tr>'
      + `<w:tr>${cell('Country')}${cell('Deadline')}${cell('Fee')}</w:tr>`
      + `<w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>Total</w:t></w:r></w:p></w:tc>${cell('1200')}</w:tr>`
      + `<w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr>${cell('Unassigned')}${cell('300')}</w:tr>`
      + '</w:tbl>'
    const result = bodyResult(table)
    expect(result.problems).toEqual([])
    expect(result.sections.map(section => section.text)).toEqual([
      '| Patent Parameters |  |  |',
      '| Country | Deadline | Fee |',
      '| Total |  | 1200 |',
      '|  | Unassigned | 300 |',
    ])
  })

  it('pads gridAfter cells and derives columns when no grid is declared', () => {
    const trailing = `<w:tbl>${grid3}<w:tr><w:trPr><w:gridAfter w:val="2"/></w:trPr>${cell('A')}</w:tr></w:tbl>`
    expect(bodyLines(trailing)).toEqual(['| A |  |  |'])
    const derived = '<w:tbl>'
      + `<w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc>${cell('B')}</w:tr>`
      + `<w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr>${cell('C')}</w:tr>`
      + '</w:tbl>'
    expect(bodyLines(derived)).toEqual(['| A |  | B |', '|  | C |  |'])
  })

  it('marks vertical merge continuations with a stable continuation cell', () => {
    const merge = (val?: string) => `<w:tc><w:tcPr><w:vMerge${val === undefined ? '' : ` w:val="${val}"`}/></w:tcPr>`
      + '<w:p><w:r><w:t>text</w:t></w:r></w:p></w:tc>'
    const table = '<w:tbl><w:tblGrid><w:gridCol/><w:gridCol/></w:tblGrid>'
      + `<w:tr>${merge('restart')}${cell('A')}</w:tr>`
      + `<w:tr>${merge()}${cell('B')}</w:tr>`
      + `<w:tr>${merge('continue')}${cell('C')}</w:tr>`
      + '</w:tbl>'
    expect(bodyLines(table)).toEqual(['| text | A |', '| ^ | B |', '| ^ | C |'])
  })

  it('accepts missing or invalid gridBefore and gridAfter attributes as zero offsets', () => {
    const table = '<w:tbl><w:tblGrid><w:gridCol/></w:tblGrid>'
      + `<w:tr><w:trPr><w:gridBefore/><w:gridAfter w:val="x"/></w:trPr>${cell('A')}</w:tr>`
      + `<w:tr>${cell('B')}</w:tr>`
      + '</w:tbl>'
    const result = bodyResult(table)
    expect(result.problems).toEqual([])
    expect(result.sections.map(section => section.text)).toEqual(['| A |', '| B |'])
  })

  it('reports invalid spans, cell overflow, gridBefore overflow, and row-width overflow', () => {
    const invalidSpan = '<w:tbl><w:tblGrid><w:gridCol/><w:gridCol/></w:tblGrid>'
      + `<w:tr><w:tc><w:tcPr><w:gridSpan w:val="0"/></w:tcPr><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc>${cell('B')}</w:tr>`
      + '</w:tbl>'
    const invalid = bodyResult(invalidSpan)
    expect(codes(invalid)).toContain('invalid-structure')
    expect(invalid.problems[0]?.detail).toContain('gridSpan "0"')
    expect(invalid.text).toBe('| A | B |')
    const overflow = '<w:tbl><w:tblGrid><w:gridCol/><w:gridCol/></w:tblGrid>'
      + '<w:tr><w:tc><w:tcPr><w:gridSpan w:val="3"/></w:tcPr><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr>'
      + '</w:tbl>'
    const overflowProblems = bodyResult(overflow).problems.map(problem => problem.detail)
    expect(overflowProblems.some(detail => detail.includes('cell span exceeds'))).toBe(true)
    expect(overflowProblems.some(detail => detail.includes('row is wider'))).toBe(true)
    const before = '<w:tbl><w:tblGrid><w:gridCol/><w:gridCol/></w:tblGrid>'
      + `<w:tr><w:trPr><w:gridBefore w:val="4"/></w:trPr>${cell('A')}</w:tr>`
      + '</w:tbl>'
    expect(bodyResult(before).problems.some(problem => problem.detail.includes('gridBefore 4 exceeds'))).toBe(true)
    const width = '<w:tbl><w:tblGrid><w:gridCol/><w:gridCol/></w:tblGrid>'
      + `<w:tr><w:trPr><w:gridBefore w:val="1"/><w:gridAfter w:val="2"/></w:trPr>${cell('A')}</w:tr>`
      + '</w:tbl>'
    const widthProblems = bodyResult(width).problems.map(problem => problem.detail)
    expect(widthProblems.some(detail => detail.includes('row is wider'))).toBe(true)
    expect(widthProblems.some(detail => detail.includes('cell span exceeds'))).toBe(false)
  })
})

describe('F-DOC-107 numbering prefixes', () => {
  const abstract = (id: string, levels: string) => `<w:abstractNum w:abstractNumId="${id}">${levels}</w:abstractNum>`
  const num = (id: string, abstractId: string, extra = '') =>
    `<w:num w:numId="${id}"><w:abstractNumId w:val="${abstractId}"/>${extra}</w:num>`
  const numbered = (text: string, numId: string, ilvl?: string, extraProps = '') =>
    `<w:p><w:pPr><w:numPr>${ilvl === undefined ? '' : `<w:ilvl w:val="${ilvl}"/>`}<w:numId w:val="${numId}"/></w:numPr>${extraProps}</w:pPr>`
    + `<w:r><w:t>${text}</w:t></w:r></w:p>`
  const basicNumbering = numberingXml(
    abstract('0',
      '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:suff w:val="space"/></w:lvl>'
      + '<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1.%2"/><w:suff w:val="space"/></w:lvl>')
    + abstract('1', '<w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="&#xF0B7;"/><w:suff w:val="tab"/></w:lvl>')
    + num('1', '0') + num('2', '1'),
  )

  it('renders decimal, bullet, and plain paragraphs in document order', () => {
    const body = numbered('First clause', '1', '0') + numbered('Second clause', '1', '0')
      + numbered('Sub clause', '1', '1') + numbered('Bullet clause', '2', '0') + paragraph('Plain closing paragraph')
    const result = bodyResult(body, [part('word/numbering.xml', basicNumbering)])
    expect(result.problems).toEqual([])
    expect(result.sections.map(section => section.text)).toEqual([
      '1. First clause',
      '2. Second clause',
      '2.1 Sub clause',
      '• Bullet clause',
      'Plain closing paragraph',
    ])
  })

  it('resets deeper counters and restarts from the level start', () => {
    const body = numbered('Top', '1', '0') + numbered('Sub', '1', '1') + numbered('Next', '1', '0')
      + numbered('Sub two', '1', '1') + numbered('Sub three', '1', '1')
    expect(bodyLines(body, [part('word/numbering.xml', basicNumbering)])).toEqual([
      '1. Top',
      '1.1 Sub',
      '2. Next',
      '2.1 Sub two',
      '2.2 Sub three',
    ])
  })

  it('renders every supported number format and non-positive counter fallback', () => {
    const formats = numberingXml(
      abstract('0',
        '<w:lvl w:ilvl="0"><w:start w:val="27"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%1."/></w:lvl>'
        + '<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="upperLetter"/><w:lvlText w:val="%2."/></w:lvl>'
        + '<w:lvl w:ilvl="2"><w:start w:val="4"/><w:numFmt w:val="lowerRoman"/><w:lvlText w:val="%3."/></w:lvl>'
        + '<w:lvl w:ilvl="3"><w:start w:val="9"/><w:numFmt w:val="upperRoman"/><w:lvlText w:val="%4."/></w:lvl>'
        + '<w:lvl w:ilvl="4"><w:start w:val="1"/><w:numFmt w:val="none"/><w:lvlText w:val="%5."/></w:lvl>'
        + '<w:lvl w:ilvl="5"><w:start w:val="0"/><w:numFmt w:val="lowerRoman"/><w:lvlText w:val="%6."/></w:lvl>')
      + num('1', '0'),
    )
    const body = numbered('Letter', '1', '0') + numbered('Upper', '1', '1') + numbered('Roman', '1', '2')
      + numbered('UpperRoman', '1', '3') + numbered('None', '1', '4') + numbered('Zero', '1', '5')
    expect(bodyLines(body, [part('word/numbering.xml', formats)])).toEqual([
      'aa. Letter',
      'A. Upper',
      'iv. Roman',
      'IX. UpperRoman',
      'None',
      '0. Zero',
    ])
  })

  it('renders bullet variants, suffix nothing, and referenced bullet/none levels', () => {
    const bullets = numberingXml(
      abstract('0',
        '<w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val=""/></w:lvl>'
        + '<w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/><w:lvlText w:val="o"/><w:suff w:val="nothing"/></w:lvl>'
        + '<w:lvl w:ilvl="2"><w:numFmt w:val="bullet"/><w:lvlText w:val="&#xF0B7;"/><w:suff w:val="nothing"/></w:lvl>')
      + abstract('1',
        '<w:lvl w:ilvl="0"><w:numFmt w:val="none"/><w:lvlText w:val=""/></w:lvl>'
        + '<w:lvl w:ilvl="1"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1%2."/></w:lvl>')
      + abstract('2',
        '<w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl>'
        + '<w:lvl w:ilvl="1"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1%2."/></w:lvl>')
      + num('1', '0') + num('2', '1') + num('3', '2'),
    )
    const body = numbered('Default bullet', '1', '0') + numbered('Literal bullet', '1', '1')
      + numbered('Pua bullet', '1', '2') + numbered('None ref', '2', '1') + numbered('Bullet ref', '3', '1')
    expect(bodyLines(body, [part('word/numbering.xml', bullets)])).toEqual([
      '• Default bullet',
      'oLiteral bullet',
      '•Pua bullet',
      '1. None ref',
      '1. Bullet ref',
    ])
  })

  it('applies startOverride and full level overrides', () => {
    const overrides = numberingXml(
      abstract('0',
        '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>'
        + '<w:lvl w:ilvl="1"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1.%2"/></w:lvl>')
      + num('1', '0', '<w:lvlOverride w:ilvl="0"><w:startOverride w:val="5"/></w:lvlOverride>')
      + num('2', '0', '<w:lvlOverride w:ilvl="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="upperLetter"/><w:lvlText w:val="%1."/></w:lvl></w:lvlOverride>')
      + num('3', '0', '<w:lvlOverride w:ilvl="0"><w:startOverride/></w:lvlOverride>'),
    )
    const body = numbered('Five', '1', '0') + numbered('Six', '1', '0') + numbered('Letter', '2', '0')
      + numbered('Zero override', '3', '0')
    expect(bodyLines(body, [part('word/numbering.xml', overrides)])).toEqual([
      '5. Five',
      '6. Six',
      'A. Letter',
      '0. Zero override',
    ])
  })

  it('parses defaulted and malformed numbering definitions without crashing', () => {
    const messy = numberingXml(
      '<w:abstractNum><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>'
      + abstract('0',
        '<w:lvl/>'
        + '<w:lvl w:ilvl="x"/>'
        + '<w:lvl w:ilvl="1"/>'
        + '<w:lvl w:ilvl="0"><w:numFmt/><w:start w:val="x"/><w:lvlText/><w:suff/></w:lvl>')
      + '<w:num><w:abstractNumId w:val="0"/></w:num>'
      + '<w:num w:numId="9"/>'
      + num('1', '0',
        '<w:lvlOverride/>'
        + '<w:lvlOverride w:ilvl="x"/>'
        + '<w:lvlOverride w:ilvl="0"><w:lvl/></w:lvlOverride>'),
    )
    const result = bodyResult(numbered('Defaulted', '1', '0') + numbered('Second', '1', '1'), [part('word/numbering.xml', messy)])
    expect(result.text).toBe('Defaulted\n\nSecond')
    expect(result.problems).toEqual([])
  })

  it('renders a non-bullet level with no suffix directly against its text', () => {
    const numbering = numberingXml(
      abstract('0', '<w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:suff w:val="nothing"/></w:lvl>')
      + num('1', '0'),
    )
    expect(bodyLines(numbered('Item', '1', '0'), [part('word/numbering.xml', numbering)])).toEqual(['1.Item'])
  })

  it('inherits numbering from paragraph styles and direct overrides cancel or replace it', () => {
    const styles = stylesPart(
      '<w:style w:styleId="List"><w:pPr><w:numPr><w:numId w:val="1"/><w:ilvl w:val="0"/></w:numPr></w:pPr></w:style>'
      + '<w:style w:styleId="ListChild"><w:basedOn w:val="List"/></w:style>'
      + '<w:style w:styleId="ListOverride"><w:basedOn w:val="List"/><w:pPr><w:numPr><w:numId w:val="2"/><w:ilvl w:val="1"/></w:numPr></w:pPr></w:style>'
      + '<w:style w:styleId="ListCancelled"><w:basedOn w:val="List"/><w:pPr><w:numPr><w:numId w:val="0"/></w:numPr></w:pPr></w:style>'
      + '<w:style w:styleId="NoList"><w:pPr/></w:style>'
      + '<w:style w:styleId="ListBadLevel"><w:pPr><w:numPr><w:numId w:val="1"/><w:ilvl w:val="x"/></w:numPr></w:pPr></w:style>')
    const body = paragraph('From style', '<w:pPr><w:pStyle w:val="List"/></w:pPr>')
      + paragraph('From child', '<w:pPr><w:pStyle w:val="ListChild"/></w:pPr>')
      + paragraph('Override level', '<w:pPr><w:pStyle w:val="ListOverride"/></w:pPr>')
      + paragraph('Cancelled', '<w:pPr><w:pStyle w:val="ListCancelled"/></w:pPr>')
      + paragraph('No list', '<w:pPr><w:pStyle w:val="NoList"/></w:pPr>')
      + paragraph('Direct cancel', '<w:pPr><w:pStyle w:val="List"/><w:numPr><w:numId w:val="0"/></w:numPr></w:pPr>')
      + paragraph('Direct override', '<w:pPr><w:pStyle w:val="List"/><w:numPr><w:numId w:val="2"/></w:numPr></w:pPr>')
      + paragraph('Bad level', '<w:pPr><w:pStyle w:val="ListBadLevel"/></w:pPr>')
      + paragraph('Direct only level', '<w:pPr><w:pStyle w:val="List"/><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr>')
    const styleNumbering = numberingXml(
      abstract('0',
        '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>'
        + '<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1.%2"/></w:lvl>')
      + num('1', '0') + num('2', '0'),
    )
    const result = bodyResult(body, [part('word/numbering.xml', styleNumbering), styles])
    expect(result.problems).toEqual([])
    expect(result.sections.map(section => section.text)).toEqual([
      '1. From style',
      '2. From child',
      '1.1 Override level',
      'Cancelled',
      'No list',
      'Direct cancel',
      '1. Direct override',
      '3. Bad level',
      '4. Direct only level',
    ])
  })

  it('reports broken style inheritance for numbering and missing numbering definitions', () => {
    const styles = stylesPart('<w:style w:styleId="Broken"><w:basedOn w:val="Missing"/></w:style>')
    const broken = bodyResult(paragraph('Broken', '<w:pPr><w:pStyle w:val="Broken"/></w:pPr>'), [
      part('word/numbering.xml', basicNumbering),
      styles,
    ])
    expect(broken.text).toBe('')
    expect(codes(broken)).toContain('invalid-reference')
    const missingPart = bodyResult(numbered('No part', '1', '0'))
    expect(missingPart.text).toBe('No part')
    expect(missingPart.problems).toHaveLength(1)
    expect(missingPart.problems[0]?.code).toBe('invalid-reference')
    expect(missingPart.problems[0]?.detail).toContain('no numbering definitions')
    const malformed = bodyResult(numbered('Bad part', '1', '0'), [part('word/numbering.xml', '<w:numbering>')])
    expect(codes(malformed)).toContain('malformed-xml')
    expect(codes(malformed)).toContain('invalid-reference')
    const unknownId = bodyResult(numbered('Unknown id', '9', '0'), [part('word/numbering.xml', basicNumbering)])
    expect(unknownId.text).toBe('Unknown id')
    expect(unknownId.problems[0]?.detail).toContain('numbering id "9" is not defined')
    const noLevel = bodyResult(numbered('No level', '1', '5'), [part('word/numbering.xml', basicNumbering)])
    expect(noLevel.text).toBe('No level')
    expect(noLevel.problems[0]?.detail).toContain('has no level 5')
    const missingAbstract = numberingXml(num('4', '99'))
    const unresolved = bodyResult(numbered('Missing abstract', '4', '0'), [part('word/numbering.xml', missingAbstract)])
    expect(unresolved.problems[0]?.detail).toContain('has no level 0')
    const missingRef = numberingXml(abstract('0', '<w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1.%2"/></w:lvl>')
      + num('1', '0'))
    const refProblem = bodyResult(numbered('Missing level ref', '1', '0'), [part('word/numbering.xml', missingRef)])
    expect(refProblem.problems[0]?.detail).toContain('references missing level 1')
    expect(refProblem.text).toBe('1.1 Missing level ref')
  })

  it('keeps numbering counters per story and applies prefixes inside tables and headers', () => {
    const header = part('word/header1.xml', documentXml(numbered('Header item', '1', '0')))
    const cell = '<w:tc><w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>'
      + '<w:r><w:t>Cell item</w:t></w:r></w:p></w:tc>'
    const body = `<w:tbl><w:tr>${cell}</w:tr></w:tbl>` + numbered('Body item', '1', '0')
    const result = extract([
      part('word/document.xml', documentXml(body)),
      part('word/numbering.xml', basicNumbering),
      header,
    ])
    expect(result.problems).toEqual([])
    expect(result.sections.map(section => section.text)).toEqual([
      '[页眉]', '1. Header item', '| 1. Cell item |', '2. Body item',
    ])
  })

  it('cancels numbering on paragraphs with numId zero and inherits direct ilvl defaults', () => {
    const result = bodyResult(
      numbered('Cancel', '0', '1') + numbered('No ilvl', '1') + numbered('Invalid ilvl', '1', 'x'),
      [part('word/numbering.xml', basicNumbering)],
    )
    expect(result.problems).toEqual([])
    expect(result.text).toBe('Cancel\n\n1. No ilvl\n\n2. Invalid ilvl')
  })
})

describe('malformed auxiliary parts', () => {
  it('reports malformed relationships and styles XML while keeping the body projection', () => {
    const rels = extract([
      part('word/document.xml', documentXml(paragraph('Body'))),
      part('word/_rels/document.xml.rels', '<Relationships>'),
    ])
    expect(rels.text).toBe('Body')
    expect(rels.problems).toEqual([expect.objectContaining({
      code: 'malformed-xml', part: 'word/_rels/document.xml.rels',
    })])
    const styles = extract([
      part('word/document.xml', documentXml(paragraph('Body'))),
      part('word/styles.xml', '<w:styles>'),
    ])
    expect(styles.text).toBe('Body')
    expect(styles.problems).toEqual([expect.objectContaining({
      code: 'malformed-xml', part: 'word/styles.xml',
    })])
  })
})

describe('F-DOC-155 altChunk embedded content', () => {
  const altChunkBody = (r = 'rId1') => paragraph('Before') + `<w:altChunk r:id="${r}"/>` + paragraph('After')
  const chunkPackage = (target: string, content: string | Uint8Array, body = altChunkBody()) => extract([
    part('word/document.xml', documentXml(body)),
    relsPart([['rId1', 'aFChunk', target]]),
    part(`word/${target}`, content),
  ])

  it('projects visible HTML text at its block position and ignores markup-only text', () => {
    const html = '<html><head><title>HeadTitle</title></head><body><!-- hidden comment -->'
      + '<p>Visible &amp; &lt;ok&gt; &#65; &nbsp;x</p>'
      + '<script>script word</script><style>.cls{color:red}</style>'
      + '<template><p>template text</p></template>'
      + '<p class="attrword">Second</p></body></html>'
    const result = chunkPackage('afchunk.html', html)
    expect(result.problems).toEqual([])
    expect(result.sections.map(section => section.text)).toEqual([
      'Before',
      'Visible & <ok> A x',
      'Second',
      'After',
    ])
  })

  it('projects RTF, plain-text, and .htm altChunks', () => {
    const rtf = '{\\rtf1{\\fonttbl{\\f0 Arial;}}Hello \\b bold\\b0\\par Second \\i italic\\i0  end}'
    expect(chunkPackage('chunk.rtf', rtf).sections.map(section => section.text))
      .toEqual(['Before', 'Hello bold', 'Second italic end', 'After'])
    expect(chunkPackage('chunk.txt', 'line one\r\nline two\rline three\nline four').sections.map(section => section.text))
      .toEqual(['Before', 'line one', 'line two', 'line three', 'line four', 'After'])
    expect(chunkPackage('CHUNK.HTM', '<p>Upper extension</p>').sections.map(section => section.text))
      .toEqual(['Before', 'Upper extension', 'After'])
  })

  it('reuses a decoded chunk on repeated references and dedups identical failures', () => {
    const twice = paragraph('Before') + '<w:altChunk r:id="rId1"/><w:altChunk r:id="rId1"/>' + paragraph('After')
    const result = chunkPackage('chunk.txt', 'shared text', twice)
    expect(result.problems).toEqual([])
    expect(result.sections.map(section => section.text)).toEqual(['Before', 'shared text', 'shared text', 'After'])
    const unsupported = chunkPackage('chunk.bin', 'data', paragraph('Before') + '<w:altChunk r:id="rId1"/><w:altChunk r:id="rId1"/>')
    expect(unsupported.problems).toHaveLength(1)
    expect(codes(unsupported)).toEqual(['unsupported-content'])
  })

  it('reports missing, invalid, external, wrong-kind, escaping, and absent targets', () => {
    const body = altChunkBody()
    const withRels = (rels: ZipEntryInput, extras: ZipEntryInput[] = []) =>
      extract([part('word/document.xml', documentXml(body)), rels, ...extras])
    const missingId = bodyResult('<w:altChunk/>')
    expect(missingId.problems[0]?.detail).toContain('relationship "" is not defined')
    const unknownId = bodyResult('<w:altChunk r:id="rId9"/>')
    expect(unknownId.problems[0]?.detail).toContain('relationship "rId9" is not defined')
    const external = withRels(relsPart([['rId1', 'aFChunk', 'chunk.txt', 'External']]), [part('word/chunk.txt', 'x')])
    expect(external.problems[0]?.detail).toContain('external or has type')
    const wrongKind = withRels(relsPart([['rId1', 'image', 'chunk.txt']]), [part('word/chunk.txt', 'x')])
    expect(wrongKind.problems[0]?.detail).toContain('has type "image"')
    const escape = withRels(relsPart([['rId1', 'aFChunk', '../../chunk.txt']]), [part('word/chunk.txt', 'x')])
    expect(escape.problems[0]?.detail).toContain('escapes the package')
    const missingEntry = withRels(relsPart([['rId1', 'aFChunk', 'missing.txt']]))
    expect(missingEntry.problems[0]?.detail).toContain('is missing')
    const badEncoding = chunkPackage('chunk.txt', new Uint8Array([0xff]))
    expect(codes(badEncoding)).toEqual(['invalid-encoding'])
    const unsupported = chunkPackage('chunk.bin', 'x')
    expect(unsupported.problems[0]?.detail).toContain('altChunk format ".bin" is not supported')
  })
})
