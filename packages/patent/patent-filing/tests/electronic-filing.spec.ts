import { createHash } from 'node:crypto'
import { deflateSync } from 'node:zlib'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import type { SpecDraft } from '@deepseek-ai/dsh-patent-core'
import type { ElectronicImageComparator } from '@deepseek-ai/dsh-patent-filing'
import { validateJsonSchemaValue, type JsonSchemaNode } from '@deepseek-ai/dsh-tools'
import { fakeSubprocess, stdoutHandle } from './helpers.ts'
import { parseXmlDocument } from '../src/filing/electronic/xml.ts'
import { verifyElectronicFilingPackage } from '../src/filing/electronic/compare.ts'
import {
  buildElectronicDeliveryReport,
  renderElectronicDeliveryReport,
} from '../src/filing/electronic/delivery-report.ts'
import { createVerifyPatentElectronicDeliveryTool } from '../src/tool/verify-patent-electronic-delivery.ts'
import { fixtureDocx } from './docx-fixture.ts'

const FIXTURE_ROOT = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'electronic-filing')
const UM = join(FIXTURE_ROOT, 'utility-model-two-figures')
const FIGURELESS = join(FIXTURE_ROOT, 'invention-figureless')
const EDITED = join(FIXTURE_ROOT, 'invention-edited')
const temporary: string[] = []

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temporary.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const META = {
  caseNumber: 'CN-2026-1',
  title: '',
  applicant: '示例申请人',
  inventor: '示例发明人',
  agent: '示例代理机构',
  date: '2026-12-19',
}

function utilityDraft(): SpecDraft {
  return {
    meta: { ...META, title: '一种安装座' },
    claims: [
      '一种安装座，其特征在于，包括壳体与弹簧。',
      '根据权利要求1所述的安装座，其特征在于，所述壳体上设有限位套。',
    ],
    abstract: ['本发明公开了一种安装座，包括壳体与弹簧。'],
    figureFiles: [join(UM, '100003', '0001.jpg'), join(UM, '100003', '0002.jpg')],
    abstractFigure: '2',
    patentType: 'utility_model',
    sections: {
      technicalField: [{ kind: 'paragraph', text: '本发明涉及机械安装技术领域，具体涉及一种安装座。' }],
      background: [{ kind: 'paragraph', text: '现有安装座缺少限位结构，弹簧容易偏斜。' }],
      summary: [{ kind: 'paragraph', text: '本发明提供一种安装座，包括壳体与弹簧，能够限制弹簧偏斜。' }],
      drawingDescriptions: [{ kind: 'list', items: ['安装座的示意图', '安装座的剖视图'] }],
      embodiment: [{ kind: 'paragraph', text: '实施例中，安装座包括壳体与弹簧，壳体上设有限位套。' }],
    },
  }
}

function figurelessDraft(): SpecDraft {
  return {
    meta: { ...META, title: '一种检测方法' },
    claims: ['一种检测方法，其特征在于，包括获得检测信号。'],
    abstract: ['本发明公开一种检测方法，能够提高检测精度。'],
    figureFiles: [],
    sections: {
      technicalField: [{ kind: 'paragraph', text: '本发明涉及信号检测技术领域。' }],
      background: [{ kind: 'paragraph', text: '现有检测方法精度不足。' }],
      summary: [{ kind: 'paragraph', text: '本发明提供一种检测方法，能够提高检测精度。' }],
      drawingDescriptions: [],
      embodiment: [{ kind: 'paragraph', text: '实施例中，获得检测信号并计算检测结果。' }],
    },
  }
}

