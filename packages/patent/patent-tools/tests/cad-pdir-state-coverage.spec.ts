import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  canonicalJson,
  serializeCadSourceBundle,
  serializeCadStateManifest,
  sha256Hex,
  type CadComponentRegistry,
  type CadSourceScope,
  type CadStateManifest,
  type CaseId,
  type FigureId,
  type PdirSemantic,
  type SourceContentRef,
} from '@deepseek-ai/dsh-patent-core'
import type { Digest, MatterId } from '@deepseek-ai/dsh-patent-case'
import type { CaseToolScope } from '@deepseek-ai/dsh-patent-case-tools'
import { putCadResource } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { PatentToolError } from '../src/error.ts'
import { compilePdir } from '../src/figure/pdir/index.ts'
import {
  createPatentCadSourceFacade,
  type CadObjectResolution,
  type CadObjectResolutionRequest,
  type PatentCadSources,
} from '../src/figure/cad-source-service.ts'
import {
  createLegacyCadByteStore,
  createManagedCadByteStore,
} from '../src/figure/pdir/cad-binary-cas.ts'
import {
  saveCadBindingTable,
} from '../src/figure/pdir/cad-binding-store.ts'
import {
  loadCadComponentRegistry,
  registerCadComponents,
} from '../src/figure/pdir/cad-component-registry-store.ts'
import { preparedCadEvidenceFields } from '../src/figure/pdir/cad-evidence-fields.ts'
import {
  applyCadMappingResolution,
  loadCadMappingResolution,
  parseCadMappingResolutionJson,
  resolveCadMappingSnapshot,
  type CadMappingAnchorCandidate,
  type CadMappingResolution,
  type CadMappingResolutionRow,
} from '../src/figure/pdir/cad-mapping-resolver.ts'
import {
  cadPointerPath,
  publishCadResourcePointer,
  readCadResourcePointer,
  type CadResourcePointer,
} from '../src/figure/pdir/cad-pointer-store.ts'
import { evaluateCadSourceGate } from '../src/figure/pdir/cad-source-gate.ts'
import { mergeCadSourceIntoPdir } from '../src/figure/pdir/cad-source-merge.ts'
import {
  createLegacyCadSourceCasReader,
  loadVerifiedCadSource,
  type CadJsonSourceRef,
  type VerifiedCadSource,
} from '../src/figure/pdir/cad-source-store.ts'
import {
  bindCadStateFigureInput,
  createLegacyCadStateStore,
  createManagedCadStateStore,
  loadVerifiedCadState,
  mergeCadStateIntoPdir,
  persistCadState,
  resolveCadStateProjection,
  type CadStateStore,
  type VerifiedCadState,
} from '../src/figure/pdir/cad-state-store.ts'

const tempDirs: string[] = []

