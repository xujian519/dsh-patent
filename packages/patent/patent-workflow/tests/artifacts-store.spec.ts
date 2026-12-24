import { afterEach, describe, expect, it } from 'vitest'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ARTIFACT_NAMES,
  ArtifactError,
  artifactDigest,
  artifactDigestFull,
  artifactRef,
  bindArtifactStore,
  createArtifactStore,
  createUnconfinedArtifactStore,
  getArtifact,
  listArtifacts,
  parseArtifactRef,
  putArtifact,
  putContentAddressed,
  type ArtifactMeta,
  type ArtifactName,
} from '@deepseek-ai/dsh-patent-workflow/artifacts'
import * as artifactBarrel from '../src/artifacts/index.ts'

let caseDir: string | undefined

afterEach(async () => {
  if (caseDir !== undefined) {
    await rm(caseDir, { recursive: true, force: true })
    caseDir = undefined
  }
})

async function makeCase(): Promise<string> {
  caseDir = await mkdtemp(join(tmpdir(), 'dsh-artifacts-'))
  return caseDir
}

function write(name: ArtifactName = 'claims_draft', text = '权利要求 1'): Parameters<typeof putArtifact>[1] {
  return {
    name,
    text,
    stageId: 'draft_claims',
    manifestId: 'patent_disclosure_v1',
    runId: 'case__patent_disclosure_v1',
    createdAt: '2026-01-01T00:00:00.000Z',
  }
}

async function writeIndex(dir: string, value: unknown): Promise<void> {
  const artifacts = join(dir, 'artifacts')
  await mkdir(artifacts, { recursive: true })
  await writeFile(join(artifacts, 'index.json'), JSON.stringify(value))
}

describe('artifact subpath barrel', () => {
  it('re-exports the store and collector API', () => {
    expect(artifactBarrel.ARTIFACT_API_VERSION).toBe(9)
    expect(artifactBarrel.putArtifact).toBeTypeOf('function')
    expect(artifactBarrel.putContentAddressed).toBeTypeOf('function')
    expect(artifactBarrel.getArtifact).toBeTypeOf('function')
    expect(artifactBarrel.createArtifactStore).toBeTypeOf('function')
    expect(artifactBarrel.createUnconfinedArtifactStore).toBeTypeOf('function')
    expect(artifactBarrel.createArtifactCollector).toBeTypeOf('function')
    expect(artifactBarrel.backfillArtifacts).toBeTypeOf('function')
    expect(artifactBarrel.putCadResource).toBeTypeOf('function')
    expect(artifactBarrel.readCadResource).toBeTypeOf('function')
    expect(artifactBarrel.listCadResources).toBeTypeOf('function')
    expect(artifactBarrel.createAcceptanceArtifactReader).toBeTypeOf('function')
    expect(artifactBarrel.createApprovalReceiptVerifier).toBeTypeOf('function')
    expect(artifactBarrel.bindArtifactStore).toBeTypeOf('function')
    expect(artifactBarrel.putApprovalReceiptInStore).toBeTypeOf('function')
    expect(artifactBarrel.readApprovalReceiptFromStore).toBeTypeOf('function')
    expect(artifactBarrel.createScopedApprovalReceiptVerifier).toBeTypeOf('function')
    expect(artifactBarrel.verifyFilingReviewReceiptFromStore).toBeTypeOf('function')
    expect(artifactBarrel.createScopedFilingReviewReceiptVerifier).toBeTypeOf('function')
  })
})

