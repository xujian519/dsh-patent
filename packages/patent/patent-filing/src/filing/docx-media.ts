/**
 * DOCX 写盘后的读回：重开实际文件，取出内嵌媒体、图号承载位置与整份文件的摘要。
 *
 * 成文引擎报告的是「它打算写什么」；这里读的是「盘上实际有什么」。媒体与整份
 * DOCX 的摘要由调用方对照准备入文的位图与交付记录，用来发现写盘后被替换、
 * 引擎漏嵌或并发覆盖。正文图号（`word/document.xml` 中独立的「图N」段落）也在这里
 * 读出段落位置与对应图片，供成文核对文档承载图号的位置并拒绝与图内图号重复绘制。
 * @module @deepseek-ai/dsh-patent-filing/filing/docx-media
 */

import { createHash } from 'node:crypto'
import { PatentFilingError } from '../types.ts'
import type { FigureImageIdentity } from '../types.ts'
import { readFileBounded, BoundedReadTooLargeError } from './bounded-read.ts'
import { unzipBounded, BoundedZipLimitError } from './bounded-zip.ts'
import { inspectImageBytes } from './image-digest.ts'
import {
  docxFigurePreviews,
  inspectDocxFigures,
  type DocxDrawing,
  type DocxFigurePreview,
  type DocxRelationship,
  type DocxStructureIssue,
} from './docx-figures.ts'

/** 单份成品 DOCX 自身（压缩文件）的字节上限（64 MiB）。 */
export const MAX_DOCX_ARCHIVE_BYTES = 64 * 1024 * 1024
/** 单份成品 DOCX 允许的 ZIP 条目数上限。 */
export const MAX_DOCX_ENTRIES = 2048
/** 单个 ZIP 条目解压后的字节上限（8 MiB）。 */
export const MAX_DOCX_ENTRY_BYTES = 8 * 1024 * 1024
/** 整份 DOCX 解压后的总字节上限（64 MiB）。 */
export const MAX_DOCX_TOTAL_BYTES = 64 * 1024 * 1024

/** 一份 DOCX 的读回结果。 */
export type DocxDelivery = {
  /** 整份 .docx 的完整 SHA-256。 */
  readonly docxSha256: string
  /** `word/media/` 下的条目，按名称排序。 */
  readonly media: readonly DocxMediaEntry[]
  /** 文档正文中的附图与图号位置；旧调用方的桩对象可缺省。 */
  readonly figureCaptions?: DocxFigureCaptions
  /** 未识别为任何已知图号的独立图号段落（如「图1A」），按出现顺序。 */
  readonly invalidFigureCaptions?: readonly DocxInvalidFigureCaption[]
  /** 文档关系表中的全部关系；旧调用方的桩对象可缺省。 */
  readonly relationships?: readonly DocxRelationship[]
  /** 正文绘制对象按顺序解析出的实际媒体、尺寸与裁切；旧调用方的桩对象可缺省。 */
  readonly drawings?: readonly DocxDrawing[]
  /** 关系、媒体、尺寸与裁切结构问题；旧调用方的桩对象可缺省。 */
  readonly structureIssues?: readonly DocxStructureIssue[]
  /** 每个内嵌媒体的内容身份。 */
  readonly mediaImages: readonly DocxMediaImage[]
}

/** 内嵌媒体的内容身份。 */
export type DocxMediaImage = {
  /** ZIP 内的条目名。 */
  readonly name: string
  /** 解压后字节的 SHA-256。 */
  readonly sha256: string
  /** 实际图片内容身份。 */
  readonly image: FigureImageIdentity
}

/** DOCX 内嵌媒体的一项。 */
export type DocxMediaEntry = {
  /** ZIP 内的条目名，如 `word/media/image1.png`。 */
  readonly name: string
  /** 解压后字节的完整 SHA-256。 */
  readonly sha256: string
}

/** 文档正文中一处独立的「图N」段落及其位置。 */
export type DocxFigureCaption = {
  /** 图号整数。 */
  readonly figureNumber: number
  /** 段落原文（已去首尾空白）。 */
  readonly text: string
  /** 在 `word/document.xml` 正文段落中的 0 起序号。 */
  readonly paragraphIndex: number
  /** 该段之前出现的图片（drawing）数量。 */
  readonly precedingFigures: number
  /** 该段是否紧跟在一段含图片的段落之后（跳过空段，不跨分页符）。 */
  readonly directlyAfterFigure: boolean
}

/** 无法识别为整数图号的独立图号段落。 */
export type DocxInvalidFigureCaption = {
  /** 段落原文。 */
  readonly text: string
  /** 段落序号。 */
  readonly paragraphIndex: number
}

/** 正文图号解析结果。 */
export type DocxFigureCaptions = {
  /** 正文图片（含绘图对象）总数。 */
  readonly figureCount: number
  /** 独立图号段落。 */
  readonly captions: readonly DocxFigureCaption[]
}