function tempDir(prefix = 'dsh-cad-pdir-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function digestOf(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

type BinaryMedia = 'model/step' | 'model/iges' | 'application/octet-stream'

const PARENT_BYTES: Record<BinaryMedia, Uint8Array> = {
  'model/step': new TextEncoder().encode('ISO-10303-21;\nHEADER; parent;\n'),
  'model/iges': new TextEncoder().encode('IGES parent bytes'),
  'application/octet-stream': new Uint8Array([1, 2, 3, 4]),
}

const DERIVED_BYTES: Record<BinaryMedia, Uint8Array> = {
  'model/step': new TextEncoder().encode('ISO-10303-21;\nHEADER; derived;\n'),
  'model/iges': new TextEncoder().encode('IGES derived bytes'),
  'application/octet-stream': new Uint8Array([5, 6, 7, 8, 9]),
}

const BINARY_FORMAT: Record<BinaryMedia, {
  readonly format: 'STEP' | 'IGES' | 'BREP'
  readonly extension: 'step' | 'iges' | 'brep'
}> = {
  'model/step': { format: 'STEP', extension: 'step' },
  'model/iges': { format: 'IGES', extension: 'iges' },
  'application/octet-stream': { format: 'BREP', extension: 'brep' },
}

async function writeLegacySource(
  caseDir: string,
  scope: CadSourceScope,
  media: BinaryMedia = 'model/step',
): Promise<{
  readonly stored: { readonly ref: string; readonly sha256: string }
  readonly bundleRef: SourceContentRef
}> {
  const info = BINARY_FORMAT[media]
  const bytes = PARENT_BYTES[media]
  const store = createLegacyCadByteStore(caseDir)
  const stored = await store.put(bytes, { format: info.format, mediaType: media })
  const bundle = {
    schemaVersion: 1 as const,
    evidenceLevel: 'export-only' as const,
    scope,
    provider: { providerId: 'fixture', adapterVersion: '1' },
    sourceFiles: [],
    exportFiles: [{
      format: info.format,
      unit: 'mm' as const,
      options: {},
      content: { ref: stored.ref, sha256: stored.sha256, mediaType: media },
    }],
    limitations: ['fixture limitation'],
  }
  const text = serializeCadSourceBundle(bundle)
  const meta = await putCadResource(caseDir, scope, 'cad_source_bundle', text)
  return {
    stored,
    bundleRef: { ref: meta.ref, sha256: meta.digest, mediaType: 'application/json' },
  }
}

function makeManifest(
  scope: CadSourceScope,
  bundleRef: SourceContentRef,
  bytes: Uint8Array,
  media: BinaryMedia = 'model/step',
): CadStateManifest {
  const sha256 = digestOf(bytes)
  const { extension } = BINARY_FORMAT[media]
  return {
    schemaVersion: 1,
    scope,
    stateType: 'working',
    authorParameters: { joint: 1 },
    parentBundle: bundleRef,
    provider: { providerId: 'fixture-cad', adapterVersion: '2' },
    derivedExport: {
      ref: `figure-sources/${sha256}.${extension}`,
      sha256,
      mediaType: media,
    },
  }
}

function stubStore(
  scope: CadSourceScope,
  overrides: Partial<Omit<CadStateStore, 'scope'>>,
): CadStateStore {
  return {
    scope,
    readResource: () => Promise.reject(new Error('readResource not stubbed')),
    readBytes: () => Promise.reject(new Error('readBytes not stubbed')),
    putBytes: () => Promise.reject(new Error('putBytes not stubbed')),
    putManifest: () => Promise.reject(new Error('putManifest not stubbed')),
    ...overrides,
  }
}

async function stateFixture(derivedMedia: BinaryMedia = 'model/step'): Promise<{
  readonly caseDir: string
  readonly scope: CadSourceScope
  readonly bundleRef: SourceContentRef
  readonly derivedBytes: Uint8Array
  readonly manifest: CadStateManifest
}> {
  const caseDir = tempDir()
  const scope: CadSourceScope = { scopeType: 'case', caseId: 'case-state' }
  const source = await writeLegacySource(caseDir, scope, 'model/step')
  const derivedBytes = DERIVED_BYTES[derivedMedia]
  const manifest = makeManifest(scope, source.bundleRef, derivedBytes, derivedMedia)
  return { caseDir, scope, bundleRef: source.bundleRef, derivedBytes, manifest }
}

async function persistedStateFixture(): Promise<{
  readonly caseDir: string
  readonly scope: CadSourceScope
  readonly manifest: CadStateManifest
  readonly derivedBytes: Uint8Array
  readonly ref: CadJsonSourceRef
  readonly verifiedSource: VerifiedCadSource
}> {
  const caseDir = tempDir()
  const scope: CadSourceScope = { scopeType: 'case', caseId: 'case-load' }
  const source = await writeLegacySource(caseDir, scope, 'model/step')
  const derivedBytes = DERIVED_BYTES['model/step']
  const manifest = makeManifest(scope, source.bundleRef, derivedBytes, 'model/step')
  const persisted = await persistCadState({ caseDir, scope, manifest, derivedBytes })
  const verifiedSource = await loadVerifiedCadSource(
    createLegacyCadSourceCasReader(caseDir, scope),
    source.bundleRef.ref,
    source.bundleRef.sha256,
  )
  return { caseDir, scope, manifest, derivedBytes, ref: persisted.ref, verifiedSource }
}

const STATE_SCOPE: CadSourceScope = { scopeType: 'case', caseId: 'case-state' }
const DUMMY_BUNDLE_REF: SourceContentRef = {
  ref: `cad_source_bundle@${'a'.repeat(64)}`,
  sha256: 'a'.repeat(64),
  mediaType: 'application/json',
}
const STATE_MANIFEST = makeManifest(STATE_SCOPE, DUMMY_BUNDLE_REF, DERIVED_BYTES['model/step'], 'model/step')
const STATE_REF: CadJsonSourceRef = {
  ref: `cad_state_manifest@${'b'.repeat(64)}`,
  sha256: 'b'.repeat(64),
  mediaType: 'application/json',
}

function verifiedStateWithLocalPath(localPath: string | null): VerifiedCadState {
  const base: VerifiedCadState = {
    manifest: STATE_MANIFEST,
    ref: STATE_REF,
    derivedExport: STATE_MANIFEST.derivedExport,
  }
  return localPath === null ? base : { ...base, localPath }
}

function resolutionRowFor(
  componentId: string,
  status: CadMappingResolutionRow['status'] = 'resolved',
  overrides: Partial<CadMappingResolutionRow> = {},
): CadMappingResolutionRow {
  const anchors: readonly CadMappingAnchorCandidate[] = status === 'resolved'
    ? [{ ruleId: 'primary', point3d: [0, 0, 0], model: 0 }]
    : []
  return {
    componentId,
    providerId: 'cad-studio',
    cadObject: `cad-studio://fixture/${componentId}`,
    status,
    anchors,
    ...(status === 'resolved' ? { selected: anchors[0] as CadMappingAnchorCandidate } : {}),
    ...overrides,
  }
}

describe('preparedCadEvidenceFields', () => {
  it('omits absent optional CAD source fields and keeps present ones', () => {
    expect(preparedCadEvidenceFields({ sourceIntegrity: 'not_assessed' })).toEqual({
      sourceIntegrity: 'not_assessed',
    })
    const cadSourceRef: CadJsonSourceRef = {
      ref: `cad_source_bundle@${'1'.repeat(64)}`,
      sha256: '1'.repeat(64),
      mediaType: 'application/json',
    }
    const cadStateRef: CadJsonSourceRef = {
      ref: `cad_state_manifest@${'2'.repeat(64)}`,
      sha256: '2'.repeat(64),
      mediaType: 'application/json',
    }
    expect(preparedCadEvidenceFields({
      sourceIntegrity: 'verified',
      evidenceLevel: 'export-only',
      cadSourceRef,
      cadStateRef,
      cadStateType: 'exploded',
    })).toEqual({
      sourceIntegrity: 'verified',
      evidenceLevel: 'export-only',
      cadSourceRef,
      cadStateRef,
      cadStateType: 'exploded',
    })
  })
})

describe('evaluateCadSourceGate', () => {
  it('blocks failed integrity in every gate mode', () => {
    for (const gate of ['off', 'warning', 'error'] as const) {
      expect(evaluateCadSourceGate({
        gate,
        sourceIntegrity: 'failed',
        evidenceLevel: 'authored',
      })).toEqual([{
        severity: 'blocking',
        message: expect.stringContaining('完整性失败') as string,
      }])
    }
  })

  it('returns no findings for not_assessed integrity', () => {
    expect(evaluateCadSourceGate({
      gate: 'error',
      sourceIntegrity: 'not_assessed',
      evidenceLevel: 'export-only',
      limitations: ['ignored'],
    })).toEqual([])
  })

  it('blocks verified sources without evidenceLevel', () => {
    expect(evaluateCadSourceGate({ gate: 'off', sourceIntegrity: 'verified' })).toEqual([{
      severity: 'blocking',
      message: expect.stringContaining('缺少 evidenceLevel') as string,
    }])
  })

  it('reports limitations as warnings and applies export-only gate modes', () => {
    expect(evaluateCadSourceGate({
      gate: 'error',
      sourceIntegrity: 'verified',
      evidenceLevel: 'authored',
    })).toEqual([])
    expect(evaluateCadSourceGate({
      gate: 'error',
      sourceIntegrity: 'verified',
      evidenceLevel: 'authored',
      limitations: ['单视图', '无装配约束'],
    })).toEqual([
      { severity: 'warning', message: 'CAD 来源限制：单视图' },
      { severity: 'warning', message: 'CAD 来源限制：无装配约束' },
    ])
    expect(evaluateCadSourceGate({
      gate: 'off',
      sourceIntegrity: 'verified',
      evidenceLevel: 'export-only',
    })).toEqual([])
    expect(evaluateCadSourceGate({
      gate: 'warning',
      sourceIntegrity: 'verified',
      evidenceLevel: 'export-only',
    })).toEqual([{
      severity: 'warning',
      message: expect.stringContaining('export-only') as string,
    }])
    expect(evaluateCadSourceGate({
      gate: 'warning',
      sourceIntegrity: 'verified',
      evidenceLevel: 'export-only',
      limitations: ['仅导出'],
    })).toEqual([
      { severity: 'warning', message: 'CAD 来源限制：仅导出' },
      { severity: 'warning', message: expect.stringContaining('export-only') as string },
    ])
    expect(evaluateCadSourceGate({
      gate: 'error',
      sourceIntegrity: 'verified',
      evidenceLevel: 'export-only',
    })).toEqual([{
      severity: 'blocking',
      message: expect.stringContaining('export-only') as string,
    }])
  })
})

describe('mergeCadSourceIntoPdir', () => {
  const bundleRef: SourceContentRef = {
    ref: `cad_source_bundle@${'f'.repeat(64)}`,
    sha256: 'f'.repeat(64),
    mediaType: 'application/json',
  }
  const step = (digit: string): SourceContentRef => {
    const sha = digit.repeat(64)
    return { ref: `figure-sources/${sha}.step`, sha256: sha, mediaType: 'model/step' }
  }
  const verified = (exports: readonly SourceContentRef[]): VerifiedCadSource => ({
    bundle: {
      schemaVersion: 1,
      evidenceLevel: 'authored',
      provider: { providerId: 'fixture', adapterVersion: '1' },
      sourceFiles: [],
      exportFiles: [],
      limitations: [],
    },
    bundleRef,
    exportFiles: exports.map(source => ({ source })),
    evidenceLevel: 'authored',
  })

  function pdirInput(input: Readonly<Record<string, JsonValue>>): PdirSemantic {
    return compilePdir({
      caseId: 'case-merge' as CaseId,
      applicationType: 'invention',
      figures: [{
        figureId: 'fig-merge' as FigureId,
        figureNumber: 1,
        typeId: 'mechanical.structure',
        input,
      }],
    })
  }

  it('rejects a figure id that is absent from the PDIR', () => {
    const base = pdirInput({ model_path: 'models/part.step', views: ['front', 'top'] })
    expect(() => mergeCadSourceIntoPdir(base, 'fig-absent' as FigureId, verified([step('1')])))
      .toThrow(/PDIR 中没有图 fig-absent/u)
  })

  it('leaves other figures untouched and records additional sources', () => {
    const base = compilePdir({
      caseId: 'case-merge' as CaseId,
      applicationType: 'invention',
      figures: [
        {
          figureId: 'fig-a' as FigureId,
          figureNumber: 1,
          typeId: 'mechanical.structure',
          input: { model_path: 'models/a.step', views: ['front'] },
        },
        {
          figureId: 'fig-b' as FigureId,
          figureNumber: 2,
          typeId: 'mechanical.structure',
          input: { model_path: 'models/b.step', views: ['front'] },
        },
      ],
    })
    const additional: SourceContentRef = {
      ref: `cad_component_registry@${'9'.repeat(64)}`,
      sha256: '9'.repeat(64),
      mediaType: 'application/json',
    }
    const merged = mergeCadSourceIntoPdir(
      base,
      'fig-b' as FigureId,
      verified([step('1')]),
      [additional],
    )
    expect(merged.figures[0]).toBe(base.figures[0])
    expect(merged.figures[1]?.views.every(view => view.sourceContent?.ref === step('1').ref)).toBe(true)
    expect(merged.document.sources).toEqual(expect.arrayContaining([bundleRef, step('1'), additional]))
  })

  it('allows an identical view source and rejects every differing field', () => {
    const base = pdirInput({ model_path: 'models/part.step', views: ['front', 'top'] })
    const baseFigure = base.figures[0]
    if (baseFigure === undefined || baseFigure.views.length === 0) {
      throw new Error('expected compiled structure views')
    }
    const withViewSource = (sourceContent: SourceContentRef): PdirSemantic => ({
      ...base,
      figures: base.figures.map(figure => ({
        ...figure,
        views: figure.views.map(view => ({ ...view, sourceContent })),
      })),
    })
    const matching = withViewSource(step('1'))
    const merged = mergeCadSourceIntoPdir(matching, 'fig-merge' as FigureId, verified([step('1')]))
    expect(merged.figures[0]?.views.every(view => view.sourceContent?.ref === step('1').ref)).toBe(true)

    expect(() => mergeCadSourceIntoPdir(
      withViewSource(step('2')),
      'fig-merge' as FigureId,
      verified([step('1')]),
    )).toThrow(/已有不同来源内容/u)
    expect(() => mergeCadSourceIntoPdir(
      withViewSource({ ref: step('1').ref, sha256: 'e'.repeat(64), mediaType: 'model/step' }),
      'fig-merge' as FigureId,
      verified([step('1')]),
    )).toThrow(/已有不同来源内容/u)
    expect(() => mergeCadSourceIntoPdir(
      withViewSource({ ref: step('1').ref, sha256: step('1').sha256, mediaType: 'application/json' }),
      'fig-merge' as FigureId,
      verified([step('1')]),
    )).toThrow(/已有不同来源内容/u)
  })
})

describe('cad-binary-cas error paths', () => {
  it('maps a legacy path escape to path_not_allowed', () => {
    const caseDir = tempDir()
    const outside = tempDir()
    symlinkSync(outside, join(caseDir, 'figure-sources'), 'dir')
    expect(() => createLegacyCadByteStore(caseDir)).toThrow(/CAD 二进制来源目录/u)
  })

  it('rejects managed put receipts whose digest or byte length disagree', async () => {
    const bytes = new Uint8Array([1, 2, 3])
    const sha = digestOf(bytes)
    const digestMismatch: Pick<CaseToolScope, 'putObject' | 'readObject'> = {
      putObject: () => Promise.resolve({
        digest: `sha256:${'0'.repeat(64)}` as Digest,
        byteLength: bytes.byteLength,
      }),
      readObject: () => Promise.reject(new Error('unexpected read')),
    }
    await expect(createManagedCadByteStore(digestMismatch).put(bytes, {
      format: 'BREP',
      mediaType: 'application/octet-stream',
    })).rejects.toMatchObject({ code: 'tool_execution_failed' })

    const lengthMismatch: Pick<CaseToolScope, 'putObject' | 'readObject'> = {
      putObject: () => Promise.resolve({
        digest: `sha256:${sha}` as Digest,
        byteLength: bytes.byteLength + 1,
      }),
      readObject: () => Promise.reject(new Error('unexpected read')),
    }
    await expect(createManagedCadByteStore(lengthMismatch).put(bytes, {
      format: 'BREP',
      mediaType: 'application/octet-stream',
    })).rejects.toMatchObject({ code: 'tool_execution_failed' })
  })

  it('rejects managed read results whose digest or bytes disagree', async () => {
    const bytes = new Uint8Array([1, 2, 3])
    const sha = digestOf(bytes)
    const ref = `sha256:${sha}`
    const digestMismatch: Pick<CaseToolScope, 'putObject' | 'readObject'> = {
      putObject: () => Promise.reject(new Error('unexpected write')),
      readObject: () => Promise.resolve({
        matterId: 'matter-1' as MatterId,
        digest: `sha256:${'0'.repeat(64)}` as Digest,
        byteLength: bytes.byteLength,
        bytes,
      }),
    }
    await expect(createManagedCadByteStore(digestMismatch).read(ref))
      .rejects.toMatchObject({ code: 'tool_execution_failed' })

    const bytesMismatch: Pick<CaseToolScope, 'putObject' | 'readObject'> = {
      putObject: () => Promise.reject(new Error('unexpected write')),
      readObject: () => Promise.resolve({
        matterId: 'matter-1' as MatterId,
        digest: ref as Digest,
        byteLength: 4,
        bytes: new Uint8Array([9, 9, 9, 9]),
      }),
    }
    await expect(createManagedCadByteStore(bytesMismatch).read(ref))
      .rejects.toMatchObject({ code: 'tool_execution_failed' })
  })
})

describe('cad-pointer-store', () => {
  const scope: CadSourceScope = { scopeType: 'case', caseId: 'case-pointer' }
  const pointerFor = (
    resource: CadResourcePointer['resource'],
    digit: string,
  ): CadResourcePointer => {
    const sha256 = digit.repeat(64)
    return {
      version: 1,
      resource,
      scope,
      ref: `${resource}@${sha256}`,
      sha256,
      updatedAt: '2026-12-26T00:00:00.000Z',
    }
  }
  const pointerRecord = (): Record<string, unknown> => ({
    version: 1,
    resource: 'cad_component_registry',
    scope: { scopeType: 'case', caseId: 'case-pointer' },
    ref: `cad_component_registry@${'a'.repeat(64)}`,
    sha256: 'a'.repeat(64),
    updatedAt: '2026-12-26T00:00:00.000Z',
  })
  const writeJson = (path: string, value: unknown): void => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify(value), 'utf8')
  }

  it('builds resource-specific paths under the case directory', () => {
    const caseDir = tempDir()
    const registryPath = cadPointerPath(caseDir, scope, 'cad_component_registry')
    const bindingPath = cadPointerPath(caseDir, scope, 'cad_binding_table')
    expect(registryPath).toContain(join(caseDir, 'cad-components', 'current'))
    expect(registryPath.endsWith('.json')).toBe(true)
    expect(bindingPath).toContain(join(caseDir, 'cad-bindings', 'current'))
    expect(registryPath).not.toBe(bindingPath)
  })

  it('returns undefined for a missing pointer file and rounds trips a valid pointer', async () => {
    const caseDir = tempDir()
    const missing = cadPointerPath(caseDir, scope, 'cad_component_registry')
    await expect(readCadResourcePointer(missing, 'cad_component_registry', scope)).resolves.toBeUndefined()

    const pointer = pointerFor('cad_binding_table', 'b')
    const path = cadPointerPath(caseDir, scope, 'cad_binding_table')
    writeJson(path, pointer)
    await expect(readCadResourcePointer(path, 'cad_binding_table', scope)).resolves.toEqual(pointer)
  })

  it('maps unreadable files to tool_execution_failed', async () => {
    const caseDir = tempDir()
    const blocker = join(caseDir, 'blocker')
    writeFileSync(blocker, 'file', 'utf8')
    await expect(readCadResourcePointer(join(blocker, 'pointer.json'), 'cad_component_registry', scope))
      .rejects.toMatchObject({ code: 'tool_execution_failed', message: expect.stringContaining('不可读') as string })
  })

  it('rejects malformed JSON and every invalid pointer field', async () => {
    const caseDir = tempDir()
    const path = join(caseDir, 'pointer.json')
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, 'not-json', 'utf8')
    await expect(readCadResourcePointer(path, 'cad_component_registry', scope))
      .rejects.toMatchObject({ code: 'tool_execution_failed', message: expect.stringContaining('不是合法 JSON') as string })

    writeFileSync(path, '[]', 'utf8')
    await expect(readCadResourcePointer(path, 'cad_component_registry', scope))
      .rejects.toMatchObject({ code: 'tool_execution_failed', message: expect.stringContaining('必须是对象') as string })

    const withRef = (patch: Record<string, unknown>): Record<string, unknown> => ({
      ...pointerRecord(),
      ...patch,
    })
    const cases: readonly Record<string, unknown>[] = [
      withRef({ version: 2 }),
      withRef({ resource: 'cad_other' }),
      withRef({ scope: [] }),
      withRef({ ref: 5 }),
      withRef({ sha256: 5 }),
      withRef({ sha256: 'xyz' }),
      withRef({ ref: `cad_component_registry@${'c'.repeat(64)}` }),
      withRef({ updatedAt: 5 }),
      withRef({ updatedAt: '   ' }),
    ]
    for (const record of cases) {
      writeJson(path, record)
      await expect(readCadResourcePointer(path, 'cad_component_registry', scope))
        .rejects.toMatchObject({ code: 'tool_execution_failed', message: expect.stringContaining('字段不合法') as string })
    }
  })

  it('rejects resource or scope mismatches with path_not_allowed', async () => {
    const caseDir = tempDir()
    const path = join(caseDir, 'pointer.json')
    writeJson(path, pointerFor('cad_component_registry', 'a'))
    await expect(readCadResourcePointer(path, 'cad_binding_table', scope))
      .rejects.toMatchObject({ code: 'path_not_allowed', message: expect.stringContaining('作用域或资源不匹配') as string })
    const otherScope: CadSourceScope = { scopeType: 'case', caseId: 'case-other' }
    await expect(readCadResourcePointer(path, 'cad_component_registry', otherScope))
      .rejects.toMatchObject({ code: 'path_not_allowed', message: expect.stringContaining('作用域或资源不匹配') as string })
  })

  it('publishes once, returns idempotently and rejects stale bases', async () => {
    const caseDir = tempDir()
    const path = cadPointerPath(caseDir, scope, 'cad_component_registry')
    const first = pointerFor('cad_component_registry', 'a')
    await publishCadResourcePointer(path, first, undefined)
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(first)
    await publishCadResourcePointer(path, first, first.ref)

    const second = pointerFor('cad_component_registry', 'b')
    await expect(publishCadResourcePointer(path, second, undefined))
      .rejects.toMatchObject({
        code: 'file_conflict',
        message: expect.stringContaining('基线 无') as string,
        details: expect.objectContaining({ expectedBaseRef: null, actualRef: first.ref }) as Record<string, unknown>,
      })
    await expect(publishCadResourcePointer(path, second, pointerFor('cad_component_registry', 'c').ref))
      .rejects.toMatchObject({
        code: 'file_conflict',
        message: expect.stringContaining(first.ref) as string,
        details: expect.objectContaining({
          expectedBaseRef: pointerFor('cad_component_registry', 'c').ref,
          actualRef: first.ref,
        }) as Record<string, unknown>,
      })
    await publishCadResourcePointer(path, second, first.ref)
    await expect(readCadResourcePointer(path, 'cad_component_registry', scope)).resolves.toEqual(second)
  })

  it('rejects a first publish whose expected base is already set', async () => {
    const caseDir = tempDir()
    const path = cadPointerPath(caseDir, scope, 'cad_component_registry')
    const pointer = pointerFor('cad_component_registry', 'a')
    const base = pointerFor('cad_component_registry', 'b').ref
    await expect(publishCadResourcePointer(path, pointer, base))
      .rejects.toMatchObject({
        code: 'file_conflict',
        message: expect.stringContaining('当前 无') as string,
        details: expect.objectContaining({ expectedBaseRef: base, actualRef: null }) as Record<string, unknown>,
      })
  })

  it('maps lock contention to file_conflict and rethrows other errors', async () => {
    const caseDir = tempDir()
    const lockedPath = cadPointerPath(caseDir, scope, 'cad_component_registry')
    mkdirSync(dirname(lockedPath), { recursive: true })
    writeFileSync(`${lockedPath}.lock`, `${process.pid}\n`, 'utf8')
    await expect(publishCadResourcePointer(
      lockedPath,
      pointerFor('cad_component_registry', 'a'),
      undefined,
    )).rejects.toMatchObject({ code: 'file_conflict', message: expect.stringContaining('正在被其他操作写入') as string })

    const corruptPath = cadPointerPath(caseDir, scope, 'cad_binding_table')
    mkdirSync(dirname(corruptPath), { recursive: true })
    writeFileSync(corruptPath, 'not-json', 'utf8')
    await expect(publishCadResourcePointer(
      corruptPath,
      pointerFor('cad_binding_table', 'a'),
      undefined,
    )).rejects.toMatchObject({ code: 'tool_execution_failed', message: expect.stringContaining('不是合法 JSON') as string })
  })
})

