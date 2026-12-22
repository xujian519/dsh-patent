/** Safe reads of workspace-relative PDIR source files. */

import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { PatentCaseProtocolError } from '@deepseek-ai/dsh-patent-case/protocol'
import { isENOENT } from '@deepseek-ai/dsh-value'

const OPEN_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW
const UTF8_DECODER = new TextDecoder('utf-8')

/** Largest workspace-relative PDIR pointer, artifact, or source file accepted for import. */
export const MAX_FIGURE_WORKSPACE_FILE_BYTES = 64 * 1024 * 1024

/** File identity fields used to verify the opened descriptor remains the path just checked. */
export interface FigureWorkspaceFileStats {
  readonly dev: number | bigint
  readonly ino: number | bigint
  readonly size?: number | bigint
  isFile(): boolean
  isSymbolicLink(): boolean
}

/** Opened workspace file operations used before returning source bytes. */
export interface FigureWorkspaceFileHandle {
  stat(): Promise<FigureWorkspaceFileStats>
  readFile(): Promise<Uint8Array>
  close(): Promise<void>
}

/** Filesystem operations used by one workspace-relative source read. */
export interface FigureWorkspaceFileOperations {
  lstat(path: string): Promise<FigureWorkspaceFileStats>
  realpath(path: string): Promise<string>
  open(path: string, flags: number): Promise<FigureWorkspaceFileHandle>
}

const DEFAULT_OPERATIONS: FigureWorkspaceFileOperations = { lstat, realpath, open }

function pathError(error: unknown, label: string): PatentCaseProtocolError {
  if (isENOENT(error)) {
    return new PatentCaseProtocolError('REFERENCE_MISSING', `${label}不存在`, { cause: error })
  }
  return new PatentCaseProtocolError('POLICY_DENIED', `${label}路径不可访问或包含符号链接`, { cause: error })
}

/**
 * Split one workspace-relative PDIR reference into safe path segments.
 * @param path - Workspace-relative path supplied by a pointer or source reference.
 * @param label - User-facing role included in diagnostics.
 * @returns Non-empty relative path segments without traversal or case-package access.
 */
export function figureWorkspacePathSegments(path: string, label: string): readonly string[] {
  if (path.length === 0 || path.trim() !== path || path.includes('\0') || isAbsolute(path) || /^[A-Za-z]:/u.test(path)) {
    throw new PatentCaseProtocolError('POLICY_DENIED', `${label}必须是工作区相对路径`)
  }
  const segments = path.split(/[\\/]/u)
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..'
      || segment.toLowerCase() === '_patent-case' || segment.includes(':')) {
      throw new PatentCaseProtocolError('POLICY_DENIED', `${label}不得包含空段、跳转、驱动器前缀或案件包内部目录`)
    }
  }
  return segments
}

/**
 * Read one UTF-8 workspace file after confirming that its opened descriptor still names the checked path.
 * @param workspaceRoot - Authorized workspace root.
 * @param relativePath - Workspace-relative file path.
 * @param label - User-facing role included in diagnostics.
 * @param operations - Filesystem operations used to check and open the file.
 * @returns Canonical absolute path, exact bytes, and decoded UTF-8 text.
 */
export async function readWorkspaceFigureFile(
  workspaceRoot: string,
  relativePath: string,
  label: string,
  operations: FigureWorkspaceFileOperations = DEFAULT_OPERATIONS,
): Promise<{ readonly absolute: string; readonly bytes: Uint8Array; readonly text: string }> {
  const segments = figureWorkspacePathSegments(relativePath, label)
  try {
    const root = await operations.realpath(workspaceRoot)
    const absolute = resolve(root, ...segments)
    const info = await operations.lstat(absolute)
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new PatentCaseProtocolError('POLICY_DENIED', `${label}必须是普通文件且不能是符号链接`)
    }
    const canonical = await operations.realpath(absolute)
    if (canonical !== absolute) {
      throw new PatentCaseProtocolError('POLICY_DENIED', `${label}路径包含符号链接`)
    }
    const handle = await operations.open(absolute, OPEN_FLAGS)
    try {
      let stats: FigureWorkspaceFileStats
      let canonicalAfter: string
      let pathStats: FigureWorkspaceFileStats
      try {
        [stats, canonicalAfter, pathStats] = await Promise.all([
          handle.stat(),
          operations.realpath(absolute),
          operations.lstat(absolute),
        ])
      } catch (error: unknown) {
        throw new PatentCaseProtocolError('POLICY_DENIED', `${label}路径在打开后发生变化`, { cause: error })
      }
      if (!stats.isFile()
        || canonicalAfter !== absolute
        || pathStats.isSymbolicLink()
        || pathStats.dev !== stats.dev
        || pathStats.ino !== stats.ino) {
        throw new PatentCaseProtocolError('POLICY_DENIED', `${label}路径在打开后发生变化`)
      }
      if (stats.size !== undefined && Number(stats.size) > MAX_FIGURE_WORKSPACE_FILE_BYTES) {
        throw new PatentCaseProtocolError('RECORD_INVALID', `${label}超过文件大小上限`)
      }
      const bytes = await handle.readFile()
      if (bytes.byteLength > MAX_FIGURE_WORKSPACE_FILE_BYTES) {
        throw new PatentCaseProtocolError('RECORD_INVALID', `${label}超过文件大小上限`)
      }
      return { absolute, bytes, text: UTF8_DECODER.decode(bytes) }
    } finally {
      await handle.close()
    }
  } catch (error: unknown) {
    if (error instanceof PatentCaseProtocolError) throw error
    throw pathError(error, label)
  }
}
