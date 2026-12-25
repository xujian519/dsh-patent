import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CadSourceScope } from '@deepseek-ai/dsh-patent-core'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import { PatentToolError } from '../src/error.ts'
import { registerCadComponents } from '../src/figure/pdir/cad-component-registry-store.ts'
import { STRUCTURE_MANIFEST_FILENAME } from '../src/figure/freecad-structure-script.ts'
import type { StructureRenderOutcome, StructureRenderSpec } from '../src/figure/freecad-renderer.ts'
import { createImportCadSourceTool } from '../src/tool/import-cad-source.ts'
import { resolveCadCaseDirectory } from '../src/tool/internal/cad-case-directory.ts'
import { createGenerateStructureFigureTool } from '../src/tool/generate-structure-figure.ts'
import { createRecordFigureReviewTool } from '../src/tool/record-figure-review.ts'
import { createRegisterCadComponentTool } from '../src/tool/register-cad-component.ts'
import { createResolveCadMappingTool } from '../src/tool/resolve-cad-mapping.ts'
import { createSaveCadBindingTableTool } from '../src/tool/save-cad-binding-table.ts'
import type { GenerateStructureFigureOutput } from '../src/tool/structure-types.ts'
import { createMemoryFigurePort } from './managed-scope-fixture.ts'

const mockState = vi.hoisted(() => ({
  readFileMode: 'real' as 'real' | 'fail' | 'oversize',
  dropExportLocalPath: false,
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    readFile: (async (...args: Parameters<typeof actual.readFile>) => {
      if (mockState.readFileMode === 'fail') throw new Error('simulated read failure')
      if (mockState.readFileMode === 'oversize') {
        const oversized = Buffer.alloc(0)
        Object.defineProperty(oversized, 'byteLength', { value: 512 * 1024 * 1024 + 1 })
        return oversized
      }
      return actual.readFile(...args)
    }) as typeof actual.readFile,
  }
})

vi.mock('../src/figure/pdir/cad-source-store.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/figure/pdir/cad-source-store.ts')>()
  return {
    ...actual,
    createLegacyCadSourceCasReader(caseDir: string, scope: CadSourceScope) {
      const reader = actual.createLegacyCadSourceCasReader(caseDir, scope)
      return mockState.dropExportLocalPath ? { ...reader, localPath: () => undefined } : reader
    },
  }
})

const tempDirs: string[] = []

