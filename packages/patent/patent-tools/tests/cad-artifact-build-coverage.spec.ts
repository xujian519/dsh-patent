import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  canonicalJson,
  serializeCadSourceBundle,
  type ApprovalReceiptVerifier,
  type CadBindingRow,
  type CadStateManifest,
  type CaseId,
  type SourceContentRef,
} from '@deepseek-ai/dsh-patent-core'
import { putCadResource } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import type { SubprocessHandle, SubprocessOutcome, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { Config } from '../src/config.ts'
import { createImportCadSourceTool } from '../src/tool/import-cad-source.ts'
import { createBuildPdirFigureArtifactTool } from '../src/tool/build-pdir-figure-artifact.ts'
import type { BuildPdirFigureArtifactToolOutput } from '../src/tool/build-pdir-figure-artifact.ts'
import { buildPdirFigureArtifact, preparePdirFigure, specificationSourceRef } from '../src/figure/pdir/artifact-build.ts'
import { resolveDrawingStyle } from '../src/figure/style.ts'
import type { StructureRenderPort, StructureRenderSpec } from '../src/figure/freecad-renderer.ts'
import type { SubprocessSpawner } from '../src/figure/subprocess-render.ts'
import {
  createLegacyCadByteStore,
  createLegacyCadSourceCasReader,
  loadVerifiedCadSource,
  loadVerifiedCadState,
  persistCadState,
} from '../src/figure/pdir/index.ts'
import type { CadMappingResolution } from '../src/figure/pdir/cad-mapping-resolver.ts'
import { resolveCadMappingSnapshot } from '../src/figure/pdir/cad-mapping-resolver.ts'
import { registerCadComponents } from '../src/figure/pdir/cad-component-registry-store.ts'
import { saveCadBindingTable } from '../src/figure/pdir/cad-binding-store.ts'
import { persistCadAdmissionWaiver } from '../src/figure/pdir/cad-waiver-store.ts'
import { createPatentCadSourceFacade, type PatentCadSourceProvider } from '../src/figure/cad-source-service.ts'

const RECEIPT_REF = `figure_review@${'b'.repeat(64)}`
const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const approvals: ApprovalReceiptVerifier = {
  verify: request => Promise.resolve({ receiptRef: request.receiptRef, issuer: 'host', decision: 'approved' as const }),
}

function toolExec(): never {
  return { signal: new AbortController().signal } as never
}

function makeWorkspace(prefix = 'dsh-cad-build-cov-'): { readonly root: string; readonly caseDir: string } {
  const root = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(root)
  const caseDir = join(root, 'case-1')
  mkdirSync(caseDir, { recursive: true })
  return { root, caseDir }
}

function handleWith(outcome: SubprocessOutcome): SubprocessHandle {
  return {
    stdin: undefined,
    stdout: undefined,
    stderr: undefined,
    control: undefined,
    collected: {
      stdout: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
      stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
    },
    done: Promise.resolve(outcome),
    terminate() {},
    waitForExit: () => Promise.resolve(true),
  }
}

function precheckSubprocess(
  digest: string,
  options: { readonly valid: boolean; readonly wrongCount?: boolean },
): () => SubprocessSpawner {
  return () => ({
    spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
      const models = options.wrongCount === true
        ? []
        : [{
          index: 0,
          sha256: digest,
          shapeNull: false,
          isValid: options.valid,
          faces: 6,
          edges: 12,
          closedShell: true,
          manifold: true,
          volumeMm3: 8,
          boundingBoxMm: [2, 2, 2],
          durationMs: 1,
        }]
      writeFileSync(join(spec.cwd, 'cad-precheck.json'), JSON.stringify({
        schemaVersion: 1,
        algorithm: { name: 'freecad-cad-precheck', version: 1 },
        freecadVersion: '1.1.3',
        durationMs: 1,
        models,
      }))
      return handleWith({ exitCode: 0, signal: null })
    },
  })
}

