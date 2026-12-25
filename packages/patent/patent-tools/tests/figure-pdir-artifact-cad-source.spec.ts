import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ApprovalReceiptVerifier, DrawingArtifact } from '@deepseek-ai/dsh-patent-core'
import type { SubprocessHandle, SubprocessOutcome, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { getArtifact } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { PatentToolError } from '../src/error.ts'
import { Config } from '../src/config.ts'
import { createImportCadSourceTool } from '../src/tool/import-cad-source.ts'
import { createBuildPdirFigureArtifactTool } from '../src/tool/build-pdir-figure-artifact.ts'
import type {
  BuildPdirFigureArtifactToolOutput,
} from '../src/tool/build-pdir-figure-artifact.ts'
import type { StructureRenderPort, StructureRenderSpec } from '../src/figure/freecad-renderer.ts'
import type { SubprocessSpawner } from '../src/figure/subprocess-render.ts'
import { persistCadAdmissionWaiver } from '../src/figure/pdir/cad-waiver-store.ts'

const RECEIPT_REF = `figure_review@${'b'.repeat(64)}`
const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-pdir-cad-source-'))
  tempDirs.push(root)
  mkdirSync(join(root, 'case-1'), { recursive: true })
  writeFileSync(join(root, 'part.FCStd'), new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xff, 0x00]))
  writeFileSync(join(root, 'part.step'), 'CAS-STEP-ORIGINAL')
  return root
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

