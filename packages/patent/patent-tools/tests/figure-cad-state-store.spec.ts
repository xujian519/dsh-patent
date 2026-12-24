import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  serializeCadSourceBundle,
  type ApprovalReceiptVerifier,
  type CadStateManifest,
  type CaseId,
  type FigureId,
} from '@deepseek-ai/dsh-patent-core'
import { getArtifact, putCadResource } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import {
  putManagedCadResource,
  type CandidateRegistration,
  type RegisterCandidateOptions,
} from '@deepseek-ai/dsh-patent-case-tools'
import type { Digest } from '@deepseek-ai/dsh-patent-case'
import type { MatterId } from '@deepseek-ai/dsh-patent-core/workbench-types'
import {
  createLegacyCadByteStore,
  createManagedCadStateStore,
  createLegacyCadSourceCasReader,
  compilePdir,
  figureSourceDigest,
  loadVerifiedCadSource,
  bindCadStateFigureInput,
  loadVerifiedCadState,
  mergeCadStateIntoPdir,
  persistCadState,
} from '../src/figure/pdir/index.ts'
import { buildPdirFigureArtifact, specificationSourceRef } from '../src/figure/pdir/artifact-build.ts'
import { resolveDrawingStyle } from '../src/figure/style.ts'
import { findFreeCadCmd, renderStructureViews } from '../src/figure/freecad-renderer.ts'
import { realSubprocess } from './freecad-real-subprocess.ts'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function fixtureState(): Promise<{
  readonly caseDir: string
  readonly scope: { readonly scopeType: 'case'; readonly caseId: string }
  readonly manifest: CadStateManifest
  readonly verified: Awaited<ReturnType<typeof loadVerifiedCadState>>
  readonly source: Awaited<ReturnType<typeof loadVerifiedCadSource>>
}> {
  const caseDir = mkdtempSync(join(tmpdir(), 'dsh-cad-state-'))
  tempDirs.push(caseDir)
  mkdirSync(caseDir, { recursive: true })
  const scope = { scopeType: 'case' as const, caseId: 'case-state-1' }
  const store = createLegacyCadByteStore(caseDir)
  const parentBytes = readFileSync(new URL('./fixtures/structure-pin.step', import.meta.url))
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
  const derivedBytes = readFileSync(new URL('./fixtures/structure-bracket.step', import.meta.url))
  const derived = await store.put(derivedBytes, { format: 'STEP', mediaType: 'model/step' })
  const derivedExport = {
    ref: derived.ref,
    sha256: derived.sha256,
    mediaType: 'model/step' as const,
  }
  const manifest: CadStateManifest = {
    schemaVersion: 1,
    scope,
    stateType: 'exploded',
    authorParameters: { jointValues: { 'cover-hinge': 35 } },
    parentBundle,
    provider: { providerId: 'fixture-cad', adapterVersion: '2.0.0' },
    derivedExport,
  }
  const persisted = await persistCadState({ caseDir, scope, manifest, derivedBytes })
  const verified = await loadVerifiedCadState({ caseDir, scope, ref: persisted.ref })
  const source = await loadVerifiedCadSource(
    createLegacyCadSourceCasReader(caseDir, scope),
    parentBundle.ref,
    parentBundle.sha256,
  )
  return { caseDir, scope, manifest, verified, source }
}