/** 文档图号位置或重复绘制的问题码。 */
export type DocxFigureCaptionIssueCode =
  | 'caption-invalid'
  | 'caption-duplicate'
  | 'caption-position'
  | 'caption-mismatch'
  | 'caption-duplicate-draw'

/** 一条文档图号问题。 */
export type DocxFigureCaptionIssue = {
  /** 稳定问题码。 */
  readonly code: DocxFigureCaptionIssueCode
  /** 面向模型与代理师的中文说明。 */
  readonly message: string
}

/** 文档图号校验选项。 */
export type DocxFigureCaptionOptions = {
  /** 期望图号集合；缺省按文档中的图片数推出 1..图数。 */
  readonly expectedFigureNumbers?: readonly number[]
  /** 图内已可见承载图号的图号集合；与文档图号重叠即重复绘制。 */
  readonly imageCaptionFigureNumbers?: readonly number[]
  /** 正文图片序列在说明书附图前的额外图片数（摘要附图占 1 幅）；缺省 0。 */
  readonly precedingFigureOffset?: number
}

/** 捕获组文本；正则分组由调用方保证存在。 */
function group(match: RegExpMatchArray, index: number): string {
  /* v8 ignore next -- 捕获组由调用方正则的必选分组保证存在。 */
  return match[index] ?? ''
}

/**
 * 解码常见 XML 实体。
 * @param text - XML 文本内容。
 * @returns 解码后的纯文本。
 */
function decodeXmlText(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/**
 * 解析 `word/document.xml` 中的正文段落、图片与图号位置。
 * @param xml - `word/document.xml` 文本。
 * @returns 图片总数、图号段落与无法识别的图号段落。
 */
export function parseDocxFigureCaptions(xml: string): {
  readonly figureCaptions: DocxFigureCaptions
  readonly invalidFigureCaptions: readonly DocxInvalidFigureCaption[]
} {
  const captions: DocxFigureCaption[] = []
  const invalid: DocxInvalidFigureCaption[] = []
  let figureCount = 0
  let paragraphIndex = 0
  let previousMeaningful: 'figure' | 'other' | undefined
  for (const match of xml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p\s*>/gi)) {
    const body = group(match, 1)
    const drawings = (body.match(/<w:drawing\b[^>]*>/gi) ?? []).length
    const parts: string[] = []
    for (const text of body.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t\s*>/gi)) {
      parts.push(decodeXmlText(group(text, 1)))
    }
    const rawText = parts.join('').trim()
    if (drawings > 0) {
      figureCount += drawings
      previousMeaningful = 'figure'
      paragraphIndex += 1
      continue
    }
    const pageBreak = /<w:br\b[^>]*w:type=["']page["']/i.test(body)
    if (rawText === '') {
      if (pageBreak) previousMeaningful = undefined
      paragraphIndex += 1
      continue
    }
    const exact = /^图\s*(\d+)\s*$/.exec(rawText)
    if (exact !== null) {
      captions.push({
        figureNumber: Number(group(exact, 1)),
        text: rawText,
        paragraphIndex,
        precedingFigures: figureCount,
        directlyAfterFigure: previousMeaningful === 'figure',
      })
      previousMeaningful = 'other'
    } else if (/^图\s*\d+\s*[A-Za-z](?:\s*\/\s*[A-Za-z0-9]+)*\s*$/.test(rawText)) {
      invalid.push({ text: rawText, paragraphIndex })
      previousMeaningful = 'other'
    } else {
      previousMeaningful = 'other'
    }
    paragraphIndex += 1
  }
  return {
    figureCaptions: { figureCount, captions },
    invalidFigureCaptions: invalid,
  }
}

/**
 * Describe one exceeded decompression limit.
 * @param error - limit failure from the streaming ZIP reader.
 * @returns the limit text included in the stable DOCX error.
 */
function zipLimitText(error: BoundedZipLimitError): string {
  if (error.kind === 'entries') return `条目数 ${String(error.actual)} 超过上限 ${String(error.limit)}`
  if (error.kind === 'entry-size') {
    return `条目 ${error.entryName} 解压后 ${String(error.actual)} 字节超过单条上限 ${String(error.limit)}`
  }
  return `解压后总大小 ${String(error.actual)} 字节超过上限 ${String(error.limit)}`
}

/**
 * 读取并限流解压 DOCX 归档。
 * @param path - 待读回的 .docx 路径。
 * @param signal - 可选的取消信号；读取与解压期间中断。
 * @returns 原始字节与全部 ZIP 条目。
 * @throws PatentFilingError 文件不可读、不是 ZIP 或超出解压安全上限时。
 */
