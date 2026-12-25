import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CadSourceScope } from '@deepseek-ai/dsh-patent-core'
import {
  CadResourceError,
  CAD_RESOURCE_NAMES,
  cadResourceRef,
  getArtifact,
  listArtifacts,
  listCadResources,
  putArtifact,
  putCadResource,
  readCadResource,
} from '@deepseek-ai/dsh-patent-workflow/artifacts'
import type { CadResourceErrorCode, CadResourceName } from '@deepseek-ai/dsh-patent-workflow/artifacts'

/** T04：CAD JSON 资源使用独立目录，不改变旧 run 制品索引。 */

const CASE_SCOPE: CadSourceScope = { scopeType: 'case', caseId: 'fixture-case' }
const PROJECT_A: CadSourceScope = { scopeType: 'project', matterId: 'matter-1', projectId: 'project-a' }
const PROJECT_B: CadSourceScope = { scopeType: 'project', matterId: 'matter-1', projectId: 'project-b' }

const tempDirs: string[] = []

function tempCase(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cad-resources-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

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

function findSingleFile(root: string, basename: string): string {
  const found: string[] = []
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) visit(path)
      else if (entry.name === basename) found.push(path)
    }
  }
  visit(root)
  expect(found).toHaveLength(1)
  return found[0]!
}

type FrozenLegacyIndex = {
  readonly version: 1
  readonly caseId: string
  readonly artifacts: readonly { readonly name: string; readonly ref: string }[]
}

/** 冻结的旧版索引形状：缺少 run 身份或出现未知名字都视为损坏。 */
function readFrozenLegacyIndex(text: string): FrozenLegacyIndex {
  const value: unknown = JSON.parse(text)
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('legacy index must be an object')
  const record = value as Record<string, unknown>
  if (record['version'] !== 1 || typeof record['caseId'] !== 'string' || !Array.isArray(record['artifacts'])) {
    throw new Error('legacy index header invalid')
  }
  const known = new Set([
    'claims_draft', 'spec_draft', 'claim_strategy', 'feature_table', 'search_summary', 'response_plan',
    'oa_previous_claims', 'oa_previous_claim_strategy', 'drawing_artifact', 'figure_acceptance', 'figure_review', 'filing_review',
  ])
  for (const entry of record['artifacts']) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) throw new Error('legacy entry invalid')
    const meta = entry as Record<string, unknown>
    if (typeof meta['name'] !== 'string' || !known.has(meta['name']) || typeof meta['ref'] !== 'string') {
      throw new Error('legacy entry name invalid')
    }
    for (const field of ['stageId', 'manifestId', 'runId', 'createdAt']) {
      if (typeof meta[field] !== 'string') throw new Error(`legacy entry ${field} missing`)
    }
  }
  return value as FrozenLegacyIndex
}

