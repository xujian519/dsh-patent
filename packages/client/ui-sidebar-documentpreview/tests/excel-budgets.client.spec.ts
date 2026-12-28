import { describe, expect, it } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import { XlsxPreviewArchive } from '../src/client/excel/xlsx-archive.ts'
import { convertExcel } from '../src/client/excel/convert.ts'
import { EXCEL_DEFAULTS } from '../src/defaults.ts'

function archiveOf(entries: Record<string, Uint8Array>): Uint8Array<ArrayBuffer> {
  return new Uint8Array(zipSync(entries, { level: 6 }))
}

describe('XLSX archive decompression budgets', () => {
  it('rejects a highly compressed small archive when one entry exceeds its byte budget', () => {
    const source = archiveOf({ 'xl/large.xml': strToU8('<x>' + 'a'.repeat(200_000) + '</x>') })
    expect(source.byteLength).toBeLessThan(2_000)
    expect(source.byteLength).toBeLessThan(EXCEL_DEFAULTS.maxBytes)
    expect(() => new XlsxPreviewArchive(source, { ...EXCEL_DEFAULTS, maxEntryBytes: 10_000 }))
      .toThrow(expect.objectContaining({ code: 'tooLarge' }))
  })

  it('checks actual decompressed bytes when a forged header understates an entry size', () => {
    const source = archiveOf({ 'a.txt': strToU8('a'.repeat(200_000)) })
    const forged = new Uint8Array(source)
    const view = new DataView(forged.buffer)
    const local = findSignature(forged, [0x50, 0x4b, 3, 4])
    const central = findSignature(forged, [0x50, 0x4b, 1, 2])
    expect(local).toBeGreaterThanOrEqual(0)
    expect(central).toBeGreaterThanOrEqual(0)
    view.setUint32(local + 22, 10, true)
    view.setUint32(central + 24, 10, true)
    expect(() => new XlsxPreviewArchive(forged, { ...EXCEL_DEFAULTS, maxEntryBytes: 1_000 }))
      .toThrow(expect.objectContaining({ code: 'tooLarge' }))
  })

  it('handles multi-chunk stored archives and exact boundaries', () => {
    const content = strToU8('x'.repeat(150_000))
    const source = new Uint8Array(zipSync({ 'a.txt': content }, { level: 0 }))
    expect(source.byteLength).toBeGreaterThan(64 * 1024)
    const archive = new XlsxPreviewArchive(source, {
      ...EXCEL_DEFAULTS,
      maxEntryBytes: content.length,
      maxUncompressedBytes: content.length,
    })
    expect(archive.withoutDrawings()).toBe(source)
  })

  it('accepts an empty archive buffer as an empty archive', () => {
    const archive = new XlsxPreviewArchive(new Uint8Array(0), EXCEL_DEFAULTS)
    expect(archive.unsupportedFeatures.size).toBe(0)
  })

  it('rejects archives over the entry count budget before accepting later entries', () => {
    const source = archiveOf({
      'a.txt': strToU8('a'),
      'b.txt': strToU8('b'),
      'c.txt': strToU8('c'),
    })
    expect(() => new XlsxPreviewArchive(source, { ...EXCEL_DEFAULTS, maxEntries: 2 }))
      .toThrow(expect.objectContaining({ code: 'tooLarge' }))
  })

  it('counts unreferenced large parts and total uncompressed bytes across entries', () => {
    const source = archiveOf({
      'a.txt': strToU8('12345'),
      'xl/media/unrelated.bin': strToU8('67890'),
    })
    expect(() => new XlsxPreviewArchive(source, {
      ...EXCEL_DEFAULTS,
      maxEntryBytes: 10,
      maxUncompressedBytes: 9,
    })).toThrow(expect.objectContaining({ code: 'tooLarge' }))
  })

  it('accepts the exact entry and total uncompressed byte boundaries', () => {
    const source = archiveOf({ 'a.txt': strToU8('12345'), 'b.txt': strToU8('67890') })
    const archive = new XlsxPreviewArchive(source, {
      ...EXCEL_DEFAULTS,
      maxEntries: 2,
      maxEntryBytes: 5,
      maxUncompressedBytes: 10,
    })
    expect(archive.withoutDrawings()).toBe(source)
  })

  it('preserves the tooLarge code through convertExcel', async () => {
    const source = archiveOf({ 'xl/worksheets/sheet1.xml': strToU8('x'.repeat(5000)) })
    await expect(convertExcel(source, 'xlsx', { ...EXCEL_DEFAULTS, maxEntryBytes: 100 }))
      .rejects.toMatchObject({ code: 'tooLarge' })
  })
})

function findSignature(bytes: Uint8Array, signature: readonly number[]): number {
  for (let index = 0; index <= bytes.length - signature.length; index += 1) {
    if (signature.every((value, offset) => bytes[index + offset] === value)) return index
  }
  return -1
}