function editedDraft(): SpecDraft {
  return {
    meta: { ...META, title: '一种控制装置' },
    claims: [
      '一种控制装置，其特征在于，包括控制器与传感器。',
      '根据权利要求1所述的控制装置，其特征在于，所述控制器连接所述传感器。',
    ],
    abstract: ['本发明公开一种控制装置，包括控制器与传感器。'],
    figureFiles: [join(EDITED, '100003', '0001.jpg')],
    abstractFigure: '1',
    patentType: 'invention',
    sections: {
      technicalField: [{ kind: 'paragraph', text: '本发明涉及自动控制技术领域。' }],
      background: [{ kind: 'paragraph', text: '现有控制装置缺少部件对应表。' }],
      summary: [{ kind: 'paragraph', text: '本发明提供一种控制装置，包括控制器与传感器。' }],
      drawingDescriptions: [{ kind: 'list', items: ['控制装置的框图'] }],
      embodiment: [
        { kind: 'paragraph', text: '实施例中，控制器连接传感器。' },
        { kind: 'table', name: '部件标记表', header: ['部件', '标记'], rows: [['控制器', '1']] },
      ],
    },
  }
}

function cloneFixture(source: string): string {
  const dir = tempDir('dsh-elec-pkg-')
  cpSync(source, dir, { recursive: true })
  return dir
}

function zipFixture(source: string, prefix = ''): string {
  const entries: Record<string, Uint8Array> = {}
  for (const path of ['100001/100001.xml', '100002/100002.xml', '100003/100003.xml', '100004/100004.xml', '120101/120101.xml']) {
    try {
      entries[`${prefix}${path}`] = new Uint8Array(readFileSync(join(source, path)))
    } catch (error) {
      // 夹具不含该文件。
      void error
    }
  }
  for (const path of ['100003/0001.jpg', '100003/0002.jpg']) {
    try {
      entries[`${prefix}${path}`] = new Uint8Array(readFileSync(join(source, path)))
    } catch (error) {
      // 夹具不含该文件。
      void error
    }
  }
  const zipPath = join(tempDir('dsh-elec-zip-'), 'package.zip')
  writeFileSync(zipPath, zipSync(entries))
  return zipPath
}

function crc32(data: Buffer): number {
  let crc = 0xffffffff
  for (const byte of data) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
  }
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuffer = Buffer.from(type, 'ascii')
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const checksum = Buffer.alloc(4)
  checksum.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])))
  return Buffer.concat([length, typeBuffer, data, checksum])
}

