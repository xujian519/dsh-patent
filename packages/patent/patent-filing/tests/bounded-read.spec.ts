import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BoundedReadTooLargeError,
  hashFileBounded,
  readFileBounded,
} from '../src/filing/bounded-read.ts'

describe('bounded file reads', () => {
  it('reads and hashes a file within the cap with and without a signal', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-bounded-read-'))
    const path = join(work, 'a.txt')
    try {
      writeFileSync(path, 'abcdef')
      await expect(readFileBounded(path, 6)).resolves.toEqual(Buffer.from('abcdef'))
      await expect(hashFileBounded(path, 6)).resolves.toMatchObject({ bytes: 6 })
      await expect(readFileBounded(path, 6, new AbortController().signal)).resolves.toEqual(Buffer.from('abcdef'))
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('rejects a file whose stat size exceeds the cap', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-bounded-read-'))
    const path = join(work, 'large.bin')
    try {
      writeFileSync(path, '')
      truncateSync(path, 33)
      const error = await readFileBounded(path, 32).catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(BoundedReadTooLargeError)
      expect(error).toMatchObject({ path, maxBytes: 32 })
      expect(String(error)).toContain('文件大小上限')
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it.skipIf(process.platform === 'win32')('stops a streaming special file once bytes cross the cap', async () => {
    const error = await readFileBounded('/dev/zero', 1024).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(BoundedReadTooLargeError)
    expect(error).toMatchObject({ path: '/dev/zero', maxBytes: 1024 })
  })

  it('honors an aborted signal', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-bounded-read-'))
    const path = join(work, 'a.txt')
    try {
      writeFileSync(path, 'abcdef')
      const controller = new AbortController()
      controller.abort()
      await expect(readFileBounded(path, 6, controller.signal)).rejects.toThrow()
      await expect(hashFileBounded(path, 6, controller.signal)).rejects.toThrow()
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })
})