async function readDocxArchive(path: string, signal?: AbortSignal): Promise<{
  readonly bytes: Buffer
  readonly entries: Record<string, Uint8Array>
}> {
  let bytes: Buffer
  try {
    bytes = await readFileBounded(path, MAX_DOCX_ARCHIVE_BYTES, signal)
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof BoundedReadTooLargeError) {
      throw new PatentFilingError(
        `成品 DOCX 超过文件大小上限（${String(MAX_DOCX_ARCHIVE_BYTES)} 字节）：${path}`,
        'filing_docx_unreadable',
        { cause: error },
      )
    }
    throw new PatentFilingError(
      `无法读取成品 DOCX：${path}：${reasonOf(error)}`,
      'filing_docx_unreadable',
      { cause: error },
    )
  }
  let entries: Record<string, Uint8Array>
  try {
    entries = unzipBounded(bytes, {
      maxEntries: MAX_DOCX_ENTRIES,
      maxEntryBytes: MAX_DOCX_ENTRY_BYTES,
      maxTotalBytes: MAX_DOCX_TOTAL_BYTES,
    }, signal)
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof BoundedZipLimitError) {
      throw new PatentFilingError(
        `成品 DOCX 超出解压安全上限（${zipLimitText(error)}）：${path}`,
        'filing_docx_unreadable',
        { cause: error },
      )
    }
    throw new PatentFilingError(
      `成品 DOCX 不是可解析的 ZIP 容器：${path}：${reasonOf(error)}`,
      'filing_docx_unreadable',
      { cause: error },
    )
  }
  return { bytes, entries }
}
/** 一个内嵌媒体的字节、摘要与内容身份。 */
type CollectedMedia = {
  readonly name: string
  readonly bytes: Uint8Array
  readonly sha256: string
}

/** 从条目中提取 `word/media` 字节与摘要映射。 */
function collectMediaMaps(entries: Record<string, Uint8Array>): {
  readonly mediaBytes: Map<string, Uint8Array>
  readonly mediaDigests: Map<string, string>
  readonly collected: readonly CollectedMedia[]
} {
  const mediaBytes = new Map<string, Uint8Array>()
  const mediaDigests = new Map<string, string>()
  const collected: CollectedMedia[] = []
  for (const [name, data] of Object.entries(entries)) {
    if (!name.startsWith('word/media/') || name.endsWith('/')) continue
    const sha256 = sha256Bytes(data)
    mediaBytes.set(name, data)
    mediaDigests.set(name, sha256)
    collected.push({ name, bytes: data, sha256 })
  }
  return { mediaBytes, mediaDigests, collected }
}

/**
 * 重新打开 DOCX，读出整份文件、内嵌媒体、正文图号与正文附图结构。
 * 解压前按条目数、单条解压大小与总解压大小限流，防止畸形 ZIP 炸弹耗尽内存。
 * @param path - 待读回的 .docx 路径。
 * @param signal - 可选的取消信号；读取与解压期间中断。
 * @returns 文件摘要、媒体条目、正文图号位置与实际附图结构。
 * @throws PatentFilingError 文件不是可解析的 ZIP、超出解压安全上限或读取失败时。
 */
export async function readDocxDelivery(path: string, signal?: AbortSignal): Promise<DocxDelivery> {
  const { bytes, entries } = await readDocxArchive(path, signal)
  const { mediaBytes, mediaDigests, collected } = collectMediaMaps(entries)
  const media = [...collected]
    .sort((left, right) => left.name.localeCompare(right.name))
    .map(entry => ({ name: entry.name, sha256: entry.sha256 }))
  const documentXml = entries['word/document.xml'] === undefined
    ? undefined
    : Buffer.from(entries['word/document.xml']).toString('utf8')
  const parsed = documentXml === undefined
    ? { figureCaptions: { figureCount: 0, captions: [] }, invalidFigureCaptions: [] }
    : parseDocxFigureCaptions(documentXml)
  const relationshipsXml = entries['word/_rels/document.xml.rels'] === undefined
    ? ''
    : Buffer.from(entries['word/_rels/document.xml.rels']).toString('utf8')
  const inspection = inspectDocxFigures(
    documentXml ?? '',
    relationshipsXml,
    { bytes: mediaBytes, digests: mediaDigests },
  )
  const mediaImages: DocxMediaImage[] = [...collected]
    .sort((left, right) => left.name.localeCompare(right.name))
    .map(entry => ({
      name: entry.name,
      sha256: entry.sha256,
      image: inspectImageBytes(entry.bytes),
    }))
  return {
    docxSha256: sha256Bytes(bytes),
    media,
    mediaImages,
    figureCaptions: parsed.figureCaptions,
    invalidFigureCaptions: parsed.invalidFigureCaptions,
    relationships: inspection.relationships,
    drawings: inspection.drawings,
    structureIssues: inspection.structureIssues,
  }
}

