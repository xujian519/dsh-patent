import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Digest, MatterId } from '@deepseek-ai/dsh-patent-case'
import type { CandidateRegistration } from '@deepseek-ai/dsh-patent-case-tools'
import type { CadSourceScope } from '@deepseek-ai/dsh-patent-core'
import {
  createLegacyCadSourceCasReader,
  createManagedCadSourceCasReader,
  loadVerifiedCadSource,
} from '../src/figure/pdir/cad-source-store.ts'
import {
  createLegacyCadSourceImportPort,
  createManagedCadSourceImport,
  createPatentCadSourceFacade,
  importCadSource,
} from '../src/figure/cad-source-service.ts'

const tempDirs: string[] = []
const SCOPE: CadSourceScope = { scopeType: 'case', caseId: 'fixture-case' }

function tempCase(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cad-source-store-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function findFile(root: string, prefix: string): string {
  const found: string[] = []
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) visit(path)
      else if (entry.name.startsWith(prefix)) found.push(path)
    }
  }
  visit(root)
  expect(found).toHaveLength(1)
  return found[0]!
}

async function seedLegacy(caseDir: string) {
  const fcstd = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xff, 0x00])
  const step = new TextEncoder().encode('ISO-10303-21;\nEND-ISO-10303-21;\n')
  const result = await importCadSource({
    scope: SCOPE,
    provider: { providerId: 'cad-studio', adapterVersion: '0.50.0-fixture' },
    sourceFiles: [{ bytes: fcstd, role: 'feature_document', format: 'FCStd', encoding: 'binary', nameHint: 'bracket.FCStd' }],
    exportFiles: [{ bytes: step, format: 'STEP', options: {} }],
  }, createLegacyCadSourceImportPort(caseDir, SCOPE))
  return { result, fcstd, step }
}

describe('offline CAD source verification', () => {
  it('re-reads the bundle and every referenced byte without calling a CAD provider', async () => {
    const caseDir = tempCase()
    const { result, step } = await seedLegacy(caseDir)
    let providerCalls = 0
    const facade = createPatentCadSourceFacade()
    facade.registerProvider({
      providerId: 'cad-studio', kind: 'cad-studio', adapterVersion: 'fixture', capabilities: ['measure'],
      resolveObjects: () => {
        providerCalls += 1
        return Promise.resolve({ status: 'missing', anchors: [] })
      },
    })
    const reader = createLegacyCadSourceCasReader(caseDir, SCOPE)
    const first = await loadVerifiedCadSource(reader, result.bundle.ref, result.bundle.sha256)
    const second = await loadVerifiedCadSource(reader, result.bundle.ref)

    expect(first).toEqual(second)
    expect(first.evidenceLevel).toBe('authored')
    expect(first.exportFiles[0]?.source).toEqual(result.exportFiles[0])
    expect(first.exportFiles[0]?.localPath).toBe(join(caseDir, result.exportFiles[0]!.ref))
    expect(existsSync(first.exportFiles[0]!.localPath!)).toBe(true)
    expect(first.bundle.exportFiles[0]?.content.sha256).toMatch(/^[0-9a-f]{64}$/u)
    expect(providerCalls).toBe(0)
    expect(step).toEqual(await reader.readBytes(result.exportFiles[0]!.ref))
  })

  it('rejects tampered or missing bundle/model bytes with their storage classifications', async () => {
    const caseDir = tempCase()
    const { result } = await seedLegacy(caseDir)
    const reader = createLegacyCadSourceCasReader(caseDir, SCOPE)

    const bundleFile = findFile(join(caseDir, 'cad-resources'), `cad_source_bundle@${result.bundle.sha256}`)
    chmodSync(bundleFile, 0o644)
    writeFileSync(bundleFile, '{"schemaVersion":1}')
    await expect(loadVerifiedCadSource(reader, result.bundle.ref)).rejects.toMatchObject({ code: 'CAD_RESOURCE_DIGEST_MISMATCH' })

    const otherDir = tempCase()
    const other = await seedLegacy(otherDir)
    const otherReader = createLegacyCadSourceCasReader(otherDir, SCOPE)
    const modelPath = join(otherDir, other.result.exportFiles[0]!.ref)
    chmodSync(modelPath, 0o644)
    writeFileSync(modelPath, 'tampered')
    await expect(loadVerifiedCadSource(otherReader, other.result.bundle.ref)).rejects.toMatchObject({ code: 'tool_execution_failed' })
    rmSync(modelPath)
    await expect(loadVerifiedCadSource(otherReader, other.result.bundle.ref)).rejects.toMatchObject({ code: 'file_not_found' })
  })

  it('rejects a bundle whose recorded scope differs from the reader scope', async () => {
    const caseDir = tempCase()
    const { result } = await seedLegacy(caseDir)
    const base = createLegacyCadSourceCasReader(caseDir, SCOPE)
    const mismatched = {
      ...base,
      scope: { scopeType: 'project', matterId: 'matter-1', projectId: 'project-a' } as const,
    }
    await expect(loadVerifiedCadSource(mismatched, result.bundle.ref)).rejects.toMatchObject({ code: 'path_not_allowed' })
  })

  it('verifies managed objects through readObject only', async () => {
    const objects = new Map<Digest, Uint8Array>()
    const scope = {
      async putObject(content: string | Uint8Array) {
        if (typeof content === 'string') throw new Error('managed import writes bytes')
        const digest = `sha256:${createHash('sha256').update(content).digest('hex')}` as Digest
        objects.set(digest, new Uint8Array(content))
        return { digest, byteLength: content.byteLength }
      },
      async readObject(digest: Digest) {
        const bytes = objects.get(digest)
        if (bytes === undefined) throw new Error('missing object')
        return { matterId: 'matter-1' as MatterId, digest, byteLength: bytes.byteLength, bytes }
      },
      registerCandidate: () => Promise.resolve({
        status: 'recorded' as const,
        candidateId: 'candidate-1' as CandidateRegistration['candidateId'],
        candidateRecordId: `sha256:${'f'.repeat(64)}` as Digest,
        artifactRefs: [],
      }),
    }
    const managed = createManagedCadSourceImport(scope)
    const step = new TextEncoder().encode('ISO-10303-21;\n')
    const result = await importCadSource({
      scope: { scopeType: 'project', matterId: 'matter-1', projectId: 'project-a' },
      provider: { providerId: 'manual-import', adapterVersion: 'fixture' },
      sourceFiles: [],
      exportFiles: [{ bytes: step, format: 'STEP', options: {} }],
      limitations: ['不能从此包重建建模过程'],
    }, managed.port)
    const verified = await loadVerifiedCadSource(createManagedCadSourceCasReader(
      scope,
      { scopeType: 'project', matterId: 'matter-1', projectId: 'project-a' },
    ), result.bundle.ref)
    expect(verified.evidenceLevel).toBe('export-only')
    expect(verified.exportFiles).toEqual([{ source: result.exportFiles[0] }])
  })
})
