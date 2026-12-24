import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CadBindingRow, CadSourceScope } from '@deepseek-ai/dsh-patent-core'
import { PatentToolError } from '../src/error.ts'
import { registerCadComponents } from '../src/figure/pdir/cad-component-registry-store.ts'
import {
  loadCadBindingTable,
  publishCadBindingCurrent,
  readCurrentCadBindingTable,
  saveCadBindingTable,
} from '../src/figure/pdir/cad-binding-store.ts'
import { createRegisterCadComponentTool } from '../src/tool/register-cad-component.ts'
import { createSaveCadBindingTableTool } from '../src/tool/save-cad-binding-table.ts'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempCase(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-cad-binding-store-'))
  tempDirs.push(root)
  mkdirSync(join(root, 'case-a'), { recursive: true })
  return root
}

function findResource(root: string, prefix: string): string {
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

function row(componentId: string, providerId = 'cad-studio'): CadBindingRow {
  return {
    componentId,
    providerId,
    cadObject: `cad-studio://fixture/object/${componentId}`,
    role: 'part',
    anchorRules: [{ ruleId: 'primary', kind: 'material_surface', params: { prefer: 'largest' } }],
  }
}

async function seededRegistry(caseDir: string, scope: CadSourceScope) {
  return registerCadComponents(caseDir, {
    scope,
    create: [{ name: '底座' }, { name: '罩盖' }],
  })
}

describe('cad_binding_table immutable storage and current pointers', () => {
  it('deduplicates identical content and preserves older immutable versions', async () => {
    const root = tempCase()
    const caseDir = join(root, 'case-a')
    const scope: CadSourceScope = { scopeType: 'case', caseId: 'case-a' }
    const registry = await seededRegistry(caseDir, scope)
    const ids = registry.registry.components.map(component => component.componentId)
    const rows = [row(ids[0] as string), row(ids[1] as string)]
    const first = await saveCadBindingTable(caseDir, { scope, componentRegistry: registry.ref, rows })
    const retry = await saveCadBindingTable(caseDir, { scope, componentRegistry: registry.ref, rows })
    expect(retry.ref).toEqual(first.ref)

    const modifiedRows = [row(ids[0] as string), { ...row(ids[1] as string), cadObject: 'cad-studio://fixture/object/CoverV2' }]
    const second = await saveCadBindingTable(caseDir, { scope, componentRegistry: registry.ref, rows: modifiedRows })
    expect(second.ref.ref).not.toBe(first.ref.ref)
    const old = await loadCadBindingTable(caseDir, scope, first.ref)
    expect(old.table.rows[1]?.cadObject).toBe(`cad-studio://fixture/object/${ids[1]}`)
    const firstFile = findResource(join(caseDir, 'cad-resources'), `cad_binding_table@${first.ref.sha256}`)
    expect(statSync(firstFile).mode & 0o222).toBe(0)
  })

  it('isolates current pointers between project scopes and enforces optimistic baselines', async () => {
    const root = tempCase()
    const caseDir = join(root, 'case-a')
    const projectA: CadSourceScope = { scopeType: 'project', matterId: 'm-1', projectId: 'p-a' }
    const projectB: CadSourceScope = { scopeType: 'project', matterId: 'm-1', projectId: 'p-b' }
    const registryA = await seededRegistry(caseDir, projectA)
    const registryB = await seededRegistry(caseDir, projectB)
    const first = await saveCadBindingTable(caseDir, {
      scope: projectA,
      componentRegistry: registryA.ref,
      rows: [row(registryA.registry.components[0]!.componentId)],
    })
    const second = await saveCadBindingTable(caseDir, {
      scope: projectA,
      componentRegistry: registryA.ref,
      rows: [row(registryA.registry.components[0]!.componentId, 'cad-studio-v2')],
    })
    const other = await saveCadBindingTable(caseDir, {
      scope: projectB,
      componentRegistry: registryB.ref,
      rows: [row(registryB.registry.components[0]!.componentId)],
    })
    await publishCadBindingCurrent(caseDir, projectA, first.ref, undefined)
    await publishCadBindingCurrent(caseDir, projectB, other.ref, undefined)
    expect((await readCurrentCadBindingTable(caseDir, projectA))?.ref).toEqual(first.ref)
    expect((await readCurrentCadBindingTable(caseDir, projectB))?.ref).toEqual(other.ref)
    await expect(publishCadBindingCurrent(caseDir, projectA, second.ref, undefined))
      .rejects.toMatchObject({ code: 'file_conflict' })
    expect((await readCurrentCadBindingTable(caseDir, projectA))?.ref).toEqual(first.ref)
  })

  it('rejects a current pointer whose target resource bytes were tampered', async () => {
    const root = tempCase()
    const caseDir = join(root, 'case-a')
    const scope: CadSourceScope = { scopeType: 'case', caseId: 'case-a' }
    const registry = await seededRegistry(caseDir, scope)
    const saved = await saveCadBindingTable(caseDir, {
      scope,
      componentRegistry: registry.ref,
      rows: [row(registry.registry.components[0]!.componentId)],
    })
    await publishCadBindingCurrent(caseDir, scope, saved.ref, undefined)
    const file = findResource(join(caseDir, 'cad-resources'), `cad_binding_table@${saved.ref.sha256}`)
    chmodSync(file, 0o644)
    writeFileSync(file, '{"schemaVersion":1}')
    const error = await readCurrentCadBindingTable(caseDir, scope).then(() => undefined, (reason: unknown) => reason)
    expect(error).toBeInstanceOf(PatentToolError)
  })

  it('exposes a model-visible save tool scoped to the current registry without accepting digests or paths', async () => {
    const root = tempCase()
    const register = createRegisterCadComponentTool({ cwd: root, workspaceRoot: root })
    const save = createSaveCadBindingTableTool({ cwd: root, workspaceRoot: root })
    const exec = { signal: new AbortController().signal } as never
    const registered = await register.execute({
      case_id: 'case-a',
      case_dir: 'case-a',
      create: [{ name: '底座' }, { name: '罩盖' }],
    }, exec) as { created_component_ids: string[]; component_registry_ref: string }
    const output = await save.execute({
      case_id: 'case-a',
      case_dir: 'case-a',
      rows: [{
        component_id: registered.created_component_ids[0],
        provider_id: 'cad-studio',
        cad_object: 'cad-studio://fixture/object/Base',
        role: 'part',
        anchor_rules: [{ rule_id: 'base', kind: 'material_surface' }],
      }],
    }, exec) as { binding_ref: string; binding_sha256: string; component_registry_ref: string; published_current: boolean }
    expect(output.binding_ref).toMatch(/^cad_binding_table@[0-9a-f]{64}$/u)
    expect(output.component_registry_ref).toBe(registered.component_registry_ref)
    expect(output.published_current).toBe(false)

    await expect(save.execute({
      case_id: 'case-a',
      case_dir: 'case-a',
      rows: [{
        component_id: '1',
        provider_id: 'cad-studio',
        cad_object: 'cad-studio://fixture/object/Base',
        role: 'part',
        anchor_rules: [{ rule_id: 'base', kind: 'material_surface' }],
      }],
    }, exec)).rejects.toThrow(/不在指定登记版本|不在登记/u)
    await expect(save.execute({
      case_id: 'case-a',
      case_dir: 'case-a',
      binding_sha256: 'a'.repeat(64),
      rows: [],
    }, exec)).rejects.toMatchObject({ code: 'invalid_tool_input' })
  })
})