describe('cad-state-store persistence error paths', () => {
  it('persists and reloads every supported derived media type', async () => {
    for (const media of ['model/step', 'model/iges', 'application/octet-stream'] as const) {
      const { caseDir, scope, derivedBytes, manifest } = await stateFixture(media)
      const persisted = await persistCadState({ caseDir, scope, manifest, derivedBytes })
      expect(persisted.derivedExport).toEqual(manifest.derivedExport)
      const loaded = await loadVerifiedCadState({ caseDir, scope, ref: persisted.ref })
      expect(loaded.manifest).toEqual(manifest)
      expect(loaded.localPath).toBe(join(caseDir, manifest.derivedExport.ref))
    }
  })

  it('rejects manifests that fail serialization with Error and non-Error reasons', async () => {
    const { caseDir, scope, derivedBytes, manifest } = await stateFixture()
    const invalidManifest: CadStateManifest = {
      ...manifest,
      scope: { scopeType: 'case', caseId: '' },
    }
    await expect(persistCadState({ caseDir, scope, manifest: invalidManifest, derivedBytes }))
      .rejects.toMatchObject({ code: 'invalid_tool_input' })

    const throwingManifest: CadStateManifest = {
      ...manifest,
      get stateType(): CadStateManifest['stateType'] {
        throw 'raw serialize failure'
      },
    }
    await expect(persistCadState({ caseDir, scope, manifest: throwingManifest, derivedBytes }))
      .rejects.toMatchObject({
        code: 'invalid_tool_input',
        message: expect.stringContaining('raw serialize failure') as string,
      })
  })

  it('rejects mismatched manifest scope, store scope, derived digest and CAS echo', async () => {
    const { caseDir, scope, derivedBytes, manifest } = await stateFixture()
    const otherScope: CadSourceScope = { scopeType: 'case', caseId: 'case-other' }
    await expect(persistCadState({
      caseDir,
      scope,
      manifest: { ...manifest, scope: otherScope },
      derivedBytes,
    })).rejects.toMatchObject({ code: 'invalid_tool_input', message: expect.stringContaining('作用域与当前写入作用域不符') as string })

    await expect(persistCadState({
      caseDir,
      scope,
      manifest,
      derivedBytes,
      store: stubStore(otherScope, {}),
    })).rejects.toMatchObject({ code: 'invalid_tool_input', message: expect.stringContaining('存储端口的作用域') as string })

    const wrongSha = '0'.repeat(64)
    await expect(persistCadState({
      caseDir,
      scope,
      manifest: {
        ...manifest,
        derivedExport: {
          ref: `figure-sources/${wrongSha}.step`,
          sha256: wrongSha,
          mediaType: 'model/step',
        },
      },
      derivedBytes,
    })).rejects.toMatchObject({ code: 'file_conflict', message: expect.stringContaining('派生模型实际摘要') as string })

    const base = createLegacyCadStateStore(caseDir, scope)
    await expect(persistCadState({
      caseDir,
      scope,
      manifest,
      derivedBytes,
      store: {
        ...base,
        putBytes: () => Promise.resolve({
          ref: manifest.derivedExport.ref,
          sha256: '1'.repeat(64),
        }),
      },
    })).rejects.toMatchObject({ code: 'file_conflict', message: expect.stringContaining('CAS 引用') as string })

    await expect(persistCadState({
      caseDir,
      scope,
      manifest,
      derivedBytes,
      store: {
        ...base,
        putBytes: () => Promise.resolve({
          ref: `figure-sources/${manifest.derivedExport.sha256}.iges`,
          sha256: manifest.derivedExport.sha256,
        }),
      },
    })).rejects.toMatchObject({ code: 'file_conflict', message: expect.stringContaining('CAS 引用') as string })
  })

  it('rethrows PatentToolError and wraps plain errors from parent verification', async () => {
    const { caseDir, scope, derivedBytes, manifest } = await stateFixture()
    const base = createLegacyCadStateStore(caseDir, scope)
    const patentFailure = {
      ...base,
      readResource: () => Promise.reject(new PatentToolError('tool_execution_failed', 'parent patent error')),
    }
    await expect(persistCadState({
      caseDir,
      scope,
      manifest,
      derivedBytes,
      store: patentFailure,
    })).rejects.toMatchObject({ code: 'tool_execution_failed', message: 'parent patent error' })

    const plainFailure = {
      ...base,
      readResource: () => Promise.reject(new Error('parent plain error')),
    }
    await expect(persistCadState({
      caseDir,
      scope,
      manifest,
      derivedBytes,
      store: plainFailure,
    })).rejects.toMatchObject({
      code: 'file_conflict',
      message: expect.stringContaining('父来源无法通过离线核验：parent plain error') as string,
    })

    const rawFailure = {
      ...base,
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- drives the non-Error rejection branch
      readResource: () => Promise.reject('parent raw error'),
    }
    await expect(persistCadState({
      caseDir,
      scope,
      manifest,
      derivedBytes,
      store: rawFailure,
    })).rejects.toMatchObject({
      code: 'file_conflict',
      message: expect.stringContaining('parent raw error') as string,
    })
  })

  it('rethrows PatentToolError and wraps other failures from byte storage', async () => {
    const { caseDir, scope, derivedBytes, manifest } = await stateFixture()
    const base = createLegacyCadStateStore(caseDir, scope)
    await expect(persistCadState({
      caseDir,
      scope,
      manifest,
      derivedBytes,
      store: {
        ...base,
        putBytes: () => Promise.reject(new PatentToolError('tool_execution_failed', 'put patent error')),
      },
    })).rejects.toMatchObject({ code: 'tool_execution_failed', message: 'put patent error' })

    await expect(persistCadState({
      caseDir,
      scope,
      manifest,
      derivedBytes,
      store: {
        ...base,
        putBytes: () => Promise.reject(new Error('put plain error')),
      },
    })).rejects.toMatchObject({
      code: 'tool_execution_failed',
      message: expect.stringContaining('put plain error') as string,
    })

    await expect(persistCadState({
      caseDir,
      scope,
      manifest,
      derivedBytes,
      store: {
        ...base,
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- drives the non-Error rejection branch
        putBytes: () => Promise.reject('put raw error'),
      },
    })).rejects.toMatchObject({
      code: 'tool_execution_failed',
      message: expect.stringContaining('put raw error') as string,
    })
  })

  it('wraps manifest write failures and rejects manifest echo mismatches', async () => {
    const { caseDir, scope, derivedBytes, manifest } = await stateFixture()
    const base = createLegacyCadStateStore(caseDir, scope)
    await expect(persistCadState({
      caseDir,
      scope,
      manifest,
      derivedBytes,
      store: {
        ...base,
        putManifest: () => Promise.reject(new Error('manifest plain error')),
      },
    })).rejects.toMatchObject({
      code: 'tool_execution_failed',
      message: expect.stringContaining('manifest plain error') as string,
    })
    await expect(persistCadState({
      caseDir,
      scope,
      manifest,
      derivedBytes,
      store: {
        ...base,
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- drives the non-Error rejection branch
        putManifest: () => Promise.reject('manifest raw error'),
      },
    })).rejects.toMatchObject({
      code: 'tool_execution_failed',
      message: expect.stringContaining('manifest raw error') as string,
    })

    const manifestSha = sha256Hex(serializeCadStateManifest(manifest))
    await expect(persistCadState({
      caseDir,
      scope,
      manifest,
      derivedBytes,
      store: {
        ...base,
        putManifest: () => Promise.resolve({
          ref: `cad_state_manifest@${manifestSha}`,
          digest: '2'.repeat(64),
        }),
      },
    })).rejects.toMatchObject({ code: 'file_conflict', message: expect.stringContaining('写入回执') as string })

    await expect(persistCadState({
      caseDir,
      scope,
      manifest,
      derivedBytes,
      store: {
        ...base,
        putManifest: () => Promise.resolve({
          ref: 'cad_state_manifest@wrong',
          digest: manifestSha,
        }),
      },
    })).rejects.toMatchObject({ code: 'file_conflict', message: expect.stringContaining('写入回执') as string })
  })

  it('rethrows PatentToolError and wraps other failures from candidate commit', async () => {
    const { caseDir, scope, derivedBytes, manifest } = await stateFixture()
    const base = createLegacyCadStateStore(caseDir, scope)
    await expect(persistCadState({
      caseDir,
      scope,
      manifest,
      derivedBytes,
      store: {
        ...base,
        commit: () => Promise.reject(new PatentToolError('tool_execution_failed', 'commit patent error')),
      },
    })).rejects.toMatchObject({ code: 'tool_execution_failed', message: 'commit patent error' })

    await expect(persistCadState({
      caseDir,
      scope,
      manifest,
      derivedBytes,
      store: {
        ...base,
        commit: () => Promise.reject(new Error('commit plain error')),
      },
    })).rejects.toMatchObject({
      code: 'tool_execution_failed',
      message: expect.stringContaining('commit plain error') as string,
    })

    await expect(persistCadState({
      caseDir,
      scope,
      manifest,
      derivedBytes,
      store: {
        ...base,
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- drives the non-Error rejection branch
        commit: () => Promise.reject('commit raw error'),
      },
    })).rejects.toMatchObject({
      code: 'tool_execution_failed',
      message: expect.stringContaining('commit raw error') as string,
    })
  })

  it('skips candidate registration when a managed store has no pending objects', async () => {
    const managedScope: Pick<CaseToolScope, 'putObject' | 'readObject' | 'registerCandidate'> = {
      putObject: () => Promise.reject(new Error('unexpected putObject')),
      readObject: () => Promise.reject(new Error('unexpected readObject')),
      registerCandidate: () => Promise.reject(new Error('unexpected registerCandidate')),
    }
    const store = createManagedCadStateStore(managedScope, STATE_SCOPE)
    expect(Object.hasOwn(store, 'localPath')).toBe(false)
    await expect(store.commit?.()).resolves.toBeUndefined()
  })
})