describe('CAD state persistence and PDIR binding', () => {
  it('round-trips parent, manifest and derived model while binding one shared view state', async () => {
    const { verified, source } = await fixtureState()
    expect(verified.manifest.stateType).toBe('exploded')
    expect(verified.derivedExport.sha256).toBe(verified.manifest.derivedExport.sha256)

    const input = {
      figure_type: 'mechanical.structure',
      model_path: 'original.step',
      views: ['front', 'top'],
    }
    const bound = bindCadStateFigureInput(input, verified)
    expect(bound['model_path']).toBe(verified.derivedExport.ref)
    expect(bound['model_paths']).toBeUndefined()
    const compiled = compilePdir({
      caseId: 'case-state-1' as CaseId,
      applicationType: 'invention',
      figures: [{
        figureId: 'fig-1' as FigureId,
        figureNumber: 1,
        typeId: 'mechanical.structure',
        input: bound,
        cadStateBound: true,
      }],
    })
    const merged = mergeCadStateIntoPdir(compiled, 'fig-1' as FigureId, source, verified)
    expect(merged.document.sources).toEqual(expect.arrayContaining([
      verified.ref,
      verified.derivedExport,
    ]))
    expect(merged.figures[0]?.views.every(view => view.sourceContent?.sha256 === verified.derivedExport.sha256)).toBe(true)
    expect(merged.figures[0]?.payload).not.toHaveProperty('structure.exploded')
    expect(figureSourceDigest(merged, merged.figures[0]!)).not.toBe(figureSourceDigest(compiled, compiled.figures[0]!))
  })

  it('rejects explicit per-view states instead of silently sharing one model', async () => {
    const { verified } = await fixtureState()
    expect(() => bindCadStateFigureInput({
      figure_type: 'mechanical.structure',
      model_path: 'original.step',
      views: ['front', 'top'],
      view_states: [{ view: 'front', state_type: 'working' }, { view: 'top', state_type: 'exploded' }],
    }, verified)).toThrow(/不支持逐视图不同状态/u)
  })

  it('allows a single combined derived model for an author-state assembly', async () => {
    const { verified } = await fixtureState()
    const bound = bindCadStateFigureInput({
      figure_type: 'mechanical.assembly',
      model_paths: ['a.step', 'b.step'],
      views: ['front'],
      callouts: [{ numeral: '1', model: 0 }],
    }, verified)
    expect(() => compilePdir({
      caseId: 'case-state-1' as CaseId,
      applicationType: 'invention',
      figures: [{
        figureId: 'fig-1' as FigureId,
        figureNumber: 1,
        typeId: 'mechanical.assembly',
        input: bound,
        cadStateBound: true,
      }],
    })).not.toThrow()
  })

  it('rejects a structurally valid parent reference when the parent resource is absent', async () => {
    const { caseDir, scope, manifest } = await fixtureState()
    const missingSha = 'd'.repeat(64)
    const missing: CadStateManifest = {
      ...manifest,
      parentBundle: {
        ref: `cad_source_bundle@${missingSha}`,
        sha256: missingSha,
        mediaType: 'application/json',
      },
    }
    await expect(persistCadState({
      caseDir,
      scope,
      manifest: missing,
      derivedBytes: readFileSync(new URL('./fixtures/structure-bracket.step', import.meta.url)),
    })).rejects.toBeDefined()
  })

  it('writes and rereads project-scoped state through one managed store and commits both objects', async () => {
    const objects = new Map<string, {
      matterId: MatterId
      digest: Digest
      bytes: Uint8Array
      byteLength: number
    }>()
    const registrations: Digest[][] = []
    const scope = {
      async putObject(bytes: Uint8Array) {
        const bytesCopy = new Uint8Array(bytes)
        const digest = `sha256:${createHash('sha256').update(bytesCopy).digest('hex')}` as Digest
        objects.set(digest, {
          matterId: 'matter-state' as MatterId,
          digest,
          bytes: bytesCopy,
          byteLength: bytesCopy.byteLength,
        })
        return { digest, byteLength: bytesCopy.byteLength }
      },
      async readObject(digest: Digest) {
        const object = objects.get(digest)
        if (object === undefined) throw new Error('missing managed object')
        return object
      },
      async registerCandidate(input: RegisterCandidateOptions): Promise<CandidateRegistration> {
        const artifactDigests = [...(input.artifactDigests ?? [])]
        registrations.push(artifactDigests)
        return {
          status: 'recorded',
          candidateId: 'candidate-state' as CandidateRegistration['candidateId'],
          candidateRecordId: `sha256:${'0'.repeat(64)}` as Digest,
          artifactRefs: artifactDigests.map(digest => `sha256:${digest.slice('sha256:'.length)}`),
        }
      },
    }
    const projectScope = { scopeType: 'project' as const, matterId: 'matter-state', projectId: 'project-state' }
    const parentBytes = readFileSync(new URL('./fixtures/structure-pin.step', import.meta.url))
    const parentObject = await scope.putObject(parentBytes)
    const parentSha256 = parentObject.digest.slice('sha256:'.length)
    const bundle = {
      schemaVersion: 1 as const,
      evidenceLevel: 'export-only' as const,
      scope: projectScope,
      provider: { providerId: 'fixture', adapterVersion: '1' },
      sourceFiles: [],
      exportFiles: [{
        format: 'STEP' as const,
        unit: 'mm' as const,
        options: { schema: 'AP214' },
        content: {
          ref: `sha256:${parentSha256}`,
          sha256: parentSha256,
          mediaType: 'model/step' as const,
        },
      }],
      limitations: ['不能从此包重建建模过程'],
    }
    const bundleWrite = await putManagedCadResource(scope, 'cad_source_bundle', serializeCadSourceBundle(bundle))
    const derivedBytes = readFileSync(new URL('./fixtures/structure-bracket.step', import.meta.url))
    const derivedSha256 = createHash('sha256').update(derivedBytes).digest('hex')
    const manifest: CadStateManifest = {
      schemaVersion: 1,
      scope: projectScope,
      stateType: 'working',
      authorParameters: { jointValues: { hinge: 0 } },
      parentBundle: { ref: bundleWrite.ref, sha256: bundleWrite.digest, mediaType: 'application/json' },
      provider: { providerId: 'fixture', adapterVersion: '1' },
      derivedExport: {
        ref: `sha256:${derivedSha256}`,
        sha256: derivedSha256,
        mediaType: 'model/step',
      },
    }
    const store = createManagedCadStateStore(scope, projectScope)
    const persisted = await persistCadState({
      caseDir: '/managed-state-does-not-use-legacy-path',
      scope: projectScope,
      manifest,
      derivedBytes,
      store,
    })
    expect(persisted.ref.ref).toMatch(/^cad_state_manifest@[0-9a-f]{64}$/u)
    expect(registrations).toHaveLength(1)
    expect(new Set(registrations[0])).toEqual(new Set([
      `sha256:${persisted.ref.sha256}` as Digest,
      manifest.derivedExport.ref as Digest,
    ]))
    const loaded = await loadVerifiedCadState({
      caseDir: '/managed-state-does-not-use-legacy-path',
      scope: projectScope,
      ref: persisted.ref,
      store,
    })
    expect(loaded.manifest).toEqual(manifest)
    expect(loaded.localPath).toBeUndefined()
  })
})

