/**
 * 位图内容身份：从实际字节解析 PNG/JPEG 的格式与像素尺寸，并对 PNG 计算
 * 规范化 RGBA8 像素摘要。字节摘要只证明相同字节；像素摘要用于在转码后核对
 * 是否仍是同一幅图。
 * @module @deepseek-ai/dsh-patent-filing/filing/image-digest
 */

import { createHash } from 'node:crypto'
import { inflateSync } from 'node:zlib'
import type { FigureImageIdentity } from '../types.ts'

/** PNG 文件签名。 */
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const

/** JPEG SOF 标记：排除 DHT(C4)、JPG(C8)、DAC(CC)。 */
const JPEG_SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
])

/** 解析出的 PNG 头信息。 */
type PngHeader = {
  readonly width: number
  readonly height: number
  readonly bitDepth: number
  readonly colorType: number
  readonly interlace: number
}

/** 解析出的 PNG 压缩像素块。 */
type PngRawData = {
  readonly header: PngHeader
  readonly idat: Buffer
  readonly palette?: Buffer
  readonly transparency?: Buffer
}

/** PNG 解析结果：成功时带原始块，失败时带原因与已读出的头。 */
type PngParseResult =
  | { readonly ok: true; readonly raw: PngRawData }
  | { readonly ok: false; readonly reason: string; readonly header?: PngHeader }

/**
 * 把任意字节视图换成同一内存的 Buffer。
 * @param bytes - 字节视图。
 * @returns Buffer。
 */
function asBuffer(bytes: Uint8Array): Buffer {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

/**
 * 判断字节是否以下列签名开头。
 * @param bytes - 待检查字节。
 * @param signature - 期望前缀。
 * @returns 是否匹配。
 */
function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  return bytes.length >= signature.length && signature.every((value, index) => bytes[index] === value)
}

/**
 * 取 PNG 颜色类型对应的通道数；调用前已校验颜色类型受支持。
 * @param colorType - PNG 颜色类型。
 * @returns 通道数。
 */
function pngChannels(colorType: number): number {
  if (colorType === 0 || colorType === 3) return 1
  if (colorType === 2) return 3
  if (colorType === 4) return 2
  return 4
}

/**
 * 检查 PNG IHDR 组合是否受支持。
 * @param header - PNG 头。
 * @returns 受支持时为 undefined，否则为未量测原因。
 */
function pngUnsupportedReason(header: PngHeader): string | undefined {
  if (header.interlace !== 0) return 'interlaced-png'
  const { colorType, bitDepth, width, height } = header
  if (colorType !== 0 && colorType !== 2 && colorType !== 3 && colorType !== 4 && colorType !== 6) {
    return `unsupported-png-color-type-${String(colorType)}`
  }
  if (colorType === 0 && ![1, 2, 4, 8, 16].includes(bitDepth)) return `unsupported-png-bit-depth-${String(bitDepth)}`
  if (colorType === 3 && ![1, 2, 4, 8].includes(bitDepth)) return `unsupported-png-bit-depth-${String(bitDepth)}`
  if ((colorType === 2 || colorType === 4 || colorType === 6) && bitDepth !== 8 && bitDepth !== 16) {
    return `unsupported-png-bit-depth-${String(bitDepth)}`
  }
  if (width <= 0 || height <= 0 || width * height > 40_000_000) return 'png-dimensions-out-of-range'
  return undefined
}

/**
 * 解析 PNG 的 IHDR、IDAT、调色板与透明块。
 * @param data - PNG 字节。
 * @returns 原始块或失败原因。
 */
