/**
 * Exclusive exact-version text export for managed writing documents.
 * @module @deepseek-ai/dsh-patent-writing/document-export
 */

import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import type { Digest, ResourceId, RevisionId } from '@deepseek-ai/dsh-patent-case'
import { isEEXIST, isENOENT } from '@deepseek-ai/dsh-value'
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
  /** Call cancellation signal checked before every durable filesystem write. */
  readonly signal?: AbortSignal
}

function escapesRoot(root: string, target: string): boolean {
  const rel = relative(root, target)
  const lexicalEscape = rel === '..' || rel.startsWith(`..${sep}`)
  /* v8 ignore next -- On Windows, relative() returns an absolute path for a target on another drive. */
  return lexicalEscape || isAbsolute(rel)
}

function isReservedPackagePath(relativePath: string): boolean {
  return relativePath.split('/').some(segment => segment.toLowerCase() === '_patent-case')
}

async function realpathOrWritingError(path: string, label: string): Promise<string> {
  try {
    return await realpath(path)
  } catch (error) {
    throw writingError('writing/document-unreadable', `${label}：${path}`, { cause: error })
  }
}

async function assertExistingDirectoryWithinRoot(
  realRoot: string,
  directory: string,
  relativePath: string,
): Promise<void> {
  let probe = directory
  while (true) {
    let existing: string | undefined
    try {
      existing = await realpath(probe)
    } catch (error) {
      if (!isENOENT(error)) {
        throw writingError('writing/document-unreadable', `无法解析导出目录 ${relativePath}`, { cause: error })
      }
    }
    if (existing !== undefined) {
      if (escapesRoot(realRoot, existing)) {
        throw writingError('writing/invalid-input', `导出目录符号链接越出工作目录：${relativePath}`)
      }
      return
    }
    probe = dirname(probe)
  }
}

/**
 * Write exact committed text to a new workspace file without replacing any existing path.
 * @param input - Authorized workspace, validated destination, and exact revision text.
 * @returns Export identity and written byte length.
 */
export async function writeDocumentExport(input: WriteDocumentExportInput): Promise<ExportedDocumentResult> {
  if (isReservedPackagePath(input.relativePath)) {
    throw writingError('writing/invalid-input', `导出路径不得指向案件包内部：${input.relativePath}`)
  }
  const root = resolve(input.workspaceRoot)
  const target = resolve(root, input.relativePath)
  if (target === root || escapesRoot(root, target)) {
    throw writingError('writing/invalid-input', `导出路径越出工作目录：${input.relativePath}`)
  }
  input.signal?.throwIfAborted()
  const realRoot = await realpathOrWritingError(root, '无法解析工作目录')
  const directory = dirname(target)
  await assertExistingDirectoryWithinRoot(realRoot, directory, input.relativePath)
  try {
    await mkdir(directory, { recursive: true })
  } catch (error) {
    throw writingError('writing/document-unreadable', `无法准备导出目录 ${input.relativePath}`, { cause: error })
  }
  await assertExistingDirectoryWithinRoot(realRoot, directory, input.relativePath)
  input.signal?.throwIfAborted()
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
