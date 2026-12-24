import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Digest, MatterId } from '@deepseek-ai/dsh-patent-case'
import type { CaseObjectWrite } from '@deepseek-ai/dsh-patent-case-tools'
import {
  createLegacyCadByteStore,
  createManagedCadByteStore,
} from '../src/figure/pdir/cad-binary-cas.ts'

/** T05：CAD 二进制来源使用原始字节 CAS，不经过 UTF-8 文本转换。 */

const tempDirs: string[] = []

function tempCase(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cad-binary-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const BYTES = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff, 0xc3, 0x28])
const SHA = createHash('sha256').update(BYTES).digest('hex')

describe('CAD binary content-addressed storage', () => {
  it('round-trips non-UTF-8 bytes through the legacy format table', async () => {
    const caseDir = tempCase()
    const store = createLegacyCadByteStore(caseDir)
    const written = await store.put(BYTES, { format: 'FCStd', mediaType: 'application/octet-stream' })

    expect(written).toEqual({ ref: `figure-sources/${SHA}.fcstd`, sha256: SHA })
    expect(Array.from(await store.read(written.ref))).toEqual(Array.from(BYTES))
    await expect(store.read(`figure-sources/${SHA}.fcstd`)).resolves.toEqual(BYTES)
  })

  it('rejects mismatched media types and refs that name arbitrary extensions or traversal', async () => {
    const caseDir = tempCase()
    const store = createLegacyCadByteStore(caseDir)
    await expect(store.put(BYTES, { format: 'STEP', mediaType: 'application/octet-stream' }))
      .rejects.toMatchObject({ code: 'invalid_tool_input' })
    await expect(store.read(`figure-sources/${SHA}.exe`)).rejects.toMatchObject({ code: 'invalid_tool_input' })
    await expect(store.read(`figure-sources/../${SHA}.step`)).rejects.toMatchObject({ code: 'invalid_tool_input' })
  })

  it('uses managed putObject/readObject and verifies the returned object digest and bytes', async () => {
    const bytesByDigest = new Map<Digest, Uint8Array>()
    const scope = {
      async putObject(content: string | Uint8Array): Promise<CaseObjectWrite> {
        if (typeof content === 'string') throw new Error('binary CAD store must pass bytes')
        const digest = `sha256:${createHash('sha256').update(content).digest('hex')}` as Digest
        bytesByDigest.set(digest, new Uint8Array(content))
        return { digest, byteLength: content.byteLength }
      },
      async readObject(digest: Digest) {
        const bytes = bytesByDigest.get(digest)
        if (bytes === undefined) throw new Error('missing object')
        return { matterId: 'matter-1' as MatterId, digest, byteLength: bytes.byteLength, bytes }
      },
    }
    const store = createManagedCadByteStore(scope)
    const written = await store.put(BYTES, { format: 'BREP', mediaType: 'application/octet-stream' })

    expect(written).toEqual({ ref: `sha256:${SHA}`, sha256: SHA })
    expect(Array.from(await store.read(written.ref))).toEqual(Array.from(BYTES))
    await expect(store.read(`sha256:${'0'.repeat(64)}`)).rejects.toThrow('missing object')
    await expect(store.read(`figure-sources/${SHA}.brep`)).rejects.toMatchObject({ code: 'invalid_tool_input' })
  })
})