const hasFreeCad = findFreeCadCmd() !== undefined

describe.skipIf(!hasFreeCad)('author exploded state through real FreeCAD', () => {
  it('projects the derived model without setting heuristic exploded=true or rewriting its digest', async () => {
    const { caseDir, verified, source } = await fixtureState()
    const figureInput = {
      figure_type: 'mechanical.structure',
      model_path: 'caller-supplied.step',
      views: ['front'],
      callouts: [{ numeral: '1', label: '支架', point3d: [0, 0, 24], model: 0 }],
    }
    const specification = '## 具体实施方式\n\n支架1围绕铰链展开。'
    const approvals: ApprovalReceiptVerifier = {
      verify: request => Promise.resolve({ receiptRef: request.receiptRef, issuer: 'host', decision: 'approved' }),
    }
    const built = await buildPdirFigureArtifact({
      caseId: 'case-state-1' as CaseId,
      figureNumber: 1,
      figureInput,
      typeId: 'mechanical.structure',
      caseDir,
      outputDir: join(caseDir, 'out'),
      filename: 'fig1',
      style: resolveDrawingStyle({ office: 'cnipa', typeId: 'mechanical.structure' }),
      fontName: 'Helvetica',
      dotEngine: 'dot',
      fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
      receiptRef: `figure_review@${'b'.repeat(64)}`,
      approvals,
      specification: {
        text: specification,
        sourceRef: specificationSourceRef(specification),
      },
      verifiedCadSource: source,
      verifiedCadState: verified,
      renderStructure: spec => renderStructureViews(realSubprocess(), spec, { renderTimeoutMs: 120_000 }),
    })
    expect(built.cadStateType).toBe('exploded')
    expect(built.cadStateRef?.ref).toBe(verified.ref.ref)
    expect(built.warnings.join('\n')).not.toContain('自动爆炸')
    const artifact = JSON.parse((await getArtifact(caseDir, built.artifactRef)).text) as {
      pdir: {
        figures: Array<{ payload: { structure?: { modelPaths: string[]; exploded?: boolean } } }>
        document: { sources: Array<{ ref: string }> }
      }
    }
    const figure = artifact.pdir.figures[0]!
    expect(figure.payload.structure?.modelPaths).toEqual([verified.derivedExport.ref])
    expect(figure.payload.structure?.exploded).toBeUndefined()
    expect(artifact.pdir.document.sources.map(item => item.ref)).toContain(verified.ref.ref)
    expect(built.svgSha256).toMatch(/^[0-9a-f]{64}$/u)
  })
})
