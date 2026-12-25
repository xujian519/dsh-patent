import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ApprovalReceiptVerifier, DrawingArtifact } from '@deepseek-ai/dsh-patent-core'
import { getArtifact } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import {
  createPatentCadSourceFacade,
} from '../src/figure/cad-source-service.ts'
import { findFreeCadCmd, renderStructureViews } from '../src/figure/freecad-renderer.ts'
import {
  loadCadComponentRegistry,
  registerCadComponents,
} from '../src/figure/pdir/cad-component-registry-store.ts'
import { saveCadBindingTable } from '../src/figure/pdir/cad-binding-store.ts'
import {
  loadCadMappingResolution,
} from '../src/figure/pdir/cad-mapping-resolver.ts'
import { loadCadBindingTable } from '../src/figure/pdir/cad-binding-store.ts'
import {
  createLegacyCadSourceCasReader,
  loadVerifiedCadSource,
} from '../src/figure/pdir/cad-source-store.ts'
import { createImportCadSourceTool } from '../src/tool/import-cad-source.ts'
import { createResolveCadMappingTool } from '../src/tool/resolve-cad-mapping.ts'
import { createBuildPdirFigureArtifactTool } from '../src/tool/build-pdir-figure-artifact.ts'
import { realSubprocess } from './freecad-real-subprocess.ts'

