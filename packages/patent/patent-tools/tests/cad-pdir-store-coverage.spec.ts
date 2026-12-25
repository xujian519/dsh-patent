import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  CadAdmissionWaiver,
  CadComponentRegistry,
  CadComponentStatus,
  CadSourceScope,
  CaseId,
  FigureId,
  SourceContentRef,
} from '@deepseek-ai/dsh-patent-core'
import {
  createEmptyCadComponentRegistry,
  serializeCadComponentRegistry,
  serializeCadAdmissionWaiver,
} from '@deepseek-ai/dsh-patent-core'
import type { Digest, MatterId } from '@deepseek-ai/dsh-patent-case'
import type { CaseToolScope } from '@deepseek-ai/dsh-patent-case-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type {
  CadResourceMeta,
  CadResourceName,
  LoadedCadResource,
} from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { readCadResource } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { PatentToolError } from '../src/error.ts'
import {
  assertRegisteredBindingComponents,
  loadCadBindingTable,
  readCurrentCadBindingTable,
} from '../src/figure/pdir/cad-binding-store.ts'
import {
  loadCadComponentRegistry,
  readCurrentCadComponentRegistry,
  registerCadComponents,
  saveCadComponentRegistry,
} from '../src/figure/pdir/cad-component-registry-store.ts'
import {
  immutableCadRefFromString,
  loadLegacyVerifiedCadSource,
  normalizeImmutableCadRef,
  resolveCadSourceCaseDir,
} from '../src/figure/pdir/cad-source-binding.ts'
import {
  createLegacyCadSourceCasReader,
  createManagedCadSourceCasReader,
  loadVerifiedCadSource,
  type CadSourceCasReader,
  type VerifiedCadSource,
} from '../src/figure/pdir/cad-source-store.ts'
import {
  loadCadAdmissionWaiver,
  persistCadAdmissionWaiver,
} from '../src/figure/pdir/cad-waiver-store.ts'
import { compilePdir } from '../src/figure/pdir/compile.ts'
import { PdirCompileError } from '../src/figure/pdir/shared.ts'
import { parsePdirGeometryJson } from '../src/figure/pdir/geometry.ts'
import { resolveCadSourceProjection } from '../src/figure/pdir/projection-sources.ts'
import { readImmutableBytes, writeImmutableBytes } from '../src/figure/pdir/source-store.ts'
import {
  createLegacyCadSourceImportPort,
  importCadSource,
} from '../src/figure/cad-source-service.ts'

const artifactsMock = vi.hoisted(() => ({
  readCadResource: undefined as
    | ((caseDir: string, scope: CadSourceScope, ref: string) => Promise<LoadedCadResource>)
    | undefined,
  putCadResource: undefined as
    | ((caseDir: string, scope: CadSourceScope, name: CadResourceName, text: string) => Promise<CadResourceMeta>)
    | undefined,
}))

const fsMock = vi.hoisted(() => ({
  path: '',
  mode: '' as '' | 'reject-string' | 'tamper-after-write',
  count: 0,
}))

const sourceStoreMock = vi.hoisted(() => ({
  loadVerifiedCadSource: undefined as
    | ((reader: CadSourceCasReader, ref: string, expectedSha256?: string) => Promise<VerifiedCadSource>)
    | undefined,
}))

const coreMock = vi.hoisted(() => ({ parseThrowPlain: '' }))

vi.mock('@deepseek-ai/dsh-patent-workflow/artifacts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@deepseek-ai/dsh-patent-workflow/artifacts')>()
  return {
    ...actual,
    readCadResource: (caseDir: string, scope: CadSourceScope, ref: string) =>
      artifactsMock.readCadResource !== undefined
        ? artifactsMock.readCadResource(caseDir, scope, ref)
        : actual.readCadResource(caseDir, scope, ref),
    putCadResource: (caseDir: string, scope: CadSourceScope, name: CadResourceName, text: string) =>
      artifactsMock.putCadResource !== undefined
        ? artifactsMock.putCadResource(caseDir, scope, name, text)
        : actual.putCadResource(caseDir, scope, name, text),
  }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    readFile: ((...args: Parameters<typeof actual.readFile>) => {
      const path = args[0]
      if (typeof path === 'string' && path === fsMock.path) {
        if (fsMock.mode === 'reject-string') {
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- drives the non-Error rejection branch
          return Promise.reject('plain-read-boom')
        }
        if (fsMock.mode === 'tamper-after-write') {
          fsMock.count += 1
          if (fsMock.count >= 2) return Promise.resolve(Buffer.from('tampered'))
        }
      }
      return actual.readFile(...args)
    }) as typeof actual.readFile,
  }
})

vi.mock('../src/figure/pdir/cad-source-store.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/figure/pdir/cad-source-store.ts')>()
  return {
    ...actual,
    loadVerifiedCadSource: (reader: CadSourceCasReader, ref: string, expectedSha256?: string) =>
      sourceStoreMock.loadVerifiedCadSource !== undefined
        ? sourceStoreMock.loadVerifiedCadSource(reader, ref, expectedSha256)
        : actual.loadVerifiedCadSource(reader, ref, expectedSha256),
  }
})

vi.mock('@deepseek-ai/dsh-patent-core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@deepseek-ai/dsh-patent-core')>()
  return {
    ...actual,
    parseCadAdmissionWaiverJson: (source: string) => {
      if (coreMock.parseThrowPlain !== '') {
        throw coreMock.parseThrowPlain
      }
      return actual.parseCadAdmissionWaiverJson(source)
    },
  }
})

