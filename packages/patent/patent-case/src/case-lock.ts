import { createHash } from 'node:crypto'
import { mkdir, open, realpath, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { tryLockExclusive } from '@deepseek-ai/node-addon-system/flock'
import { PatentCaseProtocolError } from './error.ts'
import type { MatterId } from './types.ts'
import { acquireWin32Semaphore, releaseWin32Semaphore } from './win32-lock.ts'
import { workspaceIdentityKey } from './workspace-identity.ts'

const CONTENTION_CODES = new Set<string>(['EAGAIN', 'EWOULDBLOCK'])

function isContention(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return CONTENTION_CODES.has(code as string) || code === 'EBUSY'
}

type HeldCaseLock =
  | { readonly kind: 'posix'; readonly handle: FileHandle }
  | { readonly kind: 'win32'; readonly handle: number }

class KernelCaseLock {
  private released = false

  protected constructor(private readonly held: HeldCaseLock) {}

  protected static async acquireFile(
    deviceRoot: string,
    subject: string,
    fileName: string,
    label: string,
    platform: string,
  ): Promise<HeldCaseLock> {
    const directory = join(deviceRoot, 'locks', 'cases')
    let lockPath: string
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 })
      lockPath = join(platform === 'win32' ? await realpath(directory) : directory, fileName)
    } catch (error) {
      throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', `无法准备 ${subject} 的${label}`, { cause: error })
    }
    let handle: FileHandle
    try {
      handle = await open(lockPath, 'a', 0o600)
    } catch (error) {
      throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', `无法准备 ${subject} 的${label}`, { cause: error })
    }
    if (platform === 'win32') {
      try {
        await handle.close()
        return { kind: 'win32', handle: await acquireWin32Semaphore(lockPath) }
      } catch (error) {
        if (isContention(error)) {
          throw new PatentCaseProtocolError('CONCURRENT_WRITE', `${subject} 正由另一正式宿主执行${label}`)
        }
        throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', `无法取得 ${subject} 的${label}`, { cause: error })
      }
    }
    try {
      await tryLockExclusive(handle.fd)
    } catch (error) {
      await handle.close()
      /* v8 ignore next 3 -- missing native addon or other kernel refusal has no safe write authority. */
      if (!isContention(error)) {
        throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', `无法取得 ${subject} 的${label}`, { cause: error })
      }
      throw new PatentCaseProtocolError('CONCURRENT_WRITE', `${subject} 正由另一正式宿主执行${label}`)
    }
    return { kind: 'posix', handle }
  }

  /** Release the lock; repeated calls are no-ops. */
  async release(): Promise<void> {
    if (this.released) return
    this.released = true
    if (this.held.kind === 'win32') {
      await releaseWin32Semaphore(this.held.handle)
      return
    }
    await this.held.handle.close()
  }
}

/**
 * Short-lived kernel write lock for one matter. The POSIX lock file is never unlinked; closing its
 * descriptor or the Windows semaphore handle, including on process death, releases it for another official host.
 */
export class CasePackageWriteLock extends KernelCaseLock {
  private constructor(held: HeldCaseLock) {
    super(held)
  }

  /**
   * Acquire a non-blocking exclusive lock from the device-local root.
   * @param deviceRoot - Shared application-private device root, never the case package.
   * @param matterId - Matter whose package writers are serialized.
   * @param platform - Current OS; Windows uses a session-local named kernel semaphore.
   * @returns Held kernel lock; callers release it immediately after the short commit operation.
   */
  static async acquire(deviceRoot: string, matterId: MatterId, platform = process.platform): Promise<CasePackageWriteLock> {
    return new CasePackageWriteLock(await KernelCaseLock.acquireFile(
      deviceRoot,
      `案件 ${matterId}`,
      `${matterId}.lock`,
      '本机写入锁',
      platform,
    ))
  }
}

/**
 * Exclusive lock for confirmed initialization of one matter package. It does not replace the
 * short commit lock: initialization holds it while writing and publishing the first commit.
 */
export class CaseInitializationLock extends KernelCaseLock {
  private constructor(held: HeldCaseLock) {
    super(held)
  }

  /**
   * Acquire a non-blocking exclusive lock from the device-local root.
   * @param deviceRoot - Shared application-private device root, never the case package.
   * @param matterId - Matter whose confirmed initialization is serialized.
   * @param platform - Current OS; Windows uses a session-local named kernel semaphore.
   * @returns Held kernel lock; callers release it after the initialization commit succeeds or fails.
   */
  static async acquire(deviceRoot: string, matterId: MatterId, platform = process.platform): Promise<CaseInitializationLock> {
    return new CaseInitializationLock(await KernelCaseLock.acquireFile(
      deviceRoot,
      `案件 ${matterId}`,
      `${matterId}.init.lock`,
      '初始化锁',
      platform,
    ))
  }
}

/**
 * Kernel lock that serializes rebuilds of one matter's derived SQLite index without blocking
 * authoritative package commits. Closing the descriptor or semaphore handle, or ending the process, releases it.
 */
export class CaseIndexRebuildLock extends KernelCaseLock {
  private constructor(held: HeldCaseLock) {
    super(held)
  }

  /**
   * Acquire a non-blocking exclusive index-rebuild lock from the device-local root.
   * @param deviceRoot - Shared application-private device root, never the case package.
   * @param matterId - Matter whose derived index rebuild is serialized.
   * @param platform - Current OS; Windows uses a session-local named kernel semaphore.
   * @returns Held kernel lock; callers release it after replacing the case's index rows.
   */
  static async acquire(deviceRoot: string, matterId: MatterId, platform = process.platform): Promise<CaseIndexRebuildLock> {
    return new CaseIndexRebuildLock(await KernelCaseLock.acquireFile(
      deviceRoot,
      `案件 ${matterId}`,
      `${matterId}.index.lock`,
      '本机索引重建锁',
      platform,
    ))
  }
}

/** Kernel write barrier shared by legacy workspace writers and managed-mode activation. */
export class WorkspaceModeWriteLock extends KernelCaseLock {
  private constructor(held: HeldCaseLock) {
    super(held)
  }

  /**
   * Acquire the exclusive barrier for one workspace, keyed by its physical identity.
   * @param deviceRoot - Shared application-private device root.
   * @param workspaceRoot - Authorized synchronized workspace.
   * @param platform - Current OS; Windows uses a session-local named kernel semaphore.
   * @returns Held lock; release after the legacy operation or activation completes.
   */
  static async acquire(
    deviceRoot: string,
    workspaceRoot: string,
    platform = process.platform,
  ): Promise<WorkspaceModeWriteLock> {
    const key = createHash('sha256').update(workspaceIdentityKey(workspaceRoot, platform)).digest('hex')
    return new WorkspaceModeWriteLock(await KernelCaseLock.acquireFile(
      deviceRoot,
      `工作目录 ${key}`,
      `workspace-${key}.mode.lock`,
      '工作目录模式写入屏障',
      platform,
    ))
  }
}