describe('artifact refs', () => {
  it('derives a 12-hex digest and parses the ref back', () => {
    const digest = artifactDigest('权利要求 1')
    expect(digest).toMatch(/^[0-9a-f]{12}$/)
    expect(artifactRef('claims_draft', '权利要求 1')).toBe(`claims_draft@${digest}`)
    expect(parseArtifactRef(`claims_draft@${digest}`)).toEqual({ name: 'claims_draft', digest })
    expect(ARTIFACT_NAMES).toContain('claim_strategy')
  })

  it('rejects malformed refs and names outside the whitelist', () => {
    expect(() => parseArtifactRef('claims_draft')).toThrow(ArtifactError)
    expect(() => parseArtifactRef('claims_draft@ABCDEF123456')).toThrow(ArtifactError)
    expect(() => parseArtifactRef('nope@abcdef123456')).toThrow(/不在白名单/)
    try {
      parseArtifactRef('nope@abcdef123456')
    } catch (error) {
      expect(error).toMatchObject({ code: 'invalid-name' })
    }
    try {
      parseArtifactRef('claims_draft')
    } catch (error) {
      expect(error).toMatchObject({ code: 'invalid-ref' })
    }
  })
})

describe('figure evidence artifacts', () => {
  it('writes JSON artifacts with a full 64-hex ref', async () => {
    const dir = await makeCase()
    const text = JSON.stringify({ version: 1, digests: {}, chain: {} })
    const meta = await putArtifact(dir, write('drawing_artifact', text))
    expect(meta.digest).toBe(artifactDigestFull(text))
    expect(meta.ref).toBe(`drawing_artifact@${artifactDigestFull(text)}`)
    expect(meta.ref).toMatch(/^drawing_artifact@[0-9a-f]{64}$/)
    expect(await readFile(join(dir, 'artifacts', `${meta.ref}.json`), 'utf8')).toBe(text)
    if (process.platform !== 'win32') {
      expect((await stat(join(dir, 'artifacts', `${meta.ref}.json`))).mode & 0o777).toBe(0o444)
    }
    await expect(getArtifact(dir, meta.ref)).resolves.toEqual({ text, meta })
  })

  it('stores acceptance JSON beside the artifact and reads both', async () => {
    const dir = await makeCase()
    const artifactText = JSON.stringify({ version: 1 })
    const acceptanceText = JSON.stringify({ version: 1, artifactRef: 'drawing_artifact@x' })
    const artifact = await putArtifact(dir, write('drawing_artifact', artifactText))
    const acceptance = await putArtifact(dir, write('figure_acceptance', acceptanceText))
    expect(acceptance.ref).toMatch(/^figure_acceptance@[0-9a-f]{64}$/)
    await expect(getArtifact(dir, artifact.ref)).resolves.toMatchObject({ text: artifactText })
    await expect(getArtifact(dir, acceptance.ref)).resolves.toMatchObject({ text: acceptanceText })
    expect((await listArtifacts(dir)).map(meta => meta.name).sort())
      .toEqual(['drawing_artifact', 'figure_acceptance'])
  })

  it('rejects short refs for figure artifacts and long refs for legacy artifacts', () => {
    expect(() => parseArtifactRef(`drawing_artifact@${'a'.repeat(12)}`)).toThrow(/64 位/)
    expect(() => parseArtifactRef(`figure_acceptance@${'a'.repeat(12)}`)).toThrow(/64 位/)
    expect(() => parseArtifactRef(`claims_draft@${'a'.repeat(64)}`)).toThrow(/12 位/)
  })

  it('does not read a figure artifact through a short ref even when the file exists', async () => {
    const dir = await makeCase()
    const text = '{}'
    const short = artifactDigest(text)
    await mkdir(join(dir, 'artifacts'), { recursive: true })
    await writeFile(join(dir, 'artifacts', `drawing_artifact@${short}.json`), text)
    await expect(getArtifact(dir, `drawing_artifact@${short}`)).rejects.toMatchObject({ code: 'invalid-ref' })
  })
})

