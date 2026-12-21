import { lstat, open, readdir, rm, type FileHandle } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { isENOENT } from '@deepseek-ai/dsh-value'
import { PatentCaseProtocolError } from './error.ts'
import {
  acquireStagingLease,
  isLeasedStagingFile,
  supportsStagingLease,
} from './staging-lease.ts'

/** Outcome of one device-local crash-left staging cleanup. */
export interface CaseStagingCleanupResult {
  readonly removedFiles: number
  readonly removedBytes: number
  readonly activeFiles: number
  readonly ignoredEntries: number
}

interface MutableCleanupResult {
  removedFiles: number
  removedBytes: number
  activeFiles: number
  ignoredEntries: number
}

function unavailable(message: string, cause?: unknown): PatentCaseProtocolError {
  return new PatentCaseProtocolError('SERVICE_UNAVAILABLE', message, { cause })
}

async function cleanupDirectory(directory: string, result: MutableCleanupResult): Promise<void> {
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch (error) {
    if (isENOENT(error)) return
    throw unavailable('无法读取设备本地暂存目录', error)
  }
  for (const entry of entries) {
    if (!entry.isFile() || !isLeasedStagingFile(entry.name)) {
      result.ignoredEntries += 1
      continue
    }
    const path = join(directory, entry.name)
    let handle: FileHandle
    try {
      handle = await open(path, 'r+')
    } catch (error) {
      /* v8 ignore next -- An entry can disappear between readdir and open. */
      if (isENOENT(error)) continue
      throw unavailable('无法打开设备本地暂存文件进行检查', error)
    }
    try {
      if (await acquireStagingLease(handle) === 'active') {
        result.activeFiles += 1
        continue
      }
      const [openStat, pathStat] = await Promise.all([handle.stat(), lstat(path)])
      /* v8 ignore start -- A locked app-private path can differ only after external replacement; it is counted but never removed. */
      if (!pathStat.isFile() || pathStat.dev !== openStat.dev || pathStat.ino !== openStat.ino) {
        result.ignoredEntries += 1
        continue
      }
      /* v8 ignore stop */
      await rm(path, { force: true })
      result.removedFiles += 1
      result.removedBytes += openStat.size
    } catch (error) {
      throw unavailable('无法清理设备本地暂存文件', error)
    } finally {
      await handle.close()
    }
  }
}

/**
 * Remove device-local staging temporaries whose kernel lease proves no writer is active.
 * @param deviceRoot - Shared application-private device root.
 * @param platform - Platform identifier to classify staging lock support.
 * @returns Counts for removed, active, and unrecognized entries; unrecognized entries and shared packages are untouched.
 * @remarks The operation is retryable after partial failure; files already removed stay absent and active leases are skipped.
 */
export async function cleanupCaseStaging(
  deviceRoot: string,
  platform = process.platform,
): Promise<CaseStagingCleanupResult> {
  if (!supportsStagingLease(platform)) {
    throw unavailable('当前平台不支持设备本地暂存清理锁，保持暂存文件只读')
  }
  const root = resolve(deviceRoot)
  const result = { removedFiles: 0, removedBytes: 0, activeFiles: 0, ignoredEntries: 0 }
  await cleanupDirectory(join(root, 'staging', 'patent-case'), result)
  await cleanupDirectory(join(root, 'operations', 'staging'), result)
  return result
}