function parsePng(data: Buffer): PngParseResult {
  let offset = 8
  let header: PngHeader | undefined
  let palette: Buffer | undefined
  let transparency: Buffer | undefined
  const idat: Buffer[] = []
  while (offset + 8 <= data.length) {
    const length = data.readUInt32BE(offset)
    const type = String.fromCharCode(
      data.readUInt8(offset + 4),
      data.readUInt8(offset + 5),
      data.readUInt8(offset + 6),
      data.readUInt8(offset + 7),
    )
    const start = offset + 8
    const end = start + length
    if (end > data.length) {
      return header === undefined ? { ok: false, reason: 'truncated-png' } : { ok: false, header, reason: 'truncated-png' }
    }
    if (type === 'IHDR' && length >= 13) {
      header = {
        width: data.readUInt32BE(start),
        height: data.readUInt32BE(start + 4),
        bitDepth: data.readUInt8(start + 8),
        colorType: data.readUInt8(start + 9),
        interlace: data.readUInt8(start + 12),
      }
    } else if (type === 'PLTE') {
      palette = data.subarray(start, end)
    } else if (type === 'tRNS') {
      transparency = data.subarray(start, end)
    } else if (type === 'IDAT') {
      idat.push(data.subarray(start, end))
    } else if (type === 'IEND') {
      break
    }
    offset = end + 4
  }
  if (header === undefined) return { ok: false, reason: 'missing-ihdr' }
  if (idat.length === 0) return { ok: false, header, reason: 'missing-idat' }
  return {
    ok: true,
    raw: {
      header,
      idat: Buffer.concat(idat),
      ...(palette === undefined ? {} : { palette }),
      ...(transparency === undefined ? {} : { transparency }),
    },
  }
}

/**
 * Paeth 预测器。
 * @param left - 左像素。
 * @param up - 上像素。
 * @param upperLeft - 左上像素。
 * @returns 预测值。
 */
function paeth(left: number, up: number, upperLeft: number): number {
  const estimate = left + up - upperLeft
  const leftDistance = Math.abs(estimate - left)
  const upDistance = Math.abs(estimate - up)
  const upperLeftDistance = Math.abs(estimate - upperLeft)
  if (leftDistance <= upDistance && leftDistance <= upperLeftDistance) return left
  return upDistance <= upperLeftDistance ? up : upperLeft
}

/**
 * 对 PNG 扫描线做反滤波。
 * @param inflated - 解压后的扫描线数据。
 * @param header - PNG 头。
 * @param channels - 每像素通道数。
 * @returns 反滤波后的行数据；长度或滤波类型非法时 undefined。
 */
function unfilterPng(inflated: Buffer, header: PngHeader, channels: number): Buffer[] | undefined {
  const rowBytes = Math.ceil((header.width * channels * header.bitDepth) / 8)
  const filterBytesPerPixel = Math.max(1, Math.ceil((channels * header.bitDepth) / 8))
  if (inflated.length < header.height * (rowBytes + 1)) return undefined
  const rows: Buffer[] = []
  let previous = Buffer.alloc(rowBytes)
  let offset = 0
  for (let y = 0; y < header.height; y += 1) {
    const filter = inflated.readUInt8(offset)
    offset += 1
    const current = Buffer.from(inflated.subarray(offset, offset + rowBytes))
    offset += rowBytes
    for (let index = 0; index < rowBytes; index += 1) {
      const raw = current.readUInt8(index)
      const left = index >= filterBytesPerPixel ? current.readUInt8(index - filterBytesPerPixel) : 0
      const up = previous.readUInt8(index)
      const upperLeft = index >= filterBytesPerPixel ? previous.readUInt8(index - filterBytesPerPixel) : 0
      let value: number
      switch (filter) {
        case 0:
          value = raw
          break
        case 1:
          value = raw + left
          break
        case 2:
          value = raw + up
          break
        case 3:
          value = raw + Math.floor((left + up) / 2)
          break
        case 4:
          value = raw + paeth(left, up, upperLeft)
          break
        default:
          return undefined
      }
      current.writeUInt8(value & 0xff, index)
    }
    rows.push(current)
    previous = current
  }
  return rows
}

/**
 * 从一行中读取指定通道的原始样本。
 * @param row - 反滤波后的行字节。
 * @param sampleIndex - 0 起样本序号。
 * @param bitDepth - 位深。
 * @returns 原始样本值。
 */
