import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type {
  CaseObjectContent,
  Digest,
  MatterId,
} from '@deepseek-ai/dsh-patent-case'
import {
  putManagedCadResource,
  readManagedCadResource,
  registerManagedCadResources,
} from '@deepseek-ai/dsh-patent-case-tools'
import type { CandidateRegistration, CaseObjectWrite, CaseToolScope } from '@deepseek-ai/dsh-patent-case-tools'
import { CadResourceError } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import type { CadResourceErrorCode } from '@deepseek-ai/dsh-patent-workflow/artifacts'

/** T04：受管 CAD 资源只经对象存储保存，并通过候选摘要显式提交。 */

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

describe('managed CAD JSON resources', () => {
  it('uses putObject/readObject and returns the exact object digest for candidate commit', async () => {
    const objects = new Map<Digest, Uint8Array>()
    const scope = {
      async putObject(content: string | Uint8Array): Promise<CaseObjectWrite> {
        const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content
        const objectDigest = digest(bytes)
        objects.set(objectDigest, bytes)
        return { digest: objectDigest, byteLength: bytes.byteLength }
      },
      async readObject(objectDigest: Digest): Promise<CaseObjectContent> {
        const bytes = objects.get(objectDigest)
        if (bytes === undefined) throw new Error('missing test object')
        return { matterId: MATTER, digest: objectDigest, byteLength: bytes.byteLength, bytes }
      },
    }
    const text = '{"schemaVersion":1,"scope":"project-a"}'
    const written = await putManagedCadResource(scope, 'cad_source_bundle', text)
    expect(written.ref).toBe(`cad_source_bundle@${written.digest}`)
    expect(written.objectDigest).toBe(`sha256:${written.digest}`)
    expect(written.byteLength).toBe(Buffer.byteLength(text, 'utf8'))
    await expect(readManagedCadResource(scope, written.ref)).resolves.toEqual({
      name: 'cad_source_bundle',
      text,
      objectDigest: written.objectDigest,
    })

    let candidateDigests: readonly Digest[] | undefined
    const registered: CandidateRegistration = {
      status: 'recorded',
      candidateId: 'candidate-1' as CandidateRegistration['candidateId'],
      candidateRecordId: 'sha256:test' as Digest,
      artifactRefs: [written.ref],
    }
    const result = await registerManagedCadResources({
      async registerCandidate(options): Promise<CandidateRegistration> {
        candidateDigests = options?.artifactDigests
        return registered
      },
    }, [written, { ...written }])
    expect(candidateDigests).toEqual([written.objectDigest])
    expect(result).toBe(registered)
  })

  it('rejects corrupt UTF-8/content and never registers an empty resource list', async () => {
    const text = '{"ok":true}'
    const objectDigest = digest(new TextEncoder().encode(text))
    const ref = `cad_component_registry@${objectDigest.slice('sha256:'.length)}`
    const corrupt: Pick<CaseToolScope, 'readObject'> = {
      readObject: objectDigestValue => Promise.resolve({
        matterId: MATTER,
        digest: objectDigestValue,
        byteLength: 3,
        bytes: new Uint8Array([0xff, 0xfe, 0xfd]),
      }),
    }
    await expectCadError(readManagedCadResource(corrupt, ref), 'CAD_RESOURCE_INVALID_TEXT')

    const tampered: Pick<CaseToolScope, 'readObject'> = {
      readObject: objectDigestValue => Promise.resolve({
        matterId: MATTER,
        digest: objectDigestValue,
        byteLength: 13,
        bytes: new TextEncoder().encode('{"ok":false}'),
      }),
    }
    await expectCadError(readManagedCadResource(tampered, ref), 'CAD_RESOURCE_DIGEST_MISMATCH')

    await expectCadError(registerManagedCadResources({
      registerCandidate: () => Promise.reject(new Error('must not be called')),
    }, []), 'CAD_RESOURCE_EMPTY')

    const noWrite: Pick<CaseToolScope, 'putObject'> = {
      putObject: () => Promise.reject(new Error('must not be called')),
    }
    await expectCadError(putManagedCadResource(noWrite, 'cad_source_bundle', 'not json'), 'CAD_RESOURCE_INVALID_JSON')

  })
})