afterEach(() => {
  mockState.readFileMode = 'real'
  mockState.dropExportLocalPath = false
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-cad-tool-coverage-'))
  tempDirs.push(root)
  return root
}

const signal = new AbortController().signal
const exec = { signal } as never

async function errorOf(run: () => Promise<unknown>): Promise<PatentToolError> {
  const reason = await run().then(() => undefined, (error: unknown) => error)
  expect(reason).toBeInstanceOf(PatentToolError)
  return reason as PatentToolError
}

function renderText(blocks: readonly { type: string; text?: string }[]): string {
  return blocks.filter(block => block.type === 'text').map(block => block.text ?? '').join('')
}

function structureRenderer() {
  return async (spec: StructureRenderSpec): Promise<StructureRenderOutcome> => {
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

type RegisterOutput = {
  component_registry_ref: string
  created_component_ids: string[]
  updated_component_ids: string[]
  migrations_added: number
}

type ImportOutput = {
  bundle_ref: string
  bundle_sha256: string
  evidence_level: string
}

type SaveOutput = {
  binding_ref: string
  binding_sha256: string
  component_registry_ref: string
  published_current: boolean
  row_count: number
}

describe('cad_case_directory confinement', () => {
  it('rejects paths outside the workspace, non-directories and missing directories', async () => {
    const root = tempRoot()
    mkdirSync(join(root, 'case-a'))
    writeFileSync(join(root, 'not-a-dir.txt'), 'x')

    const outside = await errorOf(() => resolveCadCaseDirectory(root, root, '../escape', 'demo_tool'))
    expect(outside.code).toBe('invalid_tool_input')
    expect(outside.message).toContain('case_dir 越出授权工作区')

    const file = await errorOf(() => resolveCadCaseDirectory(root, root, 'not-a-dir.txt', 'demo_tool'))
    expect(file.code).toBe('invalid_tool_input')
    expect(file.message).toContain('case_dir 不是目录')

    const missing = await errorOf(() => resolveCadCaseDirectory(root, root, 'missing', 'demo_tool'))
    expect(missing.code).toBe('file_not_found')
    expect(missing.message).toContain('case_dir 不可读')

    expect(await resolveCadCaseDirectory(root, root, 'case-a', 'demo_tool')).toBe(join(root, 'case-a'))
  })
})

describe('register_cad_component tool coverage', () => {
  it('maps update and migrate arguments, rejects empty input and renders results', async () => {
    const root = tempRoot()
    mkdirSync(join(root, 'case-a'))
    const tool = createRegisterCadComponentTool({ cwd: root, workspaceRoot: root })

    const created = await tool.execute({
      case_id: 'case-a',
      case_dir: 'case-a',
      create: [{ name: '底座' }],
    }, exec) as RegisterOutput
    expect(created.created_component_ids).toHaveLength(1)
    const id = created.created_component_ids[0] as string

    const renamed = await tool.execute({
      case_id: 'case-a',
      case_dir: 'case-a',
      update: [{ component_id: id, name: '上底座', aliases: ['基座'], status: 'disabled' }],
    }, exec) as RegisterOutput
    expect(renamed.updated_component_ids).toEqual([id])

    const blankUpdate = await errorOf(() => tool.execute({
      case_id: 'case-a',
      case_dir: 'case-a',
      update: [{ component_id: id }],
    }, exec))
    expect(blankUpdate.code).toBe('invalid_tool_input')

    const migrated = await tool.execute({
      case_id: 'case-a',
      case_dir: 'case-a',
      migrate: [{
        legacy_component_id: '1',
        legacy_numeral: '1',
        component_id: id,
        confirmed: true,
      }],
    }, exec) as RegisterOutput
    expect(migrated.migrations_added).toBe(1)

    const rendered = renderText(tool.output.render({}, created))
    expect(rendered).toContain(`CAD 部件登记已保存：${created.component_registry_ref}`)
    expect(rendered).toContain('新建 1')

    const empty = await errorOf(() => tool.execute({ case_id: 'case-a', case_dir: 'case-a' }, exec))
    expect(empty.message).toContain('至少提供 create、update 或 migrate 一项')

    const blankCase = await errorOf(() => tool.execute({
      case_id: '  ',
      case_dir: 'case-a',
      create: [{ name: '非法' }],
    }, exec))
    expect(blankCase.message).toContain('case_id 不能为空')
  })

  it('defaults the workspace root to cwd', async () => {
    const root = tempRoot()
    mkdirSync(join(root, 'case-a'))
    const tool = createRegisterCadComponentTool({ cwd: root })
    const created = await tool.execute({
      case_id: 'case-a',
      case_dir: 'case-a',
      create: [{ name: '底座' }],
    }, exec) as RegisterOutput
    expect(created.component_registry_ref).toMatch(/^cad_component_registry@/u)
  })
})

describe('import_cad_source tool coverage', () => {
  it('defaults the workspace root to cwd and forwards explicit kernel identity', async () => {
    const root = tempRoot()
    mkdirSync(join(root, 'case-a'))
    writeFileSync(join(root, 'part.FCStd'), 'binary-model')
    writeFileSync(join(root, 'part.step'), 'ISO-10303-21;\nEND-ISO-10303-21;\n')
    const tool = createImportCadSourceTool({ cwd: root })

    const output = await tool.execute({
      case_id: 'case-a',
      case_dir: 'case-a',
      source_files: [{
        path: 'part.FCStd',
        role: 'feature_document',
        format: 'FCStd',
        encoding: 'binary',
        name_hint: 'bracket',
      }],
      export_files: [{ path: 'part.step', format: 'STEP' }],
      kernel_name: 'FreeCAD',
      kernel_version: '1.1.3',
    }, exec) as ImportOutput
    expect(output.evidence_level).toBe('authored')

    const rendered = renderText(tool.output.render({}, output))
    expect(rendered).toContain('证据水平：authored')
    expect(rendered).toContain(output.bundle_ref)
  })

  it('rejects blank case ids and half-specified kernel identity', async () => {
    const root = tempRoot()
    mkdirSync(join(root, 'case-a'))
    writeFileSync(join(root, 'part.step'), 'x')
    const tool = createImportCadSourceTool({ cwd: root, workspaceRoot: root })

    const blank = await errorOf(() => tool.execute({
      case_id: ' ',
      case_dir: 'case-a',
      export_files: [{ path: 'part.step', format: 'STEP' }],
    }, exec))
    expect(blank.message).toContain('case_id 不能为空')

    const half = await errorOf(() => tool.execute({
      case_id: 'case-a',
      case_dir: 'case-a',
      export_files: [{ path: 'part.step', format: 'STEP' }],
      kernel_name: 'FreeCAD',
    }, exec))
    expect(half.message).toContain('kernel_name 与 kernel_version 必须同时给出或同时省略')
  })

  it('reports non-file, missing, oversized and unreadable inputs', async () => {
    const root = tempRoot()
    mkdirSync(join(root, 'case-a'))
    mkdirSync(join(root, 'dir-input'))
    writeFileSync(join(root, 'part.step'), 'x')
    const bigPath = join(root, 'big.step')
    writeFileSync(bigPath, '')
    truncateSync(bigPath, 512 * 1024 * 1024 + 1)
    const tool = createImportCadSourceTool({ cwd: root, workspaceRoot: root })

    const directory = await errorOf(() => tool.execute({
      case_id: 'case-a',
      case_dir: 'case-a',
      source_files: [{ path: 'dir-input', role: 'script', format: 'Python', encoding: 'utf-8' }],
    }, exec))
    expect(directory.message).toContain('不是普通文件')

    const missing = await errorOf(() => tool.execute({
      case_id: 'case-a',
      case_dir: 'case-a',
      export_files: [{ path: 'missing.step', format: 'STEP' }],
    }, exec))
    expect(missing.code).toBe('file_not_found')
    expect(missing.message).toContain('不可读')

    const oversized = await errorOf(() => tool.execute({
      case_id: 'case-a',
      case_dir: 'case-a',
      export_files: [{ path: 'big.step', format: 'STEP' }],
    }, exec))
    expect(oversized.message).toContain('超过单文件')

    mockState.readFileMode = 'oversize'
    try {
      const grownWhileReading = await errorOf(() => tool.execute({
        case_id: 'case-a',
        case_dir: 'case-a',
        export_files: [{ path: 'part.step', format: 'STEP' }],
      }, exec))
      expect(grownWhileReading.message).toContain('CAD 输入超过单文件')
    } finally {
      mockState.readFileMode = 'real'
    }

    mockState.readFileMode = 'fail'
    try {
      const unreadable = await errorOf(() => tool.execute({
        case_id: 'case-a',
        case_dir: 'case-a',
        export_files: [{ path: 'part.step', format: 'STEP' }],
      }, exec))
      expect(unreadable.code).toBe('file_not_found')
      expect(unreadable.message).toContain('CAD 输入不可读')
    } finally {
      mockState.readFileMode = 'real'
    }
  })
})

describe('save_cad_binding_table tool coverage', () => {
  it('rejects blank case ids and missing registries, publishes the current pointer and renders results', async () => {
    const root = tempRoot()
    const caseDir = join(root, 'case-a')
    mkdirSync(caseDir)
    const tool = createSaveCadBindingTableTool({ cwd: root, workspaceRoot: root })

    const blank = await errorOf(() => tool.execute({
      case_id: ' ',
      case_dir: 'case-a',
      rows: [],
    }, exec))
    expect(blank.message).toContain('case_id 不能为空')

    const noRegistry = await errorOf(() => tool.execute({
      case_id: 'case-a',
      case_dir: 'case-a',
      rows: [],
    }, exec))
    expect(noRegistry.message).toContain('尚未建立部件登记')

    const scope: CadSourceScope = { scopeType: 'case', caseId: 'case-a' }
    const registry = await registerCadComponents(caseDir, {
      scope,
      create: [{ name: '底座' }],
    })
    const id = registry.registry.components[0]?.componentId as string

    const savedFalse = await tool.execute({
      case_id: 'case-a',
      case_dir: 'case-a',
      rows: [{
        component_id: id,
        provider_id: 'cad-studio',
        cad_object: 'cad-studio://fixture/object/Base',
        role: 'part',
        anchor_rules: [{ rule_id: 'primary', kind: 'material_surface', params: { prefer: 'largest' } }],
      }],
    }, exec) as SaveOutput
    expect(savedFalse.published_current).toBe(false)
    const renderedFalse = renderText(tool.output.render({}, savedFalse))
    expect(renderedFalse).toContain('当前指针未发布')

    const savedTrue = await tool.execute({
      case_id: 'case-a',
      case_dir: 'case-a',
      publish_current: true,
      rows: [{
        component_id: id,
        provider_id: 'cad-studio',
        cad_object: 'cad-studio://fixture/object/BaseV2',
        role: 'part',
        anchor_rules: [{ rule_id: 'axis', kind: 'axis_endpoint' }],
      }],
    }, exec) as SaveOutput
    expect(savedTrue.published_current).toBe(true)
    const renderedTrue = renderText(tool.output.render({}, savedTrue))
    expect(renderedTrue).toContain('当前指针已发布')

    const publishedAgain = await tool.execute({
      case_id: 'case-a',
      case_dir: 'case-a',
      publish_current: true,
      rows: [{
        component_id: id,
        provider_id: 'cad-studio',
        cad_object: 'cad-studio://fixture/object/BaseV3',
        role: 'part',
        anchor_rules: [{ rule_id: 'axis', kind: 'axis_endpoint' }],
      }],
    }, exec) as SaveOutput
    expect(publishedAgain.published_current).toBe(true)
  })

  it('defaults the workspace root to cwd', async () => {
    const root = tempRoot()
    const caseDir = join(root, 'case-a')
    mkdirSync(caseDir)
    const scope: CadSourceScope = { scopeType: 'case', caseId: 'case-a' }
    const registry = await registerCadComponents(caseDir, {
      scope,
      create: [{ name: '底座' }],
    })
    const id = registry.registry.components[0]?.componentId as string
    const tool = createSaveCadBindingTableTool({ cwd: root })
    const saved = await tool.execute({
      case_id: 'case-a',
      case_dir: 'case-a',
      rows: [{
        component_id: id,
        provider_id: 'cad-studio',
        cad_object: 'cad-studio://fixture/object/Base',
        role: 'part',
        anchor_rules: [{ rule_id: 'axis', kind: 'axis_endpoint' }],
      }],
    }, exec) as SaveOutput
    expect(saved.row_count).toBe(1)
  })
})

describe('resolve_cad_mapping tool coverage', () => {
  it('rejects unknown fields, blank case ids and a missing facade, and renders results', async () => {
    const root = tempRoot()
    mkdirSync(join(root, 'case-a'))
    const tool = createResolveCadMappingTool({ cwd: root })
    const sourceSha = 'a'.repeat(64)
    const registrySha = 'b'.repeat(64)
    const bindingSha = 'c'.repeat(64)
    const baseArgs = {
      case_id: 'case-a',
      case_dir: 'case-a',
      cad_source_ref: { ref: `cad_source_bundle@${sourceSha}`, sha256: sourceSha, mediaType: 'application/json' },
      cad_component_registry_ref: { ref: `cad_component_registry@${registrySha}`, sha256: registrySha, mediaType: 'application/json' },
      cad_binding_table_ref: { ref: `cad_binding_table@${bindingSha}`, sha256: bindingSha, mediaType: 'application/json' },
      provider_id: 'cad-studio',
      numerals: [{ component_id: 'cmp_aaaaaaaaaaaa', numeral: '1' }],
    }

    const unknownField = await errorOf(() => tool.execute({ ...baseArgs, unexpected: true }, exec))
    expect(unknownField.message).toContain('不接受调用方字段 unexpected')

    const blank = await errorOf(() => tool.execute({ ...baseArgs, case_id: '  ' }, exec))
    expect(blank.message).toContain('case_id 不能为空')

    const noFacade = await errorOf(() => tool.execute(baseArgs, exec))
    expect(noFacade.code).toBe('setup_required')
    expect(noFacade.message).toContain('patentCadSources')

    const rendered = renderText(tool.output.render({}, {
      mapping_resolution_ref: `cad_mapping_resolution@${'d'.repeat(64)}`,
      mapping_resolution_sha256: 'd'.repeat(64),
      resolved_count: 3,
      unresolved_count: 1,
    }))
    expect(rendered).toContain('已解析 3，未解析 1')
  })
})

describe('generate_structure_figure tool coverage', () => {
  it('renders the verified CAD source evidence level', async () => {
    const root = tempRoot()
    mkdirSync(join(root, 'case-1'))
    writeFileSync(join(root, 'part.step'), 'ISO-10303-21;\nMODEL\nEND-ISO-10303-21;')
    const imported = await createImportCadSourceTool({ cwd: root, workspaceRoot: root }).execute({
      case_id: 'case-1',
      case_dir: 'case-1',
      export_files: [{ path: 'part.step', format: 'STEP' }],
    }, exec) as { bundle_ref: string; bundle_sha256: string }
    const tool = createGenerateStructureFigureTool({
      render: structureRenderer(),
      enabled: true,
      outputDir: join(root, 'out'),
      cwd: root,
      workRoot: root,
    })
    const result = await tool.execute({
      views: ['front'],
      case_id: 'case-1',
      persist_index: false,
      cad_source_ref: imported.bundle_ref,
      cad_source_sha256: imported.bundle_sha256,
    }, exec) as GenerateStructureFigureOutput
    expect(result.evidenceLevel).toBe('export-only')
    const rendered = renderText(tool.output.render({}, result))
    expect(rendered).toContain('来源完整性：verified；证据水平：export-only')
  })

  it('fails loud when a verified export file has no materialized local path', async () => {
    const root = tempRoot()
    mkdirSync(join(root, 'case-1'))
    writeFileSync(join(root, 'part.step'), 'ISO-10303-21;\nMODEL\nEND-ISO-10303-21;')
    const imported = await createImportCadSourceTool({ cwd: root, workspaceRoot: root }).execute({
      case_id: 'case-1',
      case_dir: 'case-1',
      export_files: [{ path: 'part.step', format: 'STEP' }],
    }, exec) as { bundle_ref: string; bundle_sha256: string }
    const tool = createGenerateStructureFigureTool({
      render: structureRenderer(),
      enabled: true,
      outputDir: join(root, 'out-unmaterialized'),
      cwd: root,
      workRoot: root,
    })
    mockState.dropExportLocalPath = true
    try {
      const error = await errorOf(() => tool.execute({
        views: ['front'],
        case_id: 'case-1',
        persist_index: false,
        cad_source_ref: imported.bundle_ref,
      }, exec))
      expect(error.code).toBe('setup_required')
      expect(error.message).toContain('尚未物化为当前案卷内的受限路径')
    } finally {
      mockState.dropExportLocalPath = false
    }
  })
})

describe('record_figure_review tool coverage', () => {
  const reviewExec = { signal, agent: { id: 'agent-1' }, callId: 'call-1' } as never
  const allowedApproval = () => ({
    policyOf: () => 'ask' as const,
    request: async (): Promise<ApprovalOutcome> => 'allowed-once',
  })

  it('rejects a waiver issuer that reuses the ordinary approval issuer', async () => {
    const tool = createRecordFigureReviewTool({
      issuer: 'dsh-host',
      waiverIssuer: 'dsh-host',
      waiverApprovalKey: 'waiver-key',
      approval: allowedApproval,
    })
    const error = await errorOf(() => tool.execute({
      case_id: 'case-1',
      scope: 'cad-admission-waiver',
      waiver_digest: '9'.repeat(64),
    }, reviewExec))
    expect(error.code).toBe('setup_required')
    expect(error.message).toContain('不能与 Config.figureApprovalIssuer 共用身份')
  })

  it('records a managed CAD admission waiver receipt with its bound digest', async () => {
    const port = createMemoryFigurePort()
    const scope = port.scopeFor({ action: 'figure.cad-admission-waiver' })
    const tool = createRecordFigureReviewTool({
      issuer: 'dsh-host',
      waiverIssuer: 'waiver-authority',
      waiverApprovalKey: 'waiver-key',
      approval: allowedApproval,
      resolveManagedScope: async () => scope,
    })
    const digest = '9'.repeat(64)
    const result = await tool.execute({
      case_id: String(scope.matterId),
      scope: 'cad-admission-waiver',
      waiver_digest: digest,
    }, reviewExec) as { receipt_ref: string }
    expect(result.receipt_ref).toMatch(/^figure_review@/u)
    expect(port.candidateCalls.at(-1)?.inputRefs).toEqual([result.receipt_ref, digest])
  })
})
