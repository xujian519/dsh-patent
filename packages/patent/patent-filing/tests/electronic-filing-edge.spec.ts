import { createHash } from 'node:crypto'
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import type { SpecDraft } from '@deepseek-ai/dsh-patent-core'
import type { ElectronicDeliveryReport } from '@deepseek-ai/dsh-patent-filing'
import { validateJsonSchemaValue, type JsonSchemaNode } from '@deepseek-ai/dsh-tools'
import { childElements, decodeXmlBytes, elementText, firstChildElement, inlineText, parseXmlDocument } from '../src/filing/electronic/xml.ts'
import { verifyElectronicFilingPackage } from '../src/filing/electronic/compare.ts'
import { ELECTRONIC_PACKAGE_LIMITS, readPackageEntryFile } from '../src/filing/electronic/package.ts'
import {
  buildElectronicDeliveryReport,
  renderElectronicDeliveryReport,
} from '../src/filing/electronic/delivery-report.ts'
import { createVerifyPatentElectronicDeliveryTool } from '../src/tool/verify-patent-electronic-delivery.ts'
import { inspectImageBytes } from '../src/filing/image-digest.ts'
import { parseRequestBook } from '../src/filing/electronic/parse-books.ts'
import { createPythonImageComparator } from '../src/filing/electronic/python-image-compare.ts'
import { fakeSubprocess, stdoutHandle } from './helpers.ts'
import { fixtureDocx } from './docx-fixture.ts'

const temporary: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-elec-edge-'))
  temporary.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCAAPAAoDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD0CiiigD//2Q==', 'base64')

const META = { caseNumber: 'CN', title: '一种装置', applicant: 'a', inventor: 'b', agent: 'c', date: '2026-12-19' }

function draftOf(overrides: Partial<SpecDraft> = {}): SpecDraft {
  return {
    meta: { ...META },
    claims: ['一种装置，其特征在于，包括本体。'],
    abstract: ['本发明公开一种装置。'],
    figureFiles: [],
    sections: {
      technicalField: [{ kind: 'paragraph', text: '本发明涉及装置领域。' }],
      background: [{ kind: 'paragraph', text: '现有装置存在不足。' }],
      summary: [{ kind: 'paragraph', text: '本发明提供一种装置。' }],
      drawingDescriptions: [],
      embodiment: [{ kind: 'paragraph', text: '实施例包括本体。' }],
    },
    ...overrides,
  }
}