describe('artifact store', () => {
  it('binds a legacy store to one case without exposing the path in calls', async () => {
    const dir = await makeCase()
    const scoped = bindArtifactStore(createArtifactStore(dir), dir)
    const meta = await scoped.putArtifact(write())
    expect(await scoped.getArtifact(meta.ref)).toEqual({ text: '权利要求 1', meta })
    expect(await scoped.listArtifacts()).toEqual([meta])
    const evidence = await scoped.putContentAddressed('claims_draft', '证据')
    expect(evidence.digest).toMatch(/^[0-9a-f]{12}$/)
  })

  it('writes content and index, then reads it back by ref', async () => {
    const dir = await makeCase()
    const meta = await putArtifact(dir, write())
    expect(meta).toMatchObject({
      name: 'claims_draft',
      ref: `claims_draft@${artifactDigest('权利要求 1')}`,
      digest: artifactDigest('权利要求 1'),
      bytes: new TextEncoder().encode('权利要求 1').length,
      stageId: 'draft_claims',
      manifestId: 'patent_disclosure_v1',
      runId: 'case__patent_disclosure_v1',
      createdAt: '2026-01-01T00:00:00.000Z',
    })
    expect(await readFile(join(dir, 'artifacts', `${meta.ref}.md`), 'utf8')).toBe('权利要求 1')
    const index = JSON.parse(await readFile(join(dir, 'artifacts', 'index.json'), 'utf8')) as {
      version: number
      caseId: string
      artifacts: ArtifactMeta[]
    }
    expect(index.version).toBe(1)
    expect(index.caseId).toBe(dir.split('/').pop())
    expect(index.artifacts).toEqual([meta])

    await expect(getArtifact(dir, meta.ref)).resolves.toEqual({ text: '权利要求 1', meta })
    await expect(listArtifacts(dir)).resolves.toEqual([meta])
  })

  it('is idempotent for the same content and appends a new digest for different content', async () => {
    const dir = await makeCase()
    const first = await putArtifact(dir, write())
    const again = await putArtifact(dir, { ...write(), createdAt: '2026-02-02T00:00:00.000Z' })
    expect(again).toEqual(first)
    expect(await listArtifacts(dir)).toHaveLength(1)

    const second = await putArtifact(dir, write('claims_draft', '权利要求 2'))
    expect(second.digest).not.toBe(first.digest)
    expect(await listArtifacts(dir)).toHaveLength(2)
  })

  it('rejects an empty body and a name outside the whitelist', async () => {
    const dir = await makeCase()
    await expect(putArtifact(dir, write('claims_draft', '  '))).rejects.toMatchObject({ code: 'empty-artifact' })
    await expect(putArtifact(dir, write('nope' as ArtifactName))).rejects.toMatchObject({ code: 'invalid-name' })
    await expect(listArtifacts(dir)).resolves.toEqual([])
  })

  it('putContentAddressed rejects the same invalid inputs', async () => {
    const dir = await makeCase()
    await expect(putContentAddressed(dir, 'claims_draft', '  ')).rejects.toMatchObject({ code: 'empty-artifact' })
    await expect(putContentAddressed(dir, 'nope' as ArtifactName, '正文')).rejects.toMatchObject({ code: 'invalid-name' })
    await expect(listArtifacts(dir)).resolves.toEqual([])
  })

  it('putContentAddressed keeps the 12-hex digest for legacy artifacts', async () => {
    const dir = await makeCase()
    const stored = await putContentAddressed(dir, 'claims_draft', '权利要求 1')
    expect(stored.digest).toMatch(/^[0-9a-f]{12}$/)
    expect(stored.ref).toBe(`claims_draft@${stored.digest}`)
  })

  it('reports a missing artifact and a content digest mismatch', async () => {
    const dir = await makeCase()
    await expect(getArtifact(dir, 'claims_draft@abcdef123456')).rejects.toMatchObject({ code: 'missing-artifact' })

    const meta = await putArtifact(dir, write())
    const contentPath = join(dir, 'artifacts', `${meta.ref}.md`)
    await chmod(contentPath, 0o644)
    await writeFile(contentPath, '被篡改的内容')
    await expect(getArtifact(dir, meta.ref)).rejects.toMatchObject({ code: 'digest-mismatch' })
  })

  it('reads content by ref without an index and returns no meta', async () => {
    const dir = await makeCase()
    const meta = await putArtifact(dir, write())
    const indexPath = join(dir, 'artifacts', 'index.json')
    await rm(indexPath)
    await expect(getArtifact(dir, meta.ref)).resolves.toEqual({ text: '权利要求 1' })
    await expect(listArtifacts(dir)).resolves.toEqual([])
  })

  it('treats a corrupt index as empty for list and get', async () => {
    const dir = await makeCase()
    const meta = await putArtifact(dir, write())
    await writeFile(join(dir, 'artifacts', 'index.json'), '{"version": 1,')
    await expect(listArtifacts(dir)).resolves.toEqual([])
    await expect(getArtifact(dir, meta.ref)).resolves.toEqual({ text: '权利要求 1' })
  })

  it('rejects an index path that is a directory', async () => {
    const dir = await makeCase()
    await mkdir(join(dir, 'artifacts', 'index.json'), { recursive: true })
    await expect(listArtifacts(dir)).rejects.toMatchObject({ code: 'index-unreadable' })
  })

  it('detects a same-digest file whose content differs', async () => {
    const dir = await makeCase()
    const request = write()
    const digest = artifactDigest(request.text)
    await mkdir(join(dir, 'artifacts'), { recursive: true })
    await writeFile(join(dir, 'artifacts', `claims_draft@${digest}.md`), '不同内容')
    await expect(putArtifact(dir, request)).rejects.toMatchObject({ code: 'digest-mismatch' })
  })

  it('propagates a content-path filesystem error', async () => {
    const dir = await makeCase()
    const request = write()
    const digest = artifactDigest(request.text)
    await mkdir(join(dir, 'artifacts', `claims_draft@${digest}.md`), { recursive: true })
    await expect(putArtifact(dir, request)).rejects.toMatchObject({ code: 'EISDIR' })
    await expect(getArtifact(dir, `claims_draft@${digest}`)).rejects.toMatchObject({ code: 'EISDIR' })
  })

  it('serializes concurrent writes and recovers after a failed one', async () => {
    const dir = await makeCase()
    const [claims, spec] = await Promise.all([
      putArtifact(dir, write('claims_draft', '权项')),
      putArtifact(dir, write('spec_draft', '说明书')),
    ])
    expect((await listArtifacts(dir)).map(meta => meta.name).sort()).toEqual(['claims_draft', 'spec_draft'])
    expect(claims.ref).not.toBe(spec.ref)

    const failingCase = await mkdtemp(join(tmpdir(), 'dsh-artifacts-lock-'))
    try {
      await writeFile(join(failingCase, 'artifacts'), 'blocker')
      const failures = await Promise.allSettled([putArtifact(failingCase, write()), putArtifact(failingCase, write('spec_draft', '说明书'))])
      expect(failures.every(result => result.status === 'rejected')).toBe(true)
      await rm(join(failingCase, 'artifacts'))
      await expect(putArtifact(failingCase, write())).resolves.toMatchObject({ name: 'claims_draft' })
    } finally {
      await rm(failingCase, { recursive: true, force: true })
    }
  })

  it('falls back to an empty index for malformed index shapes', async () => {
    const dir = await makeCase()
    const valid = await putArtifact(dir, write())
    const variants: unknown[] = [
      null,
      [],
      {},
      { version: 2, caseId: 'x', artifacts: [] },
      { version: 1, caseId: 1, artifacts: [] },
      { version: 1, caseId: 'x', artifacts: {} },
      { version: 1, caseId: 'x', artifacts: [null] },
      { version: 1, caseId: 'x', artifacts: [{}] },
      { version: 1, caseId: 'x', artifacts: [{ ...valid, name: 'nope' }] },
      { version: 1, caseId: 'x', artifacts: [{ ...valid, ref: 1 }] },
      { version: 1, caseId: 'x', artifacts: [{ ...valid, digest: 1 }] },
      { version: 1, caseId: 'x', artifacts: [{ ...valid, bytes: '1' }] },
      { version: 1, caseId: 'x', artifacts: [{ ...valid, stageId: 1 }] },
      { version: 1, caseId: 'x', artifacts: [{ ...valid, manifestId: 1 }] },
      { version: 1, caseId: 'x', artifacts: [{ ...valid, runId: 1 }] },
      { version: 1, caseId: 'x', artifacts: [{ ...valid, createdAt: 1 }] },
      { version: 1, caseId: 'x', artifacts: [{ ...valid, recoveredFromRun: 1 }] },
    ]
    for (const variant of variants) {
      await writeIndex(dir, variant)
      await expect(listArtifacts(dir)).resolves.toEqual([])
    }
    await writeIndex(dir, {
      version: 1,
      caseId: 'x',
      artifacts: [{ ...valid, recoveredFromRun: 'source-run' }],
    })
    await expect(listArtifacts(dir)).resolves.toMatchObject([{ recoveredFromRun: 'source-run' }])
  })

  it('refuses to overwrite a corrupt or malformed index on write and keeps its bytes', async () => {
    const dir = await makeCase()
    const valid = await putArtifact(dir, write('claims_draft', '旧权项'))
    const indexPath = join(dir, 'artifacts', 'index.json')
    const corrupt = '{"version":1,"caseId":"broken","artifacts":["unfinished"'
    await writeFile(indexPath, corrupt)
    await expect(putArtifact(dir, write('spec_draft', '新说明书'))).rejects.toMatchObject({ code: 'index-unreadable' })
    expect(await readFile(indexPath, 'utf8')).toBe(corrupt)
    await expect(listArtifacts(dir)).resolves.toEqual([])

    for (const malformed of [null, [], { version: 2 }, { version: 1, caseId: 'x', artifacts: {} }]) {
      const raw = JSON.stringify(malformed)
      await writeFile(indexPath, raw)
      await expect(putArtifact(dir, write('spec_draft', '新说明书'))).rejects.toMatchObject({ code: 'index-unreadable' })
      expect(await readFile(indexPath, 'utf8')).toBe(raw)
    }

    // 修复索引后旧条目与新增条目都在，未丢历史元数据。
    await writeIndex(dir, { version: 1, caseId: 'x', artifacts: [valid] })
    const added = await putArtifact(dir, write('spec_draft', '新说明书'))
    expect((await listArtifacts(dir)).map(meta => meta.ref)).toEqual([valid.ref, added.ref])
  })
})

