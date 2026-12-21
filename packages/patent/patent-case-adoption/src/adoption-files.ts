import { constants } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { PatentCaseProtocolError, contentDigest } from '@deepseek-ai/dsh-patent-case/protocol'
import type { AdoptedFile } from './scan.ts'

const OPEN_READ_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW
const READ_CHUNK_BYTES = 1024 * 1024

function staleFile(message: string, cause?: unknown): PatentCaseProtocolError {
  return new PatentCaseProtocolError('REVISION_STALE', message, cause === undefined ? undefined : { cause })
}

/**
 * Re-read one confirmed legacy file without following symlinks and verify its preview digest.
 * @param rootAbsolute - Absolute scanned root that contained the file.
 * @param file - Confirmed candidate file carrying its root-relative path, byte length, and digest.
 * @returns Exact bytes that matched the confirmed preview.
 * @throws PatentCaseProtocolError with `REVISION_STALE` when the file changed or cannot be read.
 */
export async function readConfirmedFile(rootAbsolute: string, file: AdoptedFile): Promise<Uint8Array> {
  let handle: FileHandle | undefined
  try {
    handle = await open(join(rootAbsolute, file.relPath), OPEN_READ_FLAGS)
    const chunks: Buffer[] = []
    const buffer = Buffer.allocUnsafe(READ_CHUNK_BYTES)
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null)
      if (bytesRead === 0) break
      chunks.push(Buffer.from(buffer.subarray(0, bytesRead)))
    }
    const bytes = Buffer.concat(chunks)
    if (bytes.byteLength !== file.bytes || contentDigest(bytes) !== file.digest) {
      throw staleFile(`确认的旧案文件已变化：${file.candidateRelativePath}`)
    }
    return bytes
  } catch (error) {
    if (error instanceof PatentCaseProtocolError) throw error
    throw staleFile(`确认的旧案文件已变化或不可读取：${file.candidateRelativePath}`, error)
  } finally {
    await handle?.close()
  }
}
