/**
 * DOCX 写盘后的读回：重开实际文件，取出内嵌媒体与整份文件的摘要。
 *
 * 成文引擎报告的是「它打算写什么」；这里读的是「盘上实际有什么」。媒体与整份
 * DOCX 的摘要由调用方对照准备入文的位图与交付记录，用来发现写盘后被替换、
 * 引擎漏嵌或并发覆盖。
 * @module @deepseek-ai/dsh-patent-filing/filing/docx-media
 */

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { unzipSync } from 'fflate'
import { PatentFilingError } from '../types.ts'

/** 一份 DOCX 的读回结果。 */
export type DocxDelivery = {
  /** 整份 .docx 的完整 SHA-256。 */
  readonly docxSha256: string
  /** `word/media/` 下的条目，按名称排序。 */
  readonly media: readonly DocxMediaEntry[]
}

/** DOCX 内嵌媒体的一项。 */
export type DocxMediaEntry = {
  /** ZIP 内的条目名，如 `word/media/image1.png`。 */
  readonly name: string
  /** 解压后字节的完整 SHA-256。 */
  readonly sha256: string
}

/**
 * 重新打开 DOCX，读出整份文件与内嵌媒体的摘要。
 * @param path - 待读回的 .docx 路径。
 * @returns 文件摘要与按名称排序的媒体条目。
 * @throws PatentFilingError 文件不是可解析的 ZIP 或读取失败时。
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
  try {
    entries = unzipSync(new Uint8Array(bytes))
  } catch (error) {
    throw new PatentFilingError(
      `成品 DOCX 不是可解析的 ZIP 容器：${path}：${reasonOf(error)}`,
      'filing_docx_unreadable',
      { cause: error },
    )
  }
  const media = Object.entries(entries)
    .filter(([name]) => name.startsWith('word/media/') && !name.endsWith('/'))
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, data]) => ({ name, sha256: sha256Bytes(data) }))
  return { docxSha256: sha256Bytes(bytes), media }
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
