/**
 * Exclusive exact-version text export for managed writing documents.
 * @module @deepseek-ai/dsh-patent-writing/document-export
 */

import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import type { Digest, ResourceId, RevisionId } from '@deepseek-ai/dsh-patent-case'
import { isEEXIST } from '@deepseek-ai/dsh-value'
import { writingError } from './errors.ts'
import type { DocumentExportFormat, ExportedDocumentResult } from './types.ts'

/** Input for writing one already-read document revision to an exclusive workspace file. */
export interface WriteDocumentExportInput {
  /** Authorized workspace root receiving the exported file. */
  readonly workspaceRoot: string
  /** Workspace-relative destination path validated by the caller. */
  readonly relativePath: string
  /** Exact UTF-8 document text to write. */
  readonly content: string
  /** Export format label recorded in the result. */
  readonly format: DocumentExportFormat
  /** Document resource identity. */
  readonly resourceId: ResourceId
  /** Exported revision identity. */
  readonly revisionId: RevisionId
  /** Verified digest of the exported bytes. */
  readonly contentDigest: Digest
}

function escapesRoot(root: string, target: string): boolean {
  const rel = relative(root, target)
  const lexicalEscape = rel === '..' || rel.startsWith(`..${sep}`)
  /* v8 ignore next -- On Windows, relative() returns an absolute path for a target on another drive. */
  return lexicalEscape || isAbsolute(rel)
}

/**
 * Write exact committed text to a new workspace file without replacing any existing path.
 * @param input - Authorized workspace, validated destination, and exact revision text.
 * @returns Export identity and written byte length.
 */
export async function writeDocumentExport(input: WriteDocumentExportInput): Promise<ExportedDocumentResult> {
  if (input.relativePath === '_patent-case' || input.relativePath.startsWith('_patent-case/')) {
    throw writingError('writing/invalid-input', `导出路径不得指向案件包内部：${input.relativePath}`)
  }
  const root = resolve(input.workspaceRoot)
  const target = resolve(root, input.relativePath)
  if (target === root || escapesRoot(root, target)) {
    throw writingError('writing/invalid-input', `导出路径越出工作目录：${input.relativePath}`)
  }
  try {
    await mkdir(dirname(target), { recursive: true })
  } catch (error) {
    throw writingError('writing/document-unreadable', `无法准备导出目录 ${input.relativePath}`, { cause: error })
  }
  const realRoot = await realpath(root)
  const realDirectory = await realpath(dirname(target))
  if (escapesRoot(realRoot, realDirectory)) {
    throw writingError('writing/invalid-input', `导出目录符号链接越出工作目录：${input.relativePath}`)
  }
  try {
    await writeFile(target, input.content, { encoding: 'utf8', flag: 'wx' })
  } catch (error) {
    if (isEEXIST(error)) {
      throw writingError('writing/document-conflict', `导出路径已存在，拒绝覆盖：${input.relativePath}`, { cause: error })
    }
    throw writingError('writing/document-unreadable', `无法写出导出文件 ${input.relativePath}`, { cause: error })
  }
  return {
    resourceId: input.resourceId,
    revisionId: input.revisionId,
    contentDigest: input.contentDigest,
    format: input.format,
    relativePath: input.relativePath,
    byteLength: Buffer.byteLength(input.content, 'utf8'),
  }
}