describe('cad-state-store verification and projection', () => {
  it('rejects a store scope mismatch and read failures with structured errors', async () => {
    const { caseDir, scope, ref } = await persistedStateFixture()
    const otherScope: CadSourceScope = { scopeType: 'case', caseId: 'case-other' }
    await expect(loadVerifiedCadState({
      caseDir,
      scope,
      ref,
      store: stubStore(otherScope, {}),
    })).rejects.toMatchObject({ code: 'invalid_tool_input', message: expect.stringContaining('读取请求不符') as string })

    await expect(loadVerifiedCadState({
      caseDir,
      scope,
      ref,
      store: stubStore(scope, {
        readResource: () => Promise.reject(new Error('manifest read exploded')),
      }),
    })).rejects.toMatchObject({
      code: 'file_not_found',
      message: expect.stringContaining('manifest read exploded') as string,
    })

    await expect(loadVerifiedCadState({
      caseDir,
      scope,
      ref,
      store: stubStore(scope, {
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- drives the non-Error rejection branch
        readResource: () => Promise.reject('manifest raw failure'),
      }),
    })).rejects.toMatchObject({
      code: 'file_not_found',
      message: expect.stringContaining('manifest raw failure') as string,
    })
  })

  it('rejects manifest digest mismatches, parse errors and non-Error parse throws', async () => {
    const { caseDir, scope, ref } = await persistedStateFixture()
    await expect(loadVerifiedCadState({
      caseDir,
      scope,
      ref,
      store: stubStore(scope, {
        readResource: () => Promise.resolve('different text'),
      }),
    })).rejects.toMatchObject({ code: 'file_conflict', message: expect.stringContaining('正文摘要与引用不符') as string })

    const invalidText = 'not valid json'
    const invalidSha = digestOf(invalidText)
    const invalidRef: CadJsonSourceRef = {
      ref: `cad_state_manifest@${invalidSha}`,
      sha256: invalidSha,
      mediaType: 'application/json',
    }
    await expect(loadVerifiedCadState({
      caseDir,
      scope,
      ref: invalidRef,
      store: stubStore(scope, {
        readResource: () => Promise.resolve(invalidText),
      }),
    })).rejects.toMatchObject({ code: 'invalid_tool_input', message: expect.stringContaining('不是合法 JSON') as string })

    const manifestText = serializeCadStateManifest(
      makeManifest(scope, DUMMY_BUNDLE_REF, DERIVED_BYTES['model/step'], 'model/step'),
    )
    const manifestSha = digestOf(manifestText)
    const validRef: CadJsonSourceRef = {
      ref: `cad_state_manifest@${manifestSha}`,
      sha256: manifestSha,
      mediaType: 'application/json',
    }
    const spy = vi.spyOn(JSON, 'parse').mockImplementationOnce(() => ({
      get schemaVersion(): never {
        throw 'raw manifest parse failure'
      },
    }))
    try {
      await expect(loadVerifiedCadState({
        caseDir,
        scope,
        ref: validRef,
        store: stubStore(scope, {
          readResource: () => Promise.resolve(manifestText),
        }),
      })).rejects.toMatchObject({
        code: 'invalid_tool_input',
        message: expect.stringContaining('raw manifest parse failure') as string,
      })
    } finally {
      spy.mockRestore()
    }
  })

  it('rejects a manifest scope that differs from the request scope', async () => {
    const { caseDir, scope, source } = await (async () => {
      const caseDir = tempDir()
      const scope: CadSourceScope = { scopeType: 'case', caseId: 'case-load' }
      const source = await writeLegacySource(caseDir, scope, 'model/step')
      return { caseDir, scope, source }
    })()
    const otherScope: CadSourceScope = { scopeType: 'case', caseId: 'case-other' }
    const otherManifest = makeManifest(otherScope, source.bundleRef, DERIVED_BYTES['model/step'], 'model/step')
    const otherText = serializeCadStateManifest(otherManifest)
    const otherSha = digestOf(otherText)
    const otherRef: CadJsonSourceRef = {
      ref: `cad_state_manifest@${otherSha}`,
      sha256: otherSha,
      mediaType: 'application/json',
    }
    await expect(loadVerifiedCadState({
      caseDir,
      scope,
      ref: otherRef,
      store: stubStore(scope, {
        readResource: () => Promise.resolve(otherText),
      }),
    })).rejects.toMatchObject({ code: 'invalid_tool_input', message: expect.stringContaining('作用域与当前请求不符') as string })
  })

  it('rethrows and wraps parent verification failures', async () => {
    const { caseDir, scope, manifest, ref } = await persistedStateFixture()
    const base = createLegacyCadStateStore(caseDir, scope)
    const failingRead = (failure: () => Promise<never>): CadStateStore => ({
      ...base,
      readResource: (resourceRef: string) => {
        if (resourceRef === manifest.parentBundle.ref) return failure()
        return base.readResource(resourceRef)
      },
    })
    await expect(loadVerifiedCadState({
      caseDir,
      scope,
      ref,
      store: failingRead(() => Promise.reject(new PatentToolError('tool_execution_failed', 'parent patent error'))),
    })).rejects.toMatchObject({ code: 'tool_execution_failed', message: 'parent patent error' })

    await expect(loadVerifiedCadState({
      caseDir,
      scope,
      ref,
      store: failingRead(() => Promise.reject(new Error('parent plain error'))),
    })).rejects.toMatchObject({
      code: 'file_conflict',
      message: expect.stringContaining('父来源无法核验：parent plain error') as string,
    })

    await expect(loadVerifiedCadState({
      caseDir,
      scope,
      ref,
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- drives the non-Error rejection branch
      store: failingRead(() => Promise.reject('parent raw error')),
    })).rejects.toMatchObject({
      code: 'file_conflict',
      message: expect.stringContaining('parent raw error') as string,
    })
  })

  it('rethrows PatentToolError and maps other derived byte read failures', async () => {
    const { caseDir, scope, manifest, ref } = await persistedStateFixture()
    const base = createLegacyCadStateStore(caseDir, scope)
    const failingBytes = (failure: () => Promise<Uint8Array>): CadStateStore => ({
      ...base,
      readBytes: (bytesRef: string) => bytesRef === manifest.derivedExport.ref ? failure() : base.readBytes(bytesRef),
    })
    await expect(loadVerifiedCadState({
      caseDir,
      scope,
      ref,
      store: failingBytes(() => Promise.reject(new PatentToolError('tool_execution_failed', 'bytes patent error'))),
    })).rejects.toMatchObject({ code: 'tool_execution_failed', message: 'bytes patent error' })

    await expect(loadVerifiedCadState({
      caseDir,
      scope,
      ref,
      store: failingBytes(() => Promise.reject(new Error('bytes plain error'))),
    })).rejects.toMatchObject({ code: 'file_not_found', message: expect.stringContaining('无法读取派生模型') as string })

    await expect(loadVerifiedCadState({
      caseDir,
      scope,
      ref,
      store: failingBytes(() => Promise.resolve(new Uint8Array([9, 9, 9]))),
    })).rejects.toMatchObject({ code: 'file_conflict', message: expect.stringContaining('原始字节摘要不符') as string })
  })

  it('binds figure inputs and rejects unsupported model declarations', () => {
    const state = verifiedStateWithLocalPath('/restricted/derived.step')
    expect(() => bindCadStateFigureInput({
      model_path: 'original.step',
      view_state_refs: [{ view: 'front', state_ref: 'x' }],
    }, state)).toThrow(/不支持逐视图不同状态/u)
    expect(() => bindCadStateFigureInput({
      model_path: 'a.step',
      model_paths: ['b.step'],
    }, state)).toThrow(/只能给一个/u)
    expect(() => bindCadStateFigureInput({ model_paths: 'a.step' }, state)).toThrow(/非空数组/u)
    expect(() => bindCadStateFigureInput({ model_paths: [] }, state)).toThrow(/非空数组/u)
    expect(() => bindCadStateFigureInput({}, state)).toThrow(/需要 model_path/u)

    expect(bindCadStateFigureInput({ model_path: 'a.step', extra: 1 }, state)).toEqual({
      model_path: state.manifest.derivedExport.ref,
      extra: 1,
    })
    expect(bindCadStateFigureInput({ model_paths: ['a.step'] }, state)).toEqual({
      model_path: state.manifest.derivedExport.ref,
    })
  })

  it('resolves the single derived projection path and rejects inconsistent requests', () => {
    const state = verifiedStateWithLocalPath('/restricted/derived.step')
    const derivedRef = state.manifest.derivedExport.ref
    expect(resolveCadStateProjection(state, { model_path: derivedRef }, 'coverage_tool')).toEqual({
      resolvedPaths: ['/restricted/derived.step'],
      sources: [state.manifest.derivedExport],
    })
    expect(resolveCadStateProjection(
      state,
      { model_path: derivedRef },
      'coverage_tool',
      ['/restricted/derived.step'],
    )).toEqual({
      resolvedPaths: ['/restricted/derived.step'],
      sources: [state.manifest.derivedExport],
    })

    expect(() => resolveCadStateProjection(state, { model_path: 'other.step' }, 'coverage_tool'))
      .toThrow(/唯一派生模型引用/u)
    expect(() => resolveCadStateProjection(state, { model_path: derivedRef, model_paths: [derivedRef] }, 'coverage_tool'))
      .toThrow(/唯一派生模型引用/u)
    expect(() => resolveCadStateProjection(
      verifiedStateWithLocalPath(null),
      { model_path: derivedRef },
      'coverage_tool',
    )).toThrow(/尚未物化/u)
    expect(() => resolveCadStateProjection(state, { model_path: derivedRef }, 'coverage_tool', []))
      .toThrow(/显式投影路径/u)
    expect(() => resolveCadStateProjection(state, { model_path: derivedRef }, 'coverage_tool', ['/a', '/b']))
      .toThrow(/显式投影路径/u)
    expect(() => resolveCadStateProjection(state, { model_path: derivedRef }, 'coverage_tool', ['/other.step']))
      .toThrow(/显式投影路径/u)
  })

  it('merges state bindings for one figure without disturbing sibling figures', async () => {
    const { verifiedSource } = await persistedStateFixture()
    const base = compilePdir({
      caseId: 'case-state' as CaseId,
      applicationType: 'invention',
      figures: [
        {
          figureId: 'fig-a' as FigureId,
          figureNumber: 1,
          typeId: 'mechanical.structure',
          input: { model_path: 'a.step', views: ['front'] },
        },
        {
          figureId: 'fig-b' as FigureId,
          figureNumber: 2,
          typeId: 'mechanical.structure',
          input: { model_path: 'b.step', views: ['front'] },
        },
      ],
    })
    const state = verifiedStateWithLocalPath('/restricted/derived.step')
    const merged = mergeCadStateIntoPdir(base, 'fig-a' as FigureId, verifiedSource, state)
    expect(merged.figures[0]?.views.every(view => view.sourceContent?.ref === state.manifest.derivedExport.ref)).toBe(true)
    expect(merged.figures[1]).toBe(base.figures[1])
    expect(merged.document.sources).toEqual(expect.arrayContaining([
      state.ref,
      state.manifest.derivedExport,
      verifiedSource.bundleRef,
    ]))
  })
})

