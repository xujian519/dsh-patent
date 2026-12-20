import { mkdir, open, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { tryLockExclusive } from '@deepseek-ai/node-addon-system/flock'
import { PatentCaseProtocolError } from './error.ts'
import type { MatterId } from './types.ts'

const CONTENTION_CODES = new Set<string>(['EAGAIN', 'EWOULDBLOCK'])

function isContention(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return CONTENTION_CODES.has(code as string)
}

class KernelCaseLock {
  private released = false

  protected constructor(private readonly handle: FileHandle) {}

  protected static async acquireFile<T extends KernelCaseLock>(
    deviceRoot: string,
    matterId: MatterId,
    fileName: string,
    label: string,
    platform: string,
    create: (handle: FileHandle) => T,
  ): Promise<T> {
    if (platform === 'win32') {
      throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', `Windows 的${label}尚未接入，保持只读`)
    }
    const directory = join(deviceRoot, 'locks', 'cases')
    let handle: FileHandle
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 })
      handle = await open(join(directory, fileName), 'a', 0o600)
    } catch (error) {
      throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', `无法准备案件 ${matterId} 的${label}`, { cause: error })
    }
    try {
      await tryLockExclusive(handle.fd)
    } catch (error) {
      await handle.close()
      /* v8 ignore next 3 -- missing native addon or other kernel refusal has no safe write authority. */
      if (!isContention(error)) {
        throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', `无法取得案件 ${matterId} 的${label}`, { cause: error })
      }
      throw new PatentCaseProtocolError('CONCURRENT_WRITE', `案件 ${matterId} 正由另一正式宿主执行${label}`)
    }
    return create(handle)
  }

  /** Release the lock; repeated calls are no-ops. */
  async release(): Promise<void> {
    if (this.released) return
    this.released = true
    await this.handle.close()
  }
}

/**
 * Short-lived kernel write lock for one matter. The descriptor is never unlinked; closing it,
 * including on process death, releases the advisory lock for another official host.
 */
export class CasePackageWriteLock extends KernelCaseLock {
  private constructor(handle: FileHandle) {
    super(handle)
  }

  /**
   * Acquire a non-blocking exclusive lock from the device-local root.
   * @param deviceRoot - Shared application-private device root, never the case package.
   * @param matterId - Matter whose package writers are serialized.
   * @param platform - Current OS; Windows fails closed until a native semaphore is wired.
   * @returns Held kernel lock; callers release it immediately after the short commit operation.
   */
  static async acquire(deviceRoot: string, matterId: MatterId, platform = process.platform): Promise<CasePackageWriteLock> {
    return KernelCaseLock.acquireFile(
      deviceRoot,
      matterId,
      `${matterId}.lock`,
      '本机写入锁',
      platform,
      handle => new CasePackageWriteLock(handle),
    )
  }
}

/**
 * Exclusive lock for confirmed initialization of one matter package. It does not replace the
 * short commit lock: initialization holds it while writing and publishing the first commit.
 */
export class CaseInitializationLock extends KernelCaseLock {
  private constructor(handle: FileHandle) {
    super(handle)
  }

  /**
   * Acquire a non-blocking exclusive lock from the device-local root.
   * @param deviceRoot - Shared application-private device root, never the case package.
   * @param matterId - Matter whose confirmed initialization is serialized.
   * @param platform - Current OS; Windows fails closed until a native semaphore is wired.
   * @returns Held kernel lock; callers release it after the initialization commit succeeds or fails.
   */
  static async acquire(deviceRoot: string, matterId: MatterId, platform = process.platform): Promise<CaseInitializationLock> {
    return KernelCaseLock.acquireFile(
      deviceRoot,
      matterId,
      `${matterId}.init.lock`,
      '初始化锁',
      platform,
      handle => new CaseInitializationLock(handle),
    )
  }
}

/**
 * Kernel lock that serializes rebuilds of one matter's derived SQLite index without blocking
 * authoritative package commits. Closing the descriptor or ending the process releases it.
 */
export class CaseIndexRebuildLock extends KernelCaseLock {
  private constructor(handle: FileHandle) {
    super(handle)
  }

  /**
   * Acquire a non-blocking exclusive index-rebuild lock from the device-local root.
   * @param deviceRoot - Shared application-private device root, never the case package.
   * @param matterId - Matter whose derived index rebuild is serialized.
   * @param platform - Current OS; Windows fails closed until a native semaphore is wired.
   * @returns Held kernel lock; callers release it after replacing the case's index rows.
   */
  static async acquire(deviceRoot: string, matterId: MatterId, platform = process.platform): Promise<CaseIndexRebuildLock> {
    return KernelCaseLock.acquireFile(
      deviceRoot,
      matterId,
      `${matterId}.index.lock`,
      '本机索引重建锁',
      platform,
      handle => new CaseIndexRebuildLock(handle),
    )
  }
}