function sha256HexText(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function projectionPort(captured: StructureRenderSpec[]): StructureRenderPort {
  return async (spec) => {
    captured.push(spec)
    mkdirSync(spec.outputDir, { recursive: true })
    const manifestPath = join(spec.outputDir, 'manifest.json')
    const views = spec.views.map(name => ({
      name,
      kind: 'view',
      bbox: [0, 0, 20, 20],
      anchors: spec.callouts.map((callout, calloutIndex) => ({
        numeral: callout.numeral,
        label: callout.label,
        callout: calloutIndex,
        model: callout.model ?? 0,
        point2d: [5, 5],
        visibility: 'visible',
      })),
      pathOwners: [0],
    }))
    writeFileSync(manifestPath, JSON.stringify({
      figureNumber: spec.figureNumber,
      modelPaths: [...spec.modelPaths],
      generator: 'freecad-structure',
      views,
    }), 'utf8')
    for (const view of views) {
      writeFileSync(
        join(spec.outputDir, `fig${String(spec.figureNumber)}_${view.name}.svg`),
        '<svg xmlns="http://www.w3.org/2000/svg"><path d="M 0 0 L 1 1"/></svg>',
        'utf8',
      )
    }
    return { ok: true, manifestPath }
  }
}

type DerivedMediaType = 'model/step' | 'model/iges' | 'application/octet-stream'

function derivedDescriptor(mediaType: DerivedMediaType): { format: 'STEP' | 'IGES' | 'BREP'; mediaType: DerivedMediaType } {
  if (mediaType === 'model/step') return { format: 'STEP', mediaType }
  if (mediaType === 'model/iges') return { format: 'IGES', mediaType }
  return { format: 'BREP', mediaType }
}

type StateFixture = {
  readonly root: string
  readonly caseDir: string
  readonly scope: { readonly scopeType: 'case'; readonly caseId: string }
  readonly manifest: CadStateManifest
  readonly verified: Awaited<ReturnType<typeof loadVerifiedCadState>>
  readonly source: Awaited<ReturnType<typeof loadVerifiedCadSource>>
  readonly stateRef: { readonly ref: string; readonly sha256: string; readonly mediaType: 'application/json' }
}

async function createStateFixture(options: {
  readonly root?: string
  readonly mediaType?: DerivedMediaType
  readonly stateType?: CadStateManifest['stateType']
} = {}): Promise<StateFixture> {
  const root = options.root ?? mkdtempSync(join(tmpdir(), 'dsh-cad-state-cov-'))
  if (options.root === undefined) tempDirs.push(root)
  const caseDir = join(root, 'case-1')
  mkdirSync(caseDir, { recursive: true })
  const scope = { scopeType: 'case' as const, caseId: 'case-1' }
  const store = createLegacyCadByteStore(caseDir)
  const parentBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x01])
  const parentStored = await store.put(parentBytes, { format: 'STEP', mediaType: 'model/step' })
  const bundle = {
    schemaVersion: 1 as const,
    evidenceLevel: 'export-only' as const,
    scope,
    provider: { providerId: 'fixture', adapterVersion: '1' },
    sourceFiles: [],
    exportFiles: [{
      format: 'STEP' as const,
      unit: 'mm' as const,
      options: { schema: 'AP214' },
      content: {
        ref: parentStored.ref,
        sha256: parentStored.sha256,
        mediaType: 'model/step' as const,
      },
    }],
    limitations: ['不能从此包重建建模过程'],
  }
  const bundleText = serializeCadSourceBundle(bundle)
  const storedBundle = await putCadResource(caseDir, scope, 'cad_source_bundle', bundleText)
  const parentBundle = {
    ref: storedBundle.ref,
    sha256: storedBundle.digest,
    mediaType: 'application/json' as const,
  }
  const derivedBytes = new Uint8Array([10, 20, 30, 40])
  const mediaType = options.mediaType ?? 'model/step'
  const derived = await store.put(derivedBytes, derivedDescriptor(mediaType))
  const manifest: CadStateManifest = {
    schemaVersion: 1,
    scope,
    stateType: options.stateType ?? 'exploded',
    authorParameters: { jointValues: { 'cover-hinge': 35 } },
    parentBundle,
    provider: { providerId: 'fixture-cad', adapterVersion: '2.0.0' },
    derivedExport: {
      ref: derived.ref,
      sha256: derived.sha256,
      mediaType,
    },
  }
  const persisted = await persistCadState({ caseDir, scope, manifest, derivedBytes })
  const verified = await loadVerifiedCadState({ caseDir, scope, ref: persisted.ref })
  const source = await loadVerifiedCadSource(
    createLegacyCadSourceCasReader(caseDir, scope),
    parentBundle.ref,
    parentBundle.sha256,
  )
  return { root, caseDir, scope, manifest, verified, source, stateRef: persisted.ref }
}

function writeStructureInput(root: string, overrides: Record<string, unknown> = {}): string {
  const path = join(root, 'structure.input.json')
  writeFileSync(path, JSON.stringify({
    figure_number: 1,
    figure_type: 'mechanical.structure',
    model_path: 'part.step',
    views: ['front'],
    callouts: [{ numeral: '1', label: '壳体', model: 0 }],
    ...overrides,
  }))
  return path
}

type SourceFixture = {
  readonly root: string
  readonly caseDir: string
  readonly sourceRef: { readonly ref: string; readonly sha256: string; readonly mediaType: 'application/json' }
  readonly exportRef: string
  readonly modelBytes: string
  readonly inputPath: string
  readonly specPath: string
}

async function createSourceFixture(content = 'PART-STEP'): Promise<SourceFixture> {
  const { root, caseDir } = makeWorkspace()
  writeFileSync(join(root, 'part.step'), content)
  const imported = await createImportCadSourceTool({ cwd: root, workspaceRoot: root }).execute({
    case_id: 'case-1',
    case_dir: 'case-1',
    export_files: [{ path: 'part.step', format: 'STEP' }],
  }, toolExec()) as {
    bundle_ref: string
    bundle_sha256: string
    export_refs: string[]
  }
  const specPath = join(root, 'spec.md')
  writeFileSync(specPath, '## 具体实施方式\n\n壳体1。')
  return {
    root,
    caseDir,
    sourceRef: { ref: imported.bundle_ref, sha256: imported.bundle_sha256, mediaType: 'application/json' },
    exportRef: imported.export_refs[0] as string,
    modelBytes: content,
    inputPath: writeStructureInput(root),
    specPath,
  }
}

type MappingFixture = {
  readonly root: string
  readonly caseDir: string
  readonly scope: { readonly scopeType: 'case'; readonly caseId: string }
  readonly sourceRef: { readonly ref: string; readonly sha256: string; readonly mediaType: 'application/json' }
  readonly registryRef: { readonly ref: string; readonly sha256: string; readonly mediaType: 'application/json' }
  readonly bindingRef: { readonly ref: string; readonly sha256: string; readonly mediaType: 'application/json' }
  readonly resolution: CadMappingResolution
  readonly resolutionRef: { readonly ref: string; readonly sha256: string; readonly mediaType: 'application/json' }
  readonly inputPath: string
  readonly specPath: string
  readonly modelContent: string
  readonly modelSha256: string
  readonly componentIds: readonly string[]
}

