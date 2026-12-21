import { randomBytes } from 'node:crypto'
import { lstat, mkdir, open, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { tryLockExclusive } from '@deepseek-ai/node-addon-system/flock'
import { isEEXIST, isENOENT } from '@deepseek-ai/dsh-value'

const LEASED_TEMPORARY = /^\d+-[0-9a-f]{32}\.lock\.tmp$/
const CONTENTION_CODES = new Set<string>(['EAGAIN', 'EWOULDBLOCK'])
const STAGING_LEASE_PLATFORMS = new Set<NodeJS.Platform>(['darwin', 'linux'])

/** Result of one nonblocking staging lease attempt. */
export type StagingLeaseResult = 'acquired' | 'active'

/** Open staging temporary together with the descriptor that holds its lease. */
export interface LeasedTemporary {
  readonly path: string
  readonly handle: FileHandle
}

/**
 * Whether the platform supplies the kernel lock used to distinguish live staging files from leftovers.
 * @param platform - Platform identifier to classify.
 * @returns `true` only for platforms supported by the kernel flock binding.
 */
export function supportsStagingLease(platform = process.platform): boolean {
  return STAGING_LEASE_PLATFORMS.has(platform)
}

/**
 * Whether a directory entry uses the leased temporary naming protocol.
 * @param name - Directory entry basename.
 * @returns `true` for a leased temporary name, independent of entry type.
 */
export function isLeasedStagingFile(name: string): boolean {
  return LEASED_TEMPORARY.test(name)
}

/**
 * Whether a staging lock attempt found a live holder.
 * @param error - Failure reported by the kernel lock binding.
 * @returns `true` for the nonblocking contention codes.
 */
export function isStagingLeaseContention(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return CONTENTION_CODES.has(code as string)
}

/**
 * Acquire a nonblocking kernel lease on one staging descriptor.
 * @param handle - Open descriptor to lease; ownership remains with the caller.
 * @returns `acquired` after locking or `active` when another descriptor still holds the lease.
 */
export async function acquireStagingLease(handle: FileHandle): Promise<StagingLeaseResult> {
  try {
    await tryLockExclusive(handle.fd)
    return 'acquired'
  } catch (error) {
    if (isStagingLeaseContention(error)) return 'active'
    throw error
  }
}

async function sameOpenFile(handle: FileHandle, path: string): Promise<boolean> {
  const [openStat, pathStat] = await Promise.all([handle.stat(), lstat(path)])
  return pathStat.isFile() && pathStat.dev === openStat.dev && pathStat.ino === openStat.ino
}

/**
 * Create one complete staging file and, on supported platforms, lease it before returning.
 * @param stagingDir - Application-private staging directory on the target filesystem.
 * @param platform - Platform identifier deciding whether the temporary receives a kernel lease.
 * @returns Temporary path and its open descriptor; callers keep the descriptor open until publication ends.
 */
export async function openLeasedTemporary(
  stagingDir: string,
  platform = process.platform,
): Promise<LeasedTemporary> {
  await mkdir(stagingDir, { recursive: true, mode: 0o700 })
  const lease = supportsStagingLease(platform)
  for (;;) {
    const suffix = lease ? '.lock.tmp' : '.tmp'
    const path = join(stagingDir, `${process.pid}-${randomBytes(16).toString('hex')}${suffix}`)
    let handle: FileHandle
    try {
      handle = await open(path, 'wx', 0o600)
    } catch (error) {
      /* v8 ignore next -- A random 128-bit name collision retries; other open failures surface. */
      if (isEEXIST(error)) continue
      throw error
    }
    if (!lease) return { path, handle }
    /* v8 ignore start -- A cleaner can briefly lease the empty file before this writer; the writer retries with a fresh path. */
    if (await acquireStagingLease(handle) === 'active') {
      await handle.close()
      continue
    }
    /* v8 ignore stop */
    /* v8 ignore start -- External replacement between open and lease retries with a fresh path. */
    try {
      if (!await sameOpenFile(handle, path)) {
        await handle.close()
        continue
      }
    } catch (error) {
      await handle.close()
      if (isENOENT(error)) continue
      throw error
    }
    /* v8 ignore stop */
    return { path, handle }
  }
}