const hasFreeCad = findFreeCadCmd() !== undefined
const RECEIPT_REF = `figure_review@${'b'.repeat(64)}`
const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe.skipIf(!hasFreeCad)('source-bound CAD mapping with real FreeCAD', () => {
  it('projects imported CAS bytes after the external path changes, keeps provider calls out of prepare/build, and re-verifies every immutable snapshot offline', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-source-real-'))
    tempDirs.push(root)
    const caseDir = join(root, 'case-1')
    mkdirSync(caseDir, { recursive: true })
    writeFileSync(join(root, 'part.step'), readFileSync(join(import.meta.dirname, 'fixtures', 'structure-bracket.step')))

    const imported = await createImportCadSourceTool({ cwd: root, workspaceRoot: root }).execute({
      case_id: 'case-1',
      case_dir: 'case-1',
      export_files: [{ path: 'part.step', format: 'STEP' }],
    }, { signal: new AbortController().signal } as never) as {
      bundle_ref: string
      bundle_sha256: string
      export_refs: string[]
    }
    // The original external path is replaced after import; the build must project CAS bytes.
    writeFileSync(join(root, 'part.step'), 'NOT-A-MODEL')
    const scope = { scopeType: 'case' as const, caseId: 'case-1' }
    const registry = await registerCadComponents(caseDir, {
      scope,
      create: [{ name: '支架' }],
    })
    const componentId = registry.registry.components[0]!.componentId
    const binding = await saveCadBindingTable(caseDir, {
      scope,
      componentRegistry: registry.ref,
      rows: [{
        componentId,
        providerId: 'cad-studio',
        cadObject: 'cad-studio://fixture/model/patent_bracket@rev1/object/f1',
        role: 'part',
        anchorRules: [{ ruleId: 'feature-center', kind: 'feature_center' }],
      }],
    })

    let providerCalls = 0
    let providerPoint: readonly [number, number, number] = [0, 0, 24]
    const facade = createPatentCadSourceFacade()
    facade.registerProvider({
      providerId: 'cad-studio',
      kind: 'cad-studio',
      adapterVersion: '0.50.0-fixture',
      capabilities: ['resolve-objects'],
      resolveObjects: () => {
        providerCalls += 1
        return Promise.resolve({
          status: 'resolved',
          anchors: [{ ruleId: 'feature-center', point3d: providerPoint, model: 0 }],
        })
      },
    })
    const resolveTool = createResolveCadMappingTool({ cwd: root, workspaceRoot: root, getFacade: () => facade })
    const exec = { signal: new AbortController().signal } as never
    const resolved = await resolveTool.execute({
      case_id: 'case-1', case_dir: 'case-1',
      cad_source_ref: { ref: imported.bundle_ref, sha256: imported.bundle_sha256, mediaType: 'application/json' },
      cad_component_registry_ref: registry.ref,
      cad_binding_table_ref: binding.ref,
      provider_id: 'cad-studio',
      numerals: [{ component_id: componentId, numeral: '1' }],
    }, exec) as { mapping_resolution_ref: string; mapping_resolution_sha256: string }
    expect(providerCalls).toBe(1)
    // Changing the live provider after snapshot creation must not affect the frozen build.
    providerPoint = [1, 1, 1]

    const inputPath = join(root, 'structure.input.json')
    writeFileSync(inputPath, JSON.stringify({
      figure_number: 1,
      figure_type: 'mechanical.structure',
      model_path: 'part.step',
      views: ['front'],
      callouts: [{ numeral: '1', label: '旧名', model: 0 }],
    }))
    const specPath = join(root, 'spec.md')
    writeFileSync(specPath, '## 具体实施方式\n\n支架1。')
    const approvals: ApprovalReceiptVerifier = {
      verify: request => Promise.resolve({ receiptRef: request.receiptRef, issuer: 'host', decision: 'approved' }),
    }
    const runtime = realSubprocess()
    const buildTool = createBuildPdirFigureArtifactTool({
      cwd: root,
      workRoot: root,
      approvals: () => approvals,
      fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
      mechanicalStructureEnabled: true,
      mechanicalReady: () => true,
      renderStructure: spec => renderStructureViews(runtime, spec, { renderTimeoutMs: 120_000 }),
    })
    const snapshotRef = {
      ref: resolved.mapping_resolution_ref,
      sha256: resolved.mapping_resolution_sha256,
      mediaType: 'application/json' as const,
    }
    const prepared = await buildTool.execute({
      action: 'prepare', case_id: 'case-1', figure_input: inputPath, specification: specPath,
      cad_mapping_resolution_ref: snapshotRef,
    }, exec) as { semanticDigest: string; sourceIntegrity: string }
    expect(prepared.sourceIntegrity).toBe('verified')
    const built = await buildTool.execute({
      action: 'build', case_id: 'case-1', figure_input: inputPath, specification: specPath,
      semantic_receipt_ref: RECEIPT_REF, cad_mapping_resolution_ref: snapshotRef,
    }, exec) as { semanticDigest: string; artifactRef: string }
    expect(built.semanticDigest).toBe(prepared.semanticDigest)
    expect(providerCalls).toBe(1)

    const artifact = JSON.parse((await getArtifact(caseDir, built.artifactRef)).text) as DrawingArtifact
    const payload = artifact.pdir.figures[0]?.payload
    if (payload === undefined || !('structure' in payload)) throw new Error('expected a structure payload')
    expect(payload.structure.callouts[0]?.point3d).toEqual([0, 0, 24])
    const documentRefs = new Set(artifact.pdir.document.sources.map(source => source.ref))
    for (const ref of [
      imported.bundle_ref,
      imported.export_refs[0],
      registry.ref.ref,
      binding.ref.ref,
      resolved.mapping_resolution_ref,
    ]) expect(documentRefs.has(ref as string)).toBe(true)

    const loadedResolution = await loadCadMappingResolution(caseDir, scope, snapshotRef)
    const loadedRegistry = await loadCadComponentRegistry(caseDir, scope, loadedResolution.resolution.componentRegistry)
    const loadedBinding = await loadCadBindingTable(caseDir, scope, loadedResolution.resolution.bindingTable)
    const loadedSource = await loadVerifiedCadSource(
      createLegacyCadSourceCasReader(caseDir, scope),
      loadedResolution.resolution.bundle.ref,
      loadedResolution.resolution.bundle.sha256,
    )
    expect(loadedRegistry.ref.ref).toBe(registry.ref.ref)
    expect(loadedBinding.ref.ref).toBe(binding.ref.ref)
    expect(loadedSource.exportFiles[0]?.source.ref).toBe(imported.export_refs[0])
    expect(readFileSync(loadedSource.exportFiles[0]!.localPath!).byteLength).toBeGreaterThan(1000)
  }, 180_000)
})