describe('parseCadMappingResolutionJson', () => {
  const mapScope: CadSourceScope = { scopeType: 'case', caseId: 'case-map' }
  const mapRef = (name: string, digit: string): SourceContentRef => {
    const sha256 = digit.repeat(64)
    return { ref: `${name}@${sha256}`, sha256, mediaType: 'application/json' }
  }
  const row = resolutionRowFor
  const resolution = (overrides: Partial<CadMappingResolution> = {}): CadMappingResolution => ({
    schemaVersion: 1,
    checkVersion: 1,
    scope: mapScope,
    bundle: mapRef('cad_source_bundle', 'b'),
    componentRegistry: mapRef('cad_component_registry', 'a'),
    bindingTable: mapRef('cad_binding_table', 'c'),
    providerId: 'cad-studio',
    adapterVersion: '0.50.0-fixture',
    numerals: [{ componentId: 'cmp_alpha', numeral: '1' }],
    rows: [row('cmp_alpha')],
    ...overrides,
  })
  const recordFor = (): Record<string, unknown> => JSON.parse(JSON.stringify(resolution())) as Record<string, unknown>
  const textFor = (mutate?: (record: Record<string, unknown>) => void): string => {
    const record = recordFor()
    mutate?.(record)
    return JSON.stringify(record)
  }
  const rowsOf = (record: Record<string, unknown>): Record<string, unknown>[] =>
    record['rows'] as Record<string, unknown>[]
  const anchorsOf = (record: Record<string, unknown>): Record<string, unknown>[] =>
    (rowsOf(record)[0]?.['anchors'] ?? []) as Record<string, unknown>[]
  const refOf = (record: Record<string, unknown>, key: string): Record<string, unknown> =>
    record[key] as Record<string, unknown>
  const rowOf = (record: Record<string, unknown>): Record<string, unknown> =>
    rowsOf(record)[0] as Record<string, unknown>

  it('accepts a valid snapshot and non-resolved rows without selected', () => {
    const parsed = parseCadMappingResolutionJson(textFor())
    expect(parsed.rows[0]?.componentId).toBe('cmp_alpha')
    const nonResolved = parseCadMappingResolutionJson(JSON.stringify(resolution({
      rows: [row('cmp_alpha', 'missing')],
    })))
    expect(nonResolved.rows[0]?.status).toBe('missing')
    expect(nonResolved.rows[0]).not.toHaveProperty('selected')
  })

  it('rejects non-JSON and non-object documents', () => {
    expect(() => parseCadMappingResolutionJson('{')).toThrow(/不是合法 JSON/u)
    expect(() => parseCadMappingResolutionJson('[]')).toThrow(/必须是对象/u)
  })

  const failures: readonly [string, (record: Record<string, unknown>) => void, RegExp][] = [
    ['missing field', (r) => { delete r['providerId'] }, /providerId 缺失/u],
    ['unsupported field', (r) => { r['extra'] = 1 }, /extra 不是已支持字段/u],
    ['schema version', (r) => { r['schemaVersion'] = 2 }, /版本不受支持/u],
    ['check version', (r) => { r['checkVersion'] = 2 }, /版本不受支持/u],
    ['scope', (r) => { r['scope'] = { scopeType: 'case' } }, /resolution\.scope/u],
    ['bundle non-record', (r) => { r['bundle'] = 'text' }, /不可变引用/u],
    ['bundle sha type', (r) => { refOf(r, 'bundle')['sha256'] = 5 }, /cad_source_bundle@/u],
    ['bundle sha pattern', (r) => { refOf(r, 'bundle')['sha256'] = 'xyz' }, /cad_source_bundle@/u],
    ['bundle ref mismatch', (r) => { refOf(r, 'bundle')['ref'] = `cad_source_bundle@${'c'.repeat(64)}` }, /cad_source_bundle@/u],
    ['bundle media type', (r) => { refOf(r, 'bundle')['mediaType'] = 'text/plain' }, /cad_source_bundle@/u],
    ['registry ref', (r) => { refOf(r, 'componentRegistry')['ref'] = 'bad' }, /cad_component_registry@/u],
    ['binding ref', (r) => { refOf(r, 'bindingTable')['ref'] = 'bad' }, /cad_binding_table@/u],
    ['provider type', (r) => { r['providerId'] = 5 }, /providerId 非法/u],
    ['provider blank', (r) => { r['providerId'] = '   ' }, /providerId 非法/u],
    ['provider control', (r) => { r['providerId'] = 'bad\u0000id' }, /providerId 非法/u],
    ['adapter type', (r) => { r['adapterVersion'] = 5 }, /adapterVersion 非法/u],
    ['adapter blank', (r) => { r['adapterVersion'] = '   ' }, /adapterVersion 非法/u],
    ['adapter control', (r) => { r['adapterVersion'] = 'bad\u0001ver' }, /adapterVersion 非法/u],
    ['numerals non-array', (r) => { r['numerals'] = {} }, /numerals 必须是数组/u],
    ['numeral non-record', (r) => { r['numerals'] = [1] }, /必须是对象/u],
    ['numeral missing field', (r) => { r['numerals'] = [{ componentId: 'cmp_alpha' }] }, /numeral 缺失/u],
    ['numeral componentId type', (r) => {
      r['numerals'] = [{ componentId: 5, numeral: '1' }]
    }, /不能为空/u],
    ['numeral numeral type', (r) => {
      r['numerals'] = [{ componentId: 'cmp_alpha', numeral: 5 }]
    }, /不能为空/u],
    ['numeral componentId blank', (r) => {
      r['numerals'] = [{ componentId: '  ', numeral: '1' }]
    }, /不能为空/u],
    ['numeral numeral blank', (r) => {
      r['numerals'] = [{ componentId: 'cmp_alpha', numeral: ' ' }]
    }, /不能为空/u],
    ['duplicate componentId', (r) => {
      r['numerals'] = [{ componentId: 'cmp_alpha', numeral: '1' }, { componentId: 'cmp_alpha', numeral: '2' }]
    }, /重复分配/u],
    ['duplicate numeral', (r) => {
      r['numerals'] = [
        { componentId: 'cmp_alpha', numeral: '1' },
        { componentId: 'cmp_beta', numeral: '1' },
      ]
    }, /重复分配/u],
    ['rows non-array', (r) => { r['rows'] = {} }, /rows 必须是数组/u],
    ['row non-record', (r) => { r['rows'] = [1] }, /必须是对象/u],
    ['row missing field', (r) => { delete rowOf(r)['cadObject'] }, /cadObject 缺失/u],
    ['row unsupported field', (r) => { rowOf(r)['extra'] = 1 }, /extra 不是已支持字段/u],
    ['row componentId type', (r) => { rowOf(r)['componentId'] = 5 }, /缺少独立标号分配/u],
    ['row componentId unknown', (r) => { rowOf(r)['componentId'] = 'cmp_unknown' }, /缺少独立标号分配/u],
    ['row componentId duplicate', (r) => {
      const rows = rowsOf(r)
      rows.push(JSON.parse(JSON.stringify(rows[0])) as Record<string, unknown>)
    }, /componentId 重复/u],
    ['row provider type', (r) => { rowOf(r)['providerId'] = 5 }, /providerId 非法/u],
    ['row provider blank', (r) => { rowOf(r)['providerId'] = '  ' }, /providerId 非法/u],
    ['row cadObject type', (r) => { rowOf(r)['cadObject'] = 5 }, /cadObject 非法/u],
    ['row cadObject blank', (r) => { rowOf(r)['cadObject'] = '  ' }, /cadObject 非法/u],
    ['row cadObject control', (r) => { rowOf(r)['cadObject'] = 'bad\u0001object' }, /cadObject 非法/u],
    ['row status type', (r) => { rowOf(r)['status'] = 5 }, /status 非法/u],
    ['row status unknown', (r) => { rowOf(r)['status'] = 'unknown' }, /status 非法/u],
    ['row anchors non-array', (r) => { rowOf(r)['anchors'] = {} }, /anchors 必须是数组/u],
    ['anchor non-record', (r) => { rowOf(r)['anchors'] = [1] }, /anchors\[0\] 必须是对象/u],
    ['anchor missing field', (r) => { anchorsOf(r)[0] = { ruleId: 'primary', point3d: [0, 0, 0] } }, /model 缺失/u],
    ['anchor rule type', (r) => { anchorsOf(r)[0]!['ruleId'] = 5 }, /ruleId 必须是非空安全标识/u],
    ['anchor rule blank', (r) => { anchorsOf(r)[0]!['ruleId'] = '  ' }, /ruleId 必须是非空安全标识/u],
    ['anchor rule control', (r) => { anchorsOf(r)[0]!['ruleId'] = 'ru\u0007le' }, /ruleId 必须是非空安全标识/u],
    ['anchor point non-array', (r) => { anchorsOf(r)[0]!['point3d'] = 'x' }, /三个有限数/u],
    ['anchor point length', (r) => { anchorsOf(r)[0]!['point3d'] = [0, 0] }, /三个有限数/u],
    ['anchor point entry', (r) => { anchorsOf(r)[0]!['point3d'] = [0, 'x', 0] }, /三个有限数/u],
    ['anchor model type', (r) => { anchorsOf(r)[0]!['model'] = 'x' }, /model 必须是非负整数/u],
    ['anchor model non-integer', (r) => { anchorsOf(r)[0]!['model'] = 1.5 }, /model 必须是非负整数/u],
    ['anchor model negative', (r) => { anchorsOf(r)[0]!['model'] = -1 }, /model 必须是非负整数/u],
    ['resolved empty anchors', (r) => {
      rowOf(r)['anchors'] = []
    }, /状态 resolved 但没有候选锚点/u],
    ['resolved selected non-record', (r) => { rowOf(r)['selected'] = 5 }, /selected 必须是对象/u],
    ['resolved selected mismatch', (r) => {
      rowOf(r)['selected'] = { ruleId: 'secondary', point3d: [1, 1, 1], model: 1 }
    }, /selected 必须是固定规则优先级后的首个候选/u],
    ['non-resolved selected', (r) => { rowOf(r)['status'] = 'missing' }, /非 resolved 状态不能有 selected/u],
    ['numerals rows mismatch', (r) => {
      r['numerals'] = [
        { componentId: 'cmp_alpha', numeral: '1' },
        { componentId: 'cmp_beta', numeral: '2' },
      ]
    }, /一一对应/u],
  ]

  for (const [name, mutate, pattern] of failures) {
    it(`rejects ${name}`, () => {
      expect(() => parseCadMappingResolutionJson(textFor(mutate))).toThrow(pattern)
    })
  }

  it('rejects non-finite anchor coordinates', () => {
    const text = textFor((r) => { anchorsOf(r)[0]!['point3d'] = [0, 0, 0] })
      .replace('"point3d":[0,0,0]', '"point3d":[1e999,0,0]')
    expect(() => parseCadMappingResolutionJson(text)).toThrow(/三个有限数/u)
  })
})

