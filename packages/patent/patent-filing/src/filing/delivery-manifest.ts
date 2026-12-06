/**
 * 成文交付记录：把 DOCX 与内嵌媒体的实际摘要写在成品旁边。
 *
 * 记录绑定成文所用的验收引用、artifact 与准备入文的源图／位图摘要；最终核验重读
 * 实际 DOCX 与记录比对。它只保存摘要与标识，不保存绝对路径或时间，因此同一输入
 * 重写得到同一份正文。
 * @module @deepseek-ai/dsh-patent-filing/filing/delivery-manifest
 */

import { readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { asRecord } from '@deepseek-ai/dsh-value'
import { PatentFilingError } from '../types.ts'
import type { DocxDelivery } from './docx-media.ts'

/** 交付记录文件名后缀；与 `.docx` 同目录。 */
export const FIGURE_DELIVERY_SUFFIX = '.figure-delivery.json'

/** 成文交付记录的当前版本。 */
export const FIGURE_DELIVERY_VERSION = 1

/** 构建交付记录的输入；摘要由 `buildFigureDeliveryManifest` 计算。 */
export type FigureDeliveryManifestInput = {
  /** 本次成文使用的验收引用。 */
  readonly acceptanceRef: string
  /** 验收记录指向的 artifact 引用。 */
  readonly artifactRef: string
  /** artifact 的 `artifactDigest`。 */
  readonly artifactDigest: string
  /** 案号。 */
  readonly caseId: string
  /** 图号。 */
  readonly figureNumber: number
  /** 实际入文的源图摘要（SVG 或位图）。 */
  readonly sourceFigureSha256: string
  /** 源图类别。 */
  readonly sourceFigureKind: 'svg' | 'raster'
  /** 栅格化后实际嵌入 DOCX 的位图摘要。 */
  readonly preparedRasterSha256: string
  /** 写盘后读回的 DOCX 与媒体摘要。 */
  readonly delivery: DocxDelivery
  /** 同时交付的 PDF 摘要；未交付 PDF 时省略。 */
  readonly pdfSha256?: string
}

/** 成文交付记录。 */
export type FigureDeliveryManifest = {
  readonly version: typeof FIGURE_DELIVERY_VERSION
  readonly caseId: string
  readonly figureNumber: number
  readonly acceptanceRef: string
  readonly artifactRef: string
  readonly artifactDigest: string
  readonly sourceFigureSha256: string
  readonly sourceFigureKind: 'svg' | 'raster'
  readonly preparedRasterSha256: string
  readonly docxSha256: string
  /** 同时交付的 PDF 完整 sha256；未交付时省略。 */
  readonly pdfSha256?: string
  readonly media: readonly { readonly name: string; readonly sha256: string }[]
  readonly generatedBy: { readonly tool: 'build_patent_filing'; readonly version: string }
}

/**
 * 由成品路径派生交付记录路径。
 * @param docxPath - 成品 .docx 路径。
 * @returns 同目录、同文件名的 `.figure-delivery.json` 路径。
 */
export function figureDeliveryManifestPath(docxPath: string): string {
  const name = basename(docxPath)
  const stem = name.toLowerCase().endsWith('.docx') ? name.slice(0, -5) : name
  return join(dirname(docxPath), `${stem}${FIGURE_DELIVERY_SUFFIX}`)
}

/**
 * 构造交付记录。
 * @param input - 绑定信息与读回结果。
 * @returns 可直接写出的记录。
 */
export function buildFigureDeliveryManifest(input: FigureDeliveryManifestInput): FigureDeliveryManifest {
  return {
    version: FIGURE_DELIVERY_VERSION,
    caseId: input.caseId,
    figureNumber: input.figureNumber,
    acceptanceRef: input.acceptanceRef,
    artifactRef: input.artifactRef,
    artifactDigest: input.artifactDigest,
    sourceFigureSha256: input.sourceFigureSha256,
    sourceFigureKind: input.sourceFigureKind,
    preparedRasterSha256: input.preparedRasterSha256,
    docxSha256: input.delivery.docxSha256,
    ...(input.pdfSha256 === undefined ? {} : { pdfSha256: input.pdfSha256 }),
    media: input.delivery.media.map(entry => ({ name: entry.name, sha256: entry.sha256 })),
    generatedBy: { tool: 'build_patent_filing', version: '1' },
  }
}

/**
 * 序列化交付记录；写盘与摘要计算必须使用同一份正文。
 * @param manifest - 已构造的记录。
 * @returns 带末尾换行的 canonical 展示 JSON。
 */
export function serializeFigureDeliveryManifest(manifest: FigureDeliveryManifest): string {
  return `${JSON.stringify(manifest, null, 2)}\n`
}

/**
 * 写出交付记录；同路径覆盖写，新的成文替换旧的记录。
 * @param path - 记录路径。
 * @param manifest - 已构造的记录。
 */
export async function writeFigureDeliveryManifest(path: string, manifest: FigureDeliveryManifest): Promise<void> {
  await writeFile(path, serializeFigureDeliveryManifest(manifest), { mode: 0o644 })
}

/**
 * 读取并校验交付记录。
 * @param path - 记录路径。
 * @returns 已校验的记录。
 * @throws PatentFilingError 文件缺失、JSON 非法或字段不合法时。
 */
export async function readFigureDeliveryManifest(path: string): Promise<FigureDeliveryManifest> {
  return (await readFigureDeliveryManifestWithText(path)).manifest
}

/**
 * 读取交付记录并保留原始正文；最终核验需要正文摘要。
 * @param path - 记录路径。
 * @returns 已校验的记录与磁盘正文。
 * @throws PatentFilingError 文件缺失、JSON 非法或字段不合法时。
 */
export async function readFigureDeliveryManifestWithText(
  path: string,
): Promise<{ readonly manifest: FigureDeliveryManifest; readonly text: string }> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    throw new PatentFilingError(
      `交付记录不可读：${path}：${error instanceof Error ? error.message : /* v8 ignore next -- readFile 只以 Error 拒绝 */ String(error)}`,
      'filing_delivery_manifest_unreadable',
      { cause: error },
    )
  }
  return { manifest: parseFigureDeliveryManifest(text, path), text }
}

