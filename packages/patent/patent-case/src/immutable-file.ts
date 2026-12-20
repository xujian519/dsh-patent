import { link, mkdir, open, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { isEEXIST } from '@deepseek-ai/dsh-value'
import { PatentCaseProtocolError } from './error.ts'
import { openLeasedTemporary } from './staging-lease.ts'

async function bestEffortDirectorySync(path: string): Promise<void> {
  try {
    const handle = await open(path, 'r')
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
  } catch (directorySyncError) {
    /* v8 ignore next -- Windows cannot open directory handles; the linked immutable file is already complete. */
    void directorySyncError
  }
}

/**
 * Classify one failed hard-link publication. Existing destinations return so the caller can verify
 * the stored bytes; a cross-filesystem link fails closed with a structured error.
 * @param error - Error thrown by `link`.
 * @param stagingDir - Staging directory holding the complete temporary file.
 * @param path - Destination path in the published tree.
 * @returns `false` when the destination already existed; other failures throw.
 */
export function checkImmutableLinkFailure(error: unknown, stagingDir: string, path: string): boolean {
  if (isEEXIST(error)) return false
  if ((error as NodeJS.ErrnoException | null)?.code === 'EXDEV') {
    throw new PatentCaseProtocolError(
      'SERVICE_UNAVAILABLE',
      `无法从 ${stagingDir} 向 ${path} 发布不可变文件：暂存目录与目标目录必须位于同一文件系统`,
      { cause: error },
    )
  }
  throw error
}

/** Publishes one complete temporary file without replacing the destination. */
export type ImmutableFilePublisher = (temporaryPath: string, destinationPath: string) => boolean | Promise<boolean>

/**
 * Publish complete bytes at a new immutable path without replacing an existing file.
 * @param path - Final path that must not already exist.
 * @param content - Complete file bytes or UTF-8 text.
 * @param stagingDir - Application-private staging directory outside the published tree, on the same filesystem as `path`.
 * @param publisher - Optional destination publisher used by a coordinated storage backend.
 * @returns `true` when this call linked the path, or `false` when the destination already existed.
 */
export async function publishImmutableFile(
  path: string,
  content: string | Uint8Array,
  stagingDir: string,
  publisher?: ImmutableFilePublisher,
): Promise<boolean> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = await openLeasedTemporary(stagingDir)
  try {
    await temporary.handle.writeFile(content)
    await temporary.handle.sync()
    const published = publisher === undefined
      ? await publishLocalLink(temporary.path, path, stagingDir)
      : await publisher(temporary.path, path)
    await bestEffortDirectorySync(dirname(path))
    return published
  } finally {
    try {
      await temporary.handle.close()
    } finally {
      await rm(temporary.path, { force: true })
    }
  }
}

async function publishLocalLink(temporaryPath: string, path: string, stagingDir: string): Promise<boolean> {
  try {
    await link(temporaryPath, path)
    return true
  } catch (error) {
    return checkImmutableLinkFailure(error, stagingDir, path)
  }
}
