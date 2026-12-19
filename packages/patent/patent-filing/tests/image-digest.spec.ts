import { describe, expect, it } from 'vitest'
import { deflateSync } from 'node:zlib'
import { inspectImageBytes, sameImagePixels } from '../src/filing/image-digest.ts'

/** CRC-32（PNG 块校验）。 */
function crc32(data: Buffer): number {
  let crc = 0xffffffff
  for (const byte of data) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

/** 构造一个 PNG 块。 */
function chunk(type: string, data: Buffer): Buffer {
  const typeBuffer = Buffer.from(type, 'ascii')
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const checksum = Buffer.alloc(4)
  checksum.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])))
  return Buffer.concat([length, typeBuffer, data, checksum])
}

/** 编码 PNG。 */
function encodePng(options: {
  readonly width: number
  readonly height: number
  readonly bitDepth?: number
  readonly colorType?: number
  readonly interlace?: number
  readonly palette?: Buffer
  readonly transparency?: Buffer
  readonly idat?: Buffer
  readonly omitIhdr?: boolean
  readonly omitIdat?: boolean
  readonly extraChunk?: Buffer
  readonly colorTypeOverride?: number
  readonly pixels?: readonly (readonly number[])[]
  readonly filters?: readonly number[]
}): Buffer {
  const bitDepth = options.bitDepth ?? 8
  const colorType = options.colorType ?? 6
  let channels: number
  if (colorType === 0 || colorType === 3) channels = 1
  else if (colorType === 2) channels = 3
  else if (colorType === 4) channels = 2
  else channels = 4
  const sampleRows = options.pixels !== undefined
    ? options.pixels.map(row => [...row])
    : Array.from({ length: options.height }, (_, y) =>
      Array.from({ length: options.width * channels }, (_, index) => (y * 17 + index * 7) % (1 << bitDepth)))
  const rowBytes = Math.ceil((options.width * channels * bitDepth) / 8)
  const rawRows = sampleRows.map((samples) => {
    const row = Buffer.alloc(rowBytes)
    if (bitDepth === 8) {
      samples.forEach((value, index) => { row[index] = value & 0xff })
    } else if (bitDepth === 16) {
      samples.forEach((value, index) => {
        row[index * 2] = (value >> 8) & 0xff
        row[index * 2 + 1] = value & 0xff
      })
    } else {
      for (const [sampleIndex, value] of samples.entries()) {
        const bitOffset = sampleIndex * bitDepth
        const byteIndex = bitOffset >> 3
        const shift = 8 - bitDepth - (bitOffset & 7)
        row[byteIndex] = (row[byteIndex] ?? 0) | ((value & ((1 << bitDepth) - 1)) << shift)
      }
    }
    return row
  })
  const filters = options.filters ?? [0, 1, 2, 3, 4]
  const filtered = Buffer.concat(rawRows.flatMap((row, y) => {
    const filter = filters[y % filters.length] ?? 0
    const previous = y > 0 ? rawRows[y - 1] ?? row : undefined
    const bytesPerPixel = Math.max(1, Math.ceil((channels * bitDepth) / 8))
    const out = Buffer.alloc(row.length + 1)
    out[0] = filter
    for (let index = 0; index < row.length; index += 1) {
      const current = row[index] ?? 0
      const left = index >= bytesPerPixel ? row[index - bytesPerPixel] ?? 0 : 0
      const up = previous?.[index] ?? 0
      const upperLeft = previous !== undefined && index >= bytesPerPixel ? previous[index - bytesPerPixel] ?? 0 : 0
      let predicted = 0
      if (filter === 1) predicted = left
      else if (filter === 2) predicted = up
      else if (filter === 3) predicted = Math.floor((left + up) / 2)
      else if (filter === 4) {
        const estimate = left + up - upperLeft
        const da = Math.abs(estimate - left)
        const db = Math.abs(estimate - up)
        const dc = Math.abs(estimate - upperLeft)
        if (da <= db && da <= dc) predicted = left
        else if (db <= dc) predicted = up
        else predicted = upperLeft
      }
      out[index + 1] = (current - predicted) & 0xff
    }
    return [out]
  }))
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(options.width, 0)
  ihdr.writeUInt32BE(options.height, 4)
  ihdr[8] = bitDepth
  ihdr[9] = options.colorTypeOverride ?? colorType
  ihdr[12] = options.interlace ?? 0
  const chunks: Buffer[] = [Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])]
  if (options.omitIhdr !== true) chunks.push(chunk('IHDR', ihdr))
  if (options.palette !== undefined) chunks.push(chunk('PLTE', options.palette))
  if (options.transparency !== undefined) chunks.push(chunk('tRNS', options.transparency))
  if (options.extraChunk !== undefined) chunks.push(options.extraChunk)
  if (options.omitIdat !== true) chunks.push(chunk('IDAT', options.idat ?? deflateSync(filtered)))
  chunks.push(chunk('IEND', Buffer.alloc(0)))
  return Buffer.concat(chunks)
}

