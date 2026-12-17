import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { inspectFinalDocx, inspectFinalPdf } from './final-artifact.ts'

const sha = (value: string): string => createHash('sha256').update(value).digest('hex')

let work = ''

beforeAll(() => { work = mkdtempSync(join(tmpdir(), 'dsh-final-artifact-')) })
afterAll(() => { rmSync(work, { recursive: true, force: true }) })

describe('inspectFinalDocx', () => {
  it('reopens the DOCX bytes and reads text, headers, footers, media and extents', async () => {
    const docx = join(work, 'sample.docx')
    const documentXml = [
      '<?xml version="1.0"?>',
      '<w:document xmlns:w="w" xmlns:wp="wp"><w:body>',
      '<w:p><w:r><w:t>说明书摘要</w:t></w:r></w:p>',
      '<w:p><w:r><w:t>本发明公开一种装置 &amp; 系统。</w:t></w:r></w:p>',
      '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>表格单元</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
      '<w:p><w:r><w:drawing><wp:inline><wp:extent cx="5219700" cy="7382510"/></wp:inline></w:drawing></w:r></w:p>',
      '<w:sectPr/><w:sectPr/>',
      '</w:body></w:document>',
    ].join('')
    writeFileSync(docx, zipSync({
      'word/document.xml': strToU8(documentXml),
      'word/header1.xml': strToU8('<w:hdr xmlns:w="w"><w:p><w:r><w:t>页眉</w:t></w:r></w:p></w:hdr>'),
      'word/footer2.xml': strToU8('<w:ftr xmlns:w="w"><w:p><w:r><w:t>页脚</w:t></w:r></w:p></w:ftr>'),
      'word/media/image2.png': strToU8('second-image'),
      'word/media/image1.png': strToU8('first-image'),
    }))
    const facts = await inspectFinalDocx(docx)
    expect(facts.paragraphs).toEqual(['说明书摘要', '本发明公开一种装置 & 系统。', '表格单元', ''])
    expect(facts.text).toContain('说明书摘要')
    expect(facts.headers).toEqual(['页眉'])
    expect(facts.footers).toEqual(['页脚'])
    expect(facts.media).toEqual([
      { name: 'word/media/image1.png', bytes: 11, sha256: sha('first-image') },
      { name: 'word/media/image2.png', bytes: 12, sha256: sha('second-image') },
    ])
    expect(facts.drawingExtents).toHaveLength(1)
    expect(facts.drawingExtents[0]).toMatchObject({ cxEmu: 5219700, cyEmu: 7382510 })
    expect(facts.drawingExtents[0]?.widthMm).toBeCloseTo(144.992, 2)
    expect(facts.drawingExtents[0]?.heightMm).toBeCloseTo(205.07, 1)
    expect(facts.sectionCount).toBe(2)
    expect(facts.sha256).toHaveLength(64)
  })

  it('rejects a non-zip file instead of trusting its extension', async () => {
    const fake = join(work, 'fake.docx')
    writeFileSync(fake, 'not a zip')
    await expect(inspectFinalDocx(fake)).rejects.toThrow(/DOCX zip/)
  })
})

describe('inspectFinalPdf', () => {
  it('reopens the PDF and reports pages, media and text status', async () => {
    const pdfPath = join(work, 'sample.pdf')
    const document = await PDFDocument.create()
    const font = await document.embedFont(StandardFonts.Helvetica)
    const page = document.addPage([595.28, 841.89])
    page.drawText('patent fixture', { x: 40, y: 700, size: 12, font })
    document.addPage([400, 600])
    writeFileSync(pdfPath, await document.save())
    const facts = await inspectFinalPdf(pdfPath)
    expect(facts.pageCount).toBe(2)
    expect(facts.pages[0]?.widthMm).toBeCloseTo(210, 0)
    expect(facts.pages[0]?.heightMm).toBeCloseTo(297, 0)
    expect(facts.pages[1]?.widthMm).toBeCloseTo(141.11, 1)
    expect(facts.pages[1]?.heightMm).toBeCloseTo(211.67, 1)
    expect(facts.imageCount).toBe(0)
    expect(facts.sha256).toHaveLength(64)
    if (facts.text.status === 'extracted') {
      expect(facts.text.value).toContain('patent fixture')
    } else {
      expect(facts.text.reason.length).toBeGreaterThan(0)
    }
  })

  it('rejects invalid PDF bytes', async () => {
    const broken = join(work, 'broken.pdf')
    writeFileSync(broken, 'not a pdf')
    await expect(inspectFinalPdf(broken)).rejects.toThrow()
  })
})
