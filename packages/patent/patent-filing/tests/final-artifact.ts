/**
 * 最终交付件的独立断言辅助：重新打开实际 DOCX/PDF，从文件字节解析正文、媒体、
 * 图幅尺寸与摘要，不信任成文/验收工具返回的成功标志或模型自述。
 * @module @deepseek-ai/dsh-patent-filing/tests/final-artifact
 */

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { unzipSync } from 'fflate'
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib'

const EMU_PER_MM = 36_000
const PT_PER_MM = 72 / 25.4

/** 成品 DOCX 的内嵌媒体。 */
export type FinalDocxMedia = {
  /** ZIP 条目名。 */
  readonly name: string
  /** 解压后字节数。 */
  readonly bytes: number
  /** 解压后字节的 SHA-256。 */
  readonly sha256: string
}

/** 成品 DOCX 中的图片显示尺寸（EMU 与毫米）。 */
export type FinalDocxExtent = {
  readonly cxEmu: number
  readonly cyEmu: number
  readonly widthMm: number
  readonly heightMm: number
}

/** 重新打开成品 DOCX 得到的独立事实。 */
export type FinalDocxFacts = {
  readonly path: string
  readonly sha256: string
  /** 正文段落（含表格单元格内的段落）。 */
  readonly paragraphs: readonly string[]
  /** 段落以换行拼接的正文全文。 */
  readonly text: string
  /** 每个页眉部件的纯文本（按部件名排序）。 */
  readonly headers: readonly string[]
  /** 每个页脚部件的纯文本（按部件名排序）。 */
  readonly footers: readonly string[]
  /** `word/media/` 下的内嵌媒体（按名称排序）。 */
  readonly media: readonly FinalDocxMedia[]
  /** `wp:extent` 声明的图片显示尺寸。 */
  readonly drawingExtents: readonly FinalDocxExtent[]
  /** `word/document.xml` 中的分节数（`w:sectPr` 出现次数）。 */
  readonly sectionCount: number
  /** ZIP 内的全部条目名。 */
  readonly entries: readonly string[]
}

/** 重新打开成品 PDF 得到的独立事实。 */
export type FinalPdfFacts = {
  readonly path: string
  readonly sha256: string
  readonly pageCount: number
  readonly pages: readonly { readonly widthMm: number; readonly heightMm: number }[]
  readonly imageCount: number
  readonly text:
    | { readonly status: 'extracted'; readonly value: string }
    | { readonly status: 'unavailable'; readonly reason: string }
}

function sha256(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

function decodeXml(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, entity: string) => {
    const lower = entity.toLowerCase()
    if (lower === 'amp') return '&'
    if (lower === 'lt') return '<'
    if (lower === 'gt') return '>'
    if (lower === 'quot') return '"'
    if (lower === 'apos') return '\''
    if (lower.startsWith('#x')) return String.fromCodePoint(Number.parseInt(lower.slice(2), 16))
    if (lower.startsWith('#')) return String.fromCodePoint(Number.parseInt(lower.slice(1), 10))
    return whole
  })
}

function paragraphsOf(xml: string): string[] {
  const paragraphs: string[] = []
  for (const match of xml.matchAll(/<w:p(?=[\s>])[^>]*>([\s\S]*?)<\/w:p>/g)) {
    const body = match[1] ?? ''
    const pieces: string[] = []
    for (const text of body.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)) {
      pieces.push(decodeXml(text[1] ?? ''))
    }
    paragraphs.push(pieces.join(''))
  }
  return paragraphs
}

function decodeEntry(entries: Record<string, Uint8Array>, name: string): string {
  const data = entries[name]
  return data === undefined ? '' : new TextDecoder('utf-8').decode(data)
}