const tempDirs: string[] = []

function tempDir(prefix = 'dsh-cad-pdir-cov-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function shaOf(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function shaOfBytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function rejectPlain<T>(reason: string): Promise<T> {
  // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- drives the non-Error rejection branch
  return Promise.reject(reason)
}

const CASE_A: CadSourceScope = { scopeType: 'case', caseId: 'case-a' }
const CASE_B: CadSourceScope = { scopeType: 'case', caseId: 'case-b' }

function immutableRef(name: string, sha: string): SourceContentRef {
  return { ref: `${name}@${sha}`, sha256: sha, mediaType: 'application/json' }
}

afterEach(() => {
  artifactsMock.readCadResource = undefined
  artifactsMock.putCadResource = undefined
  fsMock.path = ''
  fsMock.mode = ''
  fsMock.count = 0
  sourceStoreMock.loadVerifiedCadSource = undefined
  coreMock.parseThrowPlain = ''
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('cad-binding-store coverage', () => {
  const shaA = 'a'.repeat(64)

  it('wraps read failures and rejects malformed binding table envelopes', async () => {
    const caseDir = tempDir()
    const ref = immutableRef('cad_binding_table', shaA)

    const inner = new PatentToolError('invalid_tool_input', 'inner', { tool: 'test' })
    artifactsMock.readCadResource = () => Promise.reject(inner)
    await expect(loadCadBindingTable(caseDir, CASE_A, ref)).rejects.toBe(inner)

    artifactsMock.readCadResource = () => Promise.reject(new Error('boom'))
    await expect(loadCadBindingTable(caseDir, CASE_A, ref))
      .rejects.toMatchObject({ code: 'tool_execution_failed', message: /boom/u })

    artifactsMock.readCadResource = () => rejectPlain('plain-read-boom')
    await expect(loadCadBindingTable(caseDir, CASE_A, ref))
      .rejects.toMatchObject({ code: 'tool_execution_failed', message: /plain-read-boom/u })

    artifactsMock.readCadResource = async () => ({ name: 'cad_binding_table', text: '{}' })
    await expect(loadCadBindingTable(caseDir, CASE_A, ref))
      .rejects.toMatchObject({ code: 'tool_execution_failed', message: /正文摘要不符/u })

    const badJson = 'not json'
    artifactsMock.readCadResource = async () => ({ name: 'cad_binding_table', text: badJson })
    await expect(loadCadBindingTable(caseDir, CASE_A, immutableRef('cad_binding_table', shaOf(badJson))))
      .rejects.toMatchObject({ code: 'invalid_tool_input', message: /不是合法 JSON/u })

    const arrayText = '[]'
    artifactsMock.readCadResource = async () => ({ name: 'cad_binding_table', text: arrayText })
    await expect(loadCadBindingTable(caseDir, CASE_A, immutableRef('cad_binding_table', shaOf(arrayText))))
      .rejects.toMatchObject({ code: 'invalid_tool_input', message: /必须是对象/u })

    const missingRegistry = '{}'
    artifactsMock.readCadResource = async () => ({ name: 'cad_binding_table', text: missingRegistry })
    await expect(loadCadBindingTable(caseDir, CASE_A, immutableRef('cad_binding_table', shaOf(missingRegistry))))
      .rejects.toMatchObject({ code: 'invalid_tool_input', message: /缺少 componentRegistry/u })

    const nullRegistry = '{"componentRegistry":null}'
    artifactsMock.readCadResource = async () => ({ name: 'cad_binding_table', text: nullRegistry })
    await expect(loadCadBindingTable(caseDir, CASE_A, immutableRef('cad_binding_table', shaOf(nullRegistry))))
      .rejects.toMatchObject({ code: 'invalid_tool_input', message: /缺少 componentRegistry/u })
  })

  it('returns undefined for a missing current pointer and validates registered components', async () => {
    const caseDir = tempDir()
    expect(await readCurrentCadBindingTable(caseDir, CASE_A)).toBeUndefined()
    const registry: CadComponentRegistry = {
      schemaVersion: 1,
      scope: CASE_A,
      components: [
        { componentId: 'cmp_aaa', name: 'A', aliases: [], status: 'active' },
        { componentId: 'cmp_bbb', name: 'B', aliases: [], status: 'active' },
      ],
    }
    expect(() => { assertRegisteredBindingComponents(registry, ['cmp_aaa', 'cmp_bbb']) }).not.toThrow()
    expect(() => { assertRegisteredBindingComponents(registry, ['cmp_aaa', 'missing']) })
      .toThrow(/不存在的部件/u)
  })
})

describe('cad-component-registry-store coverage', () => {
  const shaA = 'a'.repeat(64)

  it('wraps read failures, digest mismatches and scope mismatches', async () => {
    const caseDir = tempDir()
    const ref = immutableRef('cad_component_registry', shaA)

    const inner = new PatentToolError('invalid_tool_input', 'inner', { tool: 'test' })
    artifactsMock.readCadResource = () => Promise.reject(inner)
    await expect(loadCadComponentRegistry(caseDir, CASE_A, ref)).rejects.toBe(inner)

    artifactsMock.readCadResource = () => Promise.reject(new Error('boom'))
    await expect(loadCadComponentRegistry(caseDir, CASE_A, ref))
      .rejects.toMatchObject({ code: 'tool_execution_failed', message: /boom/u })

    artifactsMock.readCadResource = () => rejectPlain('plain-read-boom')
    await expect(loadCadComponentRegistry(caseDir, CASE_A, ref))
      .rejects.toMatchObject({ code: 'tool_execution_failed', message: /plain-read-boom/u })

    artifactsMock.readCadResource = async () => ({ name: 'cad_component_registry', text: '{}' })
    await expect(loadCadComponentRegistry(caseDir, CASE_A, ref))
      .rejects.toMatchObject({ code: 'tool_execution_failed', message: /正文摘要不符/u })

    const text = serializeCadComponentRegistry(createEmptyCadComponentRegistry(CASE_A))
    artifactsMock.readCadResource = async () => ({ name: 'cad_component_registry', text })
    await expect(loadCadComponentRegistry(caseDir, CASE_B, immutableRef('cad_component_registry', shaOf(text))))
      .rejects.toMatchObject({ code: 'path_not_allowed', message: /作用域与当前请求不一致/u })
  })

  it('rejects saving a registry under a different scope and returns undefined without a pointer', async () => {
    const caseDir = tempDir()
    const registry = createEmptyCadComponentRegistry(CASE_A)
    await expect(saveCadComponentRegistry(caseDir, CASE_B, registry))
      .rejects.toMatchObject({ code: 'invalid_tool_input', message: /作用域与保存请求不一致/u })
    expect(await readCurrentCadComponentRegistry(caseDir, CASE_A)).toBeUndefined()
  })

  it('rejects exhausted host component id generation', async () => {
    const caseDir = tempDir()
    await expect(registerCadComponents(caseDir, {
      scope: CASE_A,
      create: [{ name: 'X' }, { name: 'Y' }],
    }, { newComponentId: () => 'cmp_dup' })).rejects.toMatchObject({
      code: 'invalid_tool_input',
      message: /无法生成唯一/u,
    })
  })

  it('stores optional aliases and status on create', async () => {
    const caseDir = tempDir()
    const result = await registerCadComponents(caseDir, {
      scope: CASE_A,
      create: [{ name: '底座', aliases: ['base'], status: 'disabled' }],
    }, { newComponentId: () => 'cmp_rich' })
    expect(result.registry.components[0]).toMatchObject({
      componentId: 'cmp_rich',
      name: '底座',
      aliases: ['base'],
      status: 'disabled',
    })
  })

  it('validates partial updates and no-op registry writes', async () => {
    const caseDir = tempDir()
    const seeded = await registerCadComponents(caseDir, {
      scope: CASE_A,
      create: [{ name: '底座', aliases: ['base'] }],
    }, { newComponentId: () => 'cmp_aaa' })
    const componentId = seeded.registry.components[0]!.componentId

    await expect(registerCadComponents(caseDir, {
      scope: CASE_A,
      update: [{ componentId: 'missing', name: 'x' }],
    })).rejects.toMatchObject({ code: 'invalid_tool_input', message: /登记表中没有部件/u })

    await expect(registerCadComponents(caseDir, {
      scope: CASE_A,
      update: [{ componentId }],
    })).rejects.toMatchObject({ code: 'invalid_tool_input', message: /没有给出 name、aliases 或 status/u })

    const nameOnly = await registerCadComponents(caseDir, {
      scope: CASE_A,
      update: [{ componentId, name: '新名' }],
    })
    expect(nameOnly.registry.components[0]).toMatchObject({ name: '新名', aliases: ['base'] })

    const aliasesOnly = await registerCadComponents(caseDir, {
      scope: CASE_A,
      update: [{ componentId, aliases: ['别名'] }],
    })
    expect(aliasesOnly.registry.components[0]).toMatchObject({ name: '新名', aliases: ['别名'] })

    const statusOnly = await registerCadComponents(caseDir, {
      scope: CASE_A,
      update: [{ componentId, status: 'disabled' }],
    })
    expect(statusOnly.registry.components[0]).toMatchObject({ status: 'disabled' })

    const emptyDir = tempDir()
    const fresh = await registerCadComponents(emptyDir, { scope: CASE_A })
    expect(fresh.registry.components).toEqual([])
    expect(fresh.ref.ref).toMatch(/^cad_component_registry@[0-9a-f]{64}$/u)
  })

  it('loads an explicit base registry ref and reuses it when nothing changed', async () => {
    const caseDir = tempDir()
    const first = await registerCadComponents(caseDir, {
      scope: CASE_A,
      create: [{ name: '底座' }],
    }, { newComponentId: () => 'cmp_base' })
    const again = await registerCadComponents(caseDir, {
      scope: CASE_A,
      baseRegistryRef: first.ref,
    })
    expect(again.ref).toEqual(first.ref)
    expect(again.registry.components.map(component => component.componentId)).toEqual(['cmp_base'])
  })

  it('handles confirmed legacy migrations, conflicts and new migration records', async () => {
    const caseDir = tempDir()
    const ids = ['cmp_aaa', 'cmp_bbb']
    const first = await registerCadComponents(caseDir, {
      scope: CASE_A,
      create: [{ name: 'A' }, { name: 'B' }],
      migrate: [{
        legacyComponentId: '1',
        legacyNumeral: '1',
        componentId: 'cmp_aaa',
        confirmed: true,
      }],
    }, { newComponentId: () => ids.shift() as string })
    expect(first.migrationsAdded).toBe(1)

    const replay = await registerCadComponents(caseDir, {
      scope: CASE_A,
      migrate: [{
        legacyComponentId: '1',
        legacyNumeral: '1',
        componentId: 'cmp_aaa',
        confirmed: true,
      }],
    })
    expect(replay.migrationsAdded).toBe(0)
    expect(replay.ref).toEqual(first.ref)

    await expect(registerCadComponents(caseDir, {
      scope: CASE_A,
      migrate: [{
        legacyComponentId: '1',
        legacyNumeral: '1',
        componentId: 'cmp_bbb',
        confirmed: true,
      }],
    })).rejects.toMatchObject({ code: 'invalid_tool_input', message: /已迁移到其他部件/u })

    const newNumeral = await registerCadComponents(caseDir, {
      scope: CASE_A,
      migrate: [{
        legacyComponentId: '1',
        legacyNumeral: '2',
        componentId: 'cmp_aaa',
        confirmed: true,
      }],
    })
    expect(newNumeral.migrationsAdded).toBe(1)
    expect(newNumeral.registry.legacyMigrations).toHaveLength(2)

    const newLegacyId = await registerCadComponents(caseDir, {
      scope: CASE_A,
      migrate: [{
        legacyComponentId: '2',
        legacyNumeral: '1',
        componentId: 'cmp_aaa',
        confirmed: true,
      }],
    })
    expect(newLegacyId.migrationsAdded).toBe(1)
    expect(newLegacyId.registry.legacyMigrations).toHaveLength(3)

    await expect(registerCadComponents(caseDir, {
      scope: CASE_A,
      migrate: [{
        legacyComponentId: '9',
        legacyNumeral: '9',
        componentId: 'cmp_missing',
        confirmed: true,
      }],
    })).rejects.toMatchObject({ code: 'invalid_tool_input', message: /迁移目标部件不存在/u })
  })
})

describe('cad-source-binding coverage', () => {
  it('validates immutable refs and string refs', () => {
    const sha = 'a'.repeat(64)
    expect(() => normalizeImmutableCadRef(
      { ref: 1, sha256: sha, mediaType: 'application/json' } as never,
      'cad_binding_table',
      'test',
    )).toThrow(PatentToolError)
    expect(() => normalizeImmutableCadRef(
      { ref: `cad_binding_table@${sha}`, sha256: 1, mediaType: 'application/json' } as never,
      'cad_binding_table',
      'test',
    )).toThrow(PatentToolError)
    expect(() => normalizeImmutableCadRef(
      { ref: 'bad', sha256: 'bad', mediaType: 'application/json' },
      'cad_binding_table',
      'test',
    )).toThrow(/不可变 CAD 引用/u)
    expect(normalizeImmutableCadRef(
      immutableRef('cad_binding_table', sha),
      'cad_binding_table',
      'test',
    )).toEqual({ ref: `cad_binding_table@${sha}`, sha256: sha, mediaType: 'application/json' })

    const stringSha = 'b'.repeat(64)
    expect(immutableCadRefFromString(
      `cad_binding_table@${stringSha}`,
      undefined,
      'cad_binding_table',
      'test',
    )).toEqual({ ref: `cad_binding_table@${stringSha}`, sha256: stringSha, mediaType: 'application/json' })
    expect(() => immutableCadRefFromString('bad-ref', undefined, 'cad_binding_table', 'test'))
      .toThrow(/不可变 CAD 引用必须是/u)
  })

  it('resolves case directories and reports invalid, unresolved and escaped paths', () => {
    const emptyRoot = tempDir()
    expect(() => resolveCadSourceCaseDir(undefined, undefined, emptyRoot, 'test'))
      .toThrow(/必须给出 case_id/u)
    expect(() => resolveCadSourceCaseDir('   ', undefined, emptyRoot, 'test'))
      .toThrow(/必须给出 case_id/u)
    expect(() => resolveCadSourceCaseDir('bad/name', 'work', emptyRoot, 'test'))
      .toThrow(PatentToolError)
    expect(() => resolveCadSourceCaseDir('missing-case', undefined, emptyRoot, 'test'))
      .toThrow(/无法解析案卷目录/u)

    const parent = tempDir()
    const caseDir = join(parent, 'case-local')
    mkdirSync(caseDir)
    writeFileSync(join(caseDir, '_matter-log.md'), '# log\n')
    expect(resolveCadSourceCaseDir('case-local', undefined, caseDir, 'test')).toBe(resolve(caseDir))

    const base = tempDir()
    mkdirSync(join(base, 'work'))
    const outside = join(base, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, '_matter-log.md'), '# log\n')
    symlinkSync(outside, join(base, 'work', 'case-link'))
    expect(() => resolveCadSourceCaseDir('case-link', 'work', base, 'test'))
      .toThrow(/越出工作目录/u)
  })

  it('maps missing legacy resources, non-Error rejections and mismatched bundle refs', async () => {
    const caseDir = tempDir()
    const ref = immutableRef('cad_source_bundle', 'c'.repeat(64))

    await expect(loadLegacyVerifiedCadSource(caseDir, CASE_A, ref, 'test')).rejects.toMatchObject({
      code: 'file_not_found',
      message: /CAD 来源离线重读失败/u,
    })

    artifactsMock.readCadResource = () => rejectPlain('plain-source-boom')
    await expect(loadLegacyVerifiedCadSource(caseDir, CASE_A, ref, 'test')).rejects.toMatchObject({
      code: 'tool_execution_failed',
      message: /plain-source-boom/u,
    })
    artifactsMock.readCadResource = undefined

    const normalized = normalizeImmutableCadRef(ref, 'cad_source_bundle', 'test')
    sourceStoreMock.loadVerifiedCadSource = async () => ({
      bundle: {
        schemaVersion: 1,
        evidenceLevel: 'authored',
        provider: { providerId: 'p', adapterVersion: 'v' },
        sourceFiles: [],
        exportFiles: [],
        limitations: [],
      },
      bundleRef: { ref: normalized.ref, sha256: 'd'.repeat(64), mediaType: 'application/json' },
      exportFiles: [],
      evidenceLevel: 'authored',
    })
    await expect(loadLegacyVerifiedCadSource(caseDir, CASE_A, ref, 'test')).rejects.toMatchObject({
      code: 'file_conflict',
      message: /重读前后不一致/u,
    })
  })
})

describe('cad-source-store coverage', () => {
  it('returns undefined for local paths outside the legacy figure-sources pattern', () => {
    const reader = createLegacyCadSourceCasReader(tempDir(), CASE_A)
    expect(reader.localPath?.('not-a-valid-ref')).toBeUndefined()
    expect(reader.localPath?.('figure-sources/../evil.step')).toBeUndefined()
  })

  it('validates managed refs and raw object digests', async () => {
    const rejectingScope: Pick<CaseToolScope, 'readObject'> = {
      readObject: () => Promise.reject(new Error('unused')),
    }
    const reader = createManagedCadSourceCasReader(rejectingScope, CASE_A)
    await expect(reader.readBytes('bad-ref')).rejects.toMatchObject({
      code: 'invalid_tool_input',
      message: /受管 CAD 来源引用无效/u,
    })

    const bytes = new TextEncoder().encode('hello')
    const digestHex = shaOfBytes(bytes)
    const digest = `sha256:${digestHex}` as Digest

    const wrongDigestScope: Pick<CaseToolScope, 'readObject'> = {
      readObject: async () => ({
        matterId: 'matter-1' as MatterId,
        digest: `sha256:${'0'.repeat(64)}` as Digest,
        byteLength: bytes.byteLength,
        bytes,
      }),
    }
    await expect(createManagedCadSourceCasReader(wrongDigestScope, CASE_A).readBytes(digest))
      .rejects.toMatchObject({ code: 'tool_execution_failed', message: /原始字节摘要不符/u })

    const wrongBytes = new TextEncoder().encode('other')
    const wrongBytesScope: Pick<CaseToolScope, 'readObject'> = {
      readObject: async () => ({
        matterId: 'matter-1' as MatterId,
        digest,
        byteLength: wrongBytes.byteLength,
        bytes: wrongBytes,
      }),
    }
    await expect(createManagedCadSourceCasReader(wrongBytesScope, CASE_A).readBytes(digest))
      .rejects.toMatchObject({ code: 'tool_execution_failed', message: /原始字节摘要不符/u })
  })

  it('rejects non-bundle refs, expected digest mismatches and tampered bundle content', async () => {
    const reader = createLegacyCadSourceCasReader(tempDir(), CASE_A)
    await expect(loadVerifiedCadSource(reader, `cad_component_registry@${'a'.repeat(64)}`))
      .rejects.toMatchObject({ code: 'invalid_tool_input', message: /cad_source_bundle/u })

    const ref = `cad_source_bundle@${'b'.repeat(64)}`
    await expect(loadVerifiedCadSource(reader, ref, 'not-hex'))
      .rejects.toMatchObject({ code: 'file_conflict' })
    await expect(loadVerifiedCadSource(reader, ref, 'c'.repeat(64)))
      .rejects.toMatchObject({ code: 'file_conflict' })

    const tamperedReader: CadSourceCasReader = {
      scope: CASE_A,
      readBundle: async () => 'tampered',
      readBytes: async () => new Uint8Array(),
    }
    await expect(loadVerifiedCadSource(tamperedReader, `cad_source_bundle@${'a'.repeat(64)}`))
      .rejects.toMatchObject({ code: 'tool_execution_failed', message: /正文摘要与引用不符/u })
  })

  it('rejects tampered source file bytes while verifying a bundle', async () => {
    const caseDir = tempDir()
    const result = await importCadSource({
      scope: CASE_A,
      provider: { providerId: 'cad-studio', adapterVersion: 'fixture' },
      sourceFiles: [{
        bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
        role: 'feature_document',
        format: 'FCStd',
        encoding: 'binary',
        nameHint: 'part.FCStd',
      }],
      exportFiles: [{ bytes: new TextEncoder().encode('STEP'), format: 'STEP', options: {} }],
    }, createLegacyCadSourceImportPort(caseDir, CASE_A))
    const loaded = await readCadResource(caseDir, CASE_A, result.bundle.ref)
    const tamperedReader: CadSourceCasReader = {
      scope: CASE_A,
      readBundle: async () => loaded.text,
      readBytes: async () => new TextEncoder().encode('tampered-bytes'),
    }
    await expect(loadVerifiedCadSource(tamperedReader, result.bundle.ref))
      .rejects.toMatchObject({ code: 'tool_execution_failed', message: /原始字节摘要不符/u })
  })
})

describe('cad-waiver-store coverage', () => {
  function waiver(scope: CadSourceScope = CASE_A): CadAdmissionWaiver {
    return {
      schemaVersion: 1,
      scope,
      target: { bundleSha256: 'a'.repeat(64), modelSha256: 'b'.repeat(64) },
      waives: [{ checkId: 'cad-shell-closed', ruleVersion: 1 }],
      reason: '客户接受外壳接口开放',
    }
  }

  it('wraps invalid waiver serialization and rejects scope mismatches', async () => {
    const caseDir = tempDir()
    await expect(persistCadAdmissionWaiver({
      caseDir,
      scope: CASE_A,
      waiver: { ...waiver(), waives: [] },
    })).rejects.toMatchObject({ code: 'invalid_tool_input', message: /waives/u })

    const throwing = { ...waiver() }
    Object.defineProperty(throwing, 'schemaVersion', {
      get() {
        throw 'plain-waiver-boom'
      },
    })
    await expect(persistCadAdmissionWaiver({
      caseDir,
      scope: CASE_A,
      waiver: throwing,
    })).rejects.toMatchObject({ code: 'invalid_tool_input', message: 'plain-waiver-boom' })

    await expect(persistCadAdmissionWaiver({
      caseDir,
      scope: CASE_B,
      waiver: waiver(CASE_A),
    })).rejects.toMatchObject({ code: 'invalid_tool_input', message: /作用域与当前写入作用域不符/u })
  })

  it('wraps write failures and receipt mismatches', async () => {
    const caseDir = tempDir()
    artifactsMock.putCadResource = () => Promise.reject(new Error('write-boom'))
    await expect(persistCadAdmissionWaiver({ caseDir, scope: CASE_A, waiver: waiver() }))
      .rejects.toMatchObject({ code: 'tool_execution_failed', message: /write-boom/u })

    artifactsMock.putCadResource = () => rejectPlain('plain-write-boom')
    await expect(persistCadAdmissionWaiver({ caseDir, scope: CASE_A, waiver: waiver() }))
      .rejects.toMatchObject({ code: 'tool_execution_failed', message: /plain-write-boom/u })

    artifactsMock.putCadResource = async () => ({
      name: 'cad_admission_waiver',
      ref: `cad_admission_waiver@${'0'.repeat(64)}`,
      digest: '0'.repeat(64),
      bytes: 1,
      mediaType: 'application/json',
      createdAt: '2026-01-01T00:00:00.000Z',
    })
    await expect(persistCadAdmissionWaiver({ caseDir, scope: CASE_A, waiver: waiver() }))
      .rejects.toMatchObject({ code: 'file_conflict', message: /回执与 canonical 正文摘要不符/u })
  })

  it('classifies missing and tampered waiver records', async () => {
    const caseDir = tempDir()
    const sha = 'a'.repeat(64)
    const missingRef = { ref: `cad_admission_waiver@${sha}`, sha256: sha, mediaType: 'application/json' as const }
    await expect(loadCadAdmissionWaiver({ caseDir, scope: CASE_A, ref: missingRef }))
      .rejects.toMatchObject({ code: 'file_not_found', message: /无法读取 CAD 豁免记录/u })

    artifactsMock.readCadResource = async () => ({ name: 'cad_admission_waiver', text: '{}' })
    await expect(loadCadAdmissionWaiver({ caseDir, scope: CASE_A, ref: missingRef }))
      .rejects.toMatchObject({ code: 'file_conflict', message: /正文摘要不符/u })
  })

  it('wraps invalid JSON and non-Error parse failures', async () => {
    const caseDir = tempDir()
    const invalidJson = 'not json'
    const digest = shaOf(invalidJson)
    const ref = { ref: `cad_admission_waiver@${digest}`, sha256: digest, mediaType: 'application/json' as const }
    artifactsMock.readCadResource = async () => ({ name: 'cad_admission_waiver', text: invalidJson })
    await expect(loadCadAdmissionWaiver({ caseDir, scope: CASE_A, ref }))
      .rejects.toMatchObject({ code: 'invalid_tool_input', message: /不是合法 JSON/u })

    coreMock.parseThrowPlain = 'plain-parse-boom'
    const text = '{}'
    const plainDigest = shaOf(text)
    const plainRef = { ref: `cad_admission_waiver@${plainDigest}`, sha256: plainDigest, mediaType: 'application/json' as const }
    artifactsMock.readCadResource = async () => ({ name: 'cad_admission_waiver', text })
    await expect(loadCadAdmissionWaiver({ caseDir, scope: CASE_A, ref: plainRef }))
      .rejects.toMatchObject({ code: 'invalid_tool_input', message: 'plain-parse-boom' })
  })

  it('rejects a waiver record read under a different scope', async () => {
    const caseDir = tempDir()
    const text = serializeCadAdmissionWaiver(waiver(CASE_A))
    const digest = shaOf(text)
    artifactsMock.readCadResource = async () => ({ name: 'cad_admission_waiver', text })
    const ref = { ref: `cad_admission_waiver@${digest}`, sha256: digest, mediaType: 'application/json' as const }
    await expect(loadCadAdmissionWaiver({ caseDir, scope: CASE_B, ref }))
      .rejects.toMatchObject({ code: 'invalid_tool_input', message: /作用域与当前请求不符/u })
  })
})

describe('electrical-mechanical projection registry coverage', () => {
  function component(componentId: string, status: CadComponentStatus = 'active'): CadComponentRegistry['components'][number] {
    return { componentId, name: componentId, aliases: [], status }
  }

  function registryWith(...components: CadComponentRegistry['components'][number][]): CadComponentRegistry {
    return { schemaVersion: 1, scope: CASE_A, components }
  }

  function compileWith(options: {
    readonly registry: CadComponentRegistry
    readonly numerals?: readonly { readonly componentId: string; readonly numeral: string }[]
    readonly callouts?: readonly string[]
  }) {
    const input: Record<string, JsonValue> = {
      figure_type: 'mechanical.structure',
      model_path: 'part.step',
      views: ['front'],
      callouts: (options.callouts ?? []).map(numeral => ({ numeral, point3d: [1, 2, 3], model: 0 })),
    }
    return compilePdir({
      caseId: 'case-em' as CaseId,
      applicationType: 'invention',
      componentRegistry: options.registry,
      ...(options.numerals === undefined ? {} : { numerals: options.numerals }),
      figures: [{
        figureId: 'fig-1' as FigureId,
        figureNumber: 1,
        typeId: 'mechanical.structure',
        input,
      }],
    })
  }

  it('accepts a registry without numeral assignments when there are no callouts', () => {
    const result = compileWith({ registry: registryWith(component('cmp_aaa')) })
    expect(result.document.components).toEqual([])
  })

  it('rejects non-string model_paths entries', () => {
    expect(() => compilePdir({
      caseId: 'case-em' as CaseId,
      applicationType: 'invention',
      figures: [{
        figureId: 'fig-1' as FigureId,
        figureNumber: 1,
        typeId: 'mechanical.structure',
        input: {
          figure_type: 'mechanical.structure',
          model_paths: ['/tmp/a.step', 1],
        },
      }],
    })).toThrow(PdirCompileError)
  })

  it('rejects unregistered and disabled component assignments', () => {
    expect(() => compileWith({
      registry: registryWith(component('cmp_aaa')),
      numerals: [{ componentId: 'missing', numeral: '1' }],
      callouts: ['1'],
    })).toThrow(PdirCompileError)

    try {
      compileWith({
        registry: registryWith(component('cmp_aaa')),
        numerals: [{ componentId: 'missing', numeral: '1' }],
        callouts: ['1'],
      })
    } catch (error) {
      expect(error).toBeInstanceOf(PdirCompileError)
      expect((error as PdirCompileError).message).toMatch(/不存在的部件/u)
    }

    try {
      compileWith({
        registry: registryWith(component('cmp_aaa', 'disabled')),
        numerals: [{ componentId: 'cmp_aaa', numeral: '1' }],
        callouts: ['1'],
      })
    } catch (error) {
      expect(error).toBeInstanceOf(PdirCompileError)
      expect((error as PdirCompileError).message).toMatch(/停用部件/u)
    }
  })

  it('rejects conflicting numerals and duplicate callout references', () => {
    const twoComponents = registryWith(component('cmp_aaa'), component('cmp_bbb'))
    try {
      compileWith({
        registry: twoComponents,
        numerals: [
          { componentId: 'cmp_aaa', numeral: '1' },
          { componentId: 'cmp_bbb', numeral: '1' },
        ],
        callouts: ['1'],
      })
    } catch (error) {
      expect(error).toBeInstanceOf(PdirCompileError)
      expect((error as PdirCompileError).message).toMatch(/同时分配给/u)
    }

    try {
      compileWith({
        registry: registryWith(component('cmp_aaa')),
        numerals: [
          { componentId: 'cmp_aaa', numeral: '1' },
          { componentId: 'cmp_aaa', numeral: '2' },
        ],
        callouts: ['1'],
      })
    } catch (error) {
      expect(error).toBeInstanceOf(PdirCompileError)
      expect((error as PdirCompileError).message).toMatch(/同时分配了两个标号/u)
    }

    try {
      compileWith({
        registry: registryWith(component('cmp_aaa')),
        numerals: [{ componentId: 'cmp_aaa', numeral: '1' }],
        callouts: ['2'],
      })
    } catch (error) {
      expect(error).toBeInstanceOf(PdirCompileError)
      expect((error as PdirCompileError).message).toMatch(/未分配到指定登记版本/u)
    }

    try {
      compileWith({
        registry: registryWith(component('cmp_aaa')),
        numerals: [{ componentId: 'cmp_aaa', numeral: '1' }],
        callouts: ['1', '1'],
      })
    } catch (error) {
      expect(error).toBeInstanceOf(PdirCompileError)
      expect((error as PdirCompileError).message).toMatch(/被多个件号重复引用/u)
    }

    const duplicateAssignment = compileWith({
      registry: registryWith(component('cmp_aaa')),
      numerals: [
        { componentId: 'cmp_aaa', numeral: '1' },
        { componentId: 'cmp_aaa', numeral: '1' },
      ],
      callouts: ['1'],
    })
    expect(duplicateAssignment.document.components.map(componentEntry => componentEntry.id)).toEqual(['cmp_aaa'])
  })
})

describe('geometry presentation coverage', () => {
  function baseGeometry(): Record<string, unknown> {
    return { figureId: 'fig-1', widthMm: 100, heightMm: 80, elements: [], anchors: [] }
  }

  it('rejects fillRule on non-path shapes and keeps it on path shapes', () => {
    const invalid = baseGeometry()
    invalid['elements'] = [{
      id: 'e1',
      owner: { kind: 'figure', id: 'fig-1' },
      role: 'outline',
      shape: { kind: 'line', from: { xMm: 0, yMm: 0 }, to: { xMm: 1, yMm: 1 } },
      appearance: { stylePointer: '#/l' },
      fillRule: 'evenodd',
    }]
    expect(() => parsePdirGeometryJson(JSON.stringify(invalid)))
      .toThrow(/只有 path 图元可以声明 fillRule/u)

    const valid = baseGeometry()
    valid['elements'] = [{
      id: 'e2',
      owner: { kind: 'figure', id: 'fig-1' },
      role: 'decoration',
      shape: { kind: 'path', d: 'M 0 0 L 1 1' },
      appearance: { stylePointer: '#/d' },
      fillRule: 'evenodd',
    }]
    const parsed = parsePdirGeometryJson(JSON.stringify(valid))
    expect(parsed.elements[0]).toMatchObject({ fillRule: 'evenodd' })
  })
})

describe('projection-sources CAD source coverage', () => {
  function exportFile(localPath?: string): VerifiedCadSource['exportFiles'][number] {
    return {
      source: { ref: 'figure-sources/a.step', sha256: 'a'.repeat(64), mediaType: 'model/step' },
      ...(localPath === undefined ? {} : { localPath }),
    }
  }

  function verified(exportFiles: VerifiedCadSource['exportFiles']): VerifiedCadSource {
    return {
      bundle: {
        schemaVersion: 1,
        evidenceLevel: 'authored',
        provider: { providerId: 'p', adapterVersion: 'v' },
        sourceFiles: [],
        exportFiles: [],
        limitations: [],
      },
      bundleRef: immutableRef('cad_source_bundle', 'a'.repeat(64)),
      exportFiles,
      evidenceLevel: 'authored',
    }
  }

  it('rejects invalid or empty projection inputs and export lists', () => {
    const empty = verified([])
    expect(() => resolveCadSourceProjection(empty, {}, 'test')).toThrow(/model_path/u)
    expect(() => resolveCadSourceProjection(empty, { model_path: '' }, 'test')).toThrow(/model_path/u)
    expect(() => resolveCadSourceProjection(empty, { model_path: 'a.step' }, 'test'))
      .toThrow(/没有可投影的导出模型/u)

    const one = verified([exportFile('/case/figure-sources/a.step')])
    expect(() => resolveCadSourceProjection(one, { model_paths: ['a.step', 'b.step'] }, 'test'))
      .toThrow(/数量不一致/u)
  })

  it('rejects unmaterialized exports, explicit path mismatches and extra explicit paths', () => {
    const unmaterialized = verified([exportFile()])
    expect(() => resolveCadSourceProjection(unmaterialized, { model_path: 'a.step' }, 'test'))
      .toThrow(/尚未物化/u)

    const one = verified([exportFile('/case/figure-sources/a.step')])
    expect(() => resolveCadSourceProjection(one, { model_path: 'a.step' }, 'test', ['/other.step']))
      .toThrow(/不一致/u)
    expect(() => resolveCadSourceProjection(one, { model_path: 'a.step' }, 'test', [
      '/case/figure-sources/a.step',
      '/case/figure-sources/b.step',
    ])).toThrow(/显式投影路径数量/u)

    const resolved = resolveCadSourceProjection(one, { model_path: 'a.step' }, 'test', [
      '/case/figure-sources/a.step',
    ])
    expect(resolved).toEqual({
      resolvedPaths: ['/case/figure-sources/a.step'],
      sources: [one.exportFiles[0]!.source],
    })
    expect(resolveCadSourceProjection(one, { model_path: 'a.step' }, 'test').resolvedPaths)
      .toEqual(['/case/figure-sources/a.step'])
  })
})

describe('source-store binary coverage', () => {
  it('rejects mismatched input bytes and non-missing read errors', async () => {
    const dir = tempDir()
    const bytes = new Uint8Array([1, 2, 3])
    await expect(writeImmutableBytes(join(dir, 'bytes.bin'), bytes, 'f'.repeat(64), '原始字节'))
      .rejects.toMatchObject({ code: 'file_conflict', message: /与期望摘要.*不符/u })
    await expect(writeImmutableBytes(dir, bytes, shaOfBytes(bytes), '原始字节'))
      .rejects.toThrow(/EISDIR|directory/iu)
  })

  it('maps non-missing and non-Error read failures and detects readback mismatches', async () => {
    const dir = tempDir()
    await expect(readImmutableBytes(dir, 'a'.repeat(64)))
      .rejects.toMatchObject({ code: 'tool_execution_failed', message: /不可读/u })

    const missingPath = join(dir, 'fake.bin')
    fsMock.path = missingPath
    fsMock.mode = 'reject-string'
    await expect(readImmutableBytes(missingPath, 'a'.repeat(64)))
      .rejects.toMatchObject({ code: 'tool_execution_failed', message: /plain-read-boom/u })

    const readbackPath = join(dir, 'readback.bin')
    const bytes = new Uint8Array([9, 8, 7])
    fsMock.path = readbackPath
    fsMock.mode = 'tamper-after-write'
    fsMock.count = 0
    await expect(writeImmutableBytes(readbackPath, bytes, shaOfBytes(bytes), '原始字节'))
      .rejects.toMatchObject({ code: 'tool_execution_failed', message: /写入后摘要校验失败/u })
  })
})