async function createMappingFixture(): Promise<MappingFixture> {
  const { root, caseDir } = makeWorkspace('dsh-cad-mapping-cov-')
  const modelContent = 'ISO-10303-21;\nMAPPING-MODEL\nEND-ISO-10303-21;'
  const modelSha256 = sha256HexText(modelContent)
  writeFileSync(join(root, 'part.step'), modelContent)
  const imported = await createImportCadSourceTool({ cwd: root, workspaceRoot: root }).execute({
    case_id: 'case-1',
    case_dir: 'case-1',
    export_files: [{ path: 'part.step', format: 'STEP' }],
  }, toolExec()) as {
    bundle_ref: string
    bundle_sha256: string
    export_refs: string[]
  }
  const scope = { scopeType: 'case' as const, caseId: 'case-1' }
  const registry = await registerCadComponents(caseDir, {
    scope,
    create: [{ name: '底座' }, { name: '罩盖' }],
  })
  const ids = registry.registry.components.map(component => component.componentId)
  const rows: CadBindingRow[] = ids.map(componentId => ({
    componentId,
    providerId: 'cad-studio',
    cadObject: `cad-studio://fixture/object/${componentId}`,
    role: 'part',
    anchorRules: [
      { ruleId: 'primary-rule', kind: 'material_surface' },
      { ruleId: 'fallback-rule', kind: 'axis_endpoint' },
    ],
  }))
  const binding = await saveCadBindingTable(caseDir, { scope, componentRegistry: registry.ref, rows })
  const facade = createPatentCadSourceFacade()
  const provider: PatentCadSourceProvider = {
    providerId: 'cad-studio',
    kind: 'cad-studio',
    adapterVersion: '0.50.0-fixture',
    capabilities: ['resolve-objects'],
    resolveObjects: () => Promise.resolve({
      status: 'resolved' as const,
      anchors: [{
        ruleId: 'primary-rule',
        point3d: [1, 2, 3] as const,
        model: 0,
      }],
    }),
  }
  facade.registerProvider(provider)
  const sourceRef = { ref: imported.bundle_ref, sha256: imported.bundle_sha256, mediaType: 'application/json' as const }
  const saved = await resolveCadMappingSnapshot({
    caseDir,
    scope,
    bundle: sourceRef,
    componentRegistry: registry.ref,
    bindingTable: binding.ref,
    providerId: 'cad-studio',
    numerals: [
      { componentId: ids[0] as string, numeral: '1' },
      { componentId: ids[1] as string, numeral: '2' },
    ],
    facade,
  })
  const inputPath = join(root, 'mapping-structure.input.json')
  writeFileSync(inputPath, JSON.stringify({
    figure_number: 1,
    figure_type: 'mechanical.structure',
    model_path: 'part.step',
    views: ['front'],
    callouts: [
      { numeral: '1', label: '旧底座名', model: 0 },
      { numeral: '2', label: '旧罩盖名', model: 0 },
    ],
  }))
  const specPath = join(root, 'mapping-spec.md')
  writeFileSync(specPath, '## 具体实施方式\n\n底座1与罩盖2固定连接。')
  return {
    root,
    caseDir,
    scope,
    sourceRef,
    registryRef: registry.ref,
    bindingRef: binding.ref,
    resolution: saved.resolution,
    resolutionRef: saved.ref,
    inputPath,
    specPath,
    modelContent,
    modelSha256,
    componentIds: ids,
  }
}

function stateFigureInput(figureType: 'mechanical.structure' | 'mechanical.assembly'): Record<string, JsonValue> {
  return {
    figure_number: 1,
    figure_type: figureType,
    model_path: 'caller-supplied.step',
    views: ['front'],
    callouts: [{ numeral: '1', label: '支架', model: 0 }],
  }
}

const STRUCTURE_SPEC = '## 具体实施方式\n\n支架1围绕铰链展开。'

type StateBuildOutput = BuildPdirFigureArtifactToolOutput & {
  readonly cadStateRef?: { readonly ref: string; readonly sha256: string; readonly mediaType: 'application/json' }
  readonly cadStateType?: string
}

