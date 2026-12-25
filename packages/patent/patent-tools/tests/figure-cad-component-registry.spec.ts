import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type {
  CadComponentRegistry,
  CadSourceScope,
  CaseId,
  FigureId,
} from '@deepseek-ai/dsh-patent-core'
import { assertCadComponentRegistry } from '@deepseek-ai/dsh-patent-core'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import {
  allocateNumerals,
  NumeralAllocationError,
} from '../src/figure/numeral-store.ts'
import {
  compilePdir,
  projectPdirFigure,
} from '../src/figure/pdir/index.ts'
import {
  loadCadComponentRegistry,
  readCurrentCadComponentRegistry,
  registerCadComponents,
} from '../src/figure/pdir/cad-component-registry-store.ts'
import { createRegisterCadComponentTool } from '../src/tool/register-cad-component.ts'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempCase(): { readonly root: string; readonly caseDir: string } {
  const root = mkdtempSync(join(tmpdir(), 'dsh-cad-component-registry-'))
  tempDirs.push(root)
  const caseDir = join(root, 'case-a')
  mkdirSync(caseDir, { recursive: true })
  return { root, caseDir }
}

function projectionInput(callouts: { numeral: string; label?: string; point3d?: number[]; model?: number }[]): Record<string, JsonValue> {
  return {
    figure_type: 'mechanical.structure',
    model_path: 'part.step',
    views: ['front'],
    callouts: callouts.map(callout => ({
      numeral: callout.numeral,
      ...(callout.label === undefined ? {} : { label: callout.label }),
      ...(callout.point3d === undefined ? {} : { point3d: [...callout.point3d] }),
      ...(callout.model === undefined ? {} : { model: callout.model }),
    })),
  }
}