/** 只含 IHDR 与指定原始扫描行的 PNG（用于错误路径）。 */
function rawPng(raw: Buffer, width = 1, height = 1): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

describe('inspectImageBytes', () => {
  it('decodes PNG color types, bit depths and all five filters to a stable pixel digest', () => {
    const reference = inspectImageBytes(encodePng({ width: 3, height: 5 }))
    expect(reference).toMatchObject({ format: 'png', widthPx: 3, heightPx: 5 })
    expect(reference.pixelSha256).toMatch(/^[0-9a-f]{64}$/)
    const plain = encodePng({ width: 3, height: 5 })
    // 同一像素的不同压缩字节得到同一像素摘要。
    const altered = Buffer.from(plain)
    altered[altered.length - 1] = 0
    expect(inspectImageBytes(altered).pixelSha256).toBe(reference.pixelSha256)

    const cases = [
      { colorType: 0, bitDepth: 8 },
      { colorType: 0, bitDepth: 1 },
      { colorType: 0, bitDepth: 2 },
      { colorType: 0, bitDepth: 4 },
      { colorType: 0, bitDepth: 16, transparency: Buffer.from([0, 0, 0, 0]) },
      { colorType: 2, bitDepth: 8, transparency: Buffer.from([0, 0, 0, 0, 0, 0, 0, 0]) },
      { colorType: 2, bitDepth: 16 },
      { colorType: 3, bitDepth: 1, palette: Buffer.from([1, 2, 3, 4, 5, 6]) },
      { colorType: 3, bitDepth: 2, palette: Buffer.from([1, 2, 3, 4, 5, 6]), transparency: Buffer.from([0, 128]) },
      { colorType: 3, bitDepth: 4, palette: Buffer.from([1, 2, 3]) },
      { colorType: 3, bitDepth: 8, palette: Buffer.from([1, 2, 3]) },
      { colorType: 4, bitDepth: 8 },
      { colorType: 4, bitDepth: 16 },
      { colorType: 6, bitDepth: 8 },
      { colorType: 6, bitDepth: 16 },
    ] as const
    for (const entry of cases) {
      const result = inspectImageBytes(encodePng({ width: 2, height: 2, ...entry }))
      expect(result, JSON.stringify(entry)).toMatchObject({ format: 'png', widthPx: 2, heightPx: 2 })
      expect(result.pixelSha256, JSON.stringify(entry)).toMatch(/^[0-9a-f]{64}$/)
    }
    const grayTransparent = inspectImageBytes(encodePng({
      width: 1,
      height: 2,
      colorType: 0,
      bitDepth: 16,
      pixels: [[5], [6]],
      transparency: Buffer.from([0, 5]),
    }))
    expect(grayTransparent.pixelSha256).toMatch(/^[0-9a-f]{64}$/)
    const grayShortTransparency = inspectImageBytes(encodePng({
      width: 1,
      height: 1,
      colorType: 0,
      transparency: Buffer.from([0]),
    }))
    expect(grayShortTransparency.pixelSha256).toMatch(/^[0-9a-f]{64}$/)
    const rgbTransparent = inspectImageBytes(encodePng({
      width: 1,
      height: 3,
      colorType: 2,
      pixels: [[10, 20, 30], [10, 20, 99], [11, 20, 30]],
      transparency: Buffer.from([0, 10, 0, 20, 0, 30]),
    }))
    expect(rgbTransparent.pixelSha256).toMatch(/^[0-9a-f]{64}$/)
    const rgbShortTransparency = inspectImageBytes(encodePng({
      width: 1,
      height: 1,
      colorType: 2,
      transparency: Buffer.from([0, 1]),
    }))
    expect(rgbShortTransparency.pixelSha256).toMatch(/^[0-9a-f]{64}$/)
    const paletteWithAlpha = inspectImageBytes(encodePng({
      width: 1,
      height: 3,
      colorType: 3,
      bitDepth: 8,
      pixels: [[0], [1], [4]],
      palette: Buffer.from([1, 2, 3, 4, 5, 6]),
      transparency: Buffer.from([7, 8]),
    }))
    expect(paletteWithAlpha.pixelSha256).toMatch(/^[0-9a-f]{64}$/)
    const paeth = inspectImageBytes(encodePng({
      width: 3,
      height: 5,
      pixels: [
        [10, 20, 30, 40],
        [50, 60, 70, 80],
        [90, 100, 110, 120],
        [5, 200, 15, 250],
        [33, 33, 33, 33],
      ],
      filters: [4, 4, 4, 4, 4],
    }))
    expect(paeth.pixelSha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('ignores ancillary chunks and reports unsupported PNG variants', () => {
    const withText = encodePng({
      width: 1,
      height: 1,
      extraChunk: chunk('tEXt', Buffer.from('k\0v')),
    })
    expect(inspectImageBytes(withText).pixelSha256).toBeDefined()
    expect(inspectImageBytes(encodePng({ width: 1, height: 1, interlace: 1 })).unmeasuredReason)
      .toBe('interlaced-png')
    expect(inspectImageBytes(encodePng({ width: 1, height: 1, colorTypeOverride: 5 })).unmeasuredReason)
      .toBe('unsupported-png-color-type-5')
    expect(inspectImageBytes(encodePng({ width: 1, height: 1, colorType: 0, bitDepth: 3 })).unmeasuredReason)
      .toBe('unsupported-png-bit-depth-3')
    expect(inspectImageBytes(encodePng({ width: 1, height: 1, colorType: 3, bitDepth: 16 })).unmeasuredReason)
      .toBe('unsupported-png-bit-depth-16')
    expect(inspectImageBytes(encodePng({ width: 1, height: 1, colorType: 2, bitDepth: 4 })).unmeasuredReason)
      .toBe('unsupported-png-bit-depth-4')
    expect(inspectImageBytes(encodePng({ width: 0, height: 1, colorType: 6 })).unmeasuredReason)
      .toBe('png-dimensions-out-of-range')
  })

  it('reports malformed PNG containers without pretending a digest', () => {
    const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
    expect(inspectImageBytes(signature).unmeasuredReason).toBe('missing-ihdr')
    expect(inspectImageBytes(encodePng({ width: 1, height: 1, omitIhdr: true })).unmeasuredReason)
      .toBe('missing-ihdr')
    expect(inspectImageBytes(encodePng({ width: 1, height: 1, omitIdat: true })).unmeasuredReason)
      .toBe('missing-idat')

    const truncatedBeforeHeader = Buffer.concat([signature, Buffer.from([0, 0, 0, 50, 73, 72, 68, 82])])
    expect(inspectImageBytes(truncatedBeforeHeader).unmeasuredReason).toBe('truncated-png')
    const valid = encodePng({ width: 1, height: 1 })
    const truncatedInsideChunk = Buffer.concat([
      valid.subarray(0, 33),
      Buffer.from([0, 0, 0, 50]),
      Buffer.from('IDAT', 'ascii'),
      Buffer.from([0, 0]),
    ])
    expect(inspectImageBytes(truncatedInsideChunk).unmeasuredReason).toBe('truncated-png')

    expect(inspectImageBytes(rawPng(Buffer.from([0, 1]), 2, 1)).unmeasuredReason).toBe('png-scanline-invalid')
    expect(inspectImageBytes(rawPng(Buffer.from([9, 0, 0, 0, 0]))).unmeasuredReason).toBe('png-scanline-invalid')
    expect(inspectImageBytes(encodePng({ width: 1, height: 1, colorType: 6, idat: Buffer.from('not-deflate') })).unmeasuredReason)
      .toBe('png-inflate-failed')
    expect(inspectImageBytes(encodePng({
      width: 1,
      height: 1,
      colorType: 6,
      idat: deflateSync(Buffer.alloc(4096)),
    })).unmeasuredReason).toBe('png-inflate-failed')
    expect(inspectImageBytes(encodePng({ width: 1, height: 1, colorType: 3, bitDepth: 8 })).unmeasuredReason)
      .toBe('png-palette-missing')
  })

  it('parses JPEG dimensions and marks pixel digest unmeasured', () => {
    const jpeg = Buffer.from([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x10, 0x00, 0x20, 0x00, 0x00, 0x00, 0x00, 0x00,
    ])
    expect(inspectImageBytes(jpeg)).toEqual({
      format: 'jpeg',
      widthPx: 32,
      heightPx: 16,
      unmeasuredReason: 'jpeg-pixel-digest-unavailable',
    })
    const noSof = Buffer.from([
      0xff, 0xd8, 0x00, 0xff, 0xd1, 0xff, 0xe0, 0x00, 0x01, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xda,
    ])
    expect(inspectImageBytes(noSof)).toEqual({
      format: 'jpeg',
      unmeasuredReason: 'jpeg-pixel-digest-unavailable',
    })
    const truncated = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00])
    expect(inspectImageBytes(truncated).widthPx).toBeUndefined()
    const badLength = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xff, 0x00, 0x00])
    expect(inspectImageBytes(badLength).widthPx).toBeUndefined()
    const appThenSof = Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00,
      0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x08, 0x00, 0x0c, 0x00, 0x00, 0x00, 0x00, 0x00,
    ])
    expect(inspectImageBytes(appThenSof)).toMatchObject({ format: 'jpeg', widthPx: 12, heightPx: 8 })
    expect(inspectImageBytes(Buffer.from([0xff, 0xd8, 0xff, 0xd9, 0x00, 0x00])).widthPx).toBeUndefined()
    expect(inspectImageBytes(Buffer.from([0xff, 0xd8, 0x00, 0x00, 0xff, 0xe0])).widthPx).toBeUndefined()
    expect(inspectImageBytes(Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x04, 0x00, 0x00])).widthPx).toBeUndefined()
    expect(inspectImageBytes(Buffer.from([0xff, 0xd8, 0x00, 0xff, 0xe0, 0x00, 0x01, 0x00, 0x00, 0x00])).widthPx)
      .toBeUndefined()
    expect(inspectImageBytes(Buffer.from([0xff, 0xd8, 0xff, 0xff, 0xff, 0xff])).widthPx).toBeUndefined()
    expect(inspectImageBytes(Buffer.from([0xff, 0xd8, 0x00, 0x00, 0xff, 0xff, 0xc0, 0x00])).widthPx).toBeUndefined()
  })

  it('recognizes other bytes and compares pixel identities', () => {
    expect(inspectImageBytes(new Uint8Array())).toEqual({
      format: 'other',
      unmeasuredReason: 'unsupported-image-format',
    })
    const png = inspectImageBytes(encodePng({ width: 1, height: 1 }))
    expect(sameImagePixels(png, { ...png })).toBe(true)
    expect(sameImagePixels(png, { format: 'png' })).toBe(false)
    expect(sameImagePixels(png, { ...png, pixelSha256: '0'.repeat(64) })).toBe(false)
    expect(sameImagePixels(png, { ...png, widthPx: 2 })).toBe(false)
    expect(sameImagePixels(png, { ...png, heightPx: 2 })).toBe(false)
  })
})