describe('build_pdir_figure_artifact CAD coverage', () => {
  it('prepares verified CAD state inputs across derived media formats and assembly purpose', async () => {
    const cases: readonly { readonly mediaType: DerivedMediaType; readonly figureType: 'mechanical.structure' | 'mechanical.assembly' }[] = [
      { mediaType: 'model/step', figureType: 'mechanical.structure' },
      { mediaType: 'model/iges', figureType: 'mechanical.structure' },
      { mediaType: 'application/octet-stream', figureType: 'mechanical.assembly' },
    ]
    for (const row of cases) {
      const fixture = await createStateFixture({ mediaType: row.mediaType })
      const inputPath = join(fixture.root, 'state.input.json')
      writeFileSync(inputPath, JSON.stringify(stateFigureInput(row.figureType)))
      const specPath = join(fixture.root, 'state.md')
      writeFileSync(specPath, STRUCTURE_SPEC)
      const executable = join(fixture.root, 'freecadcmd')
      writeFileSync(executable, '')
      const config: Config = {
        freecadExecutable: executable,
        freecadRenderTimeoutMs: 1000,
        cadAdmission: {
          gate: 'warning',
          requireInterferenceCheck: false,
          requireWallThicknessCheck: false,
        },
      }
      const tool = createBuildPdirFigureArtifactTool({
        cwd: fixture.root,
        workRoot: fixture.root,
        config,
        approvals: () => approvals,
        fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
        mechanicalStructureEnabled: true,
        mechanicalAssemblyEnabled: true,
        mechanicalReady: () => true,
        renderStructure: projectionPort([]),
        subprocess: precheckSubprocess(fixture.manifest.derivedExport.sha256, { valid: true }),
      })
      const prepared = await tool.execute({
        action: 'prepare',
        case_id: 'case-1',
        figure_input: inputPath,
        specification: specPath,
        cad_state_ref: fixture.stateRef,
      }, toolExec()) as StateBuildOutput
      expect(prepared.cadStateRef).toEqual(fixture.stateRef)
      expect(prepared.cadStateType).toBe('exploded')
      expect(prepared.cadSourceRef?.ref).toBe(fixture.manifest.parentBundle.ref)
      expect(prepared.cadAdmission?.status).toBe('failed')
    }
  })

  it('builds a verified CAD state input and returns state fields', async () => {
    const fixture = await createStateFixture()
    const inputPath = join(fixture.root, 'state.input.json')
    writeFileSync(inputPath, JSON.stringify(stateFigureInput('mechanical.structure')))
    const specPath = join(fixture.root, 'state.md')
    writeFileSync(specPath, STRUCTURE_SPEC)
    const captured: StructureRenderSpec[] = []
    const tool = createBuildPdirFigureArtifactTool({
      cwd: fixture.root,
      workRoot: fixture.root,
      approvals: () => approvals,
      fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
      mechanicalStructureEnabled: true,
      mechanicalReady: () => true,
      renderStructure: projectionPort(captured),
    })
    const built = await tool.execute({
      action: 'build',
      case_id: 'case-1',
      figure_input: inputPath,
      specification: specPath,
      semantic_receipt_ref: RECEIPT_REF,
      cad_state_ref: fixture.stateRef,
    }, toolExec()) as StateBuildOutput
    expect(built.ready).toBe(true)
    expect(built.cadStateRef).toEqual(fixture.stateRef)
    expect(built.cadStateType).toBe('exploded')
    expect(built.artifactRef).toMatch(/^drawing_artifact@[0-9a-f]{64}$/u)
    expect(captured).toHaveLength(1)
  })

  it('rejects state/source mismatches, model source conflicts and non-json bundle references', async () => {
    const fixture = await createStateFixture()
    const input = stateFigureInput('mechanical.structure')
    expect(() => preparePdirFigure({
      caseId: 'case-1' as CaseId,
      figureNumber: 1,
      figureInput: input,
      typeId: 'mechanical.structure',
      verifiedCadState: fixture.verified,
    })).toThrow(/派生状态必须与父 CAD 来源一同使用/u)

    const wrongSource = {
      ...fixture.source,
      bundleRef: {
        ref: `cad_source_bundle@${'1'.repeat(64)}`,
        sha256: '1'.repeat(64),
        mediaType: 'application/json' as const,
      },
    }
    expect(() => preparePdirFigure({
      caseId: 'case-1' as CaseId,
      figureNumber: 1,
      figureInput: input,
      typeId: 'mechanical.structure',
      verifiedCadSource: wrongSource,
      verifiedCadState: fixture.verified,
    })).toThrow(/父来源与当前来源版本不一致/u)

    const prepared = preparePdirFigure({
      caseId: 'case-1' as CaseId,
      figureNumber: 1,
      figureInput: input,
      typeId: 'mechanical.structure',
      verifiedCadSource: fixture.source,
      verifiedCadState: fixture.verified,
      specification: { text: STRUCTURE_SPEC, sourceRef: specificationSourceRef(STRUCTURE_SPEC) },
    })
    expect(prepared.cadStateRef).toEqual(fixture.stateRef)
    expect(prepared.cadStateType).toBe('exploded')
    expect(prepared.sourceIntegrity).toBe('verified')
    expect(prepared.cadSourceRef).toEqual(fixture.manifest.parentBundle)

    expect(() => preparePdirFigure({
      caseId: 'case-1' as CaseId,
      figureNumber: 1,
      figureInput: input,
      typeId: 'mechanical.structure',
      verifiedCadSource: fixture.source,
      modelSources: [{ ref: 'model.step', sha256: 'a'.repeat(64), mediaType: 'model/step' }],
    })).toThrow(/同一请求不能同时给出已验证 CAD 来源与外部模型来源摘要/u)

    const nonJsonSource = {
      ...fixture.source,
      bundleRef: {
        ...fixture.source.bundleRef,
        mediaType: 'image/svg+xml' as const,
      },
    }
    expect(() => preparePdirFigure({
      caseId: 'case-1' as CaseId,
      figureNumber: 1,
      figureInput: { figure_type: 'mechanical.structure', model_path: 'caller-supplied.step', views: ['front'] },
      typeId: 'mechanical.structure',
      verifiedCadSource: nonJsonSource,
    })).toThrow(/CAD 来源清单引用必须是 application\/json/u)

    const circuitInput = {
      figure_type: 'circuit',
      circuit: {
        components: [{ id: 'r1', kind: 'resistor', label: '10', col: 0, row: 0 }],
        connections: [],
      },
    }
    const conflictingSources: readonly SourceContentRef[] = [
      { ref: 'model.step', sha256: 'a'.repeat(64), mediaType: 'model/step' },
      { ref: 'model.step', sha256: 'b'.repeat(64), mediaType: 'model/step' },
    ]
    expect(() => preparePdirFigure({
      caseId: 'case-1' as CaseId,
      figureNumber: 1,
      figureInput: circuitInput,
      typeId: 'electrical.circuit',
      modelSources: conflictingSources,
    })).toThrow(/摘要或媒体类型不一致/u)

    const consistentSources: readonly SourceContentRef[] = [
      { ref: 'model.step', sha256: 'a'.repeat(64), mediaType: 'model/step' },
      { ref: 'model.step', sha256: 'a'.repeat(64), mediaType: 'model/step' },
    ]
    expect(() => preparePdirFigure({
      caseId: 'case-1' as CaseId,
      figureNumber: 1,
      figureInput: circuitInput,
      typeId: 'electrical.circuit',
      modelSources: consistentSources,
    })).not.toThrow()
  })

  it('builds through buildPdirFigureArtifact with a verified CAD state', async () => {
    const fixture = await createStateFixture()
    const caseDir = fixture.caseDir
    const built = await buildPdirFigureArtifact({
      caseId: 'case-1' as CaseId,
      figureNumber: 1,
      figureInput: stateFigureInput('mechanical.structure'),
      typeId: 'mechanical.structure',
      caseDir,
      outputDir: join(caseDir, 'out'),
      filename: 'fig1',
      style: resolveDrawingStyle({ office: 'cnipa', typeId: 'mechanical.structure' }),
      fontName: 'Helvetica',
      dotEngine: 'dot',
      fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
      receiptRef: RECEIPT_REF,
      approvals,
      specification: { text: STRUCTURE_SPEC, sourceRef: specificationSourceRef(STRUCTURE_SPEC) },
      verifiedCadSource: fixture.source,
      verifiedCadState: fixture.verified,
      renderStructure: projectionPort([]),
    })
    expect(built.cadStateRef).toEqual(fixture.stateRef)
    expect(built.cadStateType).toBe('exploded')
  })

  it('reports admission precheck failures through warning and error gates', async () => {
    const source = await createSourceFixture()
    const executable = join(source.root, 'freecadcmd')
    writeFileSync(executable, '')
    const exec = toolExec()

    // No freecadExecutable configured: precheck throws setup_required; warning keeps a gap.
    const warningTool = createBuildPdirFigureArtifactTool({
      cwd: source.root,
      workRoot: source.root,
      config: {
        freecadExecutable: join(source.root, 'missing-freecadcmd'),
        cadAdmission: { gate: 'warning', requireInterferenceCheck: false, requireWallThicknessCheck: false },
      },
      approvals: () => approvals,
      fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
      mechanicalStructureEnabled: true,
      mechanicalReady: () => true,
      renderStructure: projectionPort([]),
      subprocess: precheckSubprocess(sha256HexText(source.modelBytes), { valid: false }),
    })
    const warned = await warningTool.execute({
      action: 'prepare',
      case_id: 'case-1',
      figure_input: source.inputPath,
      specification: source.specPath,
      cad_source_ref: source.sourceRef,
    }, exec) as BuildPdirFigureArtifactToolOutput
    expect(warned.issues.join('\n')).toContain('setup_required')
    expect(warned.cadAdmission?.assessmentIssues.length).toBeGreaterThan(0)

    // Omitted freecadExecutable resolves automatically; warning gate still yields a precheck assessment.
    const omittedExecutableTool = createBuildPdirFigureArtifactTool({
      cwd: source.root,
      workRoot: source.root,
      config: {
        cadAdmission: { gate: 'warning', requireInterferenceCheck: false, requireWallThicknessCheck: false },
      },
      approvals: () => approvals,
      fontFiles: [],
      mechanicalStructureEnabled: true,
      mechanicalReady: () => true,
      renderStructure: projectionPort([]),
      subprocess: precheckSubprocess(sha256HexText(source.modelBytes), { valid: true }),
    })
    const omittedExecutable = await omittedExecutableTool.execute({
      action: 'prepare',
      case_id: 'case-1',
      figure_input: source.inputPath,
      specification: source.specPath,
      cad_source_ref: source.sourceRef,
    }, exec) as BuildPdirFigureArtifactToolOutput
    expect(omittedExecutable.cadAdmission).toBeDefined()

    // No freecadExecutable configured with error gate rethrows setup_required.
    const errorNoExecutable = createBuildPdirFigureArtifactTool({
      cwd: source.root,
      workRoot: source.root,
      config: {
        freecadExecutable: join(source.root, 'missing-freecadcmd'),
        cadAdmission: { gate: 'error', requireInterferenceCheck: false, requireWallThicknessCheck: false },
      },
      approvals: () => approvals,
      fontFiles: [],
      mechanicalStructureEnabled: true,
      mechanicalReady: () => true,
      renderStructure: projectionPort([]),
      subprocess: precheckSubprocess(sha256HexText(source.modelBytes), { valid: false }),
    })
    await expect(errorNoExecutable.execute({
      action: 'prepare',
      case_id: 'case-1',
      figure_input: source.inputPath,
      specification: source.specPath,
      cad_source_ref: source.sourceRef,
    }, exec)).rejects.toMatchObject({ code: 'setup_required' })

    // Subprocess missing: warning records a gap; error throws setup_required.
    for (const gate of ['warning', 'error'] as const) {
      const noSubprocess = createBuildPdirFigureArtifactTool({
        cwd: source.root,
        workRoot: source.root,
        config: {
          cadAdmission: { gate, requireInterferenceCheck: false, requireWallThicknessCheck: false },
        },
        approvals: () => approvals,
        fontFiles: [],
        mechanicalStructureEnabled: true,
        mechanicalReady: () => true,
        renderStructure: projectionPort([]),
      })
      if (gate === 'warning') {
        const prepared = await noSubprocess.execute({
          action: 'prepare',
          case_id: 'case-1',
          figure_input: source.inputPath,
          specification: source.specPath,
          cad_source_ref: source.sourceRef,
        }, exec) as BuildPdirFigureArtifactToolOutput
        expect(prepared.issues.join('\n')).toContain('subprocess')
      } else {
        await expect(noSubprocess.execute({
          action: 'prepare',
          case_id: 'case-1',
          figure_input: source.inputPath,
          specification: source.specPath,
          cad_source_ref: source.sourceRef,
        }, exec)).rejects.toMatchObject({ code: 'setup_required' })
      }
    }

    // A non-PatentToolError from precheck (figure-sources not writable) is rethrown unchanged.
    const casRoot = join(source.caseDir, 'figure-sources')
    chmodSync(casRoot, 0o555)
    try {
      const filesystemTool = createBuildPdirFigureArtifactTool({
        cwd: source.root,
        workRoot: source.root,
        config: {
          freecadExecutable: executable,
          cadAdmission: { gate: 'warning', requireInterferenceCheck: false, requireWallThicknessCheck: false },
        },
        approvals: () => approvals,
        fontFiles: [],
        mechanicalStructureEnabled: true,
        mechanicalReady: () => true,
        renderStructure: projectionPort([]),
        subprocess: precheckSubprocess(sha256HexText(source.modelBytes), { valid: false }),
      })
      const error = await filesystemTool.execute({
        action: 'prepare',
        case_id: 'case-1',
        figure_input: source.inputPath,
        specification: source.specPath,
        cad_source_ref: source.sourceRef,
      }, exec).then(() => undefined, (reason: unknown) => reason)
      expect(error).toBeInstanceOf(Error)
      expect((error as Error).name).not.toBe('PatentToolError')
      expect((error as NodeJS.ErrnoException).code).toBe('EACCES')
    } finally {
      chmodSync(casRoot, 0o755)
    }
  })

  it('rejects conflicting harness inputs across waivers, CAD refs and edge policy', async () => {
    const source = await createSourceFixture()
    const tool = createBuildPdirFigureArtifactTool({
      cwd: source.root,
      workRoot: source.root,
      approvals: () => approvals,
      fontFiles: [],
      mechanicalStructureEnabled: true,
      mechanicalReady: () => true,
      renderStructure: projectionPort([]),
    })
    const exec = toolExec()
    const nonProjection = join(source.root, 'section.json')
    writeFileSync(nonProjection, JSON.stringify({
      figure_number: 1,
      figure_type: 'cross_section',
      sections: { parts: [{ label: '壳体', outline: [[1, 1], [9, 1], [9, 9], [1, 9]], hatch: 'none' }] },
    }))
    const waiverRef = {
      ref: `cad_admission_waiver@${'a'.repeat(64)}`,
      sha256: 'a'.repeat(64),
      mediaType: 'application/json' as const,
    }
    await expect(tool.execute({
      action: 'prepare',
      case_id: 'case-1',
      figure_input: nonProjection,
      cad_admission_waiver_ref: waiverRef,
    }, exec)).rejects.toMatchObject({ code: 'invalid_tool_input' })
    await expect(tool.execute({
      action: 'prepare',
      case_id: 'case-1',
      figure_input: nonProjection,
      cad_admission_waiver_receipt_ref: RECEIPT_REF,
    }, exec)).rejects.toMatchObject({ code: 'invalid_tool_input' })
    await expect(tool.execute({
      action: 'prepare',
      case_id: 'case-1',
      figure_input: nonProjection,
      cad_admission_waiver_ref: waiverRef,
      cad_admission_waiver_receipt_ref: 'not-a-receipt',
    }, exec)).rejects.toThrow(/figure_review@/u)
    const validSourceRef = {
      ref: `cad_source_bundle@${'c'.repeat(64)}`,
      sha256: 'c'.repeat(64),
      mediaType: 'application/json' as const,
    }
    await expect(tool.execute({
      action: 'prepare',
      case_id: 'case-1',
      figure_input: nonProjection,
      cad_source_ref: validSourceRef,
    }, exec)).rejects.toThrow(/CAD 来源引用只适用于/u)
    await expect(tool.execute({
      action: 'prepare',
      case_id: 'case-1',
      figure_input: source.inputPath,
      cad_component_registry_ref: {
        ref: `cad_component_registry@${'d'.repeat(64)}`,
        sha256: 'd'.repeat(64),
        mediaType: 'application/json',
      },
    }, exec)).rejects.toThrow(/cad_mapping_resolution_ref/u)
    await expect(tool.execute({
      action: 'prepare',
      case_id: 'case-1',
      figure_input: nonProjection,
      structure_edge_policy: { drop_edge_kinds: ['seam'] },
    }, exec)).rejects.toThrow(/只适用于 mechanical\.structure/u)

    // Empty edge policy normalizes to undefined and still prepares.
    const prepared = await tool.execute({
      action: 'prepare',
      case_id: 'case-1',
      figure_input: source.inputPath,
      structure_edge_policy: {},
    }, exec) as BuildPdirFigureArtifactToolOutput
    expect(prepared.figureNumber).toBe(1)
  })

  it('runs waiver gates for invalid records, gate off, missing source and missing approvals', async () => {
    const source = await createSourceFixture()
    const executable = join(source.root, 'freecadcmd')
    writeFileSync(executable, '')
    const scope = { scopeType: 'case' as const, caseId: 'case-1' }
    const modelSha = /^figure-sources\/([0-9a-f]{64})\.step$/u.exec(source.exportRef)?.[1]
    expect(modelSha).toBeDefined()
    const waiverRef = await persistCadAdmissionWaiver({
      caseDir: source.caseDir,
      scope,
      waiver: {
        schemaVersion: 1,
        scope,
        target: { bundleSha256: source.sourceRef.sha256, modelSha256: 'f'.repeat(64) },
        waives: [{ checkId: 'cad-shape-valid', ruleVersion: 1 }],
        reason: '批准以人工复核替代该预检项',
      },
    })
    const config: Config = {
      freecadExecutable: executable,
      cadAdmission: { gate: 'warning', requireInterferenceCheck: false, requireWallThicknessCheck: false },
    }
    const tool = createBuildPdirFigureArtifactTool({
      cwd: source.root,
      workRoot: source.root,
      config,
      approvals: () => approvals,
      fontFiles: [],
      mechanicalStructureEnabled: true,
      mechanicalReady: () => true,
      renderStructure: projectionPort([]),
      subprocess: precheckSubprocess(sha256HexText(source.modelBytes), { valid: false }),
    })
    const exec = toolExec()
    const prepared = await tool.execute({
      action: 'prepare',
      case_id: 'case-1',
      figure_input: source.inputPath,
      specification: source.specPath,
      cad_source_ref: source.sourceRef,
      cad_admission_waiver_ref: waiverRef,
      cad_admission_waiver_receipt_ref: RECEIPT_REF,
    }, exec) as BuildPdirFigureArtifactToolOutput
    expect(prepared.issues.join('\n')).toContain('target-mismatch')

    // Waiver supplied while the admission gate is off.
    const gateOff = createBuildPdirFigureArtifactTool({
      cwd: source.root,
      workRoot: source.root,
      approvals: () => approvals,
      fontFiles: [],
      mechanicalStructureEnabled: true,
      mechanicalReady: () => true,
      renderStructure: projectionPort([]),
    })
    await expect(gateOff.execute({
      action: 'prepare',
      case_id: 'case-1',
      figure_input: source.inputPath,
      specification: source.specPath,
      cad_source_ref: source.sourceRef,
      cad_admission_waiver_ref: waiverRef,
      cad_admission_waiver_receipt_ref: RECEIPT_REF,
    }, exec)).rejects.toMatchObject({ code: 'invalid_tool_input' })

    // Waiver without a verified CAD source.
    const warningNoSource = createBuildPdirFigureArtifactTool({
      cwd: source.root,
      workRoot: source.root,
      config: { cadAdmission: { gate: 'warning' } },
      approvals: () => approvals,
      fontFiles: [],
      mechanicalStructureEnabled: true,
      mechanicalReady: () => true,
      renderStructure: projectionPort([]),
    })
    await expect(warningNoSource.execute({
      action: 'prepare',
      case_id: 'case-1',
      figure_input: source.inputPath,
      cad_admission_waiver_ref: waiverRef,
      cad_admission_waiver_receipt_ref: RECEIPT_REF,
    }, exec)).rejects.toMatchObject({ code: 'invalid_tool_input' })

    // Waiver without approvals service.
    const noApprovals = createBuildPdirFigureArtifactTool({
      cwd: source.root,
      workRoot: source.root,
      config,
      fontFiles: [],
      mechanicalStructureEnabled: true,
      mechanicalReady: () => true,
      renderStructure: projectionPort([]),
    })
    await expect(noApprovals.execute({
      action: 'prepare',
      case_id: 'case-1',
      figure_input: source.inputPath,
      specification: source.specPath,
      cad_source_ref: source.sourceRef,
      cad_admission_waiver_ref: waiverRef,
      cad_admission_waiver_receipt_ref: RECEIPT_REF,
    }, exec)).rejects.toMatchObject({ code: 'setup_required' })
  })

  it('applies a mapping-bound waiver and rejects mismatched state/resolution parents', async () => {
    const mapping = await createMappingFixture()
    const executable = join(mapping.root, 'freecadcmd')
    writeFileSync(executable, '')
    const waiverRef = await persistCadAdmissionWaiver({
      caseDir: mapping.caseDir,
      scope: mapping.scope,
      waiver: {
        schemaVersion: 1,
        scope: mapping.scope,
        target: {
          bundleSha256: mapping.sourceRef.sha256,
          modelSha256: mapping.modelSha256,
          mappingSha256: mapping.resolutionRef.sha256,
        },
        waives: [{ checkId: 'cad-shape-valid', ruleVersion: 1 }],
        reason: '批准以人工复核替代该预检项',
      },
    })
    const config: Config = {
      freecadExecutable: executable,
      cadAdmission: { gate: 'error', requireInterferenceCheck: false, requireWallThicknessCheck: false },
    }
    const tool = createBuildPdirFigureArtifactTool({
      cwd: mapping.root,
      workRoot: mapping.root,
      config,
      approvals: () => approvals,
      fontFiles: [],
      mechanicalStructureEnabled: true,
      mechanicalReady: () => true,
      renderStructure: projectionPort([]),
      subprocess: precheckSubprocess(mapping.modelSha256, { valid: false }),
    })
    const exec = toolExec()
    const prepared = await tool.execute({
      action: 'prepare',
      case_id: 'case-1',
      figure_input: mapping.inputPath,
      specification: mapping.specPath,
      cad_mapping_resolution_ref: mapping.resolutionRef,
      cad_admission_waiver_ref: waiverRef,
      cad_admission_waiver_receipt_ref: RECEIPT_REF,
    }, exec) as BuildPdirFigureArtifactToolOutput
    expect(prepared.ready).toBe(true)
    expect(prepared.issues.join('\n')).toContain('CAD 几何准入已豁免')
    expect(prepared.cadAdmission?.findings).toEqual(expect.arrayContaining([
      expect.objectContaining({ check: 'cad-shape-valid', waived: true, waiverRef: waiverRef.ref }),
    ]))

    const state = await createStateFixture({ root: mapping.root })
    await expect(tool.execute({
      action: 'prepare',
      case_id: 'case-1',
      figure_input: mapping.inputPath,
      cad_state_ref: state.stateRef,
      cad_mapping_resolution_ref: mapping.resolutionRef,
    }, exec)).rejects.toMatchObject({ code: 'file_conflict' })

    const renamed = await registerCadComponents(mapping.caseDir, {
      scope: mapping.scope,
      update: [{ componentId: mapping.componentIds[0] as string, name: '新底座' }],
    })
    const tampered: CadMappingResolution = { ...mapping.resolution, componentRegistry: renamed.ref }
    const meta = await putCadResource(mapping.caseDir, mapping.scope, 'cad_mapping_resolution', canonicalJson(tampered))
    const tamperedRef = { ref: meta.ref, sha256: meta.digest, mediaType: 'application/json' as const }
    await expect(tool.execute({
      action: 'prepare',
      case_id: 'case-1',
      figure_input: mapping.inputPath,
      specification: mapping.specPath,
      cad_mapping_resolution_ref: tamperedRef,
    }, exec)).rejects.toThrow(/映射解析快照、映射表与部件登记版本互不一致/u)

    await expect(tool.execute({
      action: 'prepare',
      case_id: 'case-1',
      figure_input: mapping.inputPath,
      specification: mapping.specPath,
      cad_mapping_resolution_ref: mapping.resolutionRef,
      cad_component_registry_ref: renamed.ref,
    }, exec)).rejects.toMatchObject({ code: 'file_conflict' })
  })

  it('rejects a state bound source mismatch and blocks blocking CAD bindings', async () => {
    const state = await createStateFixture()
    const inputPath = join(state.root, 'state.input.json')
    writeFileSync(inputPath, JSON.stringify(stateFigureInput('mechanical.structure')))
    const tool = createBuildPdirFigureArtifactTool({
      cwd: state.root,
      workRoot: state.root,
      approvals: () => approvals,
      fontFiles: [],
      mechanicalStructureEnabled: true,
      mechanicalReady: () => true,
      renderStructure: projectionPort([]),
    })
    await expect(tool.execute({
      action: 'prepare',
      case_id: 'case-1',
      figure_input: inputPath,
      cad_state_ref: state.stateRef,
      cad_source_ref: {
        ref: `cad_source_bundle@${'e'.repeat(64)}`,
        sha256: 'e'.repeat(64),
        mediaType: 'application/json',
      },
    }, toolExec())).rejects.toMatchObject({ code: 'file_conflict' })

    const mapping = await createMappingFixture()
    const conflicting = await putCadResource(
      mapping.caseDir,
      mapping.scope,
      'cad_mapping_resolution',
      canonicalJson({
        ...mapping.resolution,
        rows: mapping.resolution.rows.map((row, index) => index === 0 ? { ...row, providerId: 'other-provider' } : row),
      }),
    )
    const bindingTool = createBuildPdirFigureArtifactTool({
      cwd: mapping.root,
      workRoot: mapping.root,
      approvals: () => approvals,
      fontFiles: [],
      mechanicalStructureEnabled: true,
      mechanicalReady: () => true,
      renderStructure: projectionPort([]),
    })
    await expect(bindingTool.execute({
      action: 'build',
      case_id: 'case-1',
      figure_input: mapping.inputPath,
      specification: mapping.specPath,
      semantic_receipt_ref: RECEIPT_REF,
      cad_mapping_resolution_ref: {
        ref: conflicting.ref,
        sha256: conflicting.digest,
        mediaType: 'application/json',
      },
    }, toolExec())).rejects.toThrow(/CAD 映射核对阻断正式构建/u)
  })

  it('renders evidence levels and projection SVG summaries', () => {
    const tool = createBuildPdirFigureArtifactTool()
    const rendered = tool.output?.render?.({}, {
      action: 'build',
      figureId: 'fig-1',
      figureNumber: 1,
      semanticDigest: 'a'.repeat(64),
      ready: true,
      missingEvidence: [],
      issues: [],
      artifactRef: `drawing_artifact@${'b'.repeat(64)}`,
      svgPath: 'fig1.pdir.svg',
      svgSha256: 'c'.repeat(64),
      inputPath: 'input.json',
      geometryPath: 'geometry.json',
      sourceIntegrity: 'verified',
      evidenceLevel: 'authored',
      projectionSvgs: [
        {
          viewName: 'front',
          originalRef: { ref: 'orig-1', sha256: '1'.repeat(64), mediaType: 'image/svg+xml' },
          processedRef: { ref: 'proc-1', sha256: '2'.repeat(64), mediaType: 'image/svg+xml' },
          removed: [{ kind: 'seam', count: 2 }],
        },
        {
          viewName: 'top',
          originalRef: { ref: 'orig-2', sha256: '3'.repeat(64), mediaType: 'image/svg+xml' },
          processedRef: { ref: 'proc-2', sha256: '4'.repeat(64), mediaType: 'image/svg+xml' },
          removed: [],
        },
      ],
    }) as { type: string; text: string }[] | undefined
    const text = rendered?.[0]?.text ?? ''
    expect(text).toContain('来源证据水平：authored')
    expect(text).toContain('轮廓处理 front：删除 seam×2')
    expect(text).toContain('轮廓处理 top：删除 无')
  })
})