function whitePng(width: number, height: number): Buffer {
  const row = Buffer.alloc(1 + width * 3, 255)
  row[0] = 0
  const raw = Buffer.concat(Array.from({ length: height }, () => row))
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

const sameComparator: ElectronicImageComparator = () => ({ status: 'same' })
const differentComparator: ElectronicImageComparator = () => ({ status: 'different', reason: '测试判定不同' })

describe('electronic XML parser', () => {
  it('parses elements, attributes, entities, CDATA, comments and processing instructions', () => {
    const doc = parseXmlDocument(`<?xml version="1.0"?><!-- c --><?xml-stylesheet href="x"?>
      <!DOCTYPE cn-application-body SYSTEM "/dtdandxsl/cn-application-body-20080416.dtd">
      <root a="1" b='&amp;'><p>x&lt;y<![CDATA[<&]]></p></root>`)
    expect(doc.doctype).toContain('cn-application-body-20080416.dtd')
    expect(doc.processingInstructions).toContain('xml version="1.0"')
    expect(doc.root.name).toBe('root')
    expect(doc.root.attributes).toEqual({ a: '1', b: '&' })
    const p = doc.root.children.find(child => child.type === 'element')
    expect(p?.type).toBe('element')
    if (p?.type === 'element') {
      expect(p.children.map(child => child.type === 'text' ? child.text : '').join('')).toBe('x<y<&')
    }
  })

  it('rejects malformed XML, unknown entities, mismatched tags and disallowed doctype subsets', () => {
    expect(() => parseXmlDocument('<root><p></root>')).toThrow(/XML 第 1 行/)
    expect(() => parseXmlDocument('<root>&nbsp;</root>')).toThrow(/不支持的实体引用/)
    expect(() => parseXmlDocument('<root><p/></root>')).not.toThrow()
    expect(() => parseXmlDocument('<!DOCTYPE root [ <!ENTITY x "y"> ]><root/>')).toThrow(/内部子集/)
    expect(() => parseXmlDocument('<root')).toThrow(/XML/)
    expect(() => parseXmlDocument('<root></root>trailing')).toThrow(/多余内容/)
  })
})

describe('verifyElectronicFilingPackage', () => {
  it('passes the utility-model package, the figureless package and the table/paragraph package', async () => {
    const um = await verifyElectronicFilingPackage({ draft: utilityDraft(), packagePath: UM })
    expect(um.status).toBe('passed')
    expect(um.figures.map(item => item.contentStatus)).toEqual(['same', 'same'])
    expect(um.abstractFigure).toMatchObject({ expected: 2, designated: 2, status: 'matched' })
    const figureless = await verifyElectronicFilingPackage({ draft: figurelessDraft(), packagePath: FIGURELESS })
    expect(figureless.status).toBe('passed')
    expect(figureless.figures).toEqual([])
    expect(figureless.abstractFigure.status).toBe('matched')
    const edited = await verifyElectronicFilingPackage({ draft: editedDraft(), packagePath: EDITED })
    expect(edited.status).toBe('passed')
    expect(edited.abstractFigure).toMatchObject({ expected: 1, designated: 1, status: 'matched' })
  })

  it('reads the same package from a zip and strips a shared package root', async () => {
    const zipPath = zipFixture(UM, '0b9a2058-350b-4f6e-8045-366c45348c19/')
    const result = await verifyElectronicFilingPackage({ draft: utilityDraft(), packagePath: zipPath })
    expect(result.status).toBe('passed')
    expect(result.packageDigest).toMatch(/^[0-9a-f]{64}$/)
  })

  it('reports unknown standard versions and missing resources', async () => {
    const dir = cloneFixture(UM)
    const claimsPath = join(dir, '100001', '100001.xml')
    const claims = readFileSync(claimsPath, 'utf8').replace(
      'cn-application-body-20080416.dtd',
      'cn-application-body-20990101.dtd',
    )
    writeFileSync(claimsPath, claims)
    const version = await verifyElectronicFilingPackage({ draft: utilityDraft(), packagePath: dir })
    expect(version.status).toBe('failed')
    expect(version.issues.some(item => item.code === 'unknown-standard-version')).toBe(true)

    const missing = cloneFixture(UM)
    rmSync(join(missing, '100003', '0001.jpg'))
    const missingResult = await verifyElectronicFilingPackage({ draft: utilityDraft(), packagePath: missing })
    expect(missingResult.status).toBe('failed')
    expect(missingResult.issues.some(item => item.code === 'missing-image')).toBe(true)
  })

  it('locates content changes to file, node and line', async () => {
    const dir = cloneFixture(UM)
    const claimsPath = join(dir, '100001', '100001.xml')
    writeFileSync(claimsPath, readFileSync(claimsPath, 'utf8').replace('包括壳体与弹簧。', '包括壳体与螺母。'))
    const result = await verifyElectronicFilingPackage({ draft: utilityDraft(), packagePath: dir })
    expect(result.status).toBe('failed')
    const mismatch = result.issues.find(item => item.code === 'claim-content-mismatch')
    expect(mismatch).toMatchObject({ file: '100001/100001.xml' })
    expect(mismatch?.node).toContain('claim[1]')
    expect(mismatch?.line).toBeGreaterThan(0)
  })

  it('detects wrong abstract-figure designation and missing designation evidence', async () => {
    const wrong = cloneFixture(UM)
    const requestPath = join(wrong, '120101', '120101.xml')
    writeFileSync(requestPath, readFileSync(requestPath, 'utf8').replace('<图号>2</图号>', '<图号>1</图号>'))
    const mismatch = await verifyElectronicFilingPackage({ draft: utilityDraft(), packagePath: wrong })
    expect(mismatch.status).toBe('failed')
    expect(mismatch.issues.some(item => item.code === 'abstract-figure-mismatch')).toBe(true)

    const noRequest = cloneFixture(UM)
    rmSync(join(noRequest, '120101'), { recursive: true })
    const unmeasured = await verifyElectronicFilingPackage({ draft: utilityDraft(), packagePath: noRequest })
    expect(unmeasured.status).toBe('not_assessed')
    expect(unmeasured.abstractFigure.status).toBe('not_assessed')
  })

  it('detects duplicate image names with different content and unreferenced images', async () => {
    const dir = cloneFixture(UM)
    writeFileSync(join(dir, '100003', '0001.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]))
    writeFileSync(join(dir, '100002', '0001.jpg'), Buffer.from([0xff, 0xd8, 0x00, 0x01]))
    const result = await verifyElectronicFilingPackage({ draft: utilityDraft(), packagePath: dir })
    expect(result.issues.some(item => item.code === 'duplicate-image-name')).toBe(true)
    expect(result.issues.some(item => item.code === 'unreferenced-image')).toBe(true)
  })

  it('allows a renamed image when the reference is updated', async () => {
    const dir = cloneFixture(UM)
    cpSync(join(dir, '100003', '0001.jpg'), join(dir, '100003', 'renamed.jpg'))
    rmSync(join(dir, '100003', '0001.jpg'))
    const xmlPath = join(dir, '100003', '100003.xml')
    writeFileSync(xmlPath, readFileSync(xmlPath, 'utf8').replace('file="0001.jpg"', 'file="renamed.jpg"'))
    const result = await verifyElectronicFilingPackage({ draft: utilityDraft(), packagePath: dir })
    expect(result.status).toBe('passed')
    expect(result.figures[0]?.officialFile).toBe('100003/renamed.jpg')
  })

  it('handles image re-encoding through an explicit comparator and marks missing comparison as unmeasured', async () => {
    const draft = utilityDraft()
    const dir = cloneFixture(UM)
    const pngPath = join(tempDir('dsh-elec-ref-'), 'ref.png')
    writeFileSync(pngPath, whitePng(30, 20))
    draft.figureFiles = [pngPath, join(UM, '100003', '0002.jpg')]
    const unmeasured = await verifyElectronicFilingPackage({ draft, packagePath: dir })
    expect(unmeasured.status).toBe('not_assessed')
    expect(unmeasured.figures[0]?.contentStatus).toBe('unmeasured')
    const same = await verifyElectronicFilingPackage({ draft, packagePath: dir, imageComparator: sameComparator })
    expect(same.status).toBe('passed')
    const different = await verifyElectronicFilingPackage({ draft, packagePath: dir, imageComparator: differentComparator })
    expect(different.status).toBe('failed')
    expect(different.issues.some(item => item.code === 'image-content-mismatch')).toBe(true)
  })

  it('rejects retired 100005, missing books, malformed XML, wrong labels and unexpected figures', async () => {
    const retired = cloneFixture(UM)
    mkdirSync(join(retired, '100005'))
    writeFileSync(join(retired, '100005', '100005.xml'), '<cn-application-body lang="zh" country="CN"><cn-abstract/></cn-application-body>')
    expect((await verifyElectronicFilingPackage({ draft: utilityDraft(), packagePath: retired })).issues
      .some(item => item.code === 'retired-abstract-figure-book')).toBe(true)

    const missingBook = cloneFixture(UM)
    rmSync(join(missingBook, '100004'), { recursive: true })
    expect((await verifyElectronicFilingPackage({ draft: utilityDraft(), packagePath: missingBook })).issues
      .some(item => item.code === 'missing-book')).toBe(true)

    const malformed = cloneFixture(UM)
    writeFileSync(join(malformed, '100004', '100004.xml'), '<cn-application-body><cn-abstract>')
    expect((await verifyElectronicFilingPackage({ draft: utilityDraft(), packagePath: malformed })).issues
      .some(item => item.code === 'invalid-xml')).toBe(true)

    const labels = cloneFixture(UM)
    const drawingsPath = join(labels, '100003', '100003.xml')
    writeFileSync(drawingsPath, readFileSync(drawingsPath, 'utf8').replace('figure-labels="图1"', 'figure-labels="图9"'))
    expect((await verifyElectronicFilingPackage({ draft: utilityDraft(), packagePath: labels })).issues
      .some(item => item.code === 'figure-label-mismatch')).toBe(true)

    const extra = cloneFixture(FIGURELESS)
    cpSync(join(UM, '100003'), join(extra, '100003'), { recursive: true })
    const extraResult = await verifyElectronicFilingPackage({ draft: figurelessDraft(), packagePath: extra })
    expect(extraResult.issues.some(item => item.code === 'unexpected-figures')).toBe(true)
  })

  it('validates List.xml when present and rejects a declared missing file', async () => {
    const dir = cloneFixture(UM)
    writeFileSync(join(dir, 'List.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<data-bus><WENJIANBYSXX><BAOTOUXX><WENJIANGS>5</WENJIANGS></BAOTOUXX>
<BAONEIWJXX><XIANGDUILJ>100001/100001.xml</XIANGDUILJ><DTDVersion>1.0</DTDVersion></BAONEIWJXX>
<BAONEIWJXX><XIANGDUILJ>100002/100002.xml</XIANGDUILJ><DTDVersion>1.0</DTDVersion></BAONEIWJXX>
<BAONEIWJXX><XIANGDUILJ>100003/100003.xml</XIANGDUILJ><DTDVersion>1.0</DTDVersion></BAONEIWJXX>
<BAONEIWJXX><XIANGDUILJ>100004/100004.xml</XIANGDUILJ><DTDVersion>1.0</DTDVersion></BAONEIWJXX>
<BAONEIWJXX><XIANGDUILJ>120101/120101.xml</XIANGDUILJ><DTDVersion>1.0</DTDVersion></BAONEIWJXX>
</WENJIANBYSXX></data-bus>`)
    const ok = await verifyElectronicFilingPackage({ draft: utilityDraft(), packagePath: dir })
    expect(ok.status).toBe('passed')
    writeFileSync(join(dir, 'List.xml'), readFileSync(join(dir, 'List.xml'), 'utf8').replace('100004/100004.xml', '100004/missing.xml'))
    const bad = await verifyElectronicFilingPackage({ draft: utilityDraft(), packagePath: dir })
    expect(bad.issues.some(item => item.code === 'list-resource-missing')).toBe(true)
  })
})

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function formalManifest(docxSha: string, withFigure: boolean, preparedRasterSha256 = docxSha): Record<string, unknown> {
  return {
    version: 3,
    caseId: 'CN-2026-1',
    deliveryProfile: 'formal',
    draftDigest: `sha256:${'a'.repeat(64)}`,
    filingReviewRef: `filing_review@${'b'.repeat(64)}`,
    signingReceiptRef: `figure_review@${'c'.repeat(64)}`,
    docxSha256: docxSha,
    media: withFigure ? [{ name: 'word/media/image1.png', sha256: docxSha }] : [],
    generatedBy: { tool: 'build_patent_filing', version: '0.3.0-rc.4' },
    figures: withFigure
      ? [{
        figureNumber: 1,
        acceptanceRef: `figure_acceptance@${'d'.repeat(64)}`,
        artifactRef: `drawing_artifact@${'e'.repeat(64)}`,
        artifactDigest: 'f'.repeat(64),
        sourceFigureSha256: '1'.repeat(64),
        sourceFigureKind: 'raster',
        preparedRasterSha256,
        evidenceGrade: 'pdir',
      }]
      : [],
    verification: { passed: true, errors: [] },
    ...(withFigure
      ? {
        abstractFigureNumber: 1,
        placements: [
          { order: 0, figureNumber: 1, section: 'abstract_figure', role: 'abstract-view', widthMm: 40, heightMm: 60, areaWidthMm: 40, areaHeightMm: 60 },
          { order: 1, figureNumber: 1, section: 'figures', role: 'main-page', widthMm: 100, heightMm: 75, areaWidthMm: 145, areaHeightMm: 200 },
        ],
      }
      : {}),
  }
}

describe('buildElectronicDeliveryReport', () => {
  async function prepareDocument(withFigure: boolean): Promise<{ dir: string; docxPath: string }> {
    const dir = tempDir('dsh-elec-doc-')
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64')
    const docx = withFigure
      ? fixtureDocx({ figures: [{ bytes: png, widthMm: 100, heightMm: 100 }], abstractFigureNumber: 1 })
      : fixtureDocx({ figures: [] })
    const docxPath = join(dir, '申请文件.docx')
    writeFileSync(docxPath, docx)
    writeFileSync(join(dir, '申请文件.figure-delivery.json'), JSON.stringify(formalManifest(
      sha256(docx),
      withFigure,
      withFigure ? sha256(png) : undefined,
    )))
    return { dir, docxPath }
  }

  it('stages formal document, electronic check and awaiting manual submission, then records submitted only with a receipt', async () => {
    const { dir, docxPath } = await prepareDocument(true)
    const draft = editedDraft()
    const comparison = await verifyElectronicFilingPackage({
      draft,
      packagePath: EDITED,
      referenceImages: [{ figureNumber: 1, bytes: new Uint8Array(readFileSync(join(EDITED, '100003', '0001.jpg'))) }],
    })
    const viewPath = join(dir, 'official-view.txt')
    writeFileSync(viewPath, '官方 XML 检查视图')
    const input = {
      draft,
      docxPath,
      packagePath: EDITED,
      conversion: { tool: 'WORD转XML编辑器', version: 'V4.3_2_20261125', platform: 'Windows' },
      verificationView: { path: viewPath, toolVersion: 'V4.3_2_20261125' },
      manualReview: { reviewer: '示例代理师', decision: 'accepted' as const, packageDigest: comparison.packageDigest },
      imageComparator: sameComparator,
    }
    const report = await buildElectronicDeliveryReport(input)
    expect(report.stages.formalDocument.status).toBe('complete')
    expect(report.stages.electronicCheck.status).toBe('passed')
    expect(report.stages.manualSubmission.status).toBe('awaiting_manual_submission')
    expect(report.electronicReady).toBe(true)
    expect(report.figureMappings[0]).toMatchObject({ figureNumber: 1, contentStatus: 'same' })
    expect(renderElectronicDeliveryReport(report)).toContain('待人工提交')
    const submitted = await buildElectronicDeliveryReport({
      ...input,
      submissionReceipt: { receiptId: 'R-001', receivedAt: '2026-12-19T10:00:00Z', source: 'official-system' },
    })
    expect(submitted.stages.manualSubmission.status).toBe('submitted')
    const invalidReceipt = await buildElectronicDeliveryReport({
      ...input,
      submissionReceipt: { receiptId: ' ', receivedAt: '2026-12-19T10:00:00Z', source: 'official-system' },
    })
    expect(invalidReceipt.stages.manualSubmission.status).toBe('awaiting_manual_submission')
    expect(invalidReceipt.issues.some(item => item.code === 'submission-receipt-invalid')).toBe(true)
  })

  it('marks re-conversion, missing official readback and stale manual review as not verified', async () => {
    const { dir, docxPath } = await prepareDocument(true)
    const draft = editedDraft()
    const viewPath = join(dir, 'view.txt')
    writeFileSync(viewPath, 'view')
    const comparison = await verifyElectronicFilingPackage({ draft, packagePath: EDITED, imageComparator: sameComparator })
    const base = {
      draft,
      docxPath,
      packagePath: EDITED,
      conversion: { tool: 'WORD转XML编辑器', version: 'V4.3_2_20261125' },
      imageComparator: sameComparator,
    }
    const noView = await buildElectronicDeliveryReport({
      ...base,
      manualReview: { reviewer: 'r', decision: 'accepted' as const, packageDigest: comparison.packageDigest },
    })
    expect(noView.stages.electronicCheck.status).toBe('not_assessed')
    expect(noView.electronicReady).toBe(false)
    expect(noView.issues.some(item => item.code === 'verification-view-missing')).toBe(true)

    const reConverted = await buildElectronicDeliveryReport({
      ...base,
      verificationView: { path: viewPath, toolVersion: 'V4.3_2_20261125' },
      expectedPackageDigest: '0'.repeat(64),
      manualReview: { reviewer: 'r', decision: 'accepted' as const, packageDigest: comparison.packageDigest },
    })
    expect(reConverted.stages.electronicCheck.status).toBe('failed')
    expect(reConverted.issues.some(item => item.code === 're-conversion-detected')).toBe(true)

    const stale = await buildElectronicDeliveryReport({
      ...base,
      verificationView: { path: viewPath, toolVersion: 'V4.3_2_20261125' },
      manualReview: { reviewer: 'r', decision: 'accepted' as const, packageDigest: 'f'.repeat(64) },
    })
    expect(stale.issues.some(item => item.code === 'manual-review-stale')).toBe(true)
    expect(stale.electronicReady).toBe(false)
  })

  it('reports an incomplete formal document when the delivery manifest is review or absent', async () => {
    const { dir, docxPath } = await prepareDocument(false)
    const manifestPath = join(dir, '申请文件.figure-delivery.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>
    manifest['deliveryProfile'] = 'review'
    manifest['signingReceiptRef'] = undefined
    writeFileSync(manifestPath, JSON.stringify(manifest))
    const draft = figurelessDraft()
    const viewPath = join(dir, 'view.txt')
    writeFileSync(viewPath, 'view')
    const comparison = await verifyElectronicFilingPackage({ draft, packagePath: FIGURELESS })
    const report = await buildElectronicDeliveryReport({
      draft,
      docxPath,
      packagePath: FIGURELESS,
      conversion: { tool: 'WORD转XML编辑器', version: 'V4.3_2_20261125' },
      verificationView: { path: viewPath, toolVersion: 'V4.3_2_20261125' },
      manualReview: { reviewer: 'r', decision: 'accepted', packageDigest: comparison.packageDigest },
    })
    expect(report.stages.formalDocument.status).toBe('incomplete')
    expect(report.electronicReady).toBe(false)
    expect(report.stages.electronicCheck.status).toBe('passed')
    expect(report.issues.some(item => item.code === 'document-not-formal' || item.code === 'delivery-manifest-unreadable')).toBe(true)
  })
})

describe('verify_patent_electronic_delivery tool', () => {
  it('returns a schema-valid report and renders the three stages without submitting', async () => {
    const dir = tempDir('dsh-elec-tool-')
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64')
    const docx = fixtureDocx({ figures: [{ bytes: png, widthMm: 100, heightMm: 100 }], abstractFigureNumber: 1 })
    const docxPath = join(dir, '申请文件.docx')
    writeFileSync(docxPath, docx)
    writeFileSync(join(dir, '申请文件.figure-delivery.json'), JSON.stringify(formalManifest(sha256(docx), true)))
    cpSync(EDITED, join(dir, 'package'), { recursive: true })
    const viewPath = join(dir, 'view.txt')
    writeFileSync(viewPath, 'view')
    const comparison = await verifyElectronicFilingPackage({
      draft: editedDraft(),
      packagePath: join(dir, 'package'),
      referenceImages: [{ figureNumber: 1, bytes: new Uint8Array(readFileSync(join(EDITED, '100003', '0001.jpg'))) }],
    })
    const tool = createVerifyPatentElectronicDeliveryTool({
      subprocess: fakeSubprocess(() => stdoutHandle(JSON.stringify({ status: 'same', reason: 'ok' }))).spawner,
      pythonPath: '/usr/bin/python3',
      resolveCwd: async () => dir,
      timeoutMs: 1_000,
    })
    const value = await tool.execute({
      draft: editedDraft(),
      docx: '申请文件.docx',
      package: 'package',
      conversion_tool: 'WORD转XML编辑器',
      conversion_version: 'V4.3_2_20261125',
      verification_view: 'view.txt',
      verification_view_tool_version: 'V4.3_2_20261125',
      reviewer: '示例代理师',
      review_decision: 'accepted',
      review_package_digest: comparison.packageDigest,
    }, { signal: new AbortController().signal } as never)
    const issues = validateJsonSchemaValue((tool.output as { schema: JsonSchemaNode }).schema, value)
    expect(issues).toEqual([])
    const rendered = tool.output.render?.({}, value as never) as { type: string; text: string }[]
    expect(rendered[0]?.text).toContain('正式成文完成')
    expect(rendered[0]?.text).toContain('电子文件核对通过')
    expect(rendered[0]?.text).toContain('待人工提交')
    expect((value as { stages: { manualSubmission: { status: string } } }).stages.manualSubmission.status).toBe('awaiting_manual_submission')
  })
})
