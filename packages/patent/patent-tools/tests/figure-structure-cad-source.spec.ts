import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { STRUCTURE_MANIFEST_FILENAME } from '../src/figure/freecad-structure-script.ts'
import type { StructureRenderOutcome, StructureRenderSpec } from '../src/figure/freecad-renderer.ts'
import { STRUCTURE_REUSE_WARNING } from '../src/figure/render-reuse.ts'
import { createImportCadSourceTool } from '../src/tool/import-cad-source.ts'
import { createGenerateStructureFigureTool } from '../src/tool/generate-structure-figure.ts'
import type { GenerateStructureFigureOutput } from '../src/tool/structure-types.ts'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-structure-cad-source-'))
  tempDirs.push(root)
  mkdirSync(join(root, 'case-1'), { recursive: true })
  writeFileSync(join(root, 'part.step'), 'ISO-10303-21;\nCAS-MODEL-A\nEND-ISO-10303-21;')
  return root
}

function renderer(calls: StructureRenderSpec[]) {
  return async (spec: StructureRenderSpec): Promise<StructureRenderOutcome> => {
    calls.push(spec)
    mkdirSync(spec.outputDir, { recursive: true })
    const views = spec.views.map((name, order) => {
      const path = join(spec.outputDir, `fig${spec.figureNumber}_${name}.svg`)
      writeFileSync(path, '<svg xmlns="http://www.w3.org/2000/svg"><g fill="none" stroke="#000000"><path d="M0 0 L10 10"/></g></svg>')
      return { name, kind: 'view', order, path, bbox: [0, 0, 10, 10], anchors: [], parts: [] }
    })
    const manifestPath = join(spec.outputDir, STRUCTURE_MANIFEST_FILENAME)
    writeFileSync(manifestPath, JSON.stringify({
      figureNumber: spec.figureNumber,
      modelPaths: spec.modelPaths,
      scale: spec.scale,
      showHidden: spec.showHidden,
      generator: 'freecad-structure',
      views,
    }))
    return { ok: true, manifestPath }
  }
}

async function importModel(root: string, limitations?: readonly string[]): Promise<{
  ref: string
  sha256: string
  exportRef: string
}> {
  const imported = await createImportCadSourceTool({ cwd: root, workspaceRoot: root }).execute({
    case_id: 'case-1',
    case_dir: 'case-1',
    export_files: [{ path: 'part.step', format: 'STEP' }],
    ...(limitations === undefined ? {} : { limitations: [...limitations] }),
  }, { signal: new AbortController().signal } as never) as {
    bundle_ref: string
    bundle_sha256: string
    evidence_level: 'export-only'
    export_refs: string[]
  }
  return { ref: imported.bundle_ref, sha256: imported.bundle_sha256, exportRef: imported.export_refs[0] as string }
}

describe('generate_structure_figure CAD source binding', () => {
  it('reports source integrity, surfaces export-only limitations and projects CAS bytes', async () => {
    const root = workspace()
    const imported = await importModel(root)
    writeFileSync(join(root, 'part.step'), 'EXTERNAL-MODEL-REPLACED')
    const calls: StructureRenderSpec[] = []
    const tool = createGenerateStructureFigureTool({
      render: renderer(calls),
      enabled: true,
      outputDir: join(root, 'out'),
      cwd: root,
      workRoot: root,
    })
    const result = await tool.execute({
      model_path: 'part.step',
      views: ['front'],
      case_id: 'case-1',
      persist_index: false,
      cad_source_ref: imported.ref,
      cad_source_sha256: imported.sha256,
    }, { signal: new AbortController().signal } as never) as GenerateStructureFigureOutput

    expect(result.sourceIntegrity).toBe('verified')
    expect(result.evidenceLevel).toBe('export-only')
    expect('passed' in result).toBe(false)
    expect(result.warnings).toContain('CAD 来源限制：不能从此包重建建模过程')
    expect(calls).toHaveLength(1)
    expect(calls[0]?.modelPaths).toEqual([join(root, 'case-1', imported.exportRef)])
    expect(readFileSync(calls[0]?.modelPaths[0] as string, 'utf8')).toContain('CAS-MODEL-A')
  })

  it('includes the resolved source in the reuse key and keeps no-source integrity unassessed', async () => {
    const root = workspace()
    const first = await importModel(root)
    const second = await importModel(root, ['第二版来源限制'])
    expect(second.exportRef).toBe(first.exportRef)
    expect(second.ref).not.toBe(first.ref)
    const calls: StructureRenderSpec[] = []
    const tool = createGenerateStructureFigureTool({
      render: renderer(calls),
      enabled: true,
      outputDir: join(root, 'out-source'),
      cwd: root,
      workRoot: root,
    })
    const base = {
      model_path: 'part.step',
      views: ['front'] as const,
      case_id: 'case-1',
      persist_index: false,
    }
    const exec = { signal: new AbortController().signal } as never
    const firstResult = await tool.execute({ ...base, cad_source_ref: first.ref }, exec) as GenerateStructureFigureOutput
    expect(firstResult.sourceIntegrity).toBe('verified')
    const reused = await tool.execute({ ...base, cad_source_ref: first.ref }, exec) as GenerateStructureFigureOutput
    expect(reused.warnings).toContain(STRUCTURE_REUSE_WARNING)
    expect(reused.sourceIntegrity).toBe('verified')
    expect(calls).toHaveLength(1)

    const changedBundle = await tool.execute({ ...base, cad_source_ref: second.ref }, exec) as GenerateStructureFigureOutput
    expect(changedBundle.sourceIntegrity).toBe('verified')
    expect(changedBundle.evidenceLevel).toBe('export-only')
    expect(changedBundle.warnings).toContain('CAD 来源限制：第二版来源限制')
    expect(calls).toHaveLength(2)

    const noSourceCalls: StructureRenderSpec[] = []
    const noSourceTool = createGenerateStructureFigureTool({
      render: renderer(noSourceCalls),
      enabled: true,
      outputDir: join(root, 'out-unbound'),
      cwd: root,
    })
    const unbound = await noSourceTool.execute(base, exec) as GenerateStructureFigureOutput
    expect(unbound.sourceIntegrity).toBe('not_assessed')
    expect(unbound.evidenceLevel).toBeUndefined()
    writeFileSync(join(root, 'part.step'), 'ISO-10303-21;\nCAS-MODEL-B\nEND-ISO-10303-21;')
    await noSourceTool.execute(base, exec)
    expect(noSourceCalls).toHaveLength(2)
  })

  it('projects only CAS export bytes after the original external model file is removed', async () => {
    const root = workspace()
    const imported = await importModel(root)
    rmSync(join(root, 'part.step'))
    const calls: StructureRenderSpec[] = []
    const tool = createGenerateStructureFigureTool({
      render: renderer(calls),
      enabled: true,
      outputDir: join(root, 'out-cas-only'),
      cwd: root,
      workRoot: root,
    })
    const result = await tool.execute({
      case_id: 'case-1',
      views: ['front'],
      cad_source_ref: imported.ref,
      cad_source_sha256: imported.sha256,
      persist_index: false,
    }, { signal: new AbortController().signal } as never) as GenerateStructureFigureOutput
    expect(result.sourceIntegrity).toBe('verified')
    expect(calls[0]?.modelPaths).toEqual([join(root, 'case-1', imported.exportRef)])
  })
})
