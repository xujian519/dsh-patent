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
import { readFile } from 'node:fs/promises'
import { unzipSync } from 'fflate'
import { PatentFilingError } from '../types.ts'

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
 * 重新打开 DOCX，读出整份文件、内嵌媒体与正文图号位置。
 * 解压前按条目数、单条解压大小与总解压大小限流，防止畸形 ZIP 炸弹耗尽内存。
 * @param path - 待读回的 .docx 路径。
 * @returns 文件摘要、媒体条目与正文图号位置。
 * @throws PatentFilingError 文件不是可解析的 ZIP、超出解压安全上限或读取失败时。
 */
export async function readDocxDelivery(path: string): Promise<DocxDelivery> {
  let bytes: Buffer
  try {
    bytes = await readFile(path)
  } catch (error) {
    throw new PatentFilingError(
      `无法读取成品 DOCX：${path}：${reasonOf(error)}`,
      'filing_docx_unreadable',
      { cause: error },
    )
  }
  let entries: Record<string, Uint8Array>
  let overLimit: string | undefined
  let entryCount = 0
  let totalBytes = 0
  try {
    entries = unzipSync(new Uint8Array(bytes), {
      filter: (file) => {
        entryCount += 1
        totalBytes += file.originalSize
        const problem = limitProblem(entryCount, file.name, file.originalSize, totalBytes)
        if (problem === undefined) return true
        overLimit ??= problem
        return false
      },
    })
  } catch (error) {
    throw new PatentFilingError(
      `成品 DOCX 不是可解析的 ZIP 容器：${path}：${reasonOf(error)}`,
      'filing_docx_unreadable',
      { cause: error },
    )
  }
  if (overLimit !== undefined) {
    throw new PatentFilingError(
      `成品 DOCX 超出解压安全上限（${overLimit}）：${path}`,
      'filing_docx_unreadable',
    )
  }
  const media = Object.entries(entries)
    .filter(([name]) => name.startsWith('word/media/') && !name.endsWith('/'))
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, data]) => ({ name, sha256: sha256Bytes(data) }))
  const documentXml = entries['word/document.xml']
  const parsed = documentXml === undefined
    ? { figureCaptions: { figureCount: 0, captions: [] }, invalidFigureCaptions: [] }
    : parseDocxFigureCaptions(Buffer.from(documentXml).toString('utf8'))
  return {
    docxSha256: sha256Bytes(bytes),
    media,
    figureCaptions: parsed.figureCaptions,
    invalidFigureCaptions: parsed.invalidFigureCaptions,
  }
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
    if (!caption.directlyAfterFigure || caption.precedingFigures !== caption.figureNumber) {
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
 * 判断单个条目是否突破解压安全上限。
 * @param entryCount - 已计入当前条目的条目总数。
 * @param name - 当前条目名。
 * @param size - 当前条目解压后字节数。
 * @param totalBytes - 已计入当前条目的解压总字节数。
 * @returns 超限说明；未超限时为 undefined。
 */
function limitProblem(entryCount: number, name: string, size: number, totalBytes: number): string | undefined {
  if (entryCount > MAX_DOCX_ENTRIES) return `条目数 ${entryCount} 超过上限 ${MAX_DOCX_ENTRIES}`
  if (size > MAX_DOCX_ENTRY_BYTES) return `条目 ${name} 解压后 ${size} 字节超过单条上限 ${MAX_DOCX_ENTRY_BYTES}`
  if (totalBytes > MAX_DOCX_TOTAL_BYTES) return `解压后总大小 ${totalBytes} 字节超过上限 ${MAX_DOCX_TOTAL_BYTES}`
  return undefined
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
  /* v8 ignore next -- readFile 与之上的 ZIP 解析只以 Error 拒绝；其余分支是防御性文案。 */
  return error instanceof Error ? error.message : String(error)
}