async function mappingFixture(componentIds: readonly string[] = ['cmp_alpha', 'cmp_beta']): Promise<{
  readonly caseDir: string
  readonly scope: CadSourceScope
  readonly bundleRef: SourceContentRef
  readonly registry: Awaited<ReturnType<typeof registerCadComponents>>
  readonly binding: Awaited<ReturnType<typeof saveCadBindingTable>>
}> {
  const caseDir = tempDir()
  const scope: CadSourceScope = { scopeType: 'case', caseId: 'case-map-1' }
  const source = await writeLegacySource(caseDir, scope, 'model/step')
  let index = 0
  const registry = await registerCadComponents(caseDir, {
    scope,
    create: componentIds.map((_, position) => ({ name: `部件${String(position)}` })),
  }, {
    newComponentId: () => {
      const id = componentIds[index]
      index += 1
      if (id === undefined) throw new Error('component id exhausted')
      return id
    },
  })
  const binding = await saveCadBindingTable(caseDir, {
    scope,
    componentRegistry: registry.ref,
    rows: componentIds.map(componentId => ({
      componentId,
      providerId: 'cad-studio',
      cadObject: `cad-studio://fixture/${componentId}`,
      role: 'part',
      anchorRules: [
        { ruleId: 'primary', kind: 'material_surface' },
        { ruleId: 'secondary', kind: 'feature_center' },
      ],
    })),
  })
  return { caseDir, scope, bundleRef: source.bundleRef, registry, binding }
}

