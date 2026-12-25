import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type {
  ApprovalReceiptVerifier,
  CadBindingRow,
  SourceContentRef,
} from '@deepseek-ai/dsh-patent-core'
import type { StructureRenderPort, StructureRenderSpec } from '../src/figure/freecad-renderer.ts'
import {
  createPatentCadSourceFacade,
  type PatentCadSourceProvider,
} from '../src/figure/cad-source-service.ts'
import { registerCadComponents } from '../src/figure/pdir/cad-component-registry-store.ts'
import { saveCadBindingTable } from '../src/figure/pdir/cad-binding-store.ts'
import { createImportCadSourceTool } from '../src/tool/import-cad-source.ts'
import { createResolveCadMappingTool } from '../src/tool/resolve-cad-mapping.ts'
import { createBuildPdirFigureArtifactTool } from '../src/tool/build-pdir-figure-artifact.ts'
import type { BuildPdirFigureArtifactToolOutput } from '../src/tool/build-pdir-figure-artifact.ts'
import { PatentToolError } from '../src/error.ts'

const RECEIPT_REF = `figure_review@${'b'.repeat(64)}`
const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function workspace(): { readonly root: string; readonly caseDir: string } {
  const root = mkdtempSync(join(tmpdir(), 'dsh-cad-mapping-'))
  tempDirs.push(root)
  const caseDir = join(root, 'case-1')
  mkdirSync(caseDir, { recursive: true })
  writeFileSync(join(root, 'part.step'), 'ISO-10303-21;\nMAPPING-MODEL\nEND-ISO-10303-21;')
  return { root, caseDir }
}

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
  return found[0] as string
}

function refOf(ref: string, sha256: string): SourceContentRef {
  return { ref, sha256, mediaType: 'application/json' }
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
    }))
    for (const view of views) {
      writeFileSync(
        join(spec.outputDir, `fig${String(spec.figureNumber)}_${view.name}.svg`),
        '<svg xmlns="http://www.w3.org/2000/svg"><path d="M 0 0 L 1 1"/></svg>',
      )
    }
    return { ok: true, manifestPath }
  }
}

async function seed(
  root: string,
  caseDir: string,
  providerState: { points: Record<string, readonly [number, number, number]>; statuses?: Record<string, 'resolved' | 'missing' | 'ambiguous' | 'not_assessed'>; model?: number; calls: number },
) {
  const imported = await createImportCadSourceTool({ cwd: root, workspaceRoot: root }).execute({
    case_id: 'case-1',
    case_dir: 'case-1',
    export_files: [{ path: 'part.step', format: 'STEP' }],
  }, { signal: new AbortController().signal } as never) as {
    bundle_ref: string
    bundle_sha256: string
  }
  const scope = { scopeType: 'case' as const, caseId: 'case-1' }
  const registry = await registerCadComponents(caseDir, {
    scope,
    create: [{ name: '底座' }, { name: '罩盖' }],
  })
  const ids = registry.registry.components.map(component => component.componentId)
  const objects = new Map([
    [`cad-studio://fixture/object/${ids[0]}`, ids[0] as string],
    [`cad-studio://fixture/object/${ids[1]}`, ids[1] as string],
  ])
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
    resolveObjects: (request) => {
      providerState.calls += 1
      const componentId = objects.get(request.cadObject) as string
      const status = providerState.statuses?.[componentId] ?? 'resolved'
      return Promise.resolve({
        status,
        anchors: status === 'resolved' ? [{
          ruleId: request.rules[0]?.ruleId ?? 'primary-rule',
          point3d: providerState.points[componentId] as [number, number, number],
          model: providerState.model ?? 0,
        }] : [],
      })
    },
  }
  facade.registerProvider(provider)
  const numerals = [
    { componentId: ids[0] as string, numeral: '1' },
    { componentId: ids[1] as string, numeral: '2' },
  ]
  return {
    facade,
    numerals,
    ids,
    sourceRef: refOf(imported.bundle_ref, imported.bundle_sha256),
    registryRef: registry.ref,
    bindingRef: binding.ref,
  }
}