describe('CAD JSON resource catalog', () => {
  it('writes, reads, and lists all seven resource kinds with full-byte digests', async () => {
    const caseDir = tempCase()
    const written = []
    for (const [index, name] of CAD_RESOURCE_NAMES.entries()) {
      const text = JSON.stringify({ schemaVersion: 1, index })
      const meta = await putCadResource(caseDir, CASE_SCOPE, name, text)
      expect(meta).toMatchObject({ name, ref: cadResourceRef(name, text), mediaType: 'application/json' })
      expect(meta.ref).toMatch(new RegExp(`^${name}@[0-9a-f]{64}$`, 'u'))
      expect(meta.digest).toHaveLength(64)
      expect(meta.bytes).toBe(Buffer.byteLength(text, 'utf8'))
      written.push({ name, text, meta })
      const loaded = await readCadResource(caseDir, CASE_SCOPE, meta.ref)
      expect(loaded).toEqual({ name, text, meta })
      const objectPath = findSingleFile(join(caseDir, 'cad-resources'), `${name}@${meta.digest}.json`)
      expect(statSync(objectPath).mode & 0o222).toBe(0)
    }
    expect(await listCadResources(caseDir, CASE_SCOPE)).toEqual(written.map(entry => entry.meta))

    const firstObject = findSingleFile(join(caseDir, 'cad-resources'), `${written[0]!.name}@${written[0]!.meta.digest}.json`)
    chmodSync(firstObject, 0o644)
    const again = await putCadResource(caseDir, CASE_SCOPE, written[0]!.name, written[0]!.text)
    expect(again).toEqual(written[0]!.meta)
    expect(statSync(firstObject).mode & 0o222).toBe(0)
    expect(await listCadResources(caseDir, CASE_SCOPE)).toHaveLength(7)
  })

  it('isolates case and project catalogs and does not disclose refs across scopes', async () => {
    const caseDir = tempCase()
    const a = await putCadResource(caseDir, PROJECT_A, 'cad_binding_table', '{"project":"a"}')
    await putCadResource(caseDir, PROJECT_B, 'cad_binding_table', '{"project":"b"}')
    await putCadResource(caseDir, CASE_SCOPE, 'cad_source_bundle', '{"scope":"case"}')

    expect((await listCadResources(caseDir, PROJECT_A)).map(item => item.ref)).toEqual([a.ref])
    expect((await listCadResources(caseDir, PROJECT_B)).map(item => item.ref)).toHaveLength(1)
    expect((await listCadResources(caseDir, PROJECT_B))[0]?.ref).not.toBe(a.ref)
    expect((await listCadResources(caseDir, CASE_SCOPE)).map(item => item.name)).toEqual(['cad_source_bundle'])
    await expectCadError(readCadResource(caseDir, PROJECT_B, a.ref), 'CAD_RESOURCE_MISSING')
  })

  it('rejects unknown names, malformed refs, empty resources, and unknown directory versions', async () => {
    const caseDir = tempCase()
    expect(() => cadResourceRef('drawing_artifact' as CadResourceName, '{}')).toThrow(CadResourceError)
    await expectCadError(putCadResource(caseDir, CASE_SCOPE, 'cad_source_bundle', '   '), 'CAD_RESOURCE_EMPTY')
    await expectCadError(putCadResource(caseDir, CASE_SCOPE, 'cad_source_bundle', 'not json'), 'CAD_RESOURCE_INVALID_JSON')
    await expectCadError(putCadResource(caseDir, CASE_SCOPE, 'cad_source_bundle', '[1,2]'), 'CAD_RESOURCE_INVALID_JSON')
    await expectCadError(readCadResource(caseDir, CASE_SCOPE, 'cad_source_bundle@bad'), 'CAD_RESOURCE_INVALID_REF')

    await putCadResource(caseDir, CASE_SCOPE, 'cad_source_bundle', '{"ok":true}')
    const index = findSingleFile(join(caseDir, 'cad-resources'), 'index.json')
    chmodSync(index, 0o644)
    const value = JSON.parse(readFileSync(index, 'utf8')) as { version: number }
    writeFileSync(index, JSON.stringify({ ...value, version: 2 }))
    await expectCadError(listCadResources(caseDir, CASE_SCOPE), 'CAD_RESOURCE_UNKNOWN_VERSION')
  })

  it('rejects tampered resource bytes instead of treating the catalog ref as proof', async () => {
    const caseDir = tempCase()
    const meta = await putCadResource(caseDir, CASE_SCOPE, 'cad_component_registry', '{"components":[]}')
    const object = findSingleFile(join(caseDir, 'cad-resources'), `${meta.name}@${meta.digest}.json`)
    chmodSync(object, 0o644)
    writeFileSync(object, '{"components":[1]}')
    await expectCadError(readCadResource(caseDir, CASE_SCOPE, meta.ref), 'CAD_RESOURCE_DIGEST_MISMATCH')
  })

  it('never changes the legacy artifact index or its frozen reader view', async () => {
    const caseDir = tempCase()
    const legacy = await putArtifact(caseDir, {
      name: 'claim_strategy',
      text: 'legacy artifact',
      stageId: 'stage-1',
      manifestId: 'manifest-1',
      runId: 'run-1',
      createdAt: '2026-12-24T00:00:00.000Z',
    })
    const legacyIndexPath = join(caseDir, 'artifacts', 'index.json')
    const before = readFileSync(legacyIndexPath, 'utf8')
    const frozenBefore = readFrozenLegacyIndex(before)

    await putCadResource(caseDir, CASE_SCOPE, 'cad_state_manifest', '{"stateType":"assembled"}')
    await putCadResource(caseDir, PROJECT_A, 'cad_source_impact', '{"affected":[]}')

    const after = readFileSync(legacyIndexPath, 'utf8')
    expect(after).toBe(before)
    expect(readFrozenLegacyIndex(after)).toEqual(frozenBefore)
    expect(await listArtifacts(caseDir)).toEqual([legacy])
    expect((await getArtifact(caseDir, legacy.ref)).text).toBe('legacy artifact')
  })
})