describe('stable CAD component registry', () => {
  it('creates distinct host ids for same-name parts and immutable versions across edits', async () => {
    const { caseDir } = tempCase()
    const scope: CadSourceScope = { scopeType: 'case', caseId: 'case-a' }
    const ids = ['cmp_aaaaaaaaaaaa', 'cmp_bbbbbbbbbbbb']
    const first = await registerCadComponents(caseDir, {
      scope,
      create: [{ name: '壳体' }, { name: '壳体' }],
    }, { newComponentId: () => ids.shift() as string })
    expect(first.registry.components.map(component => component.componentId)).toEqual(['cmp_aaaaaaaaaaaa', 'cmp_bbbbbbbbbbbb'])
    expect(first.ref.ref).toMatch(/^cad_component_registry@[0-9a-f]{64}$/u)
    expect(first.registry.components.every(component => !('numeral' in component))).toBe(true)

    const renamed = await registerCadComponents(caseDir, {
      scope,
      update: [{ componentId: 'cmp_aaaaaaaaaaaa', name: '上壳体', aliases: ['壳体'], status: 'disabled' }],
    })
    expect(renamed.ref.ref).not.toBe(first.ref.ref)
    expect(renamed.registry.components[0]?.componentId).toBe('cmp_aaaaaaaaaaaa')
    expect(renamed.registry.components[0]).toMatchObject({ name: '上壳体', status: 'disabled' })
    const original = await loadCadComponentRegistry(caseDir, scope, first.ref)
    expect(original.registry.components[0]).toMatchObject({ componentId: 'cmp_aaaaaaaaaaaa', name: '壳体', status: 'active' })
    const current = await readCurrentCadComponentRegistry(caseDir, scope)
    expect(current?.ref).toEqual(renamed.ref)
    expect(current?.registry.components[0]?.name).toBe('上壳体')

    const migration = await registerCadComponents(caseDir, {
      scope,
      migrate: [{
        legacyComponentId: '1',
        legacyNumeral: '1',
        componentId: 'cmp_aaaaaaaaaaaa',
        confirmed: true,
      }],
    })
    expect(migration.migrationsAdded).toBe(1)
    expect(migration.registry.legacyMigrations).toEqual([{
      legacyComponentId: '1',
      legacyNumeral: '1',
      componentId: 'cmp_aaaaaaaaaaaa',
      confirmed: true,
    }])
    await expect(registerCadComponents(caseDir, {
      scope,
      migrate: [{
        legacyComponentId: '2',
        legacyNumeral: '2',
        componentId: 'cmp_bbbbbbbbbbbb',
        confirmed: false,
      }],
    })).rejects.toThrow(/尚未逐项确认/u)
  })

  it('isolates current registry pointers by case and project scope', async () => {
    const { caseDir } = tempCase()
    const projectA: CadSourceScope = { scopeType: 'project', matterId: 'm-1', projectId: 'p-a' }
    const projectB: CadSourceScope = { scopeType: 'project', matterId: 'm-1', projectId: 'p-b' }
    await registerCadComponents(caseDir, { scope: projectA, create: [{ name: '项目 A 部件' }] })
    await registerCadComponents(caseDir, { scope: projectB, create: [{ name: '项目 B 部件' }] })
    const readA = await readCurrentCadComponentRegistry(caseDir, projectA)
    const readB = await readCurrentCadComponentRegistry(caseDir, projectB)
    expect(readA?.registry.components[0]?.name).toBe('项目 A 部件')
    expect(readB?.registry.components[0]?.name).toBe('项目 B 部件')
    expect(readA?.ref.ref).not.toBe(readB?.ref.ref)
  })

  it('exposes model-visible registration with host-created ids and explicit migration only', async () => {
    const { root } = tempCase()
    const tool = createRegisterCadComponentTool({ cwd: root, workspaceRoot: root })
    const exec = { signal: new AbortController().signal } as never
    const first = await tool.execute({
      case_id: 'case-a',
      case_dir: 'case-a',
      create: [{ name: '底座' }, { name: '底座' }],
    }, exec) as { component_registry_ref: string; created_component_ids: string[]; components: { component_id: string }[] }
    expect(first.created_component_ids).toHaveLength(2)
    expect(new Set(first.created_component_ids).size).toBe(2)
    expect(first.component_registry_ref).toMatch(/^cad_component_registry@[0-9a-f]{64}$/u)
    await expect(tool.execute({
      case_id: 'case-a',
      case_dir: 'case-a',
      create: [{ name: '非法自选身份', component_id: 'cmp_override' }],
    }, exec)).rejects.toMatchObject({ code: 'INVALID_ARGS' })
    await expect(tool.execute({
      case_id: 'case-a',
      case_dir: 'case-a',
      migrate: [{
        legacy_component_id: '1',
        legacy_numeral: '1',
        component_id: first.created_component_ids[0],
        confirmed: false,
      }],
    }, exec)).rejects.toMatchObject({ code: 'INVALID_ARGS' })
  })

  it('keeps registry component ids stable across figures while callout order and numerals change', () => {
    const scope: CadSourceScope = { scopeType: 'case', caseId: 'case-compile' }
    const registry: CadComponentRegistry = {
      schemaVersion: 1,
      scope,
      components: [
        { componentId: 'cmp_aaaaaaaaaaaa', name: '底座', aliases: [], status: 'active' },
        { componentId: 'cmp_bbbbbbbbbbbb', name: '罩盖', aliases: [], status: 'active' },
      ],
    }
    const numerals = [
      { componentId: 'cmp_aaaaaaaaaaaa', numeral: '1' },
      { componentId: 'cmp_bbbbbbbbbbbb', numeral: '2' },
    ]
    const first = compilePdir({
      caseId: 'case-compile' as CaseId,
      applicationType: 'invention',
      componentRegistry: registry,
      numerals,
      figures: [{
        figureId: 'fig-1' as FigureId,
        figureNumber: 1,
        typeId: 'mechanical.structure',
        input: projectionInput([
          { numeral: '1', label: '旧名', point3d: [1, 2, 3], model: 0 },
          { numeral: '2', label: '罩盖', point3d: [4, 5, 6], model: 0 },
        ]),
      }, {
        figureId: 'fig-2' as FigureId,
        figureNumber: 2,
        typeId: 'mechanical.structure',
        input: projectionInput([
          { numeral: '2', label: '罩盖', point3d: [7, 8, 9], model: 0 },
          { numeral: '1', label: '旧名', point3d: [10, 11, 12], model: 0 },
        ]),
      }],
    })
    expect(first.figures[0]?.components.map(String)).toEqual(['cmp_aaaaaaaaaaaa', 'cmp_bbbbbbbbbbbb'])
    expect(first.figures[1]?.components.map(String)).toEqual(['cmp_bbbbbbbbbbbb', 'cmp_aaaaaaaaaaaa'])
    expect(first.document.components.find(component => component.id === 'cmp_aaaaaaaaaaaa')?.name).toBe('底座')
    const projected = projectPdirFigure(first.figures[0]!, first.document) as Record<string, unknown>
    const callouts = projected['callouts'] as Record<string, unknown>[]
    expect(callouts[0]).toMatchObject({ numeral: '1', label: '底座', point3d: [1, 2, 3], model: 0 })

    const renamed: CadComponentRegistry = {
      ...registry,
      components: registry.components.map(component => component.componentId === 'cmp_aaaaaaaaaaaa'
        ? { ...component, name: '基座' }
        : component),
    }
    const renumbered = compilePdir({
      caseId: 'case-compile' as CaseId,
      applicationType: 'invention',
      componentRegistry: renamed,
      numerals: [
        { componentId: 'cmp_aaaaaaaaaaaa', numeral: '10' },
        { componentId: 'cmp_bbbbbbbbbbbb', numeral: '20' },
      ],
      figures: [{
        figureId: 'fig-3' as FigureId,
        figureNumber: 3,
        typeId: 'mechanical.structure',
        input: projectionInput([
          { numeral: '20', label: '罩盖', point3d: [1, 1, 1], model: 0 },
          { numeral: '10', label: '基座', point3d: [2, 2, 2], model: 0 },
        ]),
      }],
    })
    expect(renumbered.figures[0]?.components.map(String)).toEqual(['cmp_bbbbbbbbbbbb', 'cmp_aaaaaaaaaaaa'])
    expect(renumbered.document.components.find(component => component.id === 'cmp_aaaaaaaaaaaa')?.name).toBe('基座')

    const legacy = compilePdir({
      caseId: 'case-compile' as CaseId,
      applicationType: 'invention',
      figures: [{
        figureId: 'fig-1' as FigureId,
        figureNumber: 1,
        typeId: 'mechanical.structure',
        input: projectionInput([{ numeral: '1', model: 0 }]),
      }],
    })
    expect(legacy.figures[0]?.components.map(String)).toEqual(['structure_part_fig-1_0'])
  })

  it('requires numeral allocations to reference active registered component ids', async () => {
    const { caseDir } = tempCase()
    const registry: CadComponentRegistry = {
      schemaVersion: 1,
      scope: { scopeType: 'case', caseId: 'case-a' },
      components: [{ componentId: 'cmp_aaaaaaaaaaaa', name: '底座', aliases: [], status: 'active' }],
    }
    assertCadComponentRegistry(registry)
    const filePath = join(caseDir, '.sati', 'figure-numerals.json')
    const first = await allocateNumerals(filePath, 'fig-family', [
      { componentId: 'cmp_aaaaaaaaaaaa', label: '底座', explicit: '1' },
    ], { componentRegistry: registry })
    expect(first.assignments).toEqual([{ id: 'cmp_aaaaaaaaaaaa', numeral: '1' }])
    const changed = await allocateNumerals(filePath, 'fig-family', [
      { componentId: 'cmp_aaaaaaaaaaaa', label: '底座', explicit: '10' },
    ], { componentRegistry: registry })
    expect(changed.entries).toMatchObject([{ componentId: 'cmp_aaaaaaaaaaaa', numeral: '10' }])
    const error = await allocateNumerals(filePath, 'fig-family', [
      { componentId: '1', label: '把标号当身份', explicit: '11' },
    ], { componentRegistry: registry }).then(() => undefined, (reason: unknown) => reason)
    expect(error).toBeInstanceOf(NumeralAllocationError)
    expect((error as NumeralAllocationError).code).toBe('component_not_registered')
  })
})