describe('confined artifact store', () => {
  let root: string | undefined

  afterEach(async () => {
    if (root !== undefined) {
      await rm(root, { recursive: true, force: true })
      root = undefined
    }
  })

  it('reads and writes a case directory inside the root', async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-artifact-root-'))
    const dir = join(root, '2026-UM-006')
    const store = createArtifactStore(root)
    const meta = await store.putArtifact(dir, write())
    expect((await store.getArtifact(dir, meta.ref)).text).toBe('权利要求 1')
    expect(await store.listArtifacts(dir)).toHaveLength(1)
  })

  it('rejects a case directory outside the root', async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-artifact-root-'))
    const outside = join(root, '..', 'dsh-artifact-outside')
    const store = createArtifactStore(root)
    await expect(store.putArtifact(outside, write())).rejects.toMatchObject({ code: 'case-outside-root' })
    await expect(store.putContentAddressed(outside, 'claims_draft', '权利要求 1'))
      .rejects.toMatchObject({ code: 'case-outside-root' })
    await expect(store.getArtifact(outside, 'claims_draft@abcdef123456'))
      .rejects.toMatchObject({ code: 'case-outside-root' })
    await expect(store.listArtifacts(outside)).rejects.toMatchObject({ code: 'case-outside-root' })
  })

  it('rejects a root-internal symlink that points outside the root', async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-artifact-root-'))
    const outside = await mkdtemp(join(tmpdir(), 'dsh-artifact-target-'))
    try {
      await symlink(outside, join(root, '2026-UM-006'), 'dir')
      const store = createArtifactStore(root)
      await expect(store.putArtifact(join(root, '2026-UM-006'), write()))
        .rejects.toMatchObject({ code: 'case-outside-root' })
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('skips the root check when constructed unconfined', async () => {
    const dir = await makeCase()
    const store = createUnconfinedArtifactStore()
    const meta = await store.putArtifact(dir, write())
    expect((await store.getArtifact(dir, meta.ref)).text).toBe('权利要求 1')
  })
})