/**
 * 用成品 DOCX 而非源文件生成附图复核预览：返回每个正文绘制对象实际嵌入的
 * 媒体字节、内容身份、显示尺寸与所在节，按正文顺序排列。
 * @param path - 成品 .docx 路径。
 * @param signal - 可选的取消信号；读取与解压期间中断。
 * @returns 可解析到嵌入媒体的正文附图预览。
 * @throws PatentFilingError 文件不可读、不是 ZIP 或超出解压安全上限时。
 */
export async function readDocxFigurePreviews(path: string, signal?: AbortSignal): Promise<readonly DocxFigurePreview[]> {
  const { entries } = await readDocxArchive(path, signal)
  const { mediaBytes, mediaDigests } = collectMediaMaps(entries)
  const documentXml = entries['word/document.xml'] === undefined
    ? ''
    : Buffer.from(entries['word/document.xml']).toString('utf8')
  const relationshipsXml = entries['word/_rels/document.xml.rels'] === undefined
    ? ''
    : Buffer.from(entries['word/_rels/document.xml.rels']).toString('utf8')
  const inspection = inspectDocxFigures(documentXml, relationshipsXml, { bytes: mediaBytes, digests: mediaDigests })
  return docxFigurePreviews(inspection.drawings, { bytes: mediaBytes, digests: mediaDigests })
}

/**
 * 校验文档承载图号的位置、完整性与与图内图号是否重复。
 *
 * 文档没有图号段落时返回空数组：此时图号应由图内承载。文档一出现图号段落，则每张图片
 * 都必须有按序、紧随其图片的独立图号，且与图内可见图号不得重叠（禁止重复绘制）。
 * @param delivery - DOCX 读回结果。
 * @param options - 期望图号与图内已可见图号。
 * @returns 问题列表；无问题时为空数组。
 */
export function validateDocxFigureCaptions(
  delivery: Pick<DocxDelivery, 'figureCaptions' | 'invalidFigureCaptions'>,
  options: DocxFigureCaptionOptions = {},
): DocxFigureCaptionIssue[] {
  const issues: DocxFigureCaptionIssue[] = []
  const { captions, figureCount } = delivery.figureCaptions ?? { figureCount: 0, captions: [] }
  const invalidCaptions = delivery.invalidFigureCaptions ?? []
  for (const invalid of invalidCaptions) {
    issues.push({
      code: 'caption-invalid',
      message: `文档图号「${invalid.text}」不是可绑定的整数图号（第 ${String(invalid.paragraphIndex + 1)} 段）；图1A/1B 不得静默改号`,
    })
  }
  if (captions.length === 0 && invalidCaptions.length === 0) return issues
  const expected = options.expectedFigureNumbers ?? Array.from({ length: figureCount }, (_, index) => index + 1)
  const expectedSet = new Set(expected)
  const seen = new Set<number>()
  for (const caption of captions) {
    if (seen.has(caption.figureNumber)) {
      issues.push({
        code: 'caption-duplicate',
        message: `文档图号重复：图${String(caption.figureNumber)}`,
      })
    }
    seen.add(caption.figureNumber)
    if (!caption.directlyAfterFigure
      || caption.precedingFigures !== caption.figureNumber + (options.precedingFigureOffset ?? 0)) {
      issues.push({
        code: 'caption-position',
        message: `文档图号「${caption.text}」位置不对：应紧随第 ${String(caption.figureNumber)} 幅附图之后，当前之前已有 ${String(caption.precedingFigures)} 幅图片`,
      })
    }
    if (!expectedSet.has(caption.figureNumber)) {
      issues.push({
        code: 'caption-mismatch',
        message: `文档图号「${caption.text}」不在期望图号范围 ${expected.join('、')} 内`,
      })
    }
    if (options.imageCaptionFigureNumbers?.includes(caption.figureNumber) === true) {
      issues.push({
        code: 'caption-duplicate-draw',
        message: `图${String(caption.figureNumber)} 同时由图内可见图号与文档图号承载，禁止重复绘制`,
      })
    }
  }
  for (const number of expectedSet) {
    if (!seen.has(number)) {
      issues.push({
        code: 'caption-mismatch',
        message: `文档图号缺少图${String(number)}：文档承载图号时必须与图片图序一致`,
      })
    }
  }
  return issues
}

/**
 * 把字节摘要成小写十六进制 SHA-256。
 * @param bytes - 任意字节。
 * @returns 64 位小写十六进制摘要。
 */
export function sha256Bytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * 取异常的可读原因。
 * @param error - 捕获到的异常。
 * @returns Error 的 message，其余值转字符串。
 */
function reasonOf(error: unknown): string {
  /* v8 ignore next -- bounded reads and ZIP parsing only reject with Error; other values are defensive text. */
  return error instanceof Error ? error.message : String(error)
}
