import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  assertCadBindingTable,
  assertCadComponentRegistry,
  CadBindingError,
  parseCadBindingTableJson,
  parseCadComponentRegistryJson,
  serializeCadBindingTable,
  serializeCadComponentRegistry,
} from '../src/index.ts'
import type { CadBindingTable } from '../src/index.ts'

const registryText = readFileSync(new URL('./fixtures/cad-source/registry-sample.json', import.meta.url), 'utf8').trim()
const bindingText = readFileSync(new URL('./fixtures/cad-source/binding-sample.json', import.meta.url), 'utf8').trim()

function table(): CadBindingTable {
  return JSON.parse(bindingText) as CadBindingTable
}

function registry() {
  return parseCadComponentRegistryJson(registryText)
}

describe('cad_component_registry v1', () => {
  it('round-trips the frozen fixture and rejects numeral or arbitrary identities', () => {
    const parsed = registry()
    expect(serializeCadComponentRegistry(parsed)).toBe(registryText)
    expect(parsed.components.map(component => component.componentId)).toEqual(['cmp_base_a7c1', 'cmp_cover_d4e2'])
    const withNumeral = {
      ...parsed,
      components: parsed.components.map((component, index) => index === 0 ? { ...component, numeral: '1' } : component),
    }
    expect(() => { assertCadComponentRegistry(withNumeral) }).toThrow(/不是已支持字段/u)
    const withNumericId = {
      ...parsed,
      components: parsed.components.map((component, index) => index === 0 ? { ...component, componentId: '1' } : component),
    }
    expect(() => { assertCadComponentRegistry(withNumericId) }).toThrow(/cmp_/u)
  })

  it('validates scope discriminants and explicit confirmed migrations', () => {
    const base = registry()
    expect(() => { assertCadComponentRegistry({ ...base, scope: { scopeType: 'project', caseId: 'x' } }) }).toThrow()
    const migrated = {
      ...base,
      legacyMigrations: [{ legacyComponentId: '1', legacyNumeral: '1', componentId: 'cmp_base_a7c1', confirmed: true }],
    }
    expect(() => { assertCadComponentRegistry(migrated) }).not.toThrow()
    expect(() => {
      assertCadComponentRegistry({
        ...base,
        legacyMigrations: [{ legacyComponentId: '1', legacyNumeral: '1', componentId: 'cmp_base_a7c1', confirmed: false }],
      })
    }).toThrow(/逐项确认/u)
  })
})

describe('cad_binding_table v1', () => {
  it('round-trips canonical bytes and enforces component membership', () => {
    const reg = registry()
    const parsed = parseCadBindingTableJson(bindingText, reg)
    expect(serializeCadBindingTable(parsed, reg)).toBe(bindingText)
    expect(parsed.rows.map(row => row.componentId)).toEqual(['cmp_base_a7c1', 'cmp_cover_d4e2'])
  })

  it('rejects numeral identities, duplicate rows and duplicate rule ids', () => {
    const reg = registry()
    const numeralIdentity = {
      ...table(),
      rows: table().rows.map((row, index) => index === 0 ? { ...row, componentId: '1' } : row),
    }
    expect(() => { assertCadBindingTable(numeralIdentity, reg) }).toThrow(/不在指定登记版本/u)

    const duplicateRows = { ...table(), rows: [table().rows[0], table().rows[0]] }
    expect(() => { assertCadBindingTable(duplicateRows, reg) }).toThrow(/componentId 重复/u)

    const originalRows = table().rows
    const duplicateRule = {
      ...table(),
      rows: originalRows.map((row, index) => index === 0
        ? { ...row, anchorRules: [...row.anchorRules, row.anchorRules[0]] }
        : row),
    }
    expect(() => { assertCadBindingTable(duplicateRule, reg) }).toThrow(/ruleId 在同一行重复/u)
  })

  it('rejects unsafe CAD objects, coordinate identities and invalid scopes', () => {
    const reg = registry()
    for (const cadObject of ['', 'bad\u0000value', 'Face13']) {
      const value = {
        ...table(),
        rows: table().rows.map((row, index) => index === 0 ? { ...row, cadObject } : row),
      }
      expect(() => { assertCadBindingTable(value, reg) }).toThrow(CadBindingError)
    }
    const coordinate = {
      ...table(),
      rows: table().rows.map((row, index) => index === 0 ? { ...row, point3d: [0, 0, 0] } : row),
    }
    expect(() => { assertCadBindingTable(coordinate, reg) }).toThrow(/不是已支持字段/u)
    const badScope = { ...table(), scope: { scopeType: 'project', caseId: 'fixture-case' } }
    expect(() => { assertCadBindingTable(badScope, reg) }).toThrow(/作用域/u)
  })
})
