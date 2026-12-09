import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PDFDocument } from 'pdf-lib'
import { stampPdfPageNumbers } from '../src/document/pdfPageNumbers.ts'

const dirs: string[] = []

/** 建一个临时目录，并在用例结束后删除。 */
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-pdf-page-numbers-'))
  dirs.push(dir)
  return dir
}

/** 写一个指定页数的有效 PDF。 */
async function writePdf(path: string, pages: number): Promise<void> {
  const document = await PDFDocument.create()
  for (let index = 0; index < pages; index += 1) document.addPage([595.28, 841.89])
  writeFileSync(path, await document.save())
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true })
})

describe('stampPdfPageNumbers', () => {
  it('stamps every page and returns the page count', async () => {
    const dir = tempDir()
    const path = join(dir, 'three-pages.pdf')
    await writePdf(path, 3)

    const result = await stampPdfPageNumbers(path)

    expect(result).toEqual({ ok: true, pageCount: 3 })
    const reloaded = await PDFDocument.load(readFileSync(path))
    expect(reloaded.getPageCount()).toBe(3)
  })

  it('returns the page count without rewriting the file when stamping is off', async () => {
    const dir = tempDir()
    const path = join(dir, 'three-pages.pdf')
    await writePdf(path, 3)
    const before = readFileSync(path)

    const result = await stampPdfPageNumbers(path, { stamp: false })

    expect(result).toEqual({ ok: true, pageCount: 3 })
    expect(readFileSync(path).equals(before)).toBe(true)
  })

  it('keeps the file unchanged when the PDF cannot be parsed', async () => {
    const dir = tempDir()
    const path = join(dir, 'broken.pdf')
    writeFileSync(path, '%PDF-1.4\nnot a complete document')

    const result = await stampPdfPageNumbers(path)

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.length).toBeGreaterThan(0)
    expect(readFileSync(path, 'utf8')).toBe('%PDF-1.4\nnot a complete document')
  })
})
