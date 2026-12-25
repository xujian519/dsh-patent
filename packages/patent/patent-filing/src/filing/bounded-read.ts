/**
 * Bounded file reads for untrusted filing inputs: inspect and read from the
 * same descriptor, reject oversized files before loading them, and stop when a
 * growing or special file crosses the byte cap.
 * @module @deepseek-ai/dsh-patent-filing/filing/bounded-read
 */
import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import { HarnessError } from '@deepseek-ai/dsh-error'

/** Bytes read per descriptor read. */
const READ_CHUNK_BYTES = 64 * 1024

/** Failure raised when a file exceeds its configured byte cap. */
export class BoundedReadTooLargeError extends HarnessError {
  /**
   * @param path - file path that exceeded the cap.
   * @param maxBytes - configured byte cap.
   */
  constructor(readonly path: string, readonly maxBytes: number) {
    super(`文件大小上限为 ${String(maxBytes)} 字节：${path}`, 'filing_file_too_large')
  }
}

/**
 * Stream one file's bytes through a callback under a strict byte cap.
 * @param path - file path.
 * @param maxBytes - maximum allowed file size.
 * @param signal - optional cancellation signal.
 * @param onChunk - receives each read chunk.
 * @returns total bytes read.
 */
async function streamBounded(
  path: string,
  maxBytes: number,
  signal: AbortSignal | undefined,
  onChunk: (chunk: Buffer) => void,
): Promise<number> {
  const handle = await open(path, 'r')
  try {
    const info = await handle.stat()
    if (info.size > maxBytes) throw new BoundedReadTooLargeError(path, maxBytes)
    let total = 0
    for (;;) {
      if (signal !== undefined) signal.throwIfAborted()
      const chunk = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, maxBytes - total + 1))
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null)
      if (bytesRead === 0) return total
      total += bytesRead
      if (total > maxBytes) throw new BoundedReadTooLargeError(path, maxBytes)
      onChunk(chunk.subarray(0, bytesRead))
    }
  } finally {
    await handle.close()
  }
}

/**
 * Read one file into memory under a strict byte cap.
 * @param path - file path.
 * @param maxBytes - maximum allowed file size.
 * @param signal - optional cancellation signal.
 * @returns the file bytes.
 * @throws BoundedReadTooLargeError when the file exceeds the cap.
 */
export async function readFileBounded(
  path: string,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  const chunks: Buffer[] = []
  const bytes = await streamBounded(path, maxBytes, signal, (chunk) => { chunks.push(chunk) })
  return Buffer.concat(chunks, bytes)
}

/**
 * Hash one file without retaining its bytes, under a strict byte cap.
 * @param path - file path.
 * @param maxBytes - maximum allowed file size.
 * @param signal - optional cancellation signal.
 * @returns the SHA-256 digest and byte count.
 * @throws BoundedReadTooLargeError when the file exceeds the cap.
 */
export async function hashFileBounded(
  path: string,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<{ readonly sha256: string; readonly bytes: number }> {
  const hash = createHash('sha256')
  const bytes = await streamBounded(path, maxBytes, signal, (chunk) => { hash.update(chunk) })
  return { sha256: hash.digest('hex'), bytes }
}