/**
 * 解析并校验交付记录正文。
 * @param text - 记录正文。
 * @param where - 面向消息的位置说明。
 * @returns 已校验的记录。
 * @throws PatentFilingError JSON 非法或字段不合法时。
 */
export function parseFigureDeliveryManifest(text: string, where: string): FigureDeliveryManifest {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw invalid(where, '不是合法 JSON', error)
  }
  const record = requireRecord(parsed, where)
  if (record['version'] !== FIGURE_DELIVERY_VERSION) {
    throw invalid(where, `version 必须是 ${String(FIGURE_DELIVERY_VERSION)}`)
  }
  const sourceFigureKind = requireString(record, 'sourceFigureKind', where)
  if (sourceFigureKind !== 'svg' && sourceFigureKind !== 'raster') {
    throw invalid(where, 'sourceFigureKind 必须是 svg 或 raster')
  }
  const media = record['media']
  if (!Array.isArray(media)) throw invalid(where, 'media 必须是数组')
  const generatedBy = requireRecord(record['generatedBy'], `${where} generatedBy`)
  return {
    version: FIGURE_DELIVERY_VERSION,
    caseId: requireString(record, 'caseId', where),
    figureNumber: requireInteger(record, 'figureNumber', where),
    acceptanceRef: requireString(record, 'acceptanceRef', where),
    artifactRef: requireString(record, 'artifactRef', where),
    artifactDigest: requireSha(record, 'artifactDigest', where),
    sourceFigureSha256: requireSha(record, 'sourceFigureSha256', where),
    sourceFigureKind,
    preparedRasterSha256: requireSha(record, 'preparedRasterSha256', where),
    docxSha256: requireSha(record, 'docxSha256', where),
    ...(record['pdfSha256'] === undefined ? {} : { pdfSha256: requireSha(record, 'pdfSha256', where) }),
    media: media.map((entry, index) => {
      const item = requireRecord(entry, `${where} media[${String(index)}]`)
      return {
        name: requireString(item, 'name', `${where} media[${String(index)}]`),
        sha256: requireSha(item, 'sha256', `${where} media[${String(index)}]`),
      }
    }),
    generatedBy: {
      tool: 'build_patent_filing',
      version: requireString(generatedBy, 'version', `${where} generatedBy`),
    },
  }
}

/** 断言值是 JSON 对象。 */
function requireRecord(value: unknown, where: string): Record<string, unknown> {
  const record = asRecord(value)
  if (record === null) {
    throw invalid(where, '必须是 JSON 对象')
  }
  return record
}

/** 取必填字符串。 */
function requireString(record: Record<string, unknown>, key: string, where: string): string {
  const value = record[key]
  if (typeof value !== 'string' || value.length === 0) {
    throw invalid(where, `${key} 必须是非空字符串`)
  }
  return value
}

/** 取必填的 64 位小写十六进制摘要。 */
function requireSha(record: Record<string, unknown>, key: string, where: string): string {
  const value = requireString(record, key, where)
  if (!/^[0-9a-f]{64}$/.test(value)) {
    throw invalid(where, `${key} 必须是 64 位小写十六进制 SHA-256`)
  }
  return value
}

/** 取必填的正整数。 */
function requireInteger(record: Record<string, unknown>, key: string, where: string): number {
  const value = record[key]
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw invalid(where, `${key} 必须是正整数`)
  }
  return value
}

/** 构造交付记录校验失败。 */
function invalid(where: string, message: string, cause?: unknown): PatentFilingError {
  return new PatentFilingError(
    `交付记录 ${where} ${message}`,
    'filing_delivery_manifest_invalid',
    cause === undefined ? undefined : { cause },
  )
}
