import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { canonicalJson, sha256Hex } from '@deepseek-ai/dsh-patent-core'
import type { CadSourceScope } from '@deepseek-ai/dsh-patent-core'
import {
  CadResourceError,
  cadResourceRef,
  listCadResources,
  parseCadResourceRef,
  putCadResource,
  readCadResource,
} from '@deepseek-ai/dsh-patent-workflow/artifacts'
import type { CadResourceErrorCode } from '@deepseek-ai/dsh-patent-workflow/artifacts'

const CASE_SCOPE: CadSourceScope = { scopeType: 'case', caseId: 'fixture-case' }
const PROJECT_A: CadSourceScope = { scopeType: 'project', matterId: 'matter-1', projectId: 'project-a' }

const tempDirs: string[] = []

function tempCase(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cad-resources-cov-'))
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

function indexPath(caseDir: string, scope: CadSourceScope): string {
  return join(caseDir, 'cad-resources', 'scopes', sha256Hex(canonicalJson(scope)), 'index.json')
}

function writeJson(path: string, value: unknown): void {
  if (existsSync(path)) chmodSync(path, 0o644)
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value), 'utf8')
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

describe('CAD JSON resource catalog validation edges', () => {
  it('rejects invalid scopes, unknown resource names in refs, and escaping resource roots', async () => {
    const caseDir = tempCase()
    const invalidScope = { scopeType: 'case', caseId: '   ' } satisfies CadSourceScope
    await expectCadError(putCadResource(caseDir, invalidScope, 'cad_source_bundle', '{}'), 'CAD_RESOURCE_INVALID_SCOPE')
    try {
      parseCadResourceRef(`drawing_artifact@${'a'.repeat(64)}`)
      throw new Error('expected invalid name rejection')
    } catch (error) {
      expect(error).toBeInstanceOf(CadResourceError)
      if (!(error instanceof CadResourceError)) throw error
      expect(error.code).toBe('CAD_RESOURCE_INVALID_NAME')
    }

    if (process.platform !== 'win32') {
      const outside = tempCase()
      const escapedCase = tempCase()
      symlinkSync(outside, join(escapedCase, 'cad-resources'))
      await expectCadError(putCadResource(escapedCase, CASE_SCOPE, 'cad_source_bundle', '{}'), 'CAD_RESOURCE_OUTSIDE_ROOT')
    }
  })

  it('rejects corrupted catalog JSON, versions, resource lists, entries, and scopes', async () => {
    const caseDir = tempCase()
    await putCadResource(caseDir, CASE_SCOPE, 'cad_source_bundle', '{"ok":true}')
    const index = indexPath(caseDir, CASE_SCOPE)
    const validRef = cadResourceRef('cad_source_bundle', '{"ok":true}')
    const validDigest = parseCadResourceRef(validRef).digest

    writeJson(index, 'not json')
    await expectCadError(listCadResources(caseDir, CASE_SCOPE), 'CAD_RESOURCE_DIRECTORY_UNREADABLE')

    writeJson(index, [])
    await expectCadError(listCadResources(caseDir, CASE_SCOPE), 'CAD_RESOURCE_DIRECTORY_UNREADABLE')

    writeJson(index, { version: 2, scope: CASE_SCOPE, resources: [] })
    await expectCadError(listCadResources(caseDir, CASE_SCOPE), 'CAD_RESOURCE_UNKNOWN_VERSION')

    writeJson(index, { version: 1, scope: CASE_SCOPE, resources: {} })
    await expectCadError(listCadResources(caseDir, CASE_SCOPE), 'CAD_RESOURCE_DIRECTORY_UNREADABLE')

    const invalidResources: readonly unknown[] = [
      'not-a-record',
      { name: 7, ref: validRef, digest: validDigest, bytes: 0, mediaType: 'application/json', createdAt: 'now' },
      { name: 'drawing_artifact', ref: validRef, digest: validDigest, bytes: 0, mediaType: 'application/json', createdAt: 'now' },
      { name: 'cad_source_bundle', ref: 7, digest: validDigest, bytes: 0, mediaType: 'application/json', createdAt: 'now' },
      { name: 'cad_source_bundle', ref: validRef, digest: 7, bytes: 0, mediaType: 'application/json', createdAt: 'now' },
      { name: 'cad_source_bundle', ref: 'bad-ref', digest: validDigest, bytes: 0, mediaType: 'application/json', createdAt: 'now' },
      { name: 'cad_source_bundle', ref: validRef, digest: validDigest, bytes: -1, mediaType: 'application/json', createdAt: 'now' },
      { name: 'cad_source_bundle', ref: validRef, digest: validDigest, bytes: 0, mediaType: 'text/plain', createdAt: 'now' },
      { name: 'cad_source_bundle', ref: validRef, digest: validDigest, bytes: 0, mediaType: 'application/json', createdAt: '' },
    ]
    for (const resource of invalidResources) {
      writeJson(index, { version: 1, scope: CASE_SCOPE, resources: [resource] })
      await expectCadError(listCadResources(caseDir, CASE_SCOPE), 'CAD_RESOURCE_DIRECTORY_UNREADABLE')
    }

    writeJson(index, { version: 1, scope: { scopeType: 'case', caseId: '   ' }, resources: [] })
    await expectCadError(listCadResources(caseDir, CASE_SCOPE), 'CAD_RESOURCE_DIRECTORY_UNREADABLE')

    writeJson(index, { version: 1, scope: PROJECT_A, resources: [] })
    await expectCadError(listCadResources(caseDir, CASE_SCOPE), 'CAD_RESOURCE_SCOPE_MISMATCH')
  })

  it('rethrows non-missing catalog and object read failures', async () => {
    const caseDir = tempCase()
    await putCadResource(caseDir, CASE_SCOPE, 'cad_source_bundle', '{"ok":true}')
    const index = indexPath(caseDir, CASE_SCOPE)
    unlinkSync(index)
    mkdirSync(index)
    await expect(listCadResources(caseDir, CASE_SCOPE)).rejects.toMatchObject({ code: 'EISDIR' })
    rmSync(index, { recursive: true, force: true })

    const meta = await putCadResource(caseDir, CASE_SCOPE, 'cad_source_bundle', '{"ok":true}')
    const object = findSingleFile(join(caseDir, 'cad-resources'), `${meta.name}@${meta.digest}.json`)
    chmodSync(object, 0o644)
    unlinkSync(object)
    mkdirSync(object)
    await expect(readCadResource(caseDir, CASE_SCOPE, meta.ref)).rejects.toMatchObject({ code: 'EISDIR' })
  })

  it('reads resources without catalog metadata and lists an absent catalog as empty', async () => {
    const caseDir = tempCase()
    const meta = await putCadResource(caseDir, CASE_SCOPE, 'cad_source_bundle', '{"ok":true}')
    unlinkSync(indexPath(caseDir, CASE_SCOPE))
    const loaded = await readCadResource(caseDir, CASE_SCOPE, meta.ref)
    expect(loaded).toEqual({ name: 'cad_source_bundle', text: '{"ok":true}' })
    expect(loaded.meta).toBeUndefined()
    expect(await listCadResources(caseDir, PROJECT_A)).toEqual([])
  })

  it('refuses to overwrite conflicting object bytes and reports lock failures', async () => {
    const caseDir = tempCase()
    const meta = await putCadResource(caseDir, CASE_SCOPE, 'cad_source_bundle', '{"ok":true}')
    const object = findSingleFile(join(caseDir, 'cad-resources'), `${meta.name}@${meta.digest}.json`)
    chmodSync(object, 0o644)
    writeFileSync(object, '{"ok":false}', 'utf8')
    await expectCadError(putCadResource(caseDir, CASE_SCOPE, 'cad_source_bundle', '{"ok":true}'), 'CAD_RESOURCE_DIGEST_MISMATCH')

    const lockDirectoryCase = tempCase()
    await putCadResource(lockDirectoryCase, CASE_SCOPE, 'cad_source_bundle', '{"first":true}')
    const lockDirectoryScope = join(lockDirectoryCase, 'cad-resources', 'scopes', sha256Hex(canonicalJson(CASE_SCOPE)))
    chmodSync(lockDirectoryScope, 0o555)
    try {
      await expect(putCadResource(lockDirectoryCase, CASE_SCOPE, 'cad_component_registry', '{"second":true}'))
        .rejects.toMatchObject({ code: 'EACCES' })
    } finally {
      chmodSync(lockDirectoryScope, 0o755)
    }

    const lockTimeoutCase = tempCase()
    await putCadResource(lockTimeoutCase, CASE_SCOPE, 'cad_source_bundle', '{"first":true}')
    writeFileSync(`${indexPath(lockTimeoutCase, CASE_SCOPE)}.lock`, `${process.pid}\n`, { mode: 0o600 })
    await expectCadError(
      putCadResource(lockTimeoutCase, CASE_SCOPE, 'cad_component_registry', '{"second":true}'),
      'CAD_RESOURCE_CONFLICT',
    )
  }, 15_000)
})