function book(inner: string, attrs = 'lang="zh" country="CN"', doctype = true): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n${doctype ? '<!DOCTYPE cn-application-body SYSTEM "/dtdandxsl/cn-application-body-20080416.dtd">\n' : ''}<cn-application-body ${attrs}>\n${inner}\n</cn-application-body>`
}

function writePackage(files: Record<string, string | Uint8Array>): string {
  const dir = tempDir()
  for (const [name, content] of Object.entries(files)) {
    const full = join(dir, name)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, content)
  }
  return dir
}

function figurelessFiles(): Record<string, string> {
  return {
    '100001/100001.xml': book('<cn-claims><claim num="1"><claim-text>一种装置，其特征在于，包括本体。</claim-text></claim></cn-claims>'),
    '100002/100002.xml': book(`<description><invention-title>一种装置</invention-title>
      <technical-field><heading>技术领域</heading><p num="0001" Italic="0">本发明涉及装置领域。</p></technical-field>
      <background-art><heading>背景技术</heading><p num="0002" Italic="0">现有装置存在不足。</p></background-art>
      <disclosure><heading>发明内容</heading><p num="0003" Italic="0">本发明提供一种装置。</p></disclosure>
      <mode-for-invention><heading>具体实施方式</heading><p num="0004" Italic="0">实施例包括本体。</p></mode-for-invention>
      </description>`),
    '100004/100004.xml': book('<cn-abstract><p num="0001" Italic="0">本发明公开一种装置。</p></cn-abstract>'),
  }
}

describe('XML parser edge branches', () => {
  it('decodes all named and numeric entities and handles BOM', () => {
    const doc = parseXmlDocument('\ufeff<r a="&amp;&lt;&gt;&quot;&apos;&#65;&#x42;">&amp;&lt;&gt;&quot;&apos;&#65;&#x42;</r>')
    expect(doc.root.attributes['a']).toBe('&<>"\'AB')
    expect(elementText(doc.root)).toBe('&<>"\'AB')
  })

  it('decodes XML bytes from UTF-16 BOMs and stops header scanning at NUL bytes', () => {
    const text = '<?xml version="1.0"?><r>图</r>'
    const le = new Uint8Array(2 + text.length * 2)
    le[0] = 0xff
    le[1] = 0xfe
    for (const [index, char] of Array.from(text).entries()) {
      const code = char.charCodeAt(0)
      le[2 + index * 2] = code & 0xff
      le[3 + index * 2] = code >> 8
    }
    const be = new Uint8Array(2 + text.length * 2)
    be[0] = 0xfe
    be[1] = 0xff
    for (const [index, char] of Array.from(text).entries()) {
      const code = char.charCodeAt(0)
      be[2 + index * 2] = code >> 8
      be[3 + index * 2] = code & 0xff
    }
    expect(decodeXmlBytes(le)).toBe(text)
    expect(decodeXmlBytes(be)).toBe(text)
    expect(decodeXmlBytes(new Uint8Array([0, 0x3c]))).toBe('\0<')
  })

  it('rejects malformed entities, attributes and tags', () => {
    expect(() => parseXmlDocument('<r>&#0;</r>')).toThrow(/不支持的实体引用/)
    expect(() => parseXmlDocument('<r>&#x110000;</r>')).toThrow(/不支持的实体引用/)
    expect(() => parseXmlDocument('<r a=1/>')).toThrow(/缺少引号/)
    expect(() => parseXmlDocument('<r a="1"/>')).not.toThrow()
    expect(() => parseXmlDocument("<r a='1'/>")).not.toThrow()
    expect(() => parseXmlDocument('<r a/>')).toThrow(/缺少等号/)
    expect(() => parseXmlDocument('<r a="x<y"/>')).toThrow(/未转义的小于号/)
    expect(() => parseXmlDocument('<r a="x/>')).toThrow(/引号未闭合/)
    expect(() => parseXmlDocument('<r a="1" a="2"/>')).toThrow(/属性 a 重复/)
    expect(() => parseXmlDocument('<r')).toThrow(/XML/)
    expect(() => parseXmlDocument('<r></q>')).toThrow(/被 <\/q> 关闭/)
    expect(() => parseXmlDocument('<r></r')).toThrow(/结束标签未闭合/)
    expect(() => parseXmlDocument('<r>')).toThrow(/未闭合/)
    expect(() => parseXmlDocument('')).toThrow(/缺少根元素/)
    expect(() => parseXmlDocument('   ')).toThrow(/缺少根元素/)
    expect(() => parseXmlDocument('text<r/>')).toThrow(/缺少根元素/)
    expect(() => parseXmlDocument('<r>]]></r>')).toThrow(/非法 \]\]>/)
    expect(() => parseXmlDocument('<r><')).toThrow(/XML/)
  })

  it('rejects malformed comments, processing instructions, CDATA and doctype', () => {
    expect(() => parseXmlDocument('<!-- x')).toThrow(/注释未闭合/)
    expect(() => parseXmlDocument('<?xml x')).toThrow(/处理指令未闭合/)
    expect(() => parseXmlDocument('<![CDATA[x')).toThrow(/XML/)
    expect(() => parseXmlDocument('<!DOCTYPE r SYSTEM "x"><r/>')).not.toThrow()
    expect(() => parseXmlDocument("<!DOCTYPE r SYSTEM 'x'><r/>")).not.toThrow()
    expect(() => parseXmlDocument('<!DOCTYPE r SYSTEM "x"')).toThrow(/DOCTYPE 未闭合/)
    expect(() => parseXmlDocument('<!DOCTYPE r><!DOCTYPE r><r/>')).toThrow(/DOCTYPE 重复/)
    expect(() => parseXmlDocument('<r><![CDATA[x]]></r>')).not.toThrow()
    expect(() => parseXmlDocument('<r><![CDATA[x</r>')).toThrow(/CDATA 未闭合/)
  })

  it('handles comments, processing instructions, CDATA, br and child helpers inside elements', () => {
    const doc = parseXmlDocument('<!--top--><?pi x?><r><!--in--><?inner y?><a>1</a><b/>t<br/>u<![CDATA[v]]></r><!--after--><?after z?>')
    expect(doc.processingInstructions).toContain('pi x')
    expect(doc.processingInstructions).toContain('after z')
    expect(childElements(doc.root).map(item => item.name)).toEqual(['a', 'b', 'br'])
    expect(childElements(doc.root, 'a').map(item => item.name)).toEqual(['a'])
    expect(firstChildElement(doc.root, 'missing')).toBeUndefined()
    expect(elementText(doc.root)).toBe('1tuv')
    expect(inlineText(doc.root)).toBe('1t\nuv')
    const br = firstChildElement(doc.root, 'br')
    expect(br?.children).toEqual([])
  })

  it('rejects excessive nesting depth', () => {
    const deep = `${'<a>'.repeat(260)}${'</a>'.repeat(260)}`
    expect(() => parseXmlDocument(deep)).toThrow(/元素嵌套过深/)
  })

  it('rejects trailing text after root and unknown element text', () => {
    expect(() => parseXmlDocument('<r/>x')).toThrow(/多余内容/)
    expect(() => parseXmlDocument('<r><!--ok--></r>')).not.toThrow()
  })
})

describe('package and book error branches', () => {
  it('reports missing or duplicated book sections and empty content', async () => {
    const missingClaims = writePackage({ ...figurelessFiles(), '100001/100001.xml': book('<cn-claims/>') })
    expect((await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: missingClaims })).status).toBe('failed')

    const wrongRoot = writePackage({ ...figurelessFiles(), '100001/100001.xml': book('<other/>', '', true).replace('<cn-application-body', '<other').replace('</cn-application-body>', '</other>') })
    const rootResult = await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: wrongRoot })
    expect(rootResult.issues.some(item => item.code === 'root-unexpected')).toBe(true)

    const noBody = writePackage({ ...figurelessFiles(), '100001/100001.xml': book('<cn-claims><claim num="1"><claim-text>x</claim-text></claim></cn-claims>', 'lang="en" country="US"') })
    const noBodyResult = await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: noBody })
    expect(noBodyResult.issues.filter(item => item.code === 'standard-attribute-mismatch')).toHaveLength(2)
  })

  it('validates claims error paths', async () => {
    const variants = [
      book('<cn-claims><claim num="0"><claim-text>x</claim-text></claim></cn-claims>'),
      book('<cn-claims><claim num="1"/></cn-claims>'),
      book('<cn-claims><claim num="2"><claim-text>x</claim-text></claim></cn-claims>'),
      book('<cn-claims><claim num="1"><claim-text>a</claim-text><claim-text>b</claim-text></claim></cn-claims>'),
      book('<cn-claims><claim num="1"><claim-text>x<img file="x.jpg" img-format="jpg" wi="1" he="1"/></claim-text></claim></cn-claims>'),
      book('<cn-claims><claim num="1"><claim-text><tables><img file="x.jpg" img-format="jpg" wi="1" he="1"/></tables></claim-text></claim></cn-claims>'),
    ]
    for (const xml of variants) {
      const result = await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: writePackage({ ...figurelessFiles(), '100001/100001.xml': xml }) })
      expect(result.status).not.toBe('passed')
    }
  })

  it('validates description error paths and supported structures', async () => {
    const withoutTitle = book(`<description>
      <technical-field><heading>技术领域</heading><p num="0001" Italic="0">本发明涉及装置领域。</p></technical-field>
      <background-art><heading>背景技术</heading><p num="0002" Italic="0">现有装置存在不足。</p></background-art>
      <disclosure><heading>发明内容</heading><p num="0003" Italic="0">本发明提供一种装置。</p></disclosure>
      <mode-for-invention><heading>具体实施方式</heading><p num="0004" Italic="0">实施例包括本体。</p></mode-for-invention></description>`)
    const extra = book(`<description><invention-title>一种装置</invention-title><p num="1" Italic="0">x</p><heading>y</heading>
      <technical-field><heading>错误标题</heading><heading>二级</heading><p Italic="0">no-num</p><p num="2">no-italic</p><p num="3" Italic="0">a<br/>b</p><unknown/></technical-field>
      <best-mode><p num="4" Italic="0">x</p></best-mode><future-section><p num="5" Italic="0">x</p></future-section>
      <background-art><heading>背景技术</heading><p num="6" Italic="0"><ul><li>x</li></ul></p></background-art>
      <disclosure><heading>发明内容</heading><maths><math>x</math></maths><tables><cn-tablef file="x"/></tables><table><row><entry>a</entry></row></table></disclosure>
      <description-of-drawings><heading>附图说明</heading><p num="7" Italic="0"><tables><table><tgroup><tbody><row><entry>a</entry></row></tbody></tgroup></table></tables></p></description-of-drawings>
      <mode-for-invention><heading>具体实施方式</heading><p num="8" Italic="0"><tables><img file="x.jpg" img-format="jpg" wi="1" he="1"/></tables></p>
        <tables><table><tgroup><tbody><row/></tbody></tgroup></table></tables><tables/><tables><table/></tables><ul/><ul><li>x</li></ul><dl/></mode-for-invention></description>`)
    for (const xml of [withoutTitle, extra, book('<cn-claims/>')]) {
      const result = await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: writePackage({ ...figurelessFiles(), '100002/100002.xml': xml }) })
      expect(result.issues.length).toBeGreaterThan(0)
    }
  })

  it('validates drawings, abstract and request error paths', async () => {
    const figureDraft = draftOf({ figureFiles: ['missing.jpg'], abstractFigure: '1' })
    const badDrawings = book('<cn-drawings><other/><figure num="0"><img file="x.jpg" img-format="jpg" wi="1" he="1"/></figure><figure num="2" figure-labels=""><img file="x.jpg" img-format="jpg" wi="1" he="1"/><img file="y.jpg" img-format="jpg" wi="1" he="1"/></figure><figure num="1" figure-labels="图1"><img file="x.jpg" img-format="bmp" wi="1" he="1"/></figure></cn-drawings>')
    const result = await verifyElectronicFilingPackage({ draft: figureDraft, packagePath: writePackage({ ...figurelessFiles(), '100003/100003.xml': badDrawings }) })
    expect(result.issues.some(item => item.code === 'drawings-node-unsupported')).toBe(true)
    expect(result.issues.some(item => item.code === 'figure-number-invalid')).toBe(true)
    expect(result.issues.some(item => item.code === 'figure-image-count')).toBe(true)
    expect(result.issues.some(item => item.code === 'figure-label-missing')).toBe(true)
    const emptyDrawings = await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: writePackage({ ...figurelessFiles(), '100003/100003.xml': book('<cn-drawings/>') }) })
    expect(emptyDrawings.issues.some(item => item.code === 'drawings-empty')).toBe(true)

    const abstract = book(`<cn-abstract>
      <abst-problem><p num="0001" Italic="0">problem</p><x/></abst-problem>
      <abst-solution><p num="0002" Italic="0">solution</p></abst-solution>
      <cn-abst-figure><figure num="1"><img file="x.jpg" img-format="jpg" wi="1" he="1"/></figure></cn-abst-figure>
      <unknown/></cn-abstract>`)
    const abstractResult = await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: writePackage({ ...figurelessFiles(), '100004/100004.xml': abstract }) })
    expect(abstractResult.issues.some(item => item.code === 'retired-abstract-figure')).toBe(true)
    expect(abstractResult.issues.some(item => item.code === 'abstract-node-unknown')).toBe(true)
    const emptyAbstract = await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: writePackage({ ...figurelessFiles(), '100004/100004.xml': book('<cn-abstract/>') }) })
    expect(emptyAbstract.issues.some(item => item.code === 'abstract-empty')).toBe(true)

    const request = writePackage({
      ...figurelessFiles(),
      '110101/110101.xml': '<?xml version="1.0"?><旧请求书><摘要附图><图号>零</图号></摘要附图></旧请求书>',
    })
    const requestResult = await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: request })
    expect(requestResult.issues.some(item => item.code === 'request-root-unexpected')).toBe(true)
    expect(requestResult.issues.some(item => item.code === 'abstract-figure-number-invalid')).toBe(true)

    const noFigureNumber = writePackage({
      ...figurelessFiles(),
      '110101/110101.xml': '<?xml version="1.0"?><发明专利请求书><摘要附图/></发明专利请求书>',
    })
    expect((await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: noFigureNumber })).issues.some(item => item.code === 'abstract-figure-number-missing')).toBe(true)

    const noRequestFigure = writePackage({
      ...figurelessFiles(),
      '110101/110101.xml': '<?xml version="1.0"?><发明专利请求书><发明名称>x</发明名称></发明专利请求书>',
    })
    expect((await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: noRequestFigure })).abstractFigure.status).toBe('matched')

    const direct = parseXmlDocument('<not-request/>')
    const directIssues: never[] = []
    const parsed = parseRequestBook('999999', 'x/x.xml', direct.root, { book: '999999', file: 'x/x.xml', issues: directIssues, registerImage: () => { throw new Error('unused') } })
    expect(parsed).toEqual({ code: '999999', file: 'x/x.xml' })
  })
})

describe('image attributes and deeper book structures', () => {
  it('reports missing/empty/invalid image attributes and supports tif/st33 declarations', async () => {
    const figureDraft = draftOf({ figureFiles: ['missing.jpg'], abstractFigure: '1' })
    const files = {
      ...figurelessFiles(),
      '100003/0001.tif': Buffer.from([0x49, 0x49, 0x2a, 0x00]),
      '100003/0002.st33': Buffer.from([1, 2, 3]),
    }
    const xml = book(`<cn-drawings>
      <figure num="1" figure-labels="图1"><img file="" img-format="jpg" wi="1" he="1"/></figure>
      <figure num="2" figure-labels="图2"><img file="0001.tif" img-format="tif" wi="1" he="1"/></figure>
      <figure num="3" figure-labels="图3"><img file="0002.st33" img-format="st33"/></figure>
      <figure num="4" figure-labels="图4"><img file="0001.tif" img-format="jpg" wi="-1" he="0"/></figure>
      <figure num="5" figure-labels="图5"><img file="../escape.jpg" img-format="jpg" wi="1" he="1"/></figure>
      <figure num="6" figure-labels="图6"/>
    </cn-drawings>`)
    const dir = writePackage({ ...files, '100003/100003.xml': xml })
    const result = await verifyElectronicFilingPackage({ draft: figureDraft, packagePath: dir })
    expect(result.issues.some(item => item.code === 'image-file-missing-attribute')).toBe(true)
    expect(result.issues.some(item => item.code === 'image-dimension-missing')).toBe(true)
    expect(result.issues.some(item => item.code === 'image-dimension-invalid')).toBe(true)
    expect(result.issues.some(item => item.code === 'image-format-mismatch')).toBe(true)
    expect(result.issues.some(item => item.code === 'image-path-invalid')).toBe(true)
    expect(result.issues.some(item => item.code === 'figure-image-count')).toBe(true)
    expect(result.issues.some(item => item.code === 'image-format-unverified')).toBe(true)
  })

  it('covers description list/maths/inline-object branches and missing sections', async () => {
    const xml = book(`<description><invention-title>一种装置</invention-title>
      <technical-field><p num="0001" Italic="0"><b>本发明涉及装置领域。</b></p><p num="0002" Italic="0"><img file="x.jpg" img-format="jpg" wi="1" he="1"/></p></technical-field>
      <background-art><p num="0003" Italic="0"><chemistry>x</chemistry><table><row><entry>a</entry></row></table></p></background-art>
      <disclosure><p num="0004" Italic="0"><tables><table><row><entry>a</entry></row></table></tables></p></disclosure>
      <mode-for-invention><heading>具体实施方式</heading>
        <ol/><ol><li>x</li><li><b><img file="x.jpg" img-format="jpg" wi="1" he="1"/></b></li></ol>
        <table><row><entry>a</entry></row></table></mode-for-invention>
      </description>`)
    const dir = writePackage({ ...figurelessFiles(), '100002/100002.xml': xml })
    const result = await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: dir })
    expect(result.issues.some(item => item.code === 'list-empty')).toBe(true)
    expect(result.issues.some(item => item.code === 'paragraph-inline-object-unverified')).toBe(true)

    const missingDescription = writePackage({ ...figurelessFiles(), '100002/100002.xml': book('<cn-claims/>') })
    expect((await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: missingDescription })).issues.some(item => item.code === 'description-missing')).toBe(true)
    const duplicateDescription = writePackage({ ...figurelessFiles(), '100002/100002.xml': book('<description/><description/>') })
    expect((await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: duplicateDescription })).issues.some(item => item.code === 'description-missing')).toBe(true)
    const missingClaimsSection = writePackage({ ...figurelessFiles(), '100001/100001.xml': book('<other/>') })
    expect((await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: missingClaimsSection })).issues.some(item => item.code === 'claims-section-missing')).toBe(true)
    const duplicateClaims = writePackage({ ...figurelessFiles(), '100001/100001.xml': book('<cn-claims/><cn-claims/>') })
    expect((await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: duplicateClaims })).issues.some(item => item.code === 'claims-section-missing')).toBe(true)
  })

  it('covers drawings/abstract section errors and nested request designation', async () => {
    const missingDrawings = writePackage({ ...figurelessFiles(), '100003/100003.xml': book('<other/>') })
    expect((await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: missingDrawings })).issues.some(item => item.code === 'drawings-section-missing')).toBe(true)
    const duplicateDrawings = writePackage({ ...figurelessFiles(), '100003/100003.xml': book('<cn-drawings/><cn-drawings/>') })
    expect((await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: duplicateDrawings })).issues.some(item => item.code === 'drawings-section-missing')).toBe(true)
    const missingAbstract = writePackage({ ...figurelessFiles(), '100004/100004.xml': book('<other/>') })
    expect((await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: missingAbstract })).issues.some(item => item.code === 'abstract-section-missing')).toBe(true)
    const duplicateAbstract = writePackage({ ...figurelessFiles(), '100004/100004.xml': book('<cn-abstract/><cn-abstract/>') })
    expect((await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: duplicateAbstract })).issues.some(item => item.code === 'abstract-section-missing')).toBe(true)
    const abstractNoNum = writePackage({ ...figurelessFiles(), '100004/100004.xml': book('<cn-abstract><p Italic="0">本发明公开一种装置。</p></cn-abstract>') })
    expect((await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: abstractNoNum })).issues.some(item => item.code === 'paragraph-number-missing')).toBe(true)

    const nestedRequest = writePackage({
      ...figurelessFiles(),
      '110101/110101.xml': '<?xml version="1.0"?><发明专利请求书><包装><嵌套><摘要附图><图号>图1</图号></摘要附图></嵌套></包装></发明专利请求书>',
    })
    const nested = await verifyElectronicFilingPackage({ draft: draftOf({ figureFiles: ['missing.jpg'], abstractFigure: '1' }), packagePath: nestedRequest })
    expect(nested.issues.some(item => item.code === 'figure-missing')).toBe(true)
    expect(nested.abstractFigure.status).toBe('matched')
  })
})

describe('package reading, zip limits and List.xml branches', () => {
  it('rejects unreadable paths, non-files, invalid zips, symlinks and unsafe zip names', async () => {
    await expect(verifyElectronicFilingPackage({ draft: draftOf(), packagePath: join(tempDir(), 'missing') })).rejects.toThrow(/无法读取/)
    await expect(verifyElectronicFilingPackage({ draft: draftOf(), packagePath: '/dev/null' })).rejects.toThrow(/既不是文件也不是目录/)
    const badZip = join(tempDir(), 'bad.zip')
    writeFileSync(badZip, 'not a zip')
    await expect(verifyElectronicFilingPackage({ draft: draftOf(), packagePath: badZip })).rejects.toThrow(/不是合法 zip/)

    const symlinkDir = writePackage(figurelessFiles())
    symlinkSync(join(symlinkDir, '100001'), join(symlinkDir, 'link'))
    await expect(verifyElectronicFilingPackage({ draft: draftOf(), packagePath: symlinkDir })).rejects.toThrow(/符号链接/)

    const unsafe = (name: string): string => {
      const zipPath = join(tempDir(), 'unsafe.zip')
      writeFileSync(zipPath, zipSync({ [name]: new Uint8Array([1]) }))
      return zipPath
    }
    await expect(verifyElectronicFilingPackage({ draft: draftOf(), packagePath: unsafe('') })).rejects.toThrow(/不合法|不是合法/)
    await expect(verifyElectronicFilingPackage({ draft: draftOf(), packagePath: unsafe('/abs') })).rejects.toThrow(/不合法/)
    await expect(verifyElectronicFilingPackage({ draft: draftOf(), packagePath: unsafe('../up') })).rejects.toThrow(/越界/)
    await expect(verifyElectronicFilingPackage({ draft: draftOf(), packagePath: unsafe('a//b') })).rejects.toThrow(/越界/)
    await expect(verifyElectronicFilingPackage({ draft: draftOf(), packagePath: unsafe('./a') })).resolves.toMatchObject({ status: 'failed' })
    const duplicate = join(tempDir(), 'dup.zip')
    writeFileSync(duplicate, zipSync({ 'a\\b.xml': new Uint8Array([1]), 'a/b.xml': new Uint8Array([2]) }))
    await expect(verifyElectronicFilingPackage({ draft: draftOf(), packagePath: duplicate })).rejects.toThrow(/重复路径/)
  })

  it.skipIf(process.platform === 'win32')('reports unreadable package files and directory entries as invalid', async () => {
    const files = figurelessFiles()
    const zipPath = join(tempDir(), 'locked.zip')
    const archive: Record<string, Uint8Array> = {}
    for (const [name, content] of Object.entries(files)) archive[name] = Buffer.from(content)
    writeFileSync(zipPath, zipSync(archive))
    chmodSync(zipPath, 0o000)
    try {
      await expect(verifyElectronicFilingPackage({ draft: draftOf(), packagePath: zipPath }))
        .rejects.toMatchObject({ code: 'filing_electronic_package_invalid' })
    } finally {
      chmodSync(zipPath, 0o644)
    }

    const dir = writePackage(files)
    const entry = join(dir, '100001', '100001.xml')
    chmodSync(entry, 0o000)
    try {
      await expect(verifyElectronicFilingPackage({ draft: draftOf(), packagePath: dir }))
        .rejects.toMatchObject({ code: 'filing_electronic_package_invalid' })
    } finally {
      chmodSync(entry, 0o644)
    }
  })

  it('propagates cancellation from package reads and delivery reports', async () => {
    const controller = new AbortController()
    controller.abort()
    const dir = writePackage(figurelessFiles())
    await expect(verifyElectronicFilingPackage({ draft: draftOf(), packagePath: dir }, controller.signal)).rejects.toThrow()

    const base = await formalSetup()
    const common = {
      draft: base.draft,
      docxPath: base.docxPath,
      packagePath: base.packagePath,
      conversion: { tool: 'WORD转XML编辑器', version: 'v1' },
    }
    await expect(buildElectronicDeliveryReport(common, controller.signal)).rejects.toThrow()
    const nonAborted = new AbortController().signal
    const viewError = await buildElectronicDeliveryReport({
      ...common,
      verificationView: { path: join(base.dir, 'missing-view.txt'), toolVersion: 'v1' },
    }, nonAborted)
    expect(viewError.issues.some(item => item.code === 'verification-view-unreadable')).toBe(true)
  })

  it('maps an oversized directory entry read to the package size error', async () => {
    const entry = join(tempDir(), 'oversized.xml')
    writeFileSync(entry, '')
    truncateSync(entry, ELECTRONIC_PACKAGE_LIMITS.maxEntryBytes + 1)
    await expect(readPackageEntryFile(entry, '100001/100001.xml', ELECTRONIC_PACKAGE_LIMITS.maxEntryBytes))
      .rejects.toMatchObject({ code: 'filing_electronic_package_too_large' })
  })

  it('enforces zip entry count and entry size limits and ignores directory entries', async () => {
    const many: Record<string, Uint8Array> = { '100001/100001.xml': new Uint8Array([1]) }
    for (let index = 0; index < 4100; index += 1) many[`x${String(index)}`] = new Uint8Array([1])
    const manyZip = join(tempDir(), 'many.zip')
    writeFileSync(manyZip, zipSync(many))
    await expect(verifyElectronicFilingPackage({ draft: draftOf(), packagePath: manyZip })).rejects.toThrow(/超过读取限制/)

    const big = new Uint8Array(33 * 1024 * 1024)
    const bigZip = join(tempDir(), 'big.zip')
    writeFileSync(bigZip, zipSync({ '100001/100001.xml': big }))
    await expect(verifyElectronicFilingPackage({ draft: draftOf(), packagePath: bigZip })).rejects.toThrow(/超过读取限制/)

    const withDir = join(tempDir(), 'dir.zip')
    const files = figurelessFiles()
    const entries: Record<string, Uint8Array> = { 'dir/': new Uint8Array() }
    for (const [name, content] of Object.entries(files)) entries[name] = Buffer.from(content)
    writeFileSync(withDir, zipSync(entries))
    expect((await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: withDir })).status).toBe('passed')
  })

  it('uses actual decompressed bytes when a package zip header declares a smaller size', async () => {
    const files = figurelessFiles()
    const archive: Record<string, Uint8Array> = {}
    for (const [name, content] of Object.entries(files)) archive[name] = Buffer.from(content)
    const normal = new Uint8Array(zipSync(archive))
    const forged = new Uint8Array(normal)
    const view = new DataView(forged.buffer, forged.byteOffset, forged.byteLength)
    view.setUint32(22, 1, true)
    for (let index = 0; index < forged.length - 4; index += 1) {
      if (view.getUint32(index, true) === 0x02014b50) {
        view.setUint32(index + 24, 1, true)
        break
      }
    }
    const normalPath = join(tempDir(), 'normal.zip')
    const forgedPath = join(tempDir(), 'forged.zip')
    writeFileSync(normalPath, normal)
    writeFileSync(forgedPath, forged)
    const expected = await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: normalPath })
    const actual = await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: forgedPath })
    expect(actual.packageDigest).toBe(expected.packageDigest)
    expect(actual.issues).toEqual(expected.issues)
  })

  it('rejects an archive larger than the compressed archive cap', async () => {
    const hugeZip = join(tempDir(), 'huge.zip')
    writeFileSync(hugeZip, '')
    truncateSync(hugeZip, ELECTRONIC_PACKAGE_LIMITS.maxArchiveBytes + 1)
    await expect(verifyElectronicFilingPackage({ draft: draftOf(), packagePath: hugeZip }))
      .rejects.toMatchObject({ code: 'filing_electronic_package_too_large' })
  })

  it('reports List.xml structural errors', async () => {
    const cases: [string, string][] = [
      ['invalid-list-xml', '<data-bus>'],
      ['list-root-unexpected', '<root/>'],
      ['list-package-info-missing', '<data-bus/>'],
      ['list-file-count-mismatch', '<data-bus><WENJIANBYSXX><BAOTOUXX><WENJIANGS>2</WENJIANGS></BAOTOUXX><BAONEIWJXX/></WENJIANBYSXX></data-bus>'],
      ['list-path-missing', '<data-bus><WENJIANBYSXX><BAOTOUXX/><BAONEIWJXX/></WENJIANBYSXX></data-bus>'],
      ['unknown-standard-version', '<data-bus><WENJIANBYSXX><BAONEIWJXX><XIANGDUILJ>100001\\100001.xml</XIANGDUILJ><DTDVersion>2.0</DTDVersion></BAONEIWJXX></WENJIANBYSXX></data-bus>'],
      ['list-resource-missing', '<data-bus><WENJIANBYSXX><BAONEIWJXX><XIANGDUILJ>100001/missing.xml</XIANGDUILJ></BAONEIWJXX></WENJIANBYSXX></data-bus>'],
    ]
    for (const [code, xml] of cases) {
      const dir = writePackage({ ...figurelessFiles(), 'List.xml': xml })
      const result = await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: dir })
      expect(result.issues.some(item => item.code === code)).toBe(true)
    }
    const badPath = writePackage({
      ...figurelessFiles(),
      'List.xml': '<data-bus><WENJIANBYSXX><BAONEIWJXX><XIANGDUILJ>../escape.xml</XIANGDUILJ></BAONEIWJXX></WENJIANBYSXX></data-bus>',
    })
    const badPathResult = await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: badPath })
    expect(badPathResult.issues.some(item => item.code === 'list-path-invalid')).toBe(true)
  })

  it('rejects missing abstract figure designation when a request book exists', async () => {
    const files = {
      ...fullFiles(),
      '110101/110101.xml': '<?xml version="1.0"?><发明专利请求书/>',
    }
    const result = await verifyElectronicFilingPackage({ draft: fullDraft(), packagePath: writePackage(files) })
    expect(result.status).toBe('failed')
    expect(result.abstractFigure.status).toBe('mismatch')
    expect(result.issues.some(item => item.code === 'abstract-figure-designation-missing')).toBe(true)
  })

  it('rejects unknown XML encodings and accepts GBK declarations for ASCII content', async () => {
    const unknown = writePackage({
      ...fullFiles(),
      '100001/100001.xml': '<?xml version="1.0" encoding="x-unknown"?><cn-application-body lang="zh" country="CN"><cn-claims/></cn-application-body>',
    })
    const unknownResult = await verifyElectronicFilingPackage({ draft: fullDraft(), packagePath: unknown })
    expect(unknownResult.issues.some(item => item.code === 'invalid-xml')).toBe(true)
    const gbk = writePackage({
      ...fullFiles(),
      '100001/100001.xml': '<?xml version="1.0" encoding="GBK"?><cn-application-body lang="zh" country="CN"><cn-claims><claim num="1"><claim-text>claim 1</claim-text></claim></cn-claims></cn-application-body>',
    })
    const gbkResult = await verifyElectronicFilingPackage({ draft: fullDraft(), packagePath: gbk })
    expect(gbkResult.issues.some(item => item.code === 'invalid-xml')).toBe(false)
  })

  it('accepts official editor archives without List.xml and validates client List.xml fields', async () => {
    const officialFiles = fullFiles()
    Reflect.deleteProperty(officialFiles, '110101/110101.xml')
    Reflect.deleteProperty(officialFiles, '100003/0001.jpg')
    officialFiles['100003/100003_1.jpg'] = JPEG
    for (const key of ['100001/100001.xml', '100002/100002.xml', '100003/100003.xml', '100004/100004.xml']) {
      officialFiles[key] = (officialFiles[key] as string)
        .replace('<?xml version="1.0" encoding="UTF-8"?>\n', '<?xml version="1.0" encoding="UTF-8"?>\n<?xml-stylesheet type="text/xsl" href="/dtdandxsl/showxml.xsl"?>\n')
    }
    officialFiles['100003/100003.xml'] = book('<cn-drawings><figure id="f0001" num="1" figure-labels="图1"><img id="if0001" he="15" wi="10" top="0" left="0" file="100003_1.jpg" img-content="drawing" img-format="jpg" orientation="portrait" inline="no"/></figure></cn-drawings>')
      .replace('<?xml version="1.0" encoding="UTF-8"?>\n', '<?xml version="1.0" encoding="UTF-8"?>\n<?xml-stylesheet type="text/xsl" href="/dtdandxsl/showxml.xsl"?>\n')
    const officialDir = writePackage(officialFiles)
    const official = await verifyElectronicFilingPackage({
      draft: fullDraft(),
      packagePath: officialDir,
      referenceImages: [{ figureNumber: 1, bytes: new Uint8Array(JPEG) }],
    })
    expect(official.status).toBe('not_assessed')
    expect(official.issues.map(item => item.code)).toEqual(['abstract-figure-designation-unmeasured'])
    expect(official.figures[0]?.contentStatus).toBe('same')

    const listRows = ['100001', '100002', '100003', '100004', '110101'].map((code, index) =>
      `<BAONEIWJXX><WENJIANBZ>${code}.xml</WENJIANBZ><GESHILX/><BIAOGEDM/><XIANGDUILJ>${code}\\${code}.xml</XIANGDUILJ><DTDVersion>1.0</DTDVersion><PAGES>0</PAGES><COUNTS>${code === '100003' ? 1 : 0}</COUNTS><SHIFOUBZ/><WENJIANMC>${String(index)}</WENJIANMC><ZHENGMINGYT/></BAONEIWJXX>`).join('')
    const listXml = `<?xml version="1.0" encoding="UTF-8"?><data-bus><QINGQIUXX><DIANZISQAJID>3f6b5b2e-7e4a-4f2f-9c1e-6c1e8d0c9b1a</DIANZISQAJID><SHENQINGFS>0</SHENQINGFS></QINGQIUXX><WENJIANBYSXX><BAOTOUXX><WENJIANBBZ></WENJIANBBZ><WENJIANGS>5</WENJIANGS></BAOTOUXX>${listRows}</WENJIANBYSXX></data-bus>`
    const referenceImages = [{ figureNumber: 1, bytes: new Uint8Array(JPEG) }]
    const withList = writePackage({ ...fullFiles(), 'List.xml': listXml })
    const listed = await verifyElectronicFilingPackage({ draft: fullDraft(), packagePath: withList, referenceImages })
    expect(listed.status).toBe('passed')

    const emptyName = writePackage({
      ...fullFiles(),
      'List.xml': listXml.replace('<WENJIANBZ>100001.xml</WENJIANBZ>', '<WENJIANBZ></WENJIANBZ>'),
    })
    expect((await verifyElectronicFilingPackage({ draft: fullDraft(), packagePath: emptyName, referenceImages })).issues
      .some(item => item.code === 'list-file-name-mismatch')).toBe(false)

    const mismatchName = writePackage({
      ...fullFiles(),
      'List.xml': listXml.replace('<WENJIANBZ>100001.xml</WENJIANBZ>', '<WENJIANBZ>100002.xml</WENJIANBZ>'),
    })
    expect((await verifyElectronicFilingPackage({ draft: fullDraft(), packagePath: mismatchName, referenceImages })).issues
      .some(item => item.code === 'list-file-name-mismatch')).toBe(true)

    const undeclared = writePackage({
      ...fullFiles(),
      'List.xml': listXml.replace(/<BAONEIWJXX><WENJIANBZ>110101\.xml<\/WENJIANBZ>.*?<\/BAONEIWJXX>/u, ''),
    })
    expect((await verifyElectronicFilingPackage({ draft: fullDraft(), packagePath: undeclared, referenceImages })).issues
      .some(item => item.code === 'list-file-undeclared')).toBe(true)
  })

  it('handles empty packages, dtd-version, unknown top-level children, request parse failures and image limits', async () => {
    const empty = tempDir()
    const emptyResult = await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: empty })
    expect(emptyResult.status).toBe('failed')
    expect(emptyResult.issues.some(item => item.code === 'missing-book')).toBe(true)

    const validVersion = writePackage({
      ...figurelessFiles(),
      '100001/100001.xml': book('<cn-claims><claim num="1"><claim-text>一种装置，其特征在于，包括本体。</claim-text></claim></cn-claims>', 'lang="zh" country="CN" dtd-version="1.0"', false),
      '100002/100002.xml': book('<description><invention-title>一种装置</invention-title><technical-field><heading>技术领域</heading><p num="1" Italic="0">本发明涉及装置领域。</p></technical-field><background-art><heading>背景技术</heading><p num="2" Italic="0">现有装置存在不足。</p></background-art><disclosure><heading>发明内容</heading><p num="3" Italic="0">本发明提供一种装置。</p></disclosure><mode-for-invention><heading>具体实施方式</heading><p num="4" Italic="0">实施例包括本体。</p></mode-for-invention></description>'),
    })
    expect((await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: validVersion })).standardVersion).toBe('1.0')

    const unknownVersion = writePackage({
      ...figurelessFiles(),
      '100001/100001.xml': book('<cn-claims><claim num="1"><claim-text>x</claim-text></claim></cn-claims>', 'lang="zh" country="CN" dtd-version="2.0"', false),
    })
    expect((await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: unknownVersion })).issues.some(item => item.code === 'unknown-standard-version')).toBe(true)

    const extraChild = writePackage({
      ...figurelessFiles(),
      '100001/100001.xml': book('<cn-claims><claim num="1"><claim-text>一种装置，其特征在于，包括本体。</claim-text></claim></cn-claims><extra/>'),
    })
    expect((await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: extraChild })).issues.some(item => item.code === 'book-child-unknown')).toBe(true)

    const badRequest = writePackage({
      ...figurelessFiles(),
      '110101/110101.xml': '<broken>',
    })
    expect((await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: badRequest })).issues.some(item => item.code === 'invalid-xml')).toBe(true)

    const hugeImage = writePackage({ ...figurelessFiles(), '100003/big.jpg': Buffer.alloc(31 * 1024 * 1024, 0xff) })
    writeFileSync(join(hugeImage, '100003/big.jpg'), Buffer.alloc(31 * 1024 * 1024, 0xff))
    const hugeXml = book('<cn-drawings><figure num="1" figure-labels="图1"><img file="big.jpg" img-format="jpg" wi="999" he="1"/></figure></cn-drawings>')
    writeFileSync(join(hugeImage, '100003/100003.xml'), hugeXml)
    const hugeResult = await verifyElectronicFilingPackage({ draft: draftOf({ figureFiles: ['missing.jpg'], abstractFigure: '1' }), packagePath: hugeImage })
    expect(hugeResult.issues.some(item => item.code === 'image-too-large')).toBe(true)
    expect(hugeResult.issues.some(item => item.code === 'image-dimensions-exceed-limit')).toBe(true)

    const duplicateSame = writePackage({ ...figurelessFiles(), '100003/a.jpg': JPEG, '100002/a.jpg': JPEG })
    const sameResult = await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: duplicateSame })
    expect(sameResult.issues.some(item => item.code === 'duplicate-image-name')).toBe(true)

    const rootImage = writePackage({ ...figurelessFiles(), 'root.jpg': JPEG, '999999/x.jpg': JPEG })
    const rootResult = await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: rootImage })
    expect(rootResult.issues.some(item => item.code === 'unreferenced-image')).toBe(false)
  })
})

function fullDraft(overrides: Partial<SpecDraft> = {}): SpecDraft {
  return draftOf({
    figureFiles: ['fig1.jpg'],
    abstractFigure: '1',
    sections: {
      technicalField: [{ kind: 'paragraph', text: '本发明涉及装置领域。' }],
      background: [{ kind: 'paragraph', text: '现有装置存在不足。' }],
      summary: [{ kind: 'paragraph', text: '本发明提供一种装置。' }],
      drawingDescriptions: [{ kind: 'list', items: ['装置的示意图'] }],
      embodiment: [
        { kind: 'paragraph', text: '实施例包括本体。' },
        { kind: 'table', name: '部件表', header: ['部件', '标记'], rows: [['本体', '1']] },
      ],
    },
    ...overrides,
  })
}

function fullFiles(): Record<string, string | Uint8Array> {
  return {
    '100001/100001.xml': book('<cn-claims><claim num="1"><claim-text>一种装置，其特征在于，包括本体。</claim-text></claim></cn-claims>'),
    '100002/100002.xml': book(`<description><invention-title>一种装置</invention-title>
      <technical-field><heading>技术领域</heading><p num="0001" Italic="0">本发明涉及装置领域。</p></technical-field>
      <background-art><heading>背景技术</heading><p num="0002" Italic="0">现有装置存在不足。</p></background-art>
      <disclosure><heading>发明内容</heading><p num="0003" Italic="0">本发明提供一种装置。</p></disclosure>
      <description-of-drawings><heading>附图说明</heading><p num="0004" Italic="0">图1为装置的示意图。</p></description-of-drawings>
      <mode-for-invention><heading>具体实施方式</heading><p num="0005" Italic="0">实施例包括本体。</p><p num="0006" Italic="0">表 1 · 部件表</p><tables><table><tgroup cols="2"><tbody><row><entry>部件</entry><entry>标记</entry></row><row><entry>本体</entry><entry>1</entry></row></tbody></tgroup></table></tables></mode-for-invention>
      </description>`),
    '100003/100003.xml': book('<cn-drawings><figure num="1" figure-labels="图1"><img file="0001.jpg" img-format="jpg" wi="10" he="15"/></figure></cn-drawings>'),
    '100003/0001.jpg': JPEG,
    '100004/100004.xml': book('<cn-abstract><p num="0001" Italic="0">本发明公开一种装置。</p></cn-abstract>'),
    '110101/110101.xml': '<?xml version="1.0"?><发明专利请求书><摘要附图><图号>1</图号></摘要附图></发明专利请求书>',
  }
}

describe('comparison branches', () => {
  it('reports claim, abstract and description count/extra/missing mismatches', async () => {
    const files = fullFiles()
    const manyClaims = writePackage({
      ...files,
      '100001/100001.xml': book('<cn-claims><claim num="1"><claim-text>一种装置，其特征在于，包括本体。</claim-text></claim><claim num="2"><claim-text>extra</claim-text></claim></cn-claims>'),
    })
    const extraClaim = await verifyElectronicFilingPackage({ draft: fullDraft(), packagePath: manyClaims })
    expect(extraClaim.issues.some(item => item.code === 'claim-extra')).toBe(true)
    expect(extraClaim.issues.some(item => item.code === 'claim-count-mismatch')).toBe(true)

    const missingClaim = writePackage({
      ...files,
      '100001/100001.xml': book('<cn-claims/>'),
    })
    const missingClaimResult = await verifyElectronicFilingPackage({ draft: fullDraft(), packagePath: missingClaim })
    expect(missingClaimResult.issues.some(item => item.code === 'claim-missing')).toBe(true)

    const abstractExtra = writePackage({
      ...files,
      '100004/100004.xml': book('<cn-abstract><p num="0001" Italic="0">本发明公开一种装置。</p><p num="0002" Italic="0">extra</p></cn-abstract>'),
    })
    const abstractExtraResult = await verifyElectronicFilingPackage({ draft: fullDraft(), packagePath: abstractExtra })
    expect(abstractExtraResult.issues.some(item => item.code === 'abstract-paragraph-extra')).toBe(true)
    expect(abstractExtraResult.issues.some(item => item.code === 'abstract-paragraph-count-mismatch')).toBe(true)

    const abstractMissing = writePackage({
      ...files,
      '100004/100004.xml': book('<cn-abstract/>'),
    })
    const abstractMissingResult = await verifyElectronicFilingPackage({ draft: fullDraft(), packagePath: abstractMissing })
    expect(abstractMissingResult.issues.some(item => item.code === 'abstract-paragraph-missing')).toBe(true)
  })

  it('reports description section/block mismatches including duplicate numbers and tables', async () => {
    const files = fullFiles()
    const missingSection = writePackage({
      ...files,
      '100002/100002.xml': book(`<description><invention-title>一种装置</invention-title>
        <technical-field><heading>技术领域</heading><p num="0001" Italic="0">本发明涉及装置领域。</p></technical-field>
        <mode-for-invention><heading>具体实施方式</heading><p num="0005" Italic="0">实施例包括本体。</p><p num="0006" Italic="0">表 1 · 部件表</p><tables><table><tgroup cols="2"><tbody><row><entry>部件</entry><entry>标记</entry></row><row><entry>本体</entry><entry>1</entry></row></tbody></tgroup></table></tables></mode-for-invention>
        </description>`),
    })
    const missing = await verifyElectronicFilingPackage({ draft: fullDraft(), packagePath: missingSection })
    expect(missing.issues.some(item => item.code === 'description-section-missing')).toBe(true)

    const unexpectedSection = writePackage({
      ...figurelessFiles(),
      '100002/100002.xml': book(`<description><invention-title>一种装置</invention-title>
        <technical-field><heading>技术领域</heading><p num="0001" Italic="0">本发明涉及装置领域。</p></technical-field>
        <background-art><heading>背景技术</heading><p num="0002" Italic="0">现有装置存在不足。</p></background-art>
        <disclosure><heading>发明内容</heading><p num="0003" Italic="0">本发明提供一种装置。</p></disclosure>
        <description-of-drawings><heading>附图说明</heading><p num="0004" Italic="0">x</p></description-of-drawings>
        <mode-for-invention><heading>具体实施方式</heading><p num="0005" Italic="0">实施例包括本体。</p></mode-for-invention>
        </description>`),
    })
    const unexpected = await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: unexpectedSection })
    expect(unexpected.issues.some(item => item.code === 'description-section-unexpected')).toBe(true)

    const blockDraft = fullDraft({
      sections: {
        ...fullDraft().sections,
        technicalField: [
          { kind: 'paragraph', text: '本发明涉及装置领域。' },
          { kind: 'paragraph', text: '本发明还涉及装置用途。' },
        ],
      },
    })
    const blockIssues = writePackage({
      ...files,
      '100002/100002.xml': book(`<description><invention-title>一种装置</invention-title>
        <technical-field><heading>技术领域</heading><p num="0001" Italic="0">本发明涉及装置领域。</p><p num="0001" Italic="0">本发明还涉及装置用途。</p></technical-field>
        <background-art><heading>背景技术</heading><p num="0002" Italic="0">现有装置存在不足。</p><p num="0003" Italic="0">多余段落。</p></background-art>
        <disclosure><heading>发明内容</heading><table><row><entry>x</entry></row></table></disclosure>
        <description-of-drawings><heading>附图说明</heading><p num="0004" Italic="0">图1为装置的示意图。</p></description-of-drawings>
        <mode-for-invention><heading>具体实施方式</heading><p num="0005" Italic="0">实施例包括本体。</p><p num="0006" Italic="0">表 1 · 部件表</p>
          <tables><img file="0001.jpg" img-format="jpg" wi="1" he="1"/></tables></mode-for-invention>
        </description>`),
    })
    const blocks = await verifyElectronicFilingPackage({ draft: blockDraft, packagePath: blockIssues })
    expect(blocks.issues.some(item => item.code === 'description-block-extra')).toBe(true)
    expect(blocks.issues.some(item => item.code === 'paragraph-number-duplicate')).toBe(true)
    expect(blocks.issues.some(item => item.code === 'description-block-kind-mismatch')).toBe(true)
    expect(blocks.issues.some(item => item.code === 'table-image-unverified')).toBe(true)

    const shortSection = writePackage({
      ...files,
      '100002/100002.xml': book(`<description><invention-title>一种装置</invention-title>
        <technical-field><heading>技术领域</heading></technical-field>
        <background-art><heading>背景技术</heading><p num="0002" Italic="0">现有装置存在不足。</p></background-art>
        <disclosure><heading>发明内容</heading><p num="0003" Italic="0">本发明提供一种装置。</p></disclosure>
        <description-of-drawings><heading>附图说明</heading><p num="0004" Italic="0">图1为装置的示意图。</p></description-of-drawings>
        <mode-for-invention><heading>具体实施方式</heading><p num="0005" Italic="0">实施例包括本体。</p><p num="0006" Italic="0">表 1 · 部件表</p><tables><table><tgroup cols="2"><tbody><row><entry>部件</entry><entry>标记</entry></row><row><entry>错误</entry><entry>1</entry></row></tbody></tgroup></table></tables></mode-for-invention>
        </description>`),
    })
    const short = await verifyElectronicFilingPackage({ draft: fullDraft(), packagePath: shortSection })
    expect(short.issues.some(item => item.code === 'description-block-missing')).toBe(true)
    expect(short.issues.some(item => item.code === 'table-content-mismatch')).toBe(true)

    const missingBooks = writePackage({ '100001/100001.xml': fullFiles()['100001/100001.xml'] as string })
    const missingResult = await verifyElectronicFilingPackage({ draft: fullDraft(), packagePath: missingBooks })
    expect(missingResult.issues.some(item => item.code === 'description-unreadable')).toBe(true)
    expect(missingResult.issues.some(item => item.code === 'abstract-unreadable')).toBe(true)
    expect(missingResult.issues.some(item => item.code === 'figures-book-missing')).toBe(true)
  })

  it('covers abstract-figure conflicts, unexpected designations and missing figures', async () => {
    const conflicting = writePackage({
      ...fullFiles(),
      '120101/120101.xml': '<?xml version="1.0"?><实用新型专利请求书><摘要附图><图号>2</图号></摘要附图></实用新型专利请求书>',
    })
    expect((await verifyElectronicFilingPackage({ draft: fullDraft(), packagePath: conflicting })).issues.some(item => item.code === 'abstract-figure-designation-conflict')).toBe(true)
    const figurelessConflict = writePackage({
      ...figurelessFiles(),
      '110101/110101.xml': '<?xml version="1.0"?><发明专利请求书><摘要附图><图号>1</图号></摘要附图></发明专利请求书>',
      '120101/120101.xml': '<?xml version="1.0"?><实用新型专利请求书><摘要附图><图号>1</图号></摘要附图></实用新型专利请求书>',
    })
    expect((await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: figurelessConflict })).issues.some(item => item.code === 'abstract-figure-unexpected')).toBe(true)

    const fewerFigures = writePackage({
      ...fullFiles(),
      '100003/100003.xml': book('<cn-drawings/>'),
    })
    expect((await verifyElectronicFilingPackage({ draft: fullDraft(), packagePath: fewerFigures })).issues.some(item => item.code === 'figure-missing')).toBe(true)

    const extraFigures = writePackage({
      ...figurelessFiles(),
      '100003/100003.xml': book('<cn-drawings><figure num="1" figure-labels="图1"><img file="x.jpg" img-format="jpg" wi="1" he="1"/></figure><figure num="2" figure-labels="图2"/></cn-drawings>'),
      '100003/x.jpg': JPEG,
    })
    const extra = await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: extraFigures })
    expect(extra.issues.some(item => item.code === 'unexpected-figures')).toBe(true)
    expect(extra.issues.some(item => item.code === 'figure-extra')).toBe(true)
    expect(extra.issues.some(item => item.code === 'figure-image-count')).toBe(true)
  })

  it.skipIf(process.platform === 'win32')('bounds reference image reads and stops streaming sources at the cap', async () => {
    const dir = writePackage(fullFiles())
    const signal = new AbortController().signal
    const result = await verifyElectronicFilingPackage({
      draft: fullDraft({ figureFiles: ['/dev/zero'] }),
      packagePath: dir,
      referenceImages: [{ figureNumber: 1, path: '/dev/zero' }],
    }, signal)
    expect(result.status).toBe('not_assessed')
    expect(result.issues.some(item => item.code === 'reference-figure-missing')).toBe(true)
  })

  it('covers reference image resolution and pixel/comparator branches', async () => {
    const dir = writePackage(fullFiles())
    const referenceDir = tempDir()
    writeFileSync(join(referenceDir, 'ref.jpg'), JPEG)
    const baseDraft = fullDraft({ figureFiles: [join(referenceDir, 'ref.jpg')] })
    const explicitBytesNoSource = await verifyElectronicFilingPackage({
      draft: baseDraft,
      packagePath: dir,
      referenceImages: [{ figureNumber: 1, bytes: new Uint8Array(JPEG) }],
    })
    expect(explicitBytesNoSource.figures[0]?.contentStatus).toBe('same')
    const explicitPath = await verifyElectronicFilingPackage({
      draft: baseDraft,
      packagePath: dir,
      cwd: referenceDir,
      referenceImages: [{ figureNumber: 1, path: 'ref.jpg' }],
    })
    expect(explicitPath.figures[0]?.contentStatus).toBe('same')
    const explicitPathSource = await verifyElectronicFilingPackage({
      draft: baseDraft,
      packagePath: dir,
      cwd: referenceDir,
      referenceImages: [{ figureNumber: 1, path: 'ref.jpg', source: 'doc-media' }],
    })
    expect(explicitPathSource.figures[0]?.contentStatus).toBe('same')
    const missingPath = await verifyElectronicFilingPackage({
      draft: baseDraft,
      packagePath: dir,
      cwd: referenceDir,
      referenceImages: [{ figureNumber: 1, path: 'nope.jpg' }],
    })
    expect(missingPath.issues.some(item => item.code === 'reference-figure-missing')).toBe(true)
    const svgReference = await verifyElectronicFilingPackage({
      draft: fullDraft({ figureFiles: ['drawing.svg'] }),
      packagePath: dir,
    })
    expect(svgReference.issues.some(item => item.code === 'reference-figure-missing')).toBe(true)
    const missingDraftFile = await verifyElectronicFilingPackage({
      draft: fullDraft({ figureFiles: ['missing-from-disk.jpg'] }),
      packagePath: dir,
    })
    expect(missingDraftFile.issues.some(item => item.code === 'reference-figure-missing')).toBe(true)

    const pngDraft = fullDraft({ figureFiles: [join(referenceDir, 'ref.png')] })
    writeFileSync(join(referenceDir, 'ref.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC', 'base64'))
    const pixelDifferent = await verifyElectronicFilingPackage({
      draft: pngDraft,
      packagePath: dir,
      referenceImages: [{ figureNumber: 1, bytes: new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC', 'base64')) }],
      imageComparator: sameComparatorEdge,
    })
    expect(pixelDifferent.figures[0]?.contentStatus).toBe('same')

    const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC', 'base64')
    const pngOfficial = writePackage({
      ...fullFiles(),
      '100003/100003.xml': book('<cn-drawings><figure num="1" figure-labels="图1"><img file="0001.jpg" img-format="jpg" wi="1" he="1"/></figure></cn-drawings>'),
      '100003/0001.jpg': pngBytes,
    })
    const pixelMatch = await verifyElectronicFilingPackage({
      draft: fullDraft({ figureFiles: [join(referenceDir, 'ref.png')] }),
      packagePath: pngOfficial,
    })
    expect(pixelMatch.figures[0]?.contentStatus).toBe('same')

    const blackPng = waitPngBlack()
    writeFileSync(join(referenceDir, 'black.png'), blackPng)
    const pixelMismatch = await verifyElectronicFilingPackage({
      draft: fullDraft({ figureFiles: [join(referenceDir, 'black.png')] }),
      packagePath: pngOfficial,
    })
    expect(pixelMismatch.issues.some(item => item.code === 'image-content-mismatch')).toBe(true)

    const pngRefPath = join(referenceDir, 'small.png')
    writeFileSync(pngRefPath, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAPCAIAAABSnclZAAAAGklEQVR4nGP8//8/A27AhEeOYVQaBxjIUAMAhO4DG20kYKgAAAAASUVORK5CYII=', 'base64'))
    const comparatorDraft = fullDraft({ figureFiles: [pngRefPath] })
    const brokenComparator = await verifyElectronicFilingPackage({
      draft: comparatorDraft,
      packagePath: dir,
      imageComparator: () => { throw 'boom' },
    })
    expect(brokenComparator.issues.some(item => item.code === 'image-content-unmeasured')).toBe(true)
    const errorComparator = await verifyElectronicFilingPackage({
      draft: comparatorDraft,
      packagePath: dir,
      imageComparator: () => { throw new Error('boom') },
    })
    expect(errorComparator.issues.some(item => item.code === 'image-content-unmeasured')).toBe(true)
    const unmeasuredComparator = await verifyElectronicFilingPackage({
      draft: comparatorDraft,
      packagePath: dir,
      imageComparator: () => ({ status: 'unmeasured', reason: 'nope' }),
    })
    expect(unmeasuredComparator.issues.some(item => item.code === 'image-content-unmeasured')).toBe(true)

    const differentSize = await verifyElectronicFilingPackage({
      draft: baseDraft,
      packagePath: writePackage({
        ...fullFiles(),
        '100003/100003.xml': book('<cn-drawings><figure num="1" figure-labels="图1"><img file="0001.jpg" img-format="jpg" wi="10" he="10"/></figure></cn-drawings>'),
        '100003/0001.jpg': Buffer.from(JPEG),
      }),
      referenceImages: [{ figureNumber: 1, bytes: new Uint8Array(pngBytes) }],
    })
    expect(differentSize.issues.some(item => item.code === 'image-content-mismatch')).toBe(true)
  })

  it('reports aspect mismatch and missing official image fields', async () => {
    const badAspect = writePackage({
      ...fullFiles(),
      '100003/100003.xml': book('<cn-drawings><figure num="1" figure-labels="图1"><img file="0001.jpg" img-format="jpg" wi="100" he="100"/></figure></cn-drawings>'),
    })
    const aspect = await verifyElectronicFilingPackage({ draft: fullDraft({ figureFiles: [join(tempDir(), 'ref.jpg')] }), packagePath: badAspect, referenceImages: [{ figureNumber: 1, bytes: new Uint8Array(JPEG) }] })
    expect(aspect.issues.some(item => item.code === 'figure-aspect-mismatch')).toBe(true)

    const missingDims = writePackage({
      ...fullFiles(),
      '100003/100003.xml': book('<cn-drawings><figure num="1" figure-labels="图1"><img file="0001.jpg" img-format="jpg"/></figure></cn-drawings>'),
    })
    const result = await verifyElectronicFilingPackage({
      draft: fullDraft(),
      packagePath: missingDims,
      referenceImages: [{ figureNumber: 1, bytes: new Uint8Array(JPEG) }],
    })
    expect(result.figures[0]?.officialWidthMm).toBeUndefined()

    const noImage = writePackage({
      ...fullFiles(),
      '100003/100003.xml': book('<cn-drawings><figure num="1" figure-labels="图1"/></cn-drawings>'),
    })
    const noImageResult = await verifyElectronicFilingPackage({ draft: fullDraft(), packagePath: noImage })
    expect(noImageResult.figures[0]?.contentStatus).toBe('missing')
  })
})

const sameComparatorEdge = () => ({ status: 'same' as const })
function waitPngBlack(): Buffer {
  // 1x1 黑色 PNG
  return Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC', 'base64')
}

function sha256Edge(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function manifestV3(docxSha: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 3,
    caseId: 'CN',
    deliveryProfile: 'formal',
    draftDigest: `sha256:${'a'.repeat(64)}`,
    filingReviewRef: `filing_review@${'b'.repeat(64)}`,
    signingReceiptRef: `figure_review@${'c'.repeat(64)}`,
    docxSha256: docxSha,
    media: [],
    generatedBy: { tool: 'build_patent_filing', version: '0.3.0-rc.4' },
    figures: [],
    verification: { passed: true, errors: [] },
    ...overrides,
  }
}

function figureManifest(docxSha: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return manifestV3(docxSha, {
    figures: [{
      figureNumber: 1,
      acceptanceRef: `figure_acceptance@${'d'.repeat(64)}`,
      artifactRef: `drawing_artifact@${'e'.repeat(64)}`,
      artifactDigest: 'f'.repeat(64),
      sourceFigureSha256: '1'.repeat(64),
      sourceFigureKind: 'raster',
      preparedRasterSha256: sha256Edge(JPEG),
      evidenceGrade: 'pdir',
    }],
    abstractFigureNumber: 1,
    placements: [
      { order: 0, figureNumber: 1, section: 'abstract_figure', role: 'abstract-view', widthMm: 40, heightMm: 60, areaWidthMm: 40, areaHeightMm: 60 },
      { order: 1, figureNumber: 1, section: 'figures', role: 'main-page', widthMm: 10, heightMm: 15, areaWidthMm: 145, areaHeightMm: 200 },
    ],
    ...overrides,
  })
}

async function formalSetup(options: {
  withFigure?: boolean
  manifest?: Record<string, unknown> | 'absent' | 'raw'
  docxBytes?: Buffer
} = {}): Promise<{ dir: string; docxPath: string; viewPath: string; draft: SpecDraft; packagePath: string; digest: string }> {
  const dir = tempDir()
  const withFigure = options.withFigure ?? true
  const docxBytes = options.docxBytes ?? Buffer.from(fixtureDocx(withFigure
    ? { figures: [{ bytes: JPEG, widthMm: 10, heightMm: 15 }], abstractFigureNumber: 1 }
    : { figures: [] }))
  const docxPath = join(dir, '申请文件.docx')
  writeFileSync(docxPath, docxBytes)
  const manifestPath = join(dir, '申请文件.figure-delivery.json')
  if (options.manifest === undefined) {
    writeFileSync(manifestPath, JSON.stringify(withFigure ? figureManifest(sha256Edge(docxBytes)) : manifestV3(sha256Edge(docxBytes))))
  } else if (options.manifest !== 'absent') {
    writeFileSync(manifestPath, options.manifest === 'raw' ? 'not json' : JSON.stringify(options.manifest))
  }
  const viewPath = join(dir, 'view.txt')
  writeFileSync(viewPath, 'official view')
  const packagePath = writePackage(fullFiles())
  const draft = fullDraft()
  const comparison = await verifyElectronicFilingPackage({ draft, packagePath })
  return { dir, docxPath, viewPath, draft, packagePath, digest: comparison.packageDigest }
}

describe('electronic delivery report edge branches', () => {
  it('reports unreadable docx, unreadable or absent manifest and invalid manifests', async () => {
    const base = await formalSetup()
    const missingDocx = await buildElectronicDeliveryReport({
      draft: base.draft,
      docxPath: join(base.dir, 'missing.docx'),
      packagePath: base.packagePath,
      conversion: { tool: 'WORD转XML编辑器', version: 'v1' },
      verificationView: { path: base.viewPath, toolVersion: 'v1' },
      manualReview: { reviewer: 'r', decision: 'accepted', packageDigest: base.digest },
    })
    expect(missingDocx.stages.formalDocument.status).toBe('incomplete')
    expect(missingDocx.issues.some(item => item.code === 'docx-unreadable')).toBe(true)
    expect(missingDocx.conversion.inputDocxSha256).toBeUndefined()
    expect(missingDocx.stages.formalDocument.docxSha256).toBeUndefined()

    const absentManifest = await formalSetup({ manifest: 'absent' })
    const noManifest = await buildElectronicDeliveryReport({
      draft: absentManifest.draft,
      docxPath: absentManifest.docxPath,
      packagePath: absentManifest.packagePath,
      conversion: { tool: 'WORD转XML编辑器', version: 'v1' },
      verificationView: { path: absentManifest.viewPath, toolVersion: 'v1' },
      manualReview: { reviewer: 'r', decision: 'accepted', packageDigest: absentManifest.digest },
    }, new AbortController().signal)
    expect(noManifest.issues.some(item => item.code === 'delivery-manifest-unreadable')).toBe(true)
    expect(noManifest.stages.formalDocument.manifestSha256).toBeUndefined()

    const rawManifest = await formalSetup({ manifest: 'raw' })
    const badManifest = await buildElectronicDeliveryReport({
      draft: rawManifest.draft,
      docxPath: rawManifest.docxPath,
      packagePath: rawManifest.packagePath,
      conversion: { tool: 'WORD转XML编辑器', version: 'v1' },
    })
    expect(badManifest.issues.some(item => item.code === 'delivery-manifest-unreadable')).toBe(true)

    const v2Dir = tempDir()
    const v2Bytes = Buffer.from(fixtureDocx({ figures: [] }))
    const v2Path = join(v2Dir, 'a.docx')
    writeFileSync(v2Path, v2Bytes)
    writeFileSync(join(v2Dir, 'a.figure-delivery.json'), JSON.stringify({
      version: 2,
      caseId: 'CN',
      docxSha256: sha256Edge(v2Bytes),
      media: [],
      generatedBy: { tool: 'build_patent_filing', version: '1' },
      figures: [{
        figureNumber: 1,
        acceptanceRef: 'x',
        artifactRef: 'y',
        artifactDigest: 'a'.repeat(64),
        sourceFigureSha256: 'b'.repeat(64),
        sourceFigureKind: 'raster',
        preparedRasterSha256: 'c'.repeat(64),
      }],
    }))
    const v2 = await buildElectronicDeliveryReport({
      draft: draftOf(),
      docxPath: v2Path,
      packagePath: writePackage(figurelessFiles()),
      conversion: { tool: 'WORD转XML编辑器', version: 'v1' },
    })
    expect(v2.issues.some(item => item.code === 'delivery-manifest-version')).toBe(true)
    expect(v2.stages.formalDocument.deliveryProfile).toBeUndefined()
  })

  it('reports digest mismatch, verification failure, placements missing and figure preview errors', async () => {
    const digestMismatchDir = tempDir()
    const bytes = Buffer.from(fixtureDocx({ figures: [] }))
    const docxPath = join(digestMismatchDir, 'a.docx')
    writeFileSync(docxPath, bytes)
    writeFileSync(join(digestMismatchDir, 'a.figure-delivery.json'), JSON.stringify(manifestV3('0'.repeat(64), {
      verification: { passed: false, errors: ['失败'] },
    })))
    const mismatch = await buildElectronicDeliveryReport({
      draft: draftOf(),
      docxPath,
      packagePath: writePackage(figurelessFiles()),
      conversion: { tool: 'WORD转XML编辑器', version: 'v1' },
    })
    expect(mismatch.issues.some(item => item.code === 'docx-digest-mismatch')).toBe(true)
    expect(mismatch.issues.some(item => item.code === 'document-verification-failed')).toBe(true)
    expect(mismatch.issues.some(item => item.code === 'docx-digest-mismatch')).toBe(true)

    const noPlacementsDs = await formalSetup()
    const noPlacements = JSON.parse(readFileSync(join(noPlacementsDs.dir, '申请文件.figure-delivery.json'), 'utf8')) as Record<string, unknown>
    Reflect.deleteProperty(noPlacements, 'placements')
    writeFileSync(join(noPlacementsDs.dir, '申请文件.figure-delivery.json'), JSON.stringify(noPlacements))
    const noPlacementsReport = await buildElectronicDeliveryReport({
      draft: noPlacementsDs.draft,
      docxPath: noPlacementsDs.docxPath,
      packagePath: noPlacementsDs.packagePath,
      conversion: { tool: 'WORD转XML编辑器', version: 'v1' },
    })
    expect(noPlacementsReport.issues.some(item => item.code === 'document-placements-missing')).toBe(true)

    const abstractOnlyDir = tempDir()
    const abstractBytes = Buffer.from(fixtureDocx({ figures: [{ bytes: JPEG, widthMm: 10, heightMm: 15 }], abstractFigureNumber: 1 }))
    const abstractPath = join(abstractOnlyDir, 'a.docx')
    writeFileSync(abstractPath, abstractBytes)
    writeFileSync(join(abstractOnlyDir, 'a.figure-delivery.json'), JSON.stringify(figureManifest(sha256Edge(abstractBytes), {
      abstractFigureNumber: 1,
      placements: [{ order: 0, figureNumber: 1, section: 'abstract_figure', role: 'abstract-view', widthMm: 40, heightMm: 60, areaWidthMm: 40, areaHeightMm: 60 }],
    })))
    const abstractOnly = await buildElectronicDeliveryReport({
      draft: fullDraft(),
      docxPath: abstractPath,
      packagePath: writePackage(fullFiles()),
      conversion: { tool: 'WORD转XML编辑器', version: 'v1' },
    })
    expect(abstractOnly.issues.some(item => item.code === 'docx-figure-missing')).toBe(true)

    const missingOrderDir = tempDir()
    const figurelessBytes = Buffer.from(fixtureDocx({ figures: [] }))
    const missingOrderPath = join(missingOrderDir, 'a.docx')
    writeFileSync(missingOrderPath, figurelessBytes)
    writeFileSync(join(missingOrderDir, 'a.figure-delivery.json'), JSON.stringify(figureManifest(sha256Edge(figurelessBytes), {
      abstractFigureNumber: undefined,
      placements: [{ order: 0, figureNumber: 1, section: 'figures', role: 'main-page', widthMm: 10, heightMm: 15, areaWidthMm: 145, areaHeightMm: 200 }],
    })))
    const missingOrder = await buildElectronicDeliveryReport({
      draft: fullDraft(),
      docxPath: missingOrderPath,
      packagePath: writePackage(fullFiles()),
      conversion: { tool: 'WORD转XML编辑器', version: 'v1' },
    })
    expect(missingOrder.issues.some(item => item.code === 'docx-figure-missing')).toBe(true)

    const badDocxDir = tempDir()
    const badDocxPath = join(badDocxDir, 'a.docx')
    const badBytes = Buffer.from('not a docx')
    writeFileSync(badDocxPath, badBytes)
    writeFileSync(join(badDocxDir, 'a.figure-delivery.json'), JSON.stringify(manifestV3(sha256Edge(badBytes))))
    const badDocx = await buildElectronicDeliveryReport({
      draft: draftOf(),
      docxPath: badDocxPath,
      packagePath: writePackage(figurelessFiles()),
      conversion: { tool: 'WORD转XML编辑器', version: 'v1' },
    })
    expect(badDocx.issues.some(item => item.code === 'docx-figures-unreadable')).toBe(true)
  })

  it('reports a DOCX and verification view that exceed their file size caps', async () => {
    const base = await formalSetup()
    const dir = tempDir()
    const hugeDocx = join(dir, 'huge.docx')
    writeFileSync(hugeDocx, '')
    truncateSync(hugeDocx, 64 * 1024 * 1024 + 1)
    const hugeDocxReport = await buildElectronicDeliveryReport({
      draft: base.draft,
      docxPath: hugeDocx,
      packagePath: base.packagePath,
      conversion: { tool: 'WORD转XML编辑器', version: 'v1' },
    })
    expect(hugeDocxReport.stages.formalDocument.status).toBe('incomplete')
    const docxIssue = hugeDocxReport.issues.find(item => item.code === 'docx-unreadable')
    expect(docxIssue).toBeDefined()
    expect(docxIssue?.message).toContain('文件大小上限')

    const hugeView = join(dir, 'huge-view.bin')
    writeFileSync(hugeView, '')
    truncateSync(hugeView, 64 * 1024 * 1024 + 1)
    const hugeViewReport = await buildElectronicDeliveryReport({
      draft: base.draft,
      docxPath: base.docxPath,
      packagePath: base.packagePath,
      conversion: { tool: 'WORD转XML编辑器', version: 'v1' },
      verificationView: { path: hugeView, toolVersion: 'v1' },
    })
    expect(hugeViewReport.issues).toContainEqual(expect.objectContaining({ code: 'verification-view-too-large' }))
    expect(hugeViewReport.verificationView).toBeUndefined()
  })

  it('binds formal delivery manifest draft digest and embedded figures to the finished document', async () => {
    const base = await formalSetup()
    const common = {
      draft: base.draft,
      docxPath: base.docxPath,
      packagePath: base.packagePath,
      conversion: { tool: 'WORD转XML编辑器', version: 'v1' },
    }
    const digestMismatch = await buildElectronicDeliveryReport({
      ...common,
      expectedDraftDigest: `sha256:${'0'.repeat(64)}`,
    })
    expect(digestMismatch.stages.formalDocument.status).toBe('incomplete')
    expect(digestMismatch.issues.some(item => item.code === 'document-draft-digest-mismatch')).toBe(true)

    const dir = tempDir()
    const docxBytes = Buffer.from(fixtureDocx({ figures: [{ bytes: JPEG, widthMm: 10, heightMm: 15 }], abstractFigureNumber: 1 }))
    const docxPath = join(dir, '申请文件.docx')
    writeFileSync(docxPath, docxBytes)
    const manifest = figureManifest(sha256Edge(docxBytes))
    const figures = manifest['figures'] as Record<string, unknown>[]
    const modified = {
      ...manifest,
      figures: [{ ...figures[0], preparedRasterSha256: '0'.repeat(64) }],
    }
    writeFileSync(join(dir, '申请文件.figure-delivery.json'), JSON.stringify(modified))
    const contentMismatch = await buildElectronicDeliveryReport({
      ...common,
      docxPath,
    })
    expect(contentMismatch.stages.formalDocument.status).toBe('incomplete')
    expect(contentMismatch.issues.some(item => item.code === 'docx-figure-content-mismatch')).toBe(true)

    const pixelDir = tempDir()
    const png = waitPngBlack()
    const pixelBytes = Buffer.from(fixtureDocx({ figures: [{ bytes: png, widthMm: 10, heightMm: 15 }], abstractFigureNumber: 1 }))
    const pixelPath = join(pixelDir, '申请文件.docx')
    writeFileSync(pixelPath, pixelBytes)
    const pixelManifest = figureManifest(sha256Edge(pixelBytes))
    const pixelFigures = pixelManifest['figures'] as Record<string, unknown>[]
    writeFileSync(join(pixelDir, '申请文件.figure-delivery.json'), JSON.stringify({
      ...pixelManifest,
      figures: [{
        ...pixelFigures[0],
        preparedRasterSha256: '0'.repeat(64),
        preparedImage: inspectImageBytes(new Uint8Array(png)),
      }],
    }))
    const pixelMatch = await buildElectronicDeliveryReport({
      ...common,
      docxPath: pixelPath,
    })
    expect(pixelMatch.stages.formalDocument.status).toBe('complete')
    expect(pixelMatch.issues.some(item => item.code === 'docx-figure-content-mismatch')).toBe(false)
  })

  it('reports verification view and manual review branches', async () => {
    const base = await formalSetup()
    const common = {
      draft: base.draft,
      docxPath: base.docxPath,
      packagePath: base.packagePath,
      conversion: { tool: 'WORD转XML编辑器', version: 'v1' },
    }
    const noView = await buildElectronicDeliveryReport({ ...common })
    expect(noView.issues.some(item => item.code === 'verification-view-missing')).toBe(true)
    expect(noView.issues.some(item => item.code === 'manual-review-missing')).toBe(true)

    const unreadableView = await buildElectronicDeliveryReport({
      ...common,
      verificationView: { path: join(base.dir, 'missing-view.txt'), toolVersion: 'v1' },
    })
    expect(unreadableView.issues.some(item => item.code === 'verification-view-unreadable')).toBe(true)

    const emptyPath = join(base.dir, 'empty.txt')
    writeFileSync(emptyPath, '')
    const emptyView = await buildElectronicDeliveryReport({
      ...common,
      verificationView: { path: emptyPath, toolVersion: 'v1' },
    })
    expect(emptyView.issues.some(item => item.code === 'verification-view-empty')).toBe(true)

    const badRef = await buildElectronicDeliveryReport({
      ...common,
      cwd: base.dir,
      verificationView: { path: 'view.txt', toolVersion: 'v1', kind: 'official-preview', ref: `official_view@${'0'.repeat(64)}` },
      manualReview: { reviewer: 'r', decision: 'pending', packageDigest: base.digest, note: '待复核' },
    })
    expect(badRef.issues.some(item => item.code === 'verification-view-digest-mismatch')).toBe(true)
    expect(badRef.issues.some(item => item.code === 'manual-review-pending')).toBe(true)

    const goodRef = await buildElectronicDeliveryReport({
      ...common,
      cwd: base.dir,
      verificationView: { path: 'view.txt', toolVersion: 'v1', ref: `official_view@${sha256Edge(Buffer.from('official view'))}` },
      manualReview: { reviewer: 'r', decision: 'rejected', packageDigest: base.digest, note: '不合格' },
    })
    expect(goodRef.issues.some(item => item.code === 'manual-review-rejected')).toBe(true)
    expect(goodRef.verificationView?.kind).toBe('official-xml-check')

    const rejectedNoNote = await buildElectronicDeliveryReport({
      ...common,
      verificationView: { path: base.viewPath, toolVersion: 'v1' },
      manualReview: { reviewer: 'r', decision: 'rejected', packageDigest: base.digest },
    })
    expect(rejectedNoNote.issues.find(item => item.code === 'manual-review-rejected')?.message).toContain('未填写说明')

    const stale = await buildElectronicDeliveryReport({
      ...common,
      verificationView: { path: base.viewPath, toolVersion: 'v1' },
      manualReview: { reviewer: 'r', decision: 'accepted', packageDigest: 'e'.repeat(64) },
    })
    expect(stale.issues.some(item => item.code === 'manual-review-stale')).toBe(true)
    expect(stale.manualReview?.boundToCurrentPackage).toBe(false)

    const expectedMatch = await buildElectronicDeliveryReport({
      ...common,
      verificationView: { path: base.viewPath, toolVersion: 'v1' },
      manualReview: { reviewer: 'r', decision: 'accepted', packageDigest: base.digest, reviewedAt: '2026-12-19' },
      expectedPackageDigest: base.digest,
    })
    expect(expectedMatch.stages.electronicCheck.status).toBe('passed')

    const invalidDate = await buildElectronicDeliveryReport({
      ...common,
      verificationView: { path: base.viewPath, toolVersion: 'v1' },
      manualReview: { reviewer: 'r', decision: 'accepted', packageDigest: base.digest },
      submissionReceipt: { receiptId: 'R1', receivedAt: ' ', source: 'official-system' },
    })
    expect(invalidDate.issues.some(item => item.code === 'submission-receipt-invalid')).toBe(true)
    const submitted = await buildElectronicDeliveryReport({
      ...common,
      verificationView: { path: base.viewPath, toolVersion: 'v1' },
      manualReview: { reviewer: 'r', decision: 'accepted', packageDigest: base.digest },
      submissionReceipt: { receiptId: 'R1', receivedAt: '2026-12-19', source: 'official-system' },
    })
    expect(submitted.stages.manualSubmission.status).toBe('submitted')
    expect(renderElectronicDeliveryReport(submitted)).toContain('已提交')
  })

  it('resolves editor package abstract-figure designation through bound manual attestation', async () => {
    const base = await formalSetup()
    const officialFiles = fullFiles()
    Reflect.deleteProperty(officialFiles, '110101/110101.xml')
    const officialDir = writePackage(officialFiles)
    const comparison = await verifyElectronicFilingPackage({
      draft: base.draft,
      packagePath: officialDir,
      referenceImages: [{ figureNumber: 1, bytes: new Uint8Array(JPEG) }],
    })
    expect(comparison.status).toBe('not_assessed')
    const common = {
      draft: base.draft,
      docxPath: base.docxPath,
      packagePath: officialDir,
      conversion: { tool: 'WORD转XML编辑器', version: 'V4.3_2_20261125' },
      verificationView: { path: base.viewPath, toolVersion: 'V4.3_2_20261125' },
    }
    const noAttestation = await buildElectronicDeliveryReport({
      ...common,
      manualReview: { reviewer: 'r', decision: 'accepted', packageDigest: comparison.packageDigest },
    })
    expect(noAttestation.stages.electronicCheck.status).toBe('not_assessed')
    expect(noAttestation.issues.some(item => item.code === 'abstract-figure-designation-unmeasured')).toBe(true)

    const resolved = await buildElectronicDeliveryReport({
      ...common,
      manualReview: { reviewer: 'r', decision: 'accepted', packageDigest: comparison.packageDigest, abstractFigureNumber: 1 },
    })
    expect(resolved.stages.electronicCheck.status).toBe('passed')
    expect(resolved.electronicReady).toBe(true)
    expect(resolved.manualReview?.abstractFigureNumber).toBe(1)
    expect(resolved.issues.some(item => item.code === 'abstract-figure-designation-unmeasured')).toBe(false)

    const defaultAbstract = fullDraft()
    Reflect.deleteProperty(defaultAbstract, 'abstractFigure')
    const defaultComparison = await verifyElectronicFilingPackage({
      draft: defaultAbstract,
      packagePath: officialDir,
      referenceImages: [{ figureNumber: 1, bytes: new Uint8Array(JPEG) }],
    })
    const defaultResolved = await buildElectronicDeliveryReport({
      ...common,
      draft: defaultAbstract,
      manualReview: { reviewer: 'r', decision: 'accepted', packageDigest: defaultComparison.packageDigest, abstractFigureNumber: 1 },
    })
    expect(defaultResolved.stages.electronicCheck.status).toBe('passed')

    const pending = await buildElectronicDeliveryReport({
      ...common,
      manualReview: { reviewer: 'r', decision: 'pending', packageDigest: comparison.packageDigest, abstractFigureNumber: 1 },
    })
    expect(pending.stages.electronicCheck.status).toBe('not_assessed')

    const mismatched = await buildElectronicDeliveryReport({
      ...common,
      manualReview: { reviewer: 'r', decision: 'accepted', packageDigest: comparison.packageDigest, abstractFigureNumber: 2 },
    })
    expect(mismatched.stages.electronicCheck.status).toBe('failed')
    expect(mismatched.issues.some(item => item.code === 'manual-abstract-figure-mismatch')).toBe(true)

    for (const invalid of [0, 1.5]) {
      const invalidReport = await buildElectronicDeliveryReport({
        ...common,
        manualReview: { reviewer: 'r', decision: 'accepted', packageDigest: comparison.packageDigest, abstractFigureNumber: invalid },
      })
      expect(invalidReport.issues.some(item => item.code === 'manual-abstract-figure-invalid')).toBe(true)
    }

    const requestMatched = await buildElectronicDeliveryReport({
      ...common,
      packagePath: base.packagePath,
      manualReview: { reviewer: 'r', decision: 'accepted', packageDigest: base.digest, abstractFigureNumber: 1 },
    })
    expect(requestMatched.stages.electronicCheck.status).toBe('passed')

    const figurelessDir = tempDir()
    const figurelessDocx = fixtureDocx({ figures: [] })
    const figurelessDocxPath = join(figurelessDir, 'a.docx')
    writeFileSync(figurelessDocxPath, figurelessDocx)
    writeFileSync(join(figurelessDir, 'a.figure-delivery.json'), JSON.stringify(manifestV3(sha256Edge(figurelessDocx))))
    const figurelessPackage = writePackage(figurelessFiles())
    const figurelessComparison = await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: figurelessPackage })
    const unexpected = await buildElectronicDeliveryReport({
      draft: draftOf(),
      docxPath: figurelessDocxPath,
      packagePath: figurelessPackage,
      conversion: { tool: 'WORD转XML编辑器', version: 'V4.3_2_20261125' },
      verificationView: { path: base.viewPath, toolVersion: 'V4.3_2_20261125' },
      manualReview: { reviewer: 'r', decision: 'accepted', packageDigest: figurelessComparison.packageDigest, abstractFigureNumber: 1 },
    })
    expect(unexpected.issues.some(item => item.code === 'manual-abstract-figure-unexpected')).toBe(true)
  })

  it('renders failed, not-assessed and missing-file report shapes', async () => {
    const base = await formalSetup()
    const failedReport = await buildElectronicDeliveryReport({
      draft: base.draft,
      docxPath: base.docxPath,
      packagePath: base.packagePath,
      conversion: { tool: 'WORD转XML编辑器', version: 'v1' },
      expectedPackageDigest: '0'.repeat(64),
    })
    const renderedFailed = renderElectronicDeliveryReport(failedReport)
    expect(renderedFailed).toContain('未通过')
    expect(renderedFailed).toContain('待人工提交')

    const manual: ElectronicDeliveryReport = {
      ...failedReport,
      stages: {
        ...failedReport.stages,
        electronicCheck: { ...failedReport.stages.electronicCheck, status: 'not_assessed' },
        manualSubmission: { label: '待人工提交', status: 'awaiting_manual_submission' },
      },
      standard: {
        id: failedReport.standard.id,
        dtd: failedReport.standard.dtd,
        dataStandardName: failedReport.standard.dataStandardName,
        noticePublishedAt: failedReport.standard.noticePublishedAt,
        effectiveAt: failedReport.standard.effectiveAt,
      },
      issues: [
        { code: 'a', message: '无文件', blocking: true },
        { code: 'b', message: '有文件', blocking: false, file: 'f.xml' },
        { code: 'c', message: '有行', blocking: true, file: 'f.xml', line: 2 },
        { code: 'd', message: '有节点', blocking: true, file: 'f.xml', node: 'n' },
      ],
      figureMappings: [{ figureNumber: 1, contentStatus: 'missing' }],
    }
    const renderedManual = renderElectronicDeliveryReport(manual)
    expect(renderedManual).toContain('待处理')
    expect(renderedManual).toContain('官方 缺失')
    expect(renderedManual).toContain('有文件')
    expect(renderedManual).toContain(':2')
    expect(renderedManual).toContain(' n]')
  })
})

describe('python image comparator unit branches', () => {
  const reference = { figureNumber: 1, bytes: new Uint8Array([0xff, 0xd8, 0xff]), path: 'ref' }
  const candidate = { figureNumber: 1, book: '100003', file: 'a.jpg', entryPath: '100003/a.jpg', node: 'n', line: 1, declaredFormat: 'jpg', bytes: new Uint8Array([0xff, 0xd8, 0xff]) }

  it('covers cancellation, output parsing, failures, timeout and extension selection', async () => {
    const aborted = new AbortController()
    aborted.abort()
    const cancelled = createPythonImageComparator({ subprocess: fakeSubprocess(() => stdoutHandle('{}')).spawner, pythonPath: '/usr/bin/python3', signal: aborted.signal })
    expect(await cancelled({ reference, candidate })).toEqual({ status: 'unmeasured', reason: 'cancelled' })

    for (const stdout of ['not json', '[]', '{"status":"bad","reason":"x"}', '{"status":"same","reason":"x"}', '{"status":"different","reason":"x"}', '{"status":"unmeasured","reason":"x"}']) {
      const comparator = createPythonImageComparator({
        subprocess: fakeSubprocess(() => stdoutHandle(stdout)).spawner,
        pythonPath: '/usr/bin/python3',
        timeoutMs: 1000,
        cwd: tempDir(),
      })
      const result = await comparator({ reference, candidate })
      expect(['same', 'different', 'unmeasured']).toContain(result.status)
    }

    const failed = createPythonImageComparator({
      subprocess: fakeSubprocess(() => stdoutHandle('', { exitCode: 1, signal: null, stderr: 'bad' })).spawner,
      pythonPath: '/usr/bin/python3',
    })
    const failure = await failed({ reference, candidate })
    expect(failure.status).toBe('unmeasured')
    if (failure.status === 'unmeasured') expect(failure.reason).toContain('image-compare-failed')

    const timedOut = createPythonImageComparator({
      subprocess: fakeSubprocess(() => stdoutHandle('', { exitCode: null, signal: 'SIGTERM', delayMs: 30 })).spawner,
      pythonPath: '/usr/bin/python3',
      timeoutMs: 1,
    })
    expect(await timedOut({ reference, candidate })).toEqual({ status: 'unmeasured', reason: 'image-compare-timeout' })

    const missingStreams = createPythonImageComparator({
      subprocess: fakeSubprocess(() => stdoutHandle('{"status":"same","reason":"ok"}', { exitCode: 0, signal: null, streams: { stdout: false, stderr: false } })).spawner,
      pythonPath: '/usr/bin/python3',
    })
    expect((await missingStreams({ reference, candidate })).status).toBe('unmeasured')

    const extensions: string[] = []
    const capture = fakeSubprocess((spec) => {
      extensions.push(spec.argv.join(' '))
      return stdoutHandle(JSON.stringify({ status: 'same', reason: 'ok' }))
    })
    const comparator = createPythonImageComparator({ subprocess: capture.spawner, timeoutMs: 1000 })
    const savedPath = process.env.DSH_PYTHON_PATH
    process.env.DSH_PYTHON_PATH = '/bin/sh'
    try {
      await comparator({
        reference: { figureNumber: 1, bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]) },
        candidate: { ...candidate, declaredFormat: 'tif', bytes: new Uint8Array([1, 2]) },
      })
      await comparator({
        reference: { figureNumber: 1, bytes: new Uint8Array([1, 2]) },
        candidate: { ...candidate, declaredFormat: 'st33', bytes: new Uint8Array([1, 2]) },
      })
    } finally {
      if (savedPath === undefined) Reflect.deleteProperty(process.env, 'DSH_PYTHON_PATH')
      else process.env.DSH_PYTHON_PATH = savedPath
    }
    expect(extensions[0]).toContain('reference.png')
    expect(extensions[0]).toContain('candidate.tif')
    expect(extensions[1]).toContain('reference.img')
    expect(extensions[1]).toContain('candidate.img')
  })
})

describe('tool argument validation branches', () => {
  it('rejects partial review/receipt input and accepts full options', async () => {
    const dir = tempDir()
    const docx = fixtureDocx({ figures: [] })
    const docxPath = join(dir, 'a.docx')
    writeFileSync(docxPath, docx)
    writeFileSync(join(dir, 'a.figure-delivery.json'), JSON.stringify(manifestV3(sha256Edge(docx))))
    const viewPath = join(dir, 'view.txt')
    writeFileSync(viewPath, 'view')
    const packagePath = join(dir, 'package')
    cpSync(writePackage(figurelessFiles()), packagePath, { recursive: true })
    const comparison = await verifyElectronicFilingPackage({ draft: draftOf(), packagePath })
    const tool = createVerifyPatentElectronicDeliveryTool({
      subprocess: fakeSubprocess(() => stdoutHandle('{"status":"same","reason":"ok"}')).spawner,
      pythonPath: '/usr/bin/python3',
      resolveCwd: async () => dir,
      timeoutMs: 1000,
    })
    const base = {
      draft: draftOf(),
      docx: 'a.docx',
      package: 'package',
      conversion_tool: 'WORD转XML编辑器',
      conversion_version: 'v1',
    }
    await expect(tool.execute({ ...base, reviewer: 'r' }, { signal: new AbortController().signal } as never)).rejects.toThrow(/同时给出/)
    await expect(tool.execute({ ...base, submission_receipt_id: 'r' }, { signal: new AbortController().signal } as never)).rejects.toThrow(/同时给出/)
    await expect(tool.execute({ ...base, reviewer: 'r', review_decision: 'accepted' }, { signal: new AbortController().signal } as never)).rejects.toThrow(/同时给出/)
    await expect(tool.execute(
      { ...base, review_abstract_figure_number: 1 },
      { signal: new AbortController().signal } as never,
    )).rejects.toThrow(/同时给出/)

    const value = await tool.execute({
      ...base,
      conversion_platform: 'Windows',
      conversion_at: '2026-12-19',
      verification_view: 'view.txt',
      verification_view_kind: 'official-preview',
      verification_view_tool_version: 'v1',
      reviewer: 'r',
      review_decision: 'accepted',
      review_package_digest: comparison.packageDigest,
      review_abstract_figure_number: 1,
      review_note: 'ok',
      reviewed_at: '2026-12-19',
      submission_receipt_id: 'R1',
      submission_receipt_received_at: '2026-12-19',
      submission_receipt_source: 'official-system',
      expected_package_digest: comparison.packageDigest,
    }, { signal: new AbortController().signal } as never)
    expect(validateJsonSchemaValue((tool.output as { schema: JsonSchemaNode }).schema, value)).toEqual([])
    const rendered = tool.output.render?.({}, value as never) as { text: string }[]
    expect(rendered[0]?.text).toContain('已提交')

    const noView = await tool.execute({ ...base }, { signal: new AbortController().signal } as never)
    expect(validateJsonSchemaValue((tool.output as { schema: JsonSchemaNode }).schema, noView)).toEqual([])
  })
})

describe('remaining branch coverage', () => {
  it('covers XML unclosed start tag, comparison long text and default abstract figure', async () => {
    expect(() => parseXmlDocument('<r/ >')).toThrow(/开始标签未闭合/)
    expect(() => parseXmlDocument('<!DOCTYPE r SYSTEM "x"')).toThrow(/DOCTYPE 未闭合/)

    const longClaim = '长'.repeat(90)
    const longPackage = writePackage({
      ...figurelessFiles(),
      '100001/100001.xml': book(`<cn-claims><claim num="1"><claim-text>${longClaim}</claim-text></claim></cn-claims>`),
    })
    const longResult = await verifyElectronicFilingPackage({ draft: draftOf({ claims: ['短'] }), packagePath: longPackage })
    expect(longResult.issues.some(item => item.code === 'claim-content-mismatch')).toBe(true)

    const defaultFigure = await verifyElectronicFilingPackage({
      draft: draftOf({ figureFiles: ['fig1.jpg'] }),
      packagePath: writePackage(fullFiles()),
    })
    // fullFiles 的请求书指定图1；缺省摘要附图按图1匹配。
    expect(defaultFigure.abstractFigure).toMatchObject({ expected: 1, designated: 1, status: 'matched' })

    const conflictNoExpected = writePackage({
      ...figurelessFiles(),
      '110101/110101.xml': '<?xml version="1.0"?><发明专利请求书><摘要附图><图号>1</图号></摘要附图></发明专利请求书>',
      '120101/120101.xml': '<?xml version="1.0"?><实用新型专利请求书><摘要附图><图号>2</图号></摘要附图></实用新型专利请求书>',
    })
    const conflictResult = await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: conflictNoExpected })
    expect(conflictResult.issues.some(item => item.code === 'abstract-figure-designation-conflict')).toBe(true)
  })

  it('covers transcoded PNG same pixels, missing img-format and big-endian tif/st35', async () => {
    const dir = writePackage(fullFiles())
    const refDir = tempDir()
    const transcoded = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4AWP4//8/AAX+Av4fbPrrAAAAAElFTkSuQmCC', 'base64')
    const original = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC', 'base64')
    const refPath = join(refDir, 'ref.png')
    writeFileSync(refPath, transcoded)
    const pngOfficial = writePackage({
      ...fullFiles(),
      '100003/100003.xml': book('<cn-drawings><figure num="1" figure-labels="图1"><img file="0001.jpg" img-format="jpg" wi="1" he="1"/></figure></cn-drawings>'),
      '100003/0001.jpg': original,
    })
    const samePixels = await verifyElectronicFilingPackage({ draft: fullDraft({ figureFiles: [refPath] }), packagePath: pngOfficial })
    expect(samePixels.figures[0]?.contentStatus).toBe('same')

    const noFormat = writePackage({
      ...fullFiles(),
      '100003/100003.xml': book('<cn-drawings><figure num="1" figure-labels="图1"><img file="0001.jpg" wi="1" he="1"/></figure></cn-drawings>'),
    })
    expect((await verifyElectronicFilingPackage({ draft: fullDraft(), packagePath: noFormat })).issues.some(item => item.code === 'image-format-unsupported')).toBe(true)

    const slashPath = writePackage({
      ...fullFiles(),
      '100003/100003.xml': book('<cn-drawings><figure num="1" figure-labels="图1"><img file="/abs.jpg" img-format="jpg" wi="1" he="1"/></figure></cn-drawings>'),
    })
    expect((await verifyElectronicFilingPackage({ draft: fullDraft(), packagePath: slashPath })).issues.some(item => item.code === 'image-path-invalid')).toBe(true)

    const tifBE = writePackage({
      ...fullFiles(),
      '100003/0002.tif': Buffer.from([0x4d, 0x4d, 0x00, 0x2a]),
      '100003/0003.st35': Buffer.from([1, 2]),
      '100003/100003.xml': book('<cn-drawings><figure num="1" figure-labels="图1"><img file="0002.tif" img-format="tif" wi="1" he="1"/></figure><figure num="2" figure-labels="图2"><img file="0003.st35" img-format="st35" wi="1" he="1"/></figure></cn-drawings>'),
    })
    const tifResult = await verifyElectronicFilingPackage({ draft: fullDraft({ figureFiles: [join(refDir, 'ref.png'), join(refDir, 'ref.png')] }), packagePath: tifBE })
    expect(tifResult.issues.some(item => item.code === 'image-format-mismatch')).toBe(false)

    void dir
  })

  it('covers archive size, XML size and directory size limits', async () => {
    const hugeZip = join(tempDir(), 'huge.zip')
    writeFileSync(hugeZip, Buffer.alloc(64 * 1024 * 1024 + 1))
    await expect(verifyElectronicFilingPackage({ draft: draftOf(), packagePath: hugeZip })).rejects.toThrow(/压缩文件超过/)

    const hugeXmlDir = writePackage({ ...figurelessFiles(), '100001/100001.xml': 'x'.repeat(8 * 1024 * 1024 + 1) })
    const hugeXmlResult = await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: hugeXmlDir })
    expect(hugeXmlResult.issues.some(item => item.code === 'xml-too-large')).toBe(true)

    const hugeDir = writePackage(figurelessFiles())
    writeFileSync(join(hugeDir, 'big.bin'), Buffer.alloc(33 * 1024 * 1024))
    await expect(verifyElectronicFilingPackage({ draft: draftOf(), packagePath: hugeDir })).rejects.toThrow(/超过读取限制/)
  })

  it('builds a report without a standard version and covers tool path errors/options', async () => {
    const dir = tempDir()
    const docx = fixtureDocx({ figures: [] })
    const docxPath = join(dir, 'a.docx')
    writeFileSync(docxPath, docx)
    writeFileSync(join(dir, 'a.figure-delivery.json'), JSON.stringify(manifestV3(sha256Edge(docx))))
    const noVersionDir = writePackage({
      '100001/100001.xml': book('<cn-claims><claim num="1"><claim-text>一种装置，其特征在于，包括本体。</claim-text></claim></cn-claims>', 'lang="zh" country="CN"', false),
    })
    cpSync(noVersionDir, join(dir, 'package'), { recursive: true })
    const report = await buildElectronicDeliveryReport({
      draft: draftOf(),
      docxPath,
      packagePath: join(dir, 'package'),
      conversion: { tool: 'WORD转XML编辑器', version: 'v1' },
    })
    expect(report.standard.version).toBeUndefined()
    expect(report.stages.electronicCheck.status).toBe('failed')

    const tool = createVerifyPatentElectronicDeliveryTool({
      subprocess: fakeSubprocess(() => stdoutHandle('{"status":"same","reason":"ok"}')).spawner,
      resolveCwd: async () => dir,
    })
    for (const bad of [
      { docx: '../escape.docx' },
      { package: '../escape-package' },
      { verification_view: '../escape-view.txt' },
    ]) {
      await expect(tool.execute({
        draft: draftOf(),
        docx: 'a.docx',
        package: 'package',
        conversion_tool: 'WORD转XML编辑器',
        conversion_version: 'v1',
        ...bad,
      }, { signal: new AbortController().signal } as never)).rejects.toThrow(/越出工作目录/)
    }
    const value = await tool.execute({
      draft: draftOf(),
      docx: 'a.docx',
      package: 'package',
      conversion_tool: 'WORD转XML编辑器',
      conversion_version: 'v1',
    }, { signal: new AbortController().signal } as never)
    expect(validateJsonSchemaValue((tool.output as { schema: JsonSchemaNode }).schema, value)).toEqual([])
  })
})

describe('final branch coverage', () => {
  it('covers table unknown child, out-of-sequence figure and undefined explicit reference', async () => {
    const tableUnknown = writePackage({
      ...figurelessFiles(),
      '100002/100002.xml': book(`<description><invention-title>一种装置</invention-title>
        <technical-field><heading>技术领域</heading><p num="1" Italic="0">本发明涉及装置领域。</p></technical-field>
        <background-art><heading>背景技术</heading><p num="2" Italic="0">现有装置存在不足。</p></background-art>
        <disclosure><heading>发明内容</heading><p num="3" Italic="0">本发明提供一种装置。</p></disclosure>
        <mode-for-invention><heading>具体实施方式</heading><p num="4" Italic="0">实施例包括本体。</p><table><row><entry>a</entry></row><colspec/></table></mode-for-invention>
        </description>`),
    })
    const tableResult = await verifyElectronicFilingPackage({ draft: draftOf(), packagePath: tableUnknown })
    expect(tableResult.status).not.toBe('passed')

    const sequence = writePackage({
      ...fullFiles(),
      '100003/100003.xml': book('<cn-drawings><figure num="2" figure-labels="图1"><img file="0001.jpg" img-format="jpg" wi="10" he="15"/></figure></cn-drawings>'),
    })
    const seqResult = await verifyElectronicFilingPackage({
      draft: fullDraft(),
      packagePath: sequence,
      referenceImages: [{ figureNumber: 1 }],
    })
    expect(seqResult.issues.some(item => item.code === 'figure-number-sequence')).toBe(true)

    const implicitRef = await verifyElectronicFilingPackage({
      draft: fullDraft({ figureFiles: [join(tempDir(), 'ref.jpg')] }),
      packagePath: writePackage(fullFiles()),
      referenceImages: [{ figureNumber: 1 }],
    })
    expect(implicitRef.issues.some(item => item.code === 'reference-figure-missing')).toBe(true)
  })

  it('uses conversion version when view tool version is omitted', async () => {
    const dir = tempDir()
    const docx = fixtureDocx({ figures: [] })
    const docxPath = join(dir, 'a.docx')
    writeFileSync(docxPath, docx)
    writeFileSync(join(dir, 'a.figure-delivery.json'), JSON.stringify(manifestV3(sha256Edge(docx))))
    cpSync(writePackage(figurelessFiles()), join(dir, 'package'), { recursive: true })
    const viewPath = join(dir, 'view.txt')
    writeFileSync(viewPath, 'view')
    const tool = createVerifyPatentElectronicDeliveryTool({
      subprocess: fakeSubprocess(() => stdoutHandle('{"status":"same","reason":"ok"}')).spawner,
      resolveCwd: async () => dir,
    })
    const value = await tool.execute({
      draft: draftOf(),
      docx: 'a.docx',
      package: 'package',
      conversion_tool: 'WORD转XML编辑器',
      conversion_version: 'V9',
      verification_view: 'view.txt',
    }, { signal: new AbortController().signal } as never)
    const rendered = renderElectronicDeliveryReport(value as ElectronicDeliveryReport)
    expect(rendered).toContain('核对视图：')
  })
})
