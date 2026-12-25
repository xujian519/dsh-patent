import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CadSourceScope } from '@deepseek-ai/dsh-patent-core'
import {
  createLegacyCadSourceImportPort,
  importCadSource,
} from '../src/figure/cad-source-service.ts'
import {
  createLegacyCadSourceCasReader,
  loadVerifiedCadSource,
} from '../src/figure/pdir/cad-source-store.ts'

/**
 * C06-6 integration seam: the real CAD Studio v0.50 fixture in this directory is
 * byte-identical to `test/fixtures/patent-adapter` in the independent CAD Studio
 * adapter repository. Its model JSON and STEP were produced by real FreeCAD
 * through CAD Studio's public runtime; this test feeds them through the same
 * host import operation used by every other source, then verifies the immutable
 * refs offline.
 */

const FIXTURE_DIR = join(import.meta.dirname, 'fixtures', 'cad-studio-adapter-v0.50')
const contract = JSON.parse(readFileSync(join(FIXTURE_DIR, 'contract.json'), 'utf8')) as {
  cadStudioVersion: string
  adapterVersion: string
  provider: { providerId: 'cad-studio'; adapterVersion: string; kernel: { name: string; version: string } }
  model: { name: string; revision: number; file: string; sha256: string; bytes: number; features: { id: string }[] }
  export: { file: string; format: string; sha256: string; bytes: number; volume: number; solids: number; faces: number }
  objects: { cadObject: string; objectId: string; kind: string; label: string }[]
  evidenceLevel: 'authored'
  state: {
    stateType: string
    authorParameters: Record<string, number>
    derivedExportSha256: string
  }
}

const tempDirs: string[] = []
const digest = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('CAD Studio v0.50 shared reference-adapter fixture', () => {
  it('imports real model and STEP bytes through the host operation and re-verifies every immutable ref offline', async () => {
    const modelBytes = new Uint8Array(readFileSync(join(FIXTURE_DIR, contract.model.file)))
    const stepBytes = new Uint8Array(readFileSync(join(FIXTURE_DIR, contract.export.file)))
    expect(digest(modelBytes)).toBe(contract.model.sha256)
    expect(digest(stepBytes)).toBe(contract.export.sha256)
    expect(new TextDecoder().decode(stepBytes.subarray(0, 13))).toBe('ISO-10303-21;')
    expect(contract.cadStudioVersion).toBe('0.50.0')
    expect(contract.adapterVersion).toBe('0.50.0')
    expect(contract.provider).toMatchObject({ providerId: 'cad-studio', adapterVersion: '0.50.0' })
    expect(contract.objects[0]?.cadObject)
      .toBe(`cad-studio://model/patent_bracket@rev1/source/${contract.model.sha256}/object/scene`)
    expect(contract.export.volume).toBeCloseTo(11497.345, 2)
    expect(contract.export.solids).toBe(1)
    expect(contract.export.faces).toBeGreaterThanOrEqual(7)
    expect(contract.state.derivedExportSha256).toBe(contract.export.sha256)

    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-cad-studio-adapter-'))
    tempDirs.push(caseDir)
    const scope: CadSourceScope = { scopeType: 'case', caseId: 'cad-studio-contract-fixture' }
    const imported = await importCadSource({
      scope,
      provider: contract.provider,
      sourceFiles: [{
        bytes: modelBytes,
        role: 'feature_document',
        format: 'JSON',
        encoding: 'utf-8',
        nameHint: `${contract.model.name}.json`,
      }],
      exportFiles: [{ bytes: stepBytes, format: 'STEP', options: { schema: 'AP214' } }],
      limitations: [],
    }, createLegacyCadSourceImportPort(caseDir, scope))

    expect(imported.evidenceLevel).toBe('authored')
    expect(imported.bundle.ref).toMatch(/^cad_source_bundle@[0-9a-f]{64}$/u)
    expect(imported.sourceFiles[0]?.sha256).toBe(contract.model.sha256)
    expect(imported.exportFiles[0]?.sha256).toBe(contract.export.sha256)
    const verified = await loadVerifiedCadSource(
      createLegacyCadSourceCasReader(caseDir, scope),
      imported.bundle.ref,
      imported.bundle.sha256,
    )
    expect(verified.evidenceLevel).toBe('authored')
    expect(verified.bundle.provider).toEqual(contract.provider)
    expect(verified.exportFiles).toHaveLength(1)
    expect(verified.exportFiles[0]?.source.sha256).toBe(contract.export.sha256)
    expect(verified.exportFiles[0]?.localPath).toBeDefined()
    expect(new Uint8Array(readFileSync(verified.exportFiles[0]!.localPath!))).toEqual(stepBytes)
  })
})
