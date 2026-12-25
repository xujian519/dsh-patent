import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type {
  Digest,
  MatterId,
} from '@deepseek-ai/dsh-patent-case'
import {
  putManagedCadResource,
  readManagedCadResource,
} from '@deepseek-ai/dsh-patent-case-tools'
import type { CaseToolScope } from '@deepseek-ai/dsh-patent-case-tools'
import { CadResourceError } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import type { CadResourceErrorCode } from '@deepseek-ai/dsh-patent-workflow/artifacts'

const MATTER = 'matter-1' as MatterId

function digest(bytes: Uint8Array): Digest {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}` as Digest
}

async function expectCadError(operation: Promise<unknown>, code: CadResourceErrorCode): Promise<void> {
  try {
    await operation
  } catch (error) {
    expect(error).toBeInstanceOf(CadResourceError)
    if (!(error instanceof CadResourceError)) throw error
    expect(error.code).toBe(code)
    return
  }
  throw new Error(`expected CadResourceError(${code})`)
}

describe('managed CAD resource verification failures', () => {
  it('rejects putObject receipts whose digest or byte length differs from the text', async () => {
    const text = '{"ok":true}'
    const bytes = new TextEncoder().encode(text)
    const wrongDigest: Pick<CaseToolScope, 'putObject'> = {
      putObject: async () => ({ digest: `sha256:${'0'.repeat(64)}` as Digest, byteLength: bytes.byteLength }),
    }
    await expectCadError(putManagedCadResource(wrongDigest, 'cad_source_bundle', text), 'CAD_RESOURCE_DIGEST_MISMATCH')

    const wrongLength: Pick<CaseToolScope, 'putObject'> = {
      putObject: async () => ({ digest: digest(bytes), byteLength: bytes.byteLength + 1 }),
    }
    await expectCadError(putManagedCadResource(wrongLength, 'cad_source_bundle', text), 'CAD_RESOURCE_DIGEST_MISMATCH')
  })

  it('rejects readObject results with a mismatched digest or empty text', async () => {
    const hex = 'a'.repeat(64)
    const ref = `cad_component_registry@${hex}`
    const wrongDigest: Pick<CaseToolScope, 'readObject'> = {
      readObject: async objectDigest => ({
        matterId: MATTER,
        digest: objectDigest,
        byteLength: 3,
        bytes: new TextEncoder().encode('   '),
      }),
    }
    await expectCadError(readManagedCadResource(wrongDigest, ref), 'CAD_RESOURCE_EMPTY')

    const tampered: Pick<CaseToolScope, 'readObject'> = {
      readObject: async () => ({
        matterId: MATTER,
        digest: `sha256:${'b'.repeat(64)}` as Digest,
        byteLength: 2,
        bytes: new TextEncoder().encode('{}'),
      }),
    }
    await expectCadError(readManagedCadResource(tampered, ref), 'CAD_RESOURCE_DIGEST_MISMATCH')
  })
})
