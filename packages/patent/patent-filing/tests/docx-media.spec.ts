import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import {
  MAX_DOCX_ENTRIES,
  MAX_DOCX_ENTRY_BYTES,
  MAX_DOCX_TOTAL_BYTES,
  readDocxDelivery,
  readDocxFigurePreviews,
} from '../src/filing/docx-media.ts'
import { fixtureDocx } from './docx-fixture.ts'

const sha = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex')

describe('readDocxDelivery', () => {
  it('reads the whole-file digest and sorts word/media entries', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-docx-media-'))
    const docx = join(work, 'a.docx')
    try {
      writeFileSync(docx, zipSync({
        '[Content_Types].xml': strToU8('<Types/>'),
        'word/media/image2.png': strToU8('second'),
        'word/media/image1.png': strToU8('first'),
        'word/media/': new Uint8Array(),
        'word/document.xml': strToU8('<w:document/>'),
      }))
      const delivery = await readDocxDelivery(docx)
      expect(delivery.docxSha256).toMatch(/^[0-9a-f]{64}$/)
      expect(delivery.media).toEqual([
        { name: 'word/media/image1.png', sha256: sha('first') },
        { name: 'word/media/image2.png', sha256: sha('second') },
      ])
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('propagates cancellation from the read signal', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-docx-media-'))
    const docx = join(work, 'a.docx')
    try {
      writeFileSync(docx, 'x')
      const controller = new AbortController()
      controller.abort()
      await expect(readDocxDelivery(docx, controller.signal)).rejects.toThrow()
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('rejects a DOCX whose file itself exceeds the archive size cap', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-docx-media-'))
    const docx = join(work, 'huge.docx')
    try {
      writeFileSync(docx, '')
      truncateSync(docx, 64 * 1024 * 1024 + 1)
      const error = await readDocxDelivery(docx).catch((caught: unknown) => caught)
      expect(error).toMatchObject({ code: 'filing_docx_unreadable' })
      expect(String(error)).toContain('文件大小上限')
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('reads the actual decompressed bytes when a ZIP header declares a smaller size', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-docx-media-'))
    const docx = join(work, 'forged.docx')
    try {
      const content = new Uint8Array(64 * 1024)
      for (let index = 0; index < content.length; index += 1) content[index] = index % 251
      const archive = zipSync({ 'word/media/image1.png': content })
      const forged = new Uint8Array(archive)
      const view = new DataView(forged.buffer, forged.byteOffset, forged.byteLength)
      view.setUint32(22, 16, true)
      for (let index = 0; index < forged.length - 4; index += 1) {
        if (view.getUint32(index, true) === 0x02014b50) {
          view.setUint32(index + 24, 16, true)
          break
        }
      }
      writeFileSync(docx, forged)
      const delivery = await readDocxDelivery(docx)
      expect(delivery.media).toEqual([{ name: 'word/media/image1.png', sha256: sha(content) }])
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('rejects a file that is not a ZIP container', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-docx-media-'))
    const docx = join(work, 'a.docx')
    try {
      writeFileSync(docx, 'not a zip')
      await expect(readDocxDelivery(docx)).rejects.toMatchObject({ code: 'filing_docx_unreadable' })
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('rejects a missing file', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-docx-media-'))
    try {
      await expect(readDocxDelivery(join(work, 'missing.docx'))).rejects.toMatchObject({ code: 'filing_docx_unreadable' })
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('rejects an entry whose uncompressed size exceeds the per-entry cap', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-docx-media-'))
    const docx = join(work, 'big.docx')
    try {
      writeFileSync(docx, zipSync({ 'word/media/image1.png': new Uint8Array(MAX_DOCX_ENTRY_BYTES + 1) }))
      const error = await readDocxDelivery(docx).catch((caught: unknown) => caught)
      expect(error).toMatchObject({ code: 'filing_docx_unreadable' })
      expect(String(error)).toContain('单条上限')
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('rejects an archive whose entry count exceeds the entry cap', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-docx-media-'))
    const docx = join(work, 'many.docx')
    try {
      const files: Record<string, Uint8Array> = {}
      for (let index = 0; index <= MAX_DOCX_ENTRIES; index += 1) files[`e${index}.txt`] = new Uint8Array()
      writeFileSync(docx, zipSync(files))
      const error = await readDocxDelivery(docx).catch((caught: unknown) => caught)
      expect(error).toMatchObject({ code: 'filing_docx_unreadable' })
      expect(String(error)).toContain('条目数')
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('rejects an archive whose total uncompressed size exceeds the total cap', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-docx-media-'))
    const docx = join(work, 'bomb.docx')
    try {
      const block = new Uint8Array(MAX_DOCX_ENTRY_BYTES)
      const files: Record<string, Uint8Array> = {}
      for (let index = 0; index <= Math.ceil(MAX_DOCX_TOTAL_BYTES / MAX_DOCX_ENTRY_BYTES); index += 1) {
        files[`part${index}.bin`] = block
      }
      writeFileSync(docx, zipSync(files))
      const error = await readDocxDelivery(docx).catch((caught: unknown) => caught)
      expect(error).toMatchObject({ code: 'filing_docx_unreadable' })
      expect(String(error)).toContain('总大小')
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })
})

import { parseDocxFigureCaptions, validateDocxFigureCaptions } from '../src/filing/docx-media.ts'

/** 一个 word/document.xml 段落：文本与可选图片。 */
function paragraphXml(text: string, hasDrawing = false): string {
  const drawing = hasDrawing ? '<w:r><w:drawing/></w:r>' : ''
  const run = text === '' ? '' : `<w:r><w:t>${text}</w:t></w:r>`
  return `<w:p>${drawing}${run}</w:p>`
}

/** 由段落拼出最小 document.xml。 */
function documentXml(paragraphs: readonly string[]): string {
  return `<w:document><w:body>${paragraphs.join('')}</w:body></w:document>`
}

describe('docx 正文图号位置', () => {
  it('读出图片、独立图号段落与相对位置', () => {
    const xml = documentXml([
      paragraphXml('说明书摘要'),
      paragraphXml('', true),
      paragraphXml('图1'),
      '<w:p><w:r><w:br w:type="page"/></w:r></w:p>',
      paragraphXml('', true),
      paragraphXml('图 2'),
      paragraphXml('图1A'),
      paragraphXml('图1A/1B'),
      paragraphXml('图1为整体结构示意图。'),
      paragraphXml('', true),
      paragraphXml('图3'),
    ])
    const parsed = parseDocxFigureCaptions(xml)
    expect(parsed.figureCaptions).toEqual({
      figureCount: 3,
      captions: [
        { figureNumber: 1, text: '图1', paragraphIndex: 2, precedingFigures: 1, directlyAfterFigure: true },
        { figureNumber: 2, text: '图 2', paragraphIndex: 5, precedingFigures: 2, directlyAfterFigure: true },
        { figureNumber: 3, text: '图3', paragraphIndex: 10, precedingFigures: 3, directlyAfterFigure: true },
      ],
    })
    expect(parsed.invalidFigureCaptions).toEqual([
      { text: '图1A', paragraphIndex: 6 },
      { text: '图1A/1B', paragraphIndex: 7 },
    ])
  })

  it('分页符后的图号不算紧随对应附图，空段不打断位置', () => {
    const xml = documentXml([
      paragraphXml('', true),
      paragraphXml(''),
      paragraphXml('图1'),
      '<w:p><w:r><w:br w:type="page"/></w:r></w:p>',
      paragraphXml('', true),
      paragraphXml(''),
      paragraphXml('图2'),
      paragraphXml('', true),
      '<w:p><w:r><w:br w:type="page"/></w:r></w:p>',
      paragraphXml('图3'),
    ])
    const parsed = parseDocxFigureCaptions(xml)
    expect(parsed.figureCaptions.captions.map(caption => [caption.figureNumber, caption.directlyAfterFigure])).toEqual([
      [1, true],
      [2, true],
      [3, false],
    ])
    expect(parseDocxFigureCaptions('<w:document/>')).toEqual({
      figureCaptions: { figureCount: 0, captions: [] },
      invalidFigureCaptions: [],
    })
  })

  it('核对文档图号顺序、重复、缺失与与图内重复绘制', () => {
    expect(validateDocxFigureCaptions({})).toEqual([])
    const valid = parseDocxFigureCaptions(documentXml([
      paragraphXml('', true), paragraphXml('图1'),
      paragraphXml('', true), paragraphXml('图2'),
    ]))
    expect(validateDocxFigureCaptions(valid)).toEqual([])
    expect(validateDocxFigureCaptions(valid, { expectedFigureNumbers: [1, 2], imageCaptionFigureNumbers: [] })).toEqual([])

    const duplicate = parseDocxFigureCaptions(documentXml([
      paragraphXml('', true), paragraphXml('图1'), paragraphXml('图1'),
    ]))
    expect(validateDocxFigureCaptions(duplicate).map(issue => issue.code)).toContain('caption-duplicate')

    const invalid = parseDocxFigureCaptions(documentXml([
      paragraphXml('', true), paragraphXml('图1A'),
    ]))
    expect(validateDocxFigureCaptions(invalid).map(issue => issue.code)).toContain('caption-invalid')

    const wrongPosition = parseDocxFigureCaptions(documentXml([
      paragraphXml('图1'), paragraphXml('', true),
    ]))
    expect(validateDocxFigureCaptions(wrongPosition).map(issue => issue.code)).toContain('caption-position')

    const wrongNumber = parseDocxFigureCaptions(documentXml([
      paragraphXml('', true), paragraphXml('图2'),
    ]))
    expect(validateDocxFigureCaptions(wrongNumber).map(issue => issue.code)).toContain('caption-position')
    expect(validateDocxFigureCaptions(wrongNumber).map(issue => issue.code)).toContain('caption-mismatch')

    const missing = parseDocxFigureCaptions(documentXml([
      paragraphXml('', true), paragraphXml('图1'),
      paragraphXml('', true),
    ]))
    expect(validateDocxFigureCaptions(missing).map(issue => issue.code)).toContain('caption-mismatch')

    expect(validateDocxFigureCaptions(valid, {
      expectedFigureNumbers: [1],
      imageCaptionFigureNumbers: [1],
    }).map(issue => issue.code)).toContain('caption-mismatch')
    expect(validateDocxFigureCaptions(valid, {
      expectedFigureNumbers: [1, 2],
      imageCaptionFigureNumbers: [1],
    }).map(issue => issue.code)).toContain('caption-duplicate-draw')

    const noCaptions = parseDocxFigureCaptions(documentXml([paragraphXml('', true)]))
    expect(validateDocxFigureCaptions(noCaptions, { expectedFigureNumbers: [1] })).toEqual([])
  })

  it('从实际 DOCX 读回正文图号', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-docx-caption-'))
    const docx = join(work, 'a.docx')
    try {
      writeFileSync(docx, zipSync({
        'word/document.xml': strToU8(documentXml([paragraphXml('', true), paragraphXml('图1')])),
      }))
      const delivery = await readDocxDelivery(docx)
      expect(delivery.figureCaptions).toEqual({
        figureCount: 1,
        captions: [{ figureNumber: 1, text: '图1', paragraphIndex: 1, precedingFigures: 1, directlyAfterFigure: true }],
      })
      expect(delivery.invalidFigureCaptions).toEqual([])
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })
})

describe('readDocxFigurePreviews', () => {
  it('reads actual embedded media bytes and dimensions from a finished DOCX', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-docx-preview-'))
    try {
      const docx = join(work, 'a.docx')
      writeFileSync(docx, fixtureDocx({
        figures: [{ bytes: 'raster', widthMm: 30, heightMm: 50 }],
        abstractWidthMm: 40,
        abstractHeightMm: 60,
      }))
      const previews = await readDocxFigurePreviews(docx)
      expect(previews).toHaveLength(2)
      expect(previews[0]).toMatchObject({
        order: 0,
        sectionIndex: 1,
        relationshipId: 'rId1',
        mediaName: 'word/media/image1.png',
        widthMm: 40,
        heightMm: 60,
        cropped: false,
      })
      expect(previews[0]?.image).toMatchObject({ format: 'other' })
      expect(Buffer.from(previews[0]?.mediaBytes ?? new Uint8Array()).toString()).toBe('raster')
      expect(previews[1]).toMatchObject({ order: 1, sectionIndex: 4, widthMm: 30, heightMm: 50 })
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('returns no previews when document xml or relationships are missing', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-docx-preview-missing-'))
    try {
      const empty = join(work, 'empty.docx')
      writeFileSync(empty, zipSync({ '[Content_Types].xml': strToU8('<Types/>') }))
      expect(await readDocxFigurePreviews(empty)).toEqual([])

      const noRels = join(work, 'no-rels.docx')
      writeFileSync(noRels, zipSync({
        'word/document.xml': strToU8('<w:document><w:body><w:p><w:r><w:drawing><wp:inline><wp:extent cx="360000" cy="720000"/><a:blip r:embed="rId1"/></wp:inline></w:drawing></w:r></w:p></w:body></w:document>'),
        'word/media/image1.png': strToU8('raster'),
      }))
      expect(await readDocxFigurePreviews(noRels)).toEqual([])

      const unresolved = await readDocxDelivery(noRels)
      expect(unresolved.structureIssues?.map(issue => issue.code)).toContain('relationship-missing')
      expect(unresolved.mediaImages).toEqual([
        { name: 'word/media/image1.png', sha256: sha('raster'), image: { format: 'other', unmeasuredReason: 'unsupported-image-format' } },
      ])
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })
})
