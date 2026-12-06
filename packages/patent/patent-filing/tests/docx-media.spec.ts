import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { readDocxDelivery } from '../src/filing/docx-media.ts'

const sha = (value: string): string => createHash('sha256').update(value).digest('hex')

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
})