function projectionPort(captured: StructureRenderSpec[]): StructureRenderPort {
  return async (spec) => {
    captured.push(spec)
    mkdirSync(spec.outputDir, { recursive: true })
    const manifestPath = join(spec.outputDir, 'manifest.json')
    const views = spec.views.map(name => ({
      name,
      kind: 'view',
      bbox: [0, 0, 20, 20],
      anchors: [],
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

function invalidGeometrySubprocess(source: string): () => SubprocessSpawner {
  const digest = createHash('sha256').update(source).digest('hex')
  return () => ({
    spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
      writeFileSync(join(spec.cwd, 'cad-precheck.json'), JSON.stringify({
        schemaVersion: 1,
        algorithm: { name: 'freecad-cad-precheck', version: 1 },
        freecadVersion: '1.1.3',
        durationMs: 1,
        models: [{
          index: 0,
          sha256: digest,
          shapeNull: false,
          isValid: false,
          faces: 6,
          edges: 12,
          closedShell: true,
          manifold: true,
          volumeMm3: 8,
          boundingBoxMm: [2, 2, 2],
          durationMs: 1,
        }],
      }))
      return handleWith({ exitCode: 0, signal: null })
    },
  })
}

async function importSource(root: string, options: {
  readonly includeSource?: boolean
  readonly limitations?: readonly string[]
} = {}): Promise<{
  readonly bundleRef: { readonly ref: string; readonly sha256: string; readonly mediaType: 'application/json' }
  readonly exportRef: string
}> {
  const imported = await createImportCadSourceTool({ cwd: root, workspaceRoot: root }).execute({
    case_id: 'case-1',
    case_dir: 'case-1',
    ...(options.includeSource === false
      ? {}
      : { source_files: [{ path: 'part.FCStd', role: 'feature_document', format: 'FCStd', encoding: 'binary' }] }),
    export_files: [{ path: 'part.step', format: 'STEP' }],
    ...(options.limitations === undefined ? {} : { limitations: [...options.limitations] }),
  }, { signal: new AbortController().signal } as never) as {
    bundle_ref: string
    bundle_sha256: string
    export_refs: string[]
  }
  return {
    bundleRef: { ref: imported.bundle_ref, sha256: imported.bundle_sha256, mediaType: 'application/json' },
    exportRef: imported.export_refs[0] as string,
  }
}

function writeFigureInput(root: string): string {
  const path = join(root, 'structure.input.json')
  writeFileSync(path, JSON.stringify({
    figure_number: 1,
    figure_type: 'mechanical.structure',
    model_path: 'part.step',
    views: ['front'],
    callouts: [{ numeral: '1', label: '壳体', model: 0 }],
  }))
  return path
}

describe('PDIR CAD source binding', () => {
  it('uses an approved waiver in the real prepare/build gate and binds its record and receipt into PDIR sources', async () => {
    const root = workspace()
    const caseDir = join(root, 'case-1')
    const executable = join(root, 'freecadcmd')
    writeFileSync(executable, '')
    const imported = await importSource(root)
    const modelSha256 = /^figure-sources\/([0-9a-f]{64})\.step$/u.exec(imported.exportRef)?.[1]
    expect(modelSha256).toBeDefined()
    const scope = { scopeType: 'case' as const, caseId: 'case-1' }
    const waiverRef = await persistCadAdmissionWaiver({
      caseDir,
      scope,
      waiver: {
        schemaVersion: 1,
        scope,
        target: { bundleSha256: imported.bundleRef.sha256, modelSha256: modelSha256! },
        waives: [{ checkId: 'cad-shape-valid', ruleVersion: 1 }],
        reason: '批准以人工复核替代该预检项',
      },
    })
    const scopes: string[] = []
    const approvals: ApprovalReceiptVerifier = {
      verify: (request) => {
        scopes.push(request.expected.scope)
        return Promise.resolve({ receiptRef: request.receiptRef, issuer: 'host', decision: 'approved' })
      },
    }
    const inputPath = writeFigureInput(root)
    const specPath = join(root, 'spec.md')
    writeFileSync(specPath, '## 具体实施方式\n\n壳体1。')
    const tool = createBuildPdirFigureArtifactTool({
      cwd: root,
      workRoot: root,
      config: Config({
        freecadExecutable: executable,
        cadAdmission: {
          gate: 'error',
          requireInterferenceCheck: false,
          requireWallThicknessCheck: false,
        },
      }),
      approvals: () => approvals,
      fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
      mechanicalStructureEnabled: true,
      mechanicalReady: () => true,
      renderStructure: projectionPort([]),
      subprocess: invalidGeometrySubprocess('CAS-STEP-ORIGINAL'),
    })
    const args = {
      case_id: 'case-1',
      figure_input: inputPath,
      specification: specPath,
      cad_source_ref: imported.bundleRef,
      cad_admission_waiver_ref: waiverRef,
      cad_admission_waiver_receipt_ref: RECEIPT_REF,
    }
    const exec = { signal: new AbortController().signal } as never
    const prepared = await tool.execute({ ...args, action: 'prepare' }, exec) as BuildPdirFigureArtifactToolOutput
    expect(prepared.ready).toBe(true)
    expect(prepared.cadAdmission?.status).toBe('passed')
    expect(prepared.cadAdmission?.findings).toEqual(expect.arrayContaining([
      expect.objectContaining({ check: 'cad-shape-valid', waived: true, waiverRef: waiverRef.ref }),
    ]))
    expect(prepared.issues.join('\n')).toContain('CAD 几何准入已豁免')
    const built = await tool.execute({ ...args, action: 'build', semantic_receipt_ref: RECEIPT_REF }, exec) as BuildPdirFigureArtifactToolOutput
    expect(scopes.filter(scopeName => scopeName === 'cad-admission-waiver')).toHaveLength(2)
    const artifact = JSON.parse((await getArtifact(caseDir, built.artifactRef as string)).text) as DrawingArtifact
    expect(artifact.pdir.document.sources.map(source => source.ref)).toEqual(expect.arrayContaining([
      waiverRef.ref,
      RECEIPT_REF,
    ]))
  })

  it('applies configured geometry admission in prepare and build without weakening warning mode', async () => {
    const approvals: ApprovalReceiptVerifier = {
      verify: request => Promise.resolve({ receiptRef: request.receiptRef, issuer: 'host', decision: 'approved' }),
    }
    const exec = { signal: new AbortController().signal } as never
    for (const gate of ['warning', 'error'] as const) {
      const root = workspace()
      const executable = join(root, 'freecadcmd')
      writeFileSync(executable, '')
      const imported = await importSource(root)
      const inputPath = writeFigureInput(root)
      const specPath = join(root, 'spec.md')
      writeFileSync(specPath, '## 具体实施方式\n\n壳体1。')
      const tool = createBuildPdirFigureArtifactTool({
        cwd: root,
        workRoot: root,
        config: Config({
          freecadExecutable: executable,
          cadAdmission: {
            gate,
            requireInterferenceCheck: false,
            requireWallThicknessCheck: false,
          },
        }),
        approvals: () => approvals,
        fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
        mechanicalStructureEnabled: true,
        mechanicalReady: () => true,
        renderStructure: projectionPort([]),
        subprocess: invalidGeometrySubprocess('CAS-STEP-ORIGINAL'),
      })
      const args = {
        action: 'prepare' as const,
        case_id: 'case-1',
        figure_input: inputPath,
        specification: specPath,
        cad_source_ref: imported.bundleRef,
      }
      const prepared = await tool.execute(args, exec) as BuildPdirFigureArtifactToolOutput
      expect(prepared.cadAdmission?.status).toBe('failed')
      expect(prepared.ready).toBe(gate === 'warning')
      expect(prepared.issues.join('\n')).toContain('CAD 几何准入')
      if (gate === 'error') {
        await expect(tool.execute({
          ...args,
          action: 'build',
          semantic_receipt_ref: RECEIPT_REF,
        }, exec)).rejects.toMatchObject({ code: 'figure_evidence_rejected' })
      }
    }
  })

  it('binds a verified immutable source, observes stale receipts and projects only CAS bytes', async () => {
    const root = workspace()
    const caseDir = join(root, 'case-1')
    const imported = await importSource(root)
    writeFileSync(join(root, 'part.step'), 'EXTERNAL-REPLACED')
    const inputPath = writeFigureInput(root)
    const specPath = join(root, 'spec.md')
    writeFileSync(specPath, '## 具体实施方式\n\n壳体1。')

    const approvedDigests = new Set<string>()
    const approvals: ApprovalReceiptVerifier = {
      verify: (request) => {
        if (request.expected.scope === 'figure-semantic'
          && approvedDigests.size > 0
          && !approvedDigests.has(request.expected.semanticDigest)) {
          return Promise.reject(new Error('semantic receipt does not cover changed figure'))
        }
        return Promise.resolve({ receiptRef: request.receiptRef, issuer: 'host', decision: 'approved' as const })
      },
    }
    const captured: StructureRenderSpec[] = []
    const tool = createBuildPdirFigureArtifactTool({
      cwd: root,
      workRoot: root,
      approvals: () => approvals,
      fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
      mechanicalStructureEnabled: true,
      mechanicalReady: () => true,
      renderStructure: projectionPort(captured),
    })
    const exec = { signal: new AbortController().signal } as never
    const base = {
      action: 'prepare' as const,
      case_id: 'case-1',
      figure_input: inputPath,
      specification: specPath,
    }

    const unbound = await tool.execute(base, exec) as BuildPdirFigureArtifactToolOutput
    expect(unbound.sourceIntegrity).toBe('not_assessed')
    expect(unbound.evidenceLevel).toBeUndefined()
    expect(unbound.cadSourceRef).toBeUndefined()

    const bound = await tool.execute({ ...base, cad_source_ref: imported.bundleRef }, exec) as BuildPdirFigureArtifactToolOutput
    expect(bound.sourceIntegrity).toBe('verified')
    expect(bound.evidenceLevel).toBe('authored')
    expect(bound.cadSourceRef).toEqual(imported.bundleRef)
    expect(bound.semanticDigest).not.toBe(unbound.semanticDigest)

    approvedDigests.add(unbound.semanticDigest)
    await expect(tool.execute({
      ...base,
      action: 'build',
      cad_source_ref: imported.bundleRef,
      semantic_receipt_ref: RECEIPT_REF,
    }, exec)).rejects.toThrow(/does not cover changed figure/u)

    approvedDigests.add(bound.semanticDigest)
    const built = await tool.execute({
      ...base,
      action: 'build',
      cad_source_ref: imported.bundleRef,
      semantic_receipt_ref: RECEIPT_REF,
    }, exec) as BuildPdirFigureArtifactToolOutput
    expect(built.sourceIntegrity).toBe('verified')
    expect(built.evidenceLevel).toBe('authored')
    expect(built.cadSourceRef).toEqual(imported.bundleRef)
    const expectedPath = join(caseDir, imported.exportRef)
    expect(captured).toHaveLength(1)
    expect(captured[0]?.modelPaths).toEqual([expectedPath])
    expect(readFileSync(expectedPath, 'utf8')).toBe('CAS-STEP-ORIGINAL')
    expect(captured[0]?.modelPaths[0]).not.toBe(join(root, 'part.step'))

    const stored = JSON.parse((await getArtifact(caseDir, built.artifactRef as string)).text) as DrawingArtifact
    expect(stored.pdir.document.sources.map(source => source.ref)).toEqual(
      expect.arrayContaining([imported.bundleRef.ref, imported.exportRef]),
    )
    expect(stored.pdir.figures[0]?.views[0]?.sourceContent?.ref).toBe(imported.exportRef)
  })

  it('rejects tampered or missing CAS data as PatentToolError before prepare or build', async () => {
    const root = workspace()
    const caseDir = join(root, 'case-1')
    const imported = await importSource(root)
    const inputPath = writeFigureInput(root)
    const approvals: ApprovalReceiptVerifier = {
      verify: request => Promise.resolve({ receiptRef: request.receiptRef, issuer: 'host', decision: 'approved' }),
    }
    const tool = createBuildPdirFigureArtifactTool({
      cwd: root,
      workRoot: root,
      approvals: () => approvals,
      fontFiles: [],
      mechanicalStructureEnabled: true,
      mechanicalReady: () => true,
      renderStructure: projectionPort([]),
    })
    const exec = { signal: new AbortController().signal } as never

    const modelPath = join(caseDir, imported.exportRef)
    chmodSync(modelPath, 0o644)
    writeFileSync(modelPath, 'TAMPERED')
    for (const action of ['prepare', 'build'] as const) {
      const error = await tool.execute({
        action,
        case_id: 'case-1',
        figure_input: inputPath,
        cad_source_ref: imported.bundleRef,
        ...(action === 'build' ? { semantic_receipt_ref: RECEIPT_REF } : {}),
      }, exec).then(() => undefined, (reason: unknown) => reason)
      expect(error).toBeInstanceOf(PatentToolError)
      expect((error as PatentToolError).code).toBe('tool_execution_failed')
    }

    const secondRoot = workspace()
    const secondCase = join(secondRoot, 'case-1')
    const second = await importSource(secondRoot)
    const bundleFile = findFile(join(secondCase, 'cad-resources'), `cad_source_bundle@${second.bundleRef.sha256}`)
    chmodSync(bundleFile, 0o644)
    writeFileSync(bundleFile, '{"schemaVersion":1}')
    const secondInput = writeFigureInput(secondRoot)
    const secondTool = createBuildPdirFigureArtifactTool({
      cwd: secondRoot,
      workRoot: secondRoot,
      approvals: () => approvals,
      mechanicalStructureEnabled: true,
      mechanicalReady: () => true,
      renderStructure: projectionPort([]),
    })
    const error = await secondTool.execute({
      action: 'prepare',
      case_id: 'case-1',
      figure_input: secondInput,
      cad_source_ref: second.bundleRef,
    }, exec).then(() => undefined, (reason: unknown) => reason)
    expect(error).toBeInstanceOf(PatentToolError)
    expect((error as PatentToolError).code).toBe('tool_execution_failed')

    await expect(tool.execute({
      action: 'prepare',
      case_id: 'case-1',
      figure_input: inputPath,
      cad_source_ref: { ref: 'cad_source_bundle@bad', sha256: 'a'.repeat(64), mediaType: 'text/plain' },
    }, exec)).rejects.toMatchObject({ code: 'INVALID_ARGS' })
  })

  it('applies the off/warning/error gate matrix only to verified export-only formal builds', async () => {
    const approvals: ApprovalReceiptVerifier = {
      verify: request => Promise.resolve({ receiptRef: request.receiptRef, issuer: 'host', decision: 'approved' }),
    }
    const exec = { signal: new AbortController().signal } as never
    for (const row of ['no-source', 'authored', 'export-only'] as const) {
      for (const gate of ['off', 'warning', 'error'] as const) {
        const root = workspace()
        const imported = row === 'no-source'
          ? undefined
          : await importSource(root, { includeSource: row === 'authored' })
        const inputPath = writeFigureInput(root)
        const specPath = join(root, 'spec.md')
        writeFileSync(specPath, '## 具体实施方式\n\n壳体1。')
        const tool = createBuildPdirFigureArtifactTool({
          cwd: root,
          workRoot: root,
          config: Config({ cadSourceGate: gate }),
          approvals: () => approvals,
          fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
          mechanicalStructureEnabled: true,
          mechanicalReady: () => true,
          renderStructure: projectionPort([]),
        })
        const args = {
          action: 'prepare' as const,
          case_id: 'case-1',
          figure_input: inputPath,
          specification: specPath,
          ...(imported === undefined ? {} : { cad_source_ref: imported.bundleRef }),
        }
        const prepared = await tool.execute(args, exec) as BuildPdirFigureArtifactToolOutput
        const expectBlocked = row === 'export-only' && gate === 'error'
        expect(prepared.ready).toBe(!expectBlocked)
        expect(prepared.sourceIntegrity).toBe(row === 'no-source' ? 'not_assessed' : 'verified')
        if (row === 'export-only') {
          expect(prepared.issues.join('\n')).toContain('不能从此包重建建模过程')
          if (gate === 'warning') expect(prepared.issues.join('\n')).toContain('warning 档仅记录警告')
          if (gate === 'error') expect(prepared.issues.join('\n')).toContain('error 档要求可从建模源重建')
        }
        const build = tool.execute({
          ...args,
          action: 'build',
          semantic_receipt_ref: RECEIPT_REF,
        }, exec) as Promise<BuildPdirFigureArtifactToolOutput>
        if (expectBlocked) await expect(build).rejects.toThrow(/CAD 来源门禁阻断/u)
        else expect((await build).sourceIntegrity).toBe(row === 'no-source' ? 'not_assessed' : 'verified')
      }
    }

    for (const gate of ['off', 'warning', 'error'] as const) {
      const root = workspace()
      const caseDir = join(root, 'case-1')
      const imported = await importSource(root)
      const modelPath = join(caseDir, imported.exportRef)
      chmodSync(modelPath, 0o644)
      writeFileSync(modelPath, 'TAMPERED')
      const inputPath = writeFigureInput(root)
      const specPath = join(root, 'spec.md')
      writeFileSync(specPath, '## 具体实施方式\n\n壳体1。')
      const tool = createBuildPdirFigureArtifactTool({
        cwd: root,
        workRoot: root,
        config: Config({ cadSourceGate: gate }),
        approvals: () => approvals,
        fontFiles: [],
        mechanicalStructureEnabled: true,
        mechanicalReady: () => true,
        renderStructure: projectionPort([]),
      })
      const base = {
        case_id: 'case-1',
        figure_input: inputPath,
        specification: specPath,
        cad_source_ref: imported.bundleRef,
      }
      const prepareError = await tool.execute({ ...base, action: 'prepare' }, exec)
        .then(() => undefined, (reason: unknown) => reason)
      expect(prepareError).toBeInstanceOf(PatentToolError)
      const buildError = await tool.execute({
        ...base,
        action: 'build',
        semantic_receipt_ref: RECEIPT_REF,
      }, exec).then(() => undefined, (reason: unknown) => reason)
      expect(buildError).toBeInstanceOf(PatentToolError)
    }
  })
})
