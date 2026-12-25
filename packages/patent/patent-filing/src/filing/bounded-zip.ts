/**
 * Streaming ZIP extraction under entry and byte caps. Decompressed output is
 * counted as chunks arrive instead of trusting header-declared sizes.
 * @module @deepseek-ai/dsh-patent-filing/filing/bounded-zip
 */
import { Unzip, UnzipInflate, unzipSync } from 'fflate'
import { HarnessError } from '@deepseek-ai/dsh-error'

/** Decompressed limits shared by a ZIP reader. */
export type BoundedZipLimits = {
  readonly maxEntries: number
  readonly maxEntryBytes: number
  readonly maxTotalBytes: number
}

/** Which ZIP limit was exceeded. */
export type BoundedZipLimitKind = 'entries' | 'entry-size' | 'total-size'

/** Failure raised when actual archive contents cross a configured limit. */
export class BoundedZipLimitError extends HarnessError {
  /**
   * @param kind - exceeded limit kind.
   * @param entryName - entry being extracted.
   * @param actual - actual observed count or bytes.
   * @param limit - configured limit.
   */
  constructor(
    readonly kind: BoundedZipLimitKind,
    readonly entryName: string,
    readonly actual: number,
    readonly limit: number,
  ) {
    super(`ZIP 超过读取限制（${kind}，${entryName}：${String(actual)} > ${String(limit)}）`, 'filing_zip_limit_exceeded')
  }
}

/** Compressed input chunk size; bounds how far one feed can expand past a cap. */
const FEED_CHUNK_BYTES = 16 * 1024

/**
 * Extract a ZIP while counting actual decompressed bytes and rejecting limits
 * as soon as they are crossed.
 * @param bytes - complete compressed archive bytes, already size-capped.
 * @param limits - entry count, per-entry and total decompressed byte caps.
 * @param signal - optional cancellation signal checked between input chunks.
 * @returns entry name to extracted bytes; directory entries are omitted.
 * @throws BoundedZipLimitError when an actual limit is exceeded.
 */
export function unzipBounded(
  bytes: Uint8Array,
  limits: BoundedZipLimits,
  signal?: AbortSignal,
): Record<string, Uint8Array> {
  // Validate the ZIP directory structure first without extracting anything;
  // random bytes and truncated archives must keep failing as invalid ZIP data.
  unzipSync(bytes, { filter: () => false })
  const entries: Record<string, Uint8Array> = {}
  let entryCount = 0
  let totalBytes = 0
  let failure: Error | undefined
  const decoder = new Unzip((file) => {
    if (failure !== undefined) return
    if (file.name.endsWith('/')) {
      file.ondata = () => {}
      file.start()
      return
    }
    entryCount += 1
    if (entryCount > limits.maxEntries) {
      failure = new BoundedZipLimitError('entries', file.name, entryCount, limits.maxEntries)
      return
    }
    let entryBytes = 0
    const chunks: Uint8Array[] = []
    file.ondata = (error, data, final) => {
      if (error !== null) {
        failure = error
        return
      }
      if (data.byteLength > 0) {
        entryBytes += data.byteLength
        totalBytes += data.byteLength
        if (entryBytes > limits.maxEntryBytes) {
          failure = new BoundedZipLimitError('entry-size', file.name, entryBytes, limits.maxEntryBytes)
          return
        }
        if (totalBytes > limits.maxTotalBytes) {
          failure = new BoundedZipLimitError('total-size', file.name, totalBytes, limits.maxTotalBytes)
          return
        }
        chunks.push(data)
      }
      if (final) {
        const joined = Buffer.concat(chunks, entryBytes)
        entries[file.name] = new Uint8Array(joined.buffer, joined.byteOffset, joined.byteLength)
      }
    }
    file.start()
  })
  decoder.register(UnzipInflate)
  let offset = 0
  do {
    if (signal !== undefined) signal.throwIfAborted()
    const end = Math.min(offset + FEED_CHUNK_BYTES, bytes.byteLength)
    decoder.push(bytes.subarray(offset, end), end === bytes.byteLength)
    if (failure !== undefined) throw failure
    offset = end
  } while (offset < bytes.byteLength)
  return entries
}
