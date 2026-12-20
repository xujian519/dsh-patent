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

/**
 * Short-lived kernel write lock for one matter. The descriptor is never unlinked; closing it,
 * including on process death, releases the advisory lock for another official host.
 */
export class CasePackageWriteLock {
  private released = false

  private constructor(private readonly handle: FileHandle) {}

  /**
   * Acquire a non-blocking exclusive lock from the device-local root.
   * @param deviceRoot - Shared application-private device root, never the case package.
   * @param matterId - Matter whose package writers are serialized.
   * @param platform - Current OS; Windows fails closed until a native semaphore is wired.
   * @returns Held kernel lock; callers release it immediately after the short commit operation.
   */
  static async acquire(deviceRoot: string, matterId: MatterId, platform = process.platform): Promise<CasePackageWriteLock> {
    if (platform === 'win32') {
      throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', 'Windows 本机案件写入锁尚未接入，保持只读')
    }
    const directory = join(deviceRoot, 'locks', 'cases')
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const handle = await open(join(directory, `${matterId}.lock`), 'a', 0o600)
    try {
      await tryLockExclusive(handle.fd)
    } catch (error) {
      await handle.close()
      /* v8 ignore next 3 -- missing native addon or other kernel refusal has no safe write authority. */
      if (!isContention(error)) {
        throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', `无法取得案件 ${matterId} 的本机写入锁`, { cause: error })
      }
      throw new PatentCaseProtocolError('CONCURRENT_WRITE', `案件 ${matterId} 正由另一正式宿主写入`)
    }
    return new CasePackageWriteLock(handle)
  }

  /** Release the lock; repeated calls are no-ops. */
  async release(): Promise<void> {
    if (this.released) return
    this.released = true
    await this.handle.close()
  }
}
