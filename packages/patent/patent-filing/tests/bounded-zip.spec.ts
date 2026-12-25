import { describe, expect, it } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import {
  BoundedZipLimitError,
  unzipBounded,
  type BoundedZipLimits,
} from '../src/filing/bounded-zip.ts'

const generous: BoundedZipLimits = { maxEntries: 16, maxEntryBytes: 1024 * 1024, maxTotalBytes: 2 * 1024 * 1024 }

/** Patch a one-entry archive's declared uncompressed size in both headers. */
function forgeUncompressedSize(archive: Uint8Array, declared: number): Uint8Array {
  const copy = new Uint8Array(archive)
  const view = new DataView(copy.buffer, copy.byteOffset, copy.byteLength)
  view.setUint32(22, declared, true)
  for (let index = 0; index < copy.length - 4; index += 1) {
    if (view.getUint32(index, true) === 0x02014b50) {
      view.setUint32(index + 24, declared, true)
      return copy
    }
  }
  throw new Error('central directory not found')
}

describe('bounded ZIP extraction', () => {
  it('extracts real entries, omits directories and keeps empty entries', () => {
    const content = new Uint8Array(64 * 1024)
    for (let index = 0; index < content.length; index += 1) content[index] = index % 251
    const archive = zipSync({
      'dir/': new Uint8Array(),
      'empty.txt': new Uint8Array(),
      'a.bin': content,
    })
    const entries = unzipBounded(archive, generous, new AbortController().signal)
    expect(Object.keys(entries)).toEqual(['empty.txt', 'a.bin'])
    expect(entries['a.bin']).toEqual(content)
    expect(entries['empty.txt']).toHaveLength(0)
  })

  it('counts actual decompressed bytes when a header declares a smaller size', () => {
    const content = new Uint8Array(64 * 1024)
    for (let index = 0; index < content.length; index += 1) content[index] = index % 251
    const forged = forgeUncompressedSize(zipSync({ 'a.bin': content }), 16)
    const entries = unzipBounded(forged, { maxEntries: 4, maxEntryBytes: content.length, maxTotalBytes: content.length })
    expect(entries['a.bin']).toEqual(content)
  })

  it('rejects exceeded entry count, per-entry and total limits', () => {
    const two = zipSync({ 'a.txt': strToU8('aaaa'), 'b.txt': strToU8('bbbb') })
    const countError = (() => {
      try {
        unzipBounded(two, { maxEntries: 1, maxEntryBytes: 1024, maxTotalBytes: 1024 })
      } catch (error) {
        return error
      }
      return undefined
    })()
    expect(countError).toBeInstanceOf(BoundedZipLimitError)
    expect(countError).toMatchObject({ kind: 'entries', limit: 1 })

    const big = zipSync({ 'a.bin': new Uint8Array(2048) })
    expect(() => unzipBounded(big, { maxEntries: 4, maxEntryBytes: 1024, maxTotalBytes: 4096 }))
      .toThrow(BoundedZipLimitError)
    try {
      unzipBounded(big, { maxEntries: 4, maxEntryBytes: 1024, maxTotalBytes: 4096 })
    } catch (error) {
      expect(error).toMatchObject({ kind: 'entry-size', limit: 1024 })
    }

    const twoMedium = zipSync({ 'a.bin': new Uint8Array(600), 'b.bin': new Uint8Array(600) })
    try {
      unzipBounded(twoMedium, { maxEntries: 4, maxEntryBytes: 1000, maxTotalBytes: 1000 })
    } catch (error) {
      expect(error).toBeInstanceOf(BoundedZipLimitError)
      expect(error).toMatchObject({ kind: 'total-size', limit: 1000 })
    }
  })

  it('stops a high-ratio deflate stream once actual output crosses the cap', () => {
    const bomb = zipSync({ 'zeros.bin': new Uint8Array(1024 * 1024) })
    try {
      unzipBounded(bomb, { maxEntries: 4, maxEntryBytes: 1024, maxTotalBytes: 2048 })
    } catch (error) {
      expect(error).toBeInstanceOf(BoundedZipLimitError)
      expect(error).toMatchObject({ kind: 'entry-size', limit: 1024 })
      return
    }
    throw new Error('expected entry-size rejection')
  })

  it('rejects non-ZIP bytes, unknown compression methods and aborted signals', () => {
    expect(() => unzipBounded(strToU8('not a zip'), generous)).toThrow()
    const archive = zipSync({ 'a.txt': strToU8('hello') })
    const unknown = new Uint8Array(archive)
    new DataView(unknown.buffer, unknown.byteOffset, unknown.byteLength).setUint16(8, 99, true)
    expect(() => unzipBounded(unknown, generous)).toThrow()
    const controller = new AbortController()
    controller.abort()
    expect(() => unzipBounded(archive, generous, controller.signal)).toThrow()
  })
})