function pngSample(row: Buffer, sampleIndex: number, bitDepth: number): number {
  if (bitDepth === 8) return row.readUInt8(sampleIndex)
  if (bitDepth === 16) return row.readUInt16BE(sampleIndex * 2)
  const bitOffset = sampleIndex * bitDepth
  const byte = row.readUInt8(bitOffset >> 3)
  const shift = 8 - bitDepth - (bitOffset & 7)
  return (byte >> shift) & ((1 << bitDepth) - 1)
}

/**
 * 把样本缩放到 8 位。
 * @param value - 原始样本。
 * @param max - 样本最大值（调色板索引除外）。
 * @returns 0..255 的值。
 */
function to8(value: number, max: number): number {
  return Math.round((value / max) * 255)
}

/**
 * 把 PNG 像素转换为规范化 RGBA8 字节。
 * @param raw - PNG 块。
 * @param rows - 反滤波后的行。
 * @returns RGBA 字节缓冲。
 */
function pngToRgba(raw: PngRawData, rows: readonly Buffer[]): Buffer {
  const { header, transparency } = raw
  const palette = raw.palette ?? Buffer.alloc(0)
  const channels = pngChannels(header.colorType)
  const max = (1 << header.bitDepth) - 1
  const output = Buffer.alloc(header.width * header.height * 4)
  let write = 0
  for (const row of rows) {
    for (let x = 0; x < header.width; x += 1) {
      const base = x * channels
      let red = 0
      let green = 0
      let blue = 0
      let alpha = 255
      if (header.colorType === 0) {
        const gray = pngSample(row, base, header.bitDepth)
        const scaled = to8(gray, max)
        red = scaled
        green = scaled
        blue = scaled
        if (transparency !== undefined && transparency.length >= 2 && gray === transparency.readUInt16BE(0)) alpha = 0
      } else if (header.colorType === 2) {
        const r = pngSample(row, base, header.bitDepth)
        const g = pngSample(row, base + 1, header.bitDepth)
        const b = pngSample(row, base + 2, header.bitDepth)
        red = to8(r, max)
        green = to8(g, max)
        blue = to8(b, max)
        if (transparency !== undefined && transparency.length >= 6
          && r === transparency.readUInt16BE(0) && g === transparency.readUInt16BE(2)
          && b === transparency.readUInt16BE(4)) {
          alpha = 0
        }
      } else if (header.colorType === 3) {
        const index = pngSample(row, base, header.bitDepth)
        const paletteOffset = index * 3
        red = palette[paletteOffset] ?? 0
        green = palette[paletteOffset + 1] ?? 0
        blue = palette[paletteOffset + 2] ?? 0
        alpha = transparency?.[index] ?? 255
      } else if (header.colorType === 4) {
        const gray = to8(pngSample(row, base, header.bitDepth), max)
        red = gray
        green = gray
        blue = gray
        alpha = to8(pngSample(row, base + 1, header.bitDepth), max)
      } else {
        red = to8(pngSample(row, base, header.bitDepth), max)
        green = to8(pngSample(row, base + 1, header.bitDepth), max)
        blue = to8(pngSample(row, base + 2, header.bitDepth), max)
        alpha = to8(pngSample(row, base + 3, header.bitDepth), max)
      }
      output[write] = red
      output[write + 1] = green
      output[write + 2] = blue
      output[write + 3] = alpha
      write += 4
    }
  }
  return output
}

/**
 * 规范化像素摘要：对前缀与 RGBA8 字节计算 SHA-256。
 * @param width - 像素宽。
 * @param height - 像素高。
 * @param rgba - RGBA8 字节。
 * @returns 64 位小写十六进制摘要。
 */
function pixelDigest(width: number, height: number, rgba: Buffer): string {
  return createHash('sha256').update(`rgba8:${String(width)}x${String(height)}:`).update(rgba).digest('hex')
}

/**
 * 解析 PNG 字节并返回内容身份。
 * @param bytes - PNG 字节。
 * @returns 图像身份；无法解码时带原因。
 */