function extractExtents(xml: string): FinalDocxExtent[] {
  const extents: FinalDocxExtent[] = []
  for (const match of xml.matchAll(/<wp:extent\b[^>]*\/?>/g)) {
    const tag = match[0]
    const cx = /\bcx="(\d+)"/.exec(tag)
    const cy = /\bcy="(\d+)"/.exec(tag)
    if (cx === null || cy === null) continue
    const cxEmu = Number(cx[1])
    const cyEmu = Number(cy[1])
    if (!Number.isFinite(cxEmu) || !Number.isFinite(cyEmu)) continue
    extents.push({
      cxEmu,
      cyEmu,
      widthMm: Math.round((cxEmu / EMU_PER_MM) * 1000) / 1000,
      heightMm: Math.round((cyEmu / EMU_PER_MM) * 1000) / 1000,
    })
  }
  return extents
}

/**
 * 重新打开 DOCX，读取正文、页眉页脚、内嵌媒体与显示尺寸。
 * @param path - 实际成品文件路径。
 * @returns 从字节解析出的独立事实。
 */
export async function inspectFinalDocx(path: string): Promise<FinalDocxFacts> {
  const bytes = await readFile(path)
  let entries: Record<string, Uint8Array>
  try {
    entries = unzipSync(new Uint8Array(bytes))
  } catch (error) {
    throw new Error(`cannot open ${path} as a DOCX zip: ${error instanceof Error ? error.message : String(error)}`)
  }
  const documentXml = decodeEntry(entries, 'word/document.xml')
  const paragraphs = paragraphsOf(documentXml)
  const partNames = Object.keys(entries).sort()
  const headers = partNames
    .filter(name => /^word\/header\d+\.xml$/.test(name))
    .map(name => paragraphsOf(decodeEntry(entries, name)).join('\n'))
  const footers = partNames
    .filter(name => /^word\/footer\d+\.xml$/.test(name))
    .map(name => paragraphsOf(decodeEntry(entries, name)).join('\n'))
  const media: FinalDocxMedia[] = partNames
    .filter(name => name.startsWith('word/media/') && !name.endsWith('/'))
    .map((name) => {
      const data = entries[name] as Uint8Array
      return { name, bytes: data.byteLength, sha256: sha256(data) }
    })
  return {
    path,
    sha256: sha256(bytes),
    paragraphs,
    text: paragraphs.join('\n'),
    headers,
    footers,
    media,
    drawingExtents: extractExtents(documentXml),
    sectionCount: (documentXml.match(/<w:sectPr\b/g) ?? []).length,
    entries: partNames,
  }
}

const execFileAsync = promisify(execFile)

async function pdfText(path: string): Promise<FinalPdfFacts['text']> {
  try {
    const { stdout } = await execFileAsync('pdftotext', ['-layout', path, '-'], {
      maxBuffer: 16 * 1024 * 1024,
      timeout: 20_000,
    })
    return { status: 'extracted', value: stdout }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return { status: 'unavailable', reason }
  }
}

/**
 * 重新打开 PDF，读取页数、页面尺寸、内嵌图片数与可得的文本。
 * 文本提取使用可选的本机 `pdftotext`；不可用时返回明确的 unavailable 状态。
 * @param path - 实际成品文件路径。
 * @returns 从字节解析出的独立事实。
 */
export async function inspectFinalPdf(path: string): Promise<FinalPdfFacts> {
  const bytes = await readFile(path)
  const document = await PDFDocument.load(bytes)
  const pages = document.getPages().map(page => ({
    widthMm: Math.round((page.getWidth() / PT_PER_MM) * 100) / 100,
    heightMm: Math.round((page.getHeight() / PT_PER_MM) * 100) / 100,
  }))
  let imageCount = 0
  for (const [, object] of document.context.enumerateIndirectObjects()) {
    if (object instanceof PDFRawStream && object.dict.get(PDFName.of('Subtype')) === PDFName.of('Image')) {
      imageCount += 1
    }
  }
  return {
    path,
    sha256: sha256(bytes),
    pageCount: pages.length,
    pages,
    imageCount,
    text: await pdfText(path),
  }
}
