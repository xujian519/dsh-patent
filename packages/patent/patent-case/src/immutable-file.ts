import { randomBytes } from 'node:crypto'
import { link, mkdir, open, rm, type FileHandle } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isEEXIST } from '@deepseek-ai/dsh-value'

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
 * Publish complete bytes at a new immutable path without replacing an existing file.
 * @param path - Final path that must not already exist.
 * @param content - Complete file bytes or UTF-8 text.
 * @param stagingDir - Application-private staging directory outside the published tree.
 * @returns `true` when this call linked the path, or `false` when the destination already existed.
 */
export async function publishImmutableFile(
  path: string,
  content: string | Uint8Array,
  stagingDir: string,
): Promise<boolean> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await mkdir(stagingDir, { recursive: true, mode: 0o700 })
  const temporary = join(stagingDir, `${process.pid}-${randomBytes(16).toString('hex')}.tmp`)
  try {
    const handle: FileHandle = await open(temporary, 'wx', 0o600)
    try {
      await handle.writeFile(content)
      await handle.sync()
    } finally {
      await handle.close()
    }
    try {
      await link(temporary, path)
    } catch (error) {
      /* v8 ignore next 2 -- non-EEXIST is an external filesystem failure that must propagate unchanged. */
      if (!isEEXIST(error)) throw error
      return false
    }
    await bestEffortDirectorySync(dirname(path))
    return true
  } finally {
    await rm(temporary, { force: true })
  }
}