function inspectPng(bytes: Uint8Array): FigureImageIdentity {
  const parsed = parsePng(asBuffer(bytes))
  if (!parsed.ok) {
    const base = parsed.header === undefined
      ? { format: 'png' as const }
      : { format: 'png' as const, widthPx: parsed.header.width, heightPx: parsed.header.height }
    return { ...base, unmeasuredReason: parsed.reason }
  }
  const raw = parsed.raw
  const header = raw.header
  const base = { format: 'png' as const, widthPx: header.width, heightPx: header.height }
  const unsupported = pngUnsupportedReason(header)
  if (unsupported !== undefined) return { ...base, unmeasuredReason: unsupported }
  let inflated: Buffer
  const channels = pngChannels(header.colorType)
  const expectedBytes = header.height * (Math.ceil((header.width * channels * header.bitDepth) / 8) + 1)
  try {
    inflated = inflateSync(raw.idat, { maxOutputLength: expectedBytes })
  } catch {
    return { ...base, unmeasuredReason: 'png-inflate-failed' }
  }
  const rows = unfilterPng(inflated, header, channels)
  if (rows === undefined) return { ...base, unmeasuredReason: 'png-scanline-invalid' }
  if (header.colorType === 3 && raw.palette === undefined) {
    return { ...base, unmeasuredReason: 'png-palette-missing' }
  }
  return { ...base, pixelSha256: pixelDigest(header.width, header.height, pngToRgba(raw, rows)) }
}

/**
 * 解析 JPEG 的 SOF 段取得像素尺寸。
 * @param data - JPEG 字节。
 * @returns 像素尺寸；未找到 SOF 时 undefined。
 */
function jpegDimensions(data: Buffer): { readonly width: number; readonly height: number } | undefined {
  let offset = 2
  while (offset + 4 <= data.length) {
    if (data.readUInt8(offset) !== 0xff) {
      offset += 1
      continue
    }
    while (offset < data.length && data.readUInt8(offset) === 0xff) offset += 1
    if (offset >= data.length) break
    const marker = data.readUInt8(offset)
    offset += 1
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
    if (marker === 0xd9 || marker === 0xda) break
    if (offset + 2 > data.length) break
    const length = data.readUInt16BE(offset)
    if (length < 2 || offset + length > data.length) break
    if (JPEG_SOF_MARKERS.has(marker) && length >= 7) {
      return {
        height: data.readUInt16BE(offset + 3),
        width: data.readUInt16BE(offset + 5),
      }
    }
    offset += length
  }
  return undefined
}

/**
 * 判断两份图片身份是否可证明为同一像素内容。
 * @param expected - 期望图片身份。
 * @param actual - 实际图片身份。
 * @returns 像素摘要与可用像素尺寸一致时为 true。
 */
export function sameImagePixels(expected: FigureImageIdentity, actual: FigureImageIdentity): boolean {
  if (expected.pixelSha256 === undefined || actual.pixelSha256 === undefined) return false
  if (expected.pixelSha256 !== actual.pixelSha256) return false
  if (expected.widthPx !== undefined && actual.widthPx !== undefined && expected.widthPx !== actual.widthPx) return false
  if (expected.heightPx !== undefined && actual.heightPx !== undefined && expected.heightPx !== actual.heightPx) return false
  return true
}

/**
 * 从实际图片字节读取内容身份。
 * @param bytes - PNG/JPEG 等图片字节。
 * @returns 格式、像素尺寸与可用的规范化像素摘要。
 */
export function inspectImageBytes(bytes: Uint8Array): FigureImageIdentity {
  if (startsWith(bytes, PNG_SIGNATURE)) return inspectPng(bytes)
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    const dimensions = jpegDimensions(asBuffer(bytes))
    return {
      format: 'jpeg',
      ...(dimensions === undefined ? {} : { widthPx: dimensions.width, heightPx: dimensions.height }),
      unmeasuredReason: 'jpeg-pixel-digest-unavailable',
    }
  }
  return { format: 'other', unmeasuredReason: 'unsupported-image-format' }
}