function registerProvider(
  facade: PatentCadSources,
  providerId: string,
  resolveObjects: (request: CadObjectResolutionRequest) => Promise<CadObjectResolution>,
): void {
  facade.registerProvider({
    providerId,
    kind: 'other',
    adapterVersion: `${providerId}-1.0.0`,
    capabilities: ['resolve-objects'],
    resolveObjects,
  })
}

describe('cad-mapping-resolver runtime', () => {
  const mapScope: CadSourceScope = { scopeType: 'case', caseId: 'case-map' }
  const mapRef = (name: string, digit: string): SourceContentRef => {
    const sha256 = digit.repeat(64)
    return { ref: `${name}@${sha256}`, sha256, mediaType: 'application/json' }
  }
  const anchor = (
    ruleId = 'primary',
    point3d: readonly [number, number, number] = [0, 0, 0],
    model = 0,
  ): CadMappingAnchorCandidate => ({ ruleId, point3d, model })
  const makeRow = resolutionRowFor
  const makeResolution = (overrides: Partial<CadMappingResolution> = {}): CadMappingResolution => ({
    schemaVersion: 1,
    checkVersion: 1,
    scope: mapScope,
    bundle: mapRef('cad_source_bundle', 'b'),
    componentRegistry: mapRef('cad_component_registry', 'a'),
    bindingTable: mapRef('cad_binding_table', 'c'),
    providerId: 'cad-studio',
    adapterVersion: '0.50.0-fixture',
    numerals: [{ componentId: 'cmp_alpha', numeral: '1' }],
    rows: [makeRow('cmp_alpha')],
    ...overrides,
  })

  it('resolves, sorts anchors, persists and rereads a snapshot', async () => {
    const { caseDir, scope, bundleRef, registry, binding } = await mappingFixture()
    const facade = createPatentCadSourceFacade()
    registerProvider(facade, 'cad-studio', request => Promise.resolve({
      status: 'resolved',
      anchors: [...request.rules].reverse().map((rule, position) => ({
        ruleId: rule.ruleId,
        point3d: [position, position + 1, position + 2] as readonly [number, number, number],
        model: 0,
      })),
    }))
    const loaded = await resolveCadMappingSnapshot({
      caseDir,
      scope,
      bundle: bundleRef,
      componentRegistry: registry.ref,
      bindingTable: binding.ref,
      providerId: 'cad-studio',
      numerals: [
        { componentId: 'cmp_beta', numeral: '2' },
        { componentId: 'cmp_alpha', numeral: '1' },
      ],
      facade,
    })
    expect(loaded.resolution.numerals).toEqual([
      { componentId: 'cmp_alpha', numeral: '1' },
      { componentId: 'cmp_beta', numeral: '2' },
    ])
    expect(loaded.resolution.rows).toHaveLength(2)
    expect(loaded.resolution.rows.every(item =>
      item.status === 'resolved'
      && item.selected?.ruleId === 'primary'
      && item.anchors.map(candidate => candidate.ruleId).join(',') === 'primary,secondary')).toBe(true)

    const reread = await loadCadMappingResolution(caseDir, scope, loaded.ref)
    expect(reread.resolution).toEqual(loaded.resolution)

    const loadedRegistry = await loadCadComponentRegistry(caseDir, scope, loaded.resolution.componentRegistry)
    const applied = applyCadMappingResolution({
      callouts: [{ numeral: '1', model: 0 }, { numeral: '2', model: 0 }],
    }, loaded.resolution, loadedRegistry.registry)
    expect(applied.anchorCandidatesByCallout).toEqual([
      [
        { ruleId: 'primary', priority: 0, point3d: [1, 2, 3] },
        { ruleId: 'secondary', priority: 1, point3d: [0, 1, 2] },
      ],
      [
        { ruleId: 'primary', priority: 0, point3d: [1, 2, 3] },
        { ruleId: 'secondary', priority: 1, point3d: [0, 1, 2] },
      ],
    ])
    expect(applied.figureInput['callouts']).toEqual([
      { numeral: '1', model: 0, label: '部件0', point3d: [1, 2, 3] },
      { numeral: '2', model: 0, label: '部件1', point3d: [1, 2, 3] },
    ])
  })

  it('records non-resolved rows without selected anchors', async () => {
    const { caseDir, scope, bundleRef, registry, binding } = await mappingFixture()
    const facade = createPatentCadSourceFacade()
    registerProvider(facade, 'cad-studio', request => Promise.resolve({
      status: 'ambiguous',
      anchors: [...request.rules].map((rule, position) => ({
        ruleId: rule.ruleId,
        point3d: [position, 0, 0] as readonly [number, number, number],
        model: 0,
      })),
    }))
    const loaded = await resolveCadMappingSnapshot({
      caseDir,
      scope,
      bundle: bundleRef,
      componentRegistry: registry.ref,
      bindingTable: binding.ref,
      providerId: 'cad-studio',
      numerals: [
        { componentId: 'cmp_alpha', numeral: '1' },
        { componentId: 'cmp_beta', numeral: '2' },
      ],
      facade,
    })
    expect(loaded.resolution.rows.every(item => item.status === 'ambiguous')).toBe(true)
    expect(loaded.resolution.rows.every(item => !('selected' in item))).toBe(true)
  })

  it('rejects binding/registry mismatches and unregistered providers', async () => {
    const { caseDir, scope, bundleRef, registry, binding } = await mappingFixture()
    const updated = await registerCadComponents(caseDir, {
      scope,
      update: [{ componentId: 'cmp_alpha', name: '壳体改' }],
    })
    const goodFacade = createPatentCadSourceFacade()
    registerProvider(goodFacade, 'cad-studio', () => Promise.resolve({ status: 'missing', anchors: [] }))
    await expect(resolveCadMappingSnapshot({
      caseDir,
      scope,
      bundle: bundleRef,
      componentRegistry: updated.ref,
      bindingTable: binding.ref,
      providerId: 'cad-studio',
      numerals: [{ componentId: 'cmp_alpha', numeral: '1' }, { componentId: 'cmp_beta', numeral: '2' }],
      facade: goodFacade,
    })).rejects.toMatchObject({ code: 'invalid_tool_input', message: expect.stringContaining('登记版本不一致') as string })

    await expect(resolveCadMappingSnapshot({
      caseDir,
      scope,
      bundle: bundleRef,
      componentRegistry: registry.ref,
      bindingTable: binding.ref,
      providerId: 'missing-provider',
      numerals: [{ componentId: 'cmp_alpha', numeral: '1' }, { componentId: 'cmp_beta', numeral: '2' }],
      facade: goodFacade,
    })).rejects.toMatchObject({ code: 'invalid_tool_input', message: expect.stringContaining('未注册') as string })
  })

  it('rejects invalid numeral allocations and row provider mismatches', async () => {
    const { caseDir, scope, bundleRef, registry, binding } = await mappingFixture()
    const facade = createPatentCadSourceFacade()
    registerProvider(facade, 'cad-studio', () => Promise.resolve({ status: 'missing', anchors: [] }))
    registerProvider(facade, 'other-provider', () => Promise.resolve({ status: 'missing', anchors: [] }))
    const baseInput = {
      caseDir,
      scope,
      bundle: bundleRef,
      componentRegistry: registry.ref,
      bindingTable: binding.ref,
    }
    await expect(resolveCadMappingSnapshot({
      ...baseInput,
      providerId: 'cad-studio',
      numerals: [{ componentId: ' ', numeral: '1' }, { componentId: 'cmp_beta', numeral: '2' }],
      facade,
    })).rejects.toMatchObject({ code: 'invalid_tool_input', message: expect.stringContaining('不能为空') as string })
    await expect(resolveCadMappingSnapshot({
      ...baseInput,
      providerId: 'cad-studio',
      numerals: [{ componentId: 'cmp_alpha', numeral: ' ' }, { componentId: 'cmp_beta', numeral: '2' }],
      facade,
    })).rejects.toMatchObject({ code: 'invalid_tool_input', message: expect.stringContaining('不能为空') as string })
    await expect(resolveCadMappingSnapshot({
      ...baseInput,
      providerId: 'cad-studio',
      numerals: [{ componentId: 'cmp_alpha', numeral: '1' }, { componentId: 'cmp_alpha', numeral: '2' }],
      facade,
    })).rejects.toMatchObject({ code: 'invalid_tool_input', message: expect.stringContaining('重复') as string })
    await expect(resolveCadMappingSnapshot({
      ...baseInput,
      providerId: 'cad-studio',
      numerals: [{ componentId: 'cmp_alpha', numeral: '1' }, { componentId: 'cmp_beta', numeral: '1' }],
      facade,
    })).rejects.toMatchObject({ code: 'invalid_tool_input', message: expect.stringContaining('重复') as string })

    await expect(resolveCadMappingSnapshot({
      ...baseInput,
      providerId: 'other-provider',
      numerals: [{ componentId: 'cmp_alpha', numeral: '1' }, { componentId: 'cmp_beta', numeral: '2' }],
      facade,
    })).rejects.toMatchObject({ code: 'invalid_tool_input', message: expect.stringContaining('不一致') as string })

    await expect(resolveCadMappingSnapshot({
      ...baseInput,
      providerId: 'cad-studio',
      numerals: [{ componentId: 'cmp_alpha', numeral: '1' }],
      facade,
    })).rejects.toMatchObject({ code: 'invalid_tool_input', message: expect.stringContaining('缺少独立标号分配') as string })
  })

  const responseFailures: readonly [string, string, RegExp][] = [
    ['non-object response', 'null', /不是对象/u],
    ['status type', '{"status":1,"anchors":[]}', /未知解析状态/u],
    ['status unknown', '{"status":"weird","anchors":[]}', /未知解析状态/u],
    ['anchors non-array', '{"status":"missing","anchors":{}}', /anchors 必须是数组/u],
    ['anchor non-record', '{"status":"missing","anchors":[1]}', /不是对象/u],
    ['rule type', '{"status":"missing","anchors":[{"ruleId":1,"point3d":[0,0,0],"model":0}]}', /未登记规则/u],
    ['rule unknown', '{"status":"missing","anchors":[{"ruleId":"nope","point3d":[0,0,0],"model":0}]}', /未登记规则/u],
    ['point invalid', '{"status":"missing","anchors":[{"ruleId":"primary","point3d":[0,0],"model":0}]}', /三个有限数/u],
    ['model type', '{"status":"missing","anchors":[{"ruleId":"primary","point3d":[0,0,0],"model":"x"}]}', /model 下标越界/u],
    ['model non-integer', '{"status":"missing","anchors":[{"ruleId":"primary","point3d":[0,0,0],"model":1.5}]}', /model 下标越界/u],
    ['model negative', '{"status":"missing","anchors":[{"ruleId":"primary","point3d":[0,0,0],"model":-1}]}', /model 下标越界/u],
    ['model out of bounds', '{"status":"missing","anchors":[{"ruleId":"primary","point3d":[0,0,0],"model":1}]}', /model 下标越界/u],
    ['resolved without anchors', '{"status":"resolved","anchors":[]}', /报告 resolved 但没有候选锚点/u],
  ]

  for (const [name, raw, pattern] of responseFailures) {
    it(`rejects provider response: ${name}`, async () => {
      const { caseDir, scope, bundleRef, registry, binding } = await mappingFixture()
      const facade = createPatentCadSourceFacade()
      registerProvider(facade, 'cad-studio', () => Promise.resolve(
        JSON.parse(raw) as CadObjectResolution,
      ))
      await expect(resolveCadMappingSnapshot({
        caseDir,
        scope,
        bundle: bundleRef,
        componentRegistry: registry.ref,
        bindingTable: binding.ref,
        providerId: 'cad-studio',
        numerals: [{ componentId: 'cmp_alpha', numeral: '1' }, { componentId: 'cmp_beta', numeral: '2' }],
        facade,
      })).rejects.toMatchObject({ message: pattern })
    })
  }

  it('loads snapshots and rejects missing resources, scope mismatches and non-Error reads', async () => {
    const { caseDir, scope, bundleRef, registry, binding } = await mappingFixture()
    const missingRef: SourceContentRef = {
      ref: `cad_mapping_resolution@${'d'.repeat(64)}`,
      sha256: 'd'.repeat(64),
      mediaType: 'application/json',
    }
    await expect(loadCadMappingResolution(caseDir, scope, missingRef))
      .rejects.toMatchObject({ code: 'tool_execution_failed', message: expect.stringContaining('重读失败') as string })

    const hostileScope = {
      get scopeType(): 'case' {
        throw 'hostile scope failure'
      },
      caseId: 'case-map',
    } as CadSourceScope
    await expect(loadCadMappingResolution(caseDir, hostileScope, missingRef))
      .rejects.toMatchObject({
        code: 'tool_execution_failed',
        message: expect.stringContaining('hostile scope failure') as string,
      })

    const otherScope: CadSourceScope = { scopeType: 'case', caseId: 'case-other' }
    const text = canonicalJson(makeResolution())
    const meta = await putCadResource(caseDir, otherScope, 'cad_mapping_resolution', text)
    const crossRef: SourceContentRef = {
      ref: meta.ref,
      sha256: meta.digest,
      mediaType: 'application/json',
    }
    await expect(loadCadMappingResolution(caseDir, otherScope, crossRef))
      .rejects.toMatchObject({ code: 'path_not_allowed', message: expect.stringContaining('作用域与当前请求不一致') as string })

    const facade = createPatentCadSourceFacade()
    registerProvider(facade, 'cad-studio', () => Promise.resolve({ status: 'missing', anchors: [] }))
    const resolved = await resolveCadMappingSnapshot({
      caseDir,
      scope,
      bundle: bundleRef,
      componentRegistry: registry.ref,
      bindingTable: binding.ref,
      providerId: 'cad-studio',
      numerals: [{ componentId: 'cmp_alpha', numeral: '1' }, { componentId: 'cmp_beta', numeral: '2' }],
      facade,
    })
    const loaded = await loadCadMappingResolution(caseDir, scope, resolved.ref)
    expect(loaded.resolution.rows).toHaveLength(2)
  })

  it('applies a resolution and rejects every malformed callout or missing registry row', () => {
    const registry: CadComponentRegistry = {
      schemaVersion: 1,
      scope: mapScope,
      components: [
        { componentId: 'cmp_alpha', name: '壳体', aliases: [], status: 'active' },
      ],
    }
    const resolutionRow = (
      overrides: Partial<CadMappingResolutionRow> = {},
      selected?: CadMappingAnchorCandidate,
    ): CadMappingResolutionRow => ({
      componentId: 'cmp_alpha',
      providerId: 'cad-studio',
      cadObject: 'cad-studio://fixture/cmp_alpha',
      status: 'resolved',
      anchors: [anchor('primary', [7, 8, 9], 0)],
      ...(selected === undefined ? {} : { selected }),
      ...overrides,
    })
    const baseResolution = makeResolution({
      rows: [resolutionRow({}, anchor('primary', [7, 8, 9], 0))],
    })

    expect(() => applyCadMappingResolution({}, baseResolution, registry)).toThrow(/callouts 为数组/u)
    expect(() => applyCadMappingResolution({ callouts: [1] }, baseResolution, registry))
      .toThrow(/numeral 必须是非空字符串/u)
    expect(() => applyCadMappingResolution({ callouts: [{ numeral: 1 }] }, baseResolution, registry))
      .toThrow(/numeral 必须是非空字符串/u)
    expect(() => applyCadMappingResolution({ callouts: [{ numeral: ' ' }] }, baseResolution, registry))
      .toThrow(/numeral 必须是非空字符串/u)
    expect(() => applyCadMappingResolution({ callouts: [{ numeral: '9' }] }, baseResolution, registry))
      .toThrow(/没有对应的稳定部件/u)

    const missingRowResolution = makeResolution({
      numerals: [{ componentId: 'cmp_alpha', numeral: '1' }, { componentId: 'cmp_beta', numeral: '2' }],
      rows: [resolutionRow({}, anchor())],
    })
    expect(() => applyCadMappingResolution({ callouts: [{ numeral: '2' }] }, missingRowResolution, registry))
      .toThrow(/状态为 missing/u)

    const nonResolvedResolution = makeResolution({
      rows: [resolutionRow({ status: 'missing', anchors: [] })],
    })
    expect(() => applyCadMappingResolution({ callouts: [{ numeral: '1' }] }, nonResolvedResolution, registry))
      .toThrow(/状态为 missing/u)

    const noSelectedResolution = makeResolution({
      rows: [resolutionRow()],
    })
    expect(() => applyCadMappingResolution({ callouts: [{ numeral: '1' }] }, noSelectedResolution, registry))
      .toThrow(/状态为 resolved/u)

    const emptyRegistry: CadComponentRegistry = {
      schemaVersion: 1,
      scope: mapScope,
      components: [],
    }
    expect(() => applyCadMappingResolution({ callouts: [{ numeral: '1' }] }, baseResolution, emptyRegistry))
      .toThrow(/登记中不存在/u)

    const applied = applyCadMappingResolution(
      { callouts: [{ numeral: '1', extra: 'keep' }] },
      baseResolution,
      registry,
    )
    expect(applied.figureInput['callouts']).toEqual([
      { numeral: '1', extra: 'keep', label: '壳体', point3d: [7, 8, 9], model: 0 },
    ])
    expect(applied.anchorCandidatesByCallout).toEqual([
      [{ ruleId: 'primary', priority: 0, point3d: [7, 8, 9] }],
    ])
  })
})

describe('cad-state-store additional local path wiring', () => {
  it('keeps imported legacy reader compatibility', async () => {
    const { caseDir, scope, ref, manifest } = await persistedStateFixture()
    const loaded = await loadVerifiedCadState({ caseDir, scope, ref })
    expect(loaded.localPath).toBe(join(caseDir, manifest.derivedExport.ref))
  })
})