function figureInput(root: string): string {
  const path = join(root, 'structure.input.json')
  writeFileSync(path, JSON.stringify({
    figure_number: 1,
    figure_type: 'mechanical.structure',
    model_path: 'part.step',
    views: ['front'],
    callouts: [
      { numeral: '1', label: '旧底座名', model: 0 },
      { numeral: '2', label: '旧罩盖名', model: 0 },
    ],
  }))
  return path
}

function approvals(): ApprovalReceiptVerifier {
  return {
    verify: request => Promise.resolve({ receiptRef: request.receiptRef, issuer: 'host', decision: 'approved' }),
  }
}

describe('independent CAD mapping resolution snapshots', () => {
  it('resolves once through the model tool and makes prepare/build read the same immutable snapshot', async () => {
    const { root, caseDir } = workspace()
    const state: { calls: number; points: Record<string, readonly [number, number, number]> } = {
      calls: 0,
      points: {},
    }
    const seeded = await seed(root, caseDir, state)
    state.points[seeded.ids[0] as string] = [1, 2, 3]
    state.points[seeded.ids[1] as string] = [4, 5, 6]
    const resolveTool = createResolveCadMappingTool({
      cwd: root,
      workspaceRoot: root,
      getFacade: () => seeded.facade,
    })
    const exec = { signal: new AbortController().signal } as never
    const resolved = await resolveTool.execute({
      case_id: 'case-1',
      case_dir: 'case-1',
      cad_source_ref: seeded.sourceRef,
      cad_component_registry_ref: seeded.registryRef,
      cad_binding_table_ref: seeded.bindingRef,
      provider_id: 'cad-studio',
      numerals: seeded.numerals.map(item => ({ component_id: item.componentId, numeral: item.numeral })),
    }, exec) as { mapping_resolution_ref: string; mapping_resolution_sha256: string; resolved_count: number }
    expect(resolved.mapping_resolution_ref).toMatch(/^cad_mapping_resolution@[0-9a-f]{64}$/u)
    expect(resolved.resolved_count).toBe(2)
    expect(state.calls).toBe(2)
    const snapshotRef = refOf(resolved.mapping_resolution_ref, resolved.mapping_resolution_sha256)

    const captured: StructureRenderSpec[] = []
    const buildTool = createBuildPdirFigureArtifactTool({
      cwd: root,
      workRoot: root,
      approvals,
      fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
      mechanicalStructureEnabled: true,
      mechanicalReady: () => true,
      renderStructure: projectionPort(captured),
    })
    const inputPath = figureInput(root)
    const specPath = join(root, 'spec.md')
    writeFileSync(specPath, '## 具体实施方式\n\n底座1与罩盖2固定连接。')

    // Provider 改变返回值后，仅凭快照的 prepare/build 不得重新解析。
    state.points[seeded.ids[0] as string] = [90, 90, 90]
    state.points[seeded.ids[1] as string] = [91, 91, 91]
    const prepared = await buildTool.execute({
      action: 'prepare',
      case_id: 'case-1',
      figure_input: inputPath,
      specification: specPath,
      cad_mapping_resolution_ref: snapshotRef,
    }, exec) as BuildPdirFigureArtifactToolOutput
    expect(prepared.sourceIntegrity).toBe('verified')
    expect(prepared.cadMappingResolutionRef).toEqual(snapshotRef)
    expect(prepared.cadComponentRegistryRef).toEqual(seeded.registryRef)
    expect(prepared.cadSourceRef).toEqual(seeded.sourceRef)
    expect(state.calls).toBe(2)

    const built = await buildTool.execute({
      action: 'build',
      case_id: 'case-1',
      figure_input: inputPath,
      specification: specPath,
      semantic_receipt_ref: RECEIPT_REF,
      cad_mapping_resolution_ref: snapshotRef,
    }, exec) as BuildPdirFigureArtifactToolOutput
    expect(built.semanticDigest).toBe(prepared.semanticDigest)
    expect(state.calls).toBe(2)
    expect(captured).toHaveLength(1)
    expect(captured[0]?.callouts.map(callout => callout.point3d)).toEqual([[1, 2, 3], [4, 5, 6]])
    expect(captured[0]?.callouts.map(callout => callout.model)).toEqual([0, 0])

    const second = await resolveTool.execute({
      case_id: 'case-1',
      case_dir: 'case-1',
      cad_source_ref: seeded.sourceRef,
      cad_component_registry_ref: seeded.registryRef,
      cad_binding_table_ref: seeded.bindingRef,
      provider_id: 'cad-studio',
      numerals: seeded.numerals.map(item => ({ component_id: item.componentId, numeral: item.numeral })),
    }, exec) as { mapping_resolution_ref: string; mapping_resolution_sha256: string }
    expect(second.mapping_resolution_ref).not.toBe(resolved.mapping_resolution_ref)
    const secondPrepared = await buildTool.execute({
      action: 'prepare',
      case_id: 'case-1',
      figure_input: inputPath,
      specification: specPath,
      cad_mapping_resolution_ref: refOf(second.mapping_resolution_ref, second.mapping_resolution_sha256),
    }, exec) as BuildPdirFigureArtifactToolOutput
    expect(secondPrepared.semanticDigest).not.toBe(prepared.semanticDigest)
  })

  it('rejects resolution drift, cross-reference mismatches and tampered snapshots', async () => {
    const { root, caseDir } = workspace()
    const state: { calls: number; points: Record<string, readonly [number, number, number]> } = { calls: 0, points: {} }
    const seeded = await seed(root, caseDir, state)
    state.points[seeded.ids[0] as string] = [1, 2, 3]
    state.points[seeded.ids[1] as string] = [4, 5, 6]
    const resolveTool = createResolveCadMappingTool({ cwd: root, workspaceRoot: root, getFacade: () => seeded.facade })
    const exec = { signal: new AbortController().signal } as never
    const resolved = await resolveTool.execute({
      case_id: 'case-1', case_dir: 'case-1',
      cad_source_ref: seeded.sourceRef, cad_component_registry_ref: seeded.registryRef,
      cad_binding_table_ref: seeded.bindingRef, provider_id: 'cad-studio',
      numerals: seeded.numerals.map(item => ({ component_id: item.componentId, numeral: item.numeral })),
    }, exec) as { mapping_resolution_ref: string; mapping_resolution_sha256: string }
    const snapshotRef = refOf(resolved.mapping_resolution_ref, resolved.mapping_resolution_sha256)
    const inputPath = figureInput(root)
    const specPath = join(root, 'spec.md')
    writeFileSync(specPath, '## 具体实施方式\n\n底座1与罩盖2固定连接。')
    const buildTool = createBuildPdirFigureArtifactTool({
      cwd: root, workRoot: root, approvals, fontFiles: [],
      mechanicalStructureEnabled: true, mechanicalReady: () => true, renderStructure: projectionPort([]),
    })
    const secondBundle = await createImportCadSourceTool({ cwd: root, workspaceRoot: root }).execute({
      case_id: 'case-1', case_dir: 'case-1',
      export_files: [{ path: 'part.step', format: 'STEP' }],
      limitations: ['第二来源版本'],
    }, exec) as { bundle_ref: string; bundle_sha256: string }
    await expect(buildTool.execute({
      action: 'prepare', case_id: 'case-1', figure_input: inputPath, specification: specPath,
      cad_mapping_resolution_ref: snapshotRef,
      cad_source_ref: refOf(secondBundle.bundle_ref, secondBundle.bundle_sha256),
    }, exec)).rejects.toMatchObject({ code: 'file_conflict' })
    const renamed = await registerCadComponents(caseDir, {
      scope: { scopeType: 'case', caseId: 'case-1' },
      update: [{ componentId: seeded.ids[0] as string, name: '新底座' }],
    })
    await expect(buildTool.execute({
      action: 'prepare', case_id: 'case-1', figure_input: inputPath, specification: specPath,
      cad_mapping_resolution_ref: snapshotRef, cad_component_registry_ref: renamed.ref,
    }, exec)).rejects.toMatchObject({ code: 'file_conflict' })

    const snapshotFile = findFile(join(caseDir, 'cad-resources'), `cad_mapping_resolution@${resolved.mapping_resolution_sha256}`)
    chmodSync(snapshotFile, 0o644)
    writeFileSync(snapshotFile, '{"schemaVersion":1}')
    for (const action of ['prepare', 'build'] as const) {
      const error = await buildTool.execute({
        action, case_id: 'case-1', figure_input: inputPath, specification: specPath,
        cad_mapping_resolution_ref: snapshotRef,
        ...(action === 'build' ? { semantic_receipt_ref: RECEIPT_REF } : {}),
      }, exec).then(() => undefined, (reason: unknown) => reason)
      expect(error).toBeInstanceOf(PatentToolError)
    }
  })

  it('blocks unresolved mapped components and out-of-range model indices', async () => {
    const { root, caseDir } = workspace()
    const state: {
      calls: number
      points: Record<string, readonly [number, number, number]>
      statuses: Record<string, 'resolved' | 'missing' | 'ambiguous' | 'not_assessed'>
      model?: number
    } = {
      calls: 0,
      points: {},
      statuses: {},
    }
    const seeded = await seed(root, caseDir, state)
    state.points[seeded.ids[0] as string] = [1, 2, 3]
    state.points[seeded.ids[1] as string] = [4, 5, 6]
    state.statuses[seeded.ids[1] as string] = 'missing'
    const resolveTool = createResolveCadMappingTool({ cwd: root, workspaceRoot: root, getFacade: () => seeded.facade })
    const exec = { signal: new AbortController().signal } as never
    const args = {
      case_id: 'case-1', case_dir: 'case-1',
      cad_source_ref: seeded.sourceRef, cad_component_registry_ref: seeded.registryRef,
      cad_binding_table_ref: seeded.bindingRef, provider_id: 'cad-studio',
      numerals: seeded.numerals.map(item => ({ component_id: item.componentId, numeral: item.numeral })),
    }
    const resolved = await resolveTool.execute(args, exec) as { mapping_resolution_ref: string; mapping_resolution_sha256: string }
    const snapshotRef = refOf(resolved.mapping_resolution_ref, resolved.mapping_resolution_sha256)
    const inputPath = figureInput(root)
    const specPath = join(root, 'spec.md')
    writeFileSync(specPath, '## 具体实施方式\n\n底座1与罩盖2固定连接。')
    const buildTool = createBuildPdirFigureArtifactTool({
      cwd: root, workRoot: root, approvals, fontFiles: [],
      mechanicalStructureEnabled: true, mechanicalReady: () => true, renderStructure: projectionPort([]),
    })
    await expect(buildTool.execute({
      action: 'prepare', case_id: 'case-1', figure_input: inputPath, specification: specPath,
      cad_mapping_resolution_ref: snapshotRef,
    }, exec)).rejects.toThrow(new RegExp(`${seeded.ids[1]}.*missing|missing.*${seeded.ids[1]}`, 'u'))

    state.statuses[seeded.ids[1] as string] = 'resolved'
    state.model = 9
    await expect(resolveTool.execute(args, exec)).rejects.toThrow(/model 下标越界/u)
  })

  it('declares only the immutable mapping resolution input and never a mapping current pointer', () => {
    const tool = createBuildPdirFigureArtifactTool()
    const properties = (tool.parameters as { properties: Record<string, unknown> }).properties
    expect(properties).toHaveProperty('cad_mapping_resolution_ref')
    expect(properties).not.toHaveProperty('cad_mapping_ref')
    expect(properties).not.toHaveProperty('cad_binding_table_current')
  })
})
