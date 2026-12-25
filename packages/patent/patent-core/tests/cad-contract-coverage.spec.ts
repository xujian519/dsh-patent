import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  approvalCaseId,
  assertCadBindingTable,
  assertCadClaimConfirmation,
  assertCadComponentRegistry,
  assertCadGeometryFact,
  assertCadSourceScope,
  CadBindingError,
  CadClaimConfirmationError,
  CadComponentRegistryError,
  CadGeometryFactError,
  cadClaimConfirmationDigest,
  createEmptyCadComponentRegistry,
  parseCadBindingTableJson,
  parseCadClaimConfirmationJson,
  parseCadComponentRegistryJson,
  serializeCadBindingTable,
  serializeCadClaimConfirmation,
  serializeCadComponentRegistry,
} from '../src/index.ts'
import type {
  CadBindingTable,
  CadClaimConfirmation,
  CadComponentRegistry,
} from '../src/index.ts'

const registryText = readFileSync(new URL('./fixtures/cad-source/registry-sample.json', import.meta.url), 'utf8').trim()
const bindingText = readFileSync(new URL('./fixtures/cad-source/binding-sample.json', import.meta.url), 'utf8').trim()

function failWith(message: string): never {
  throw new Error(message)
}

function omitKey(value: object, key: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([entryKey]) => entryKey !== key))
}

describe('cad field validation contracts', () => {
  it('accepts complete case and project scopes', () => {
    expect(() => { assertCadSourceScope({ scopeType: 'case', caseId: 'case-1' }, 'scope', failWith) }).not.toThrow()
    expect(() => {
      assertCadSourceScope({ scopeType: 'project', matterId: 'matter-1', projectId: 'project-1' }, 'scope', failWith)
    }).not.toThrow()
  })

  it('rejects non-record scopes', () => {
    for (const value of [null, 'scope', 1, []]) {
      expect(() => { assertCadSourceScope(value, 'scope', failWith) }).toThrow(/必须是对象/u)
    }
  })

  it('rejects malformed case scopes', () => {
    const cases = [
      { scopeType: 'case', caseId: 'case-1', extra: true },
      { scopeType: 'case', caseId: 7 },
      { scopeType: 'case', caseId: '   ' },
      { scopeType: 'case', caseId: 'bad\u0000case' },
    ]
    for (const value of cases) {
      expect(() => { assertCadSourceScope(value, 'scope', failWith) }).toThrow(/case 作用域/u)
    }
  })

  it('rejects every malformed project scope field', () => {
    const cases = [
      { scopeType: 'project' },
      { scopeType: 'project', matterId: 7, projectId: 'project-1' },
      { scopeType: 'project', matterId: '   ', projectId: 'project-1' },
      { scopeType: 'project', matterId: 'matter-1', projectId: 7 },
      { scopeType: 'project', matterId: 'matter-1', projectId: '   ' },
      { scopeType: 'project', matterId: 'bad\u0000matter', projectId: 'project-1' },
      { scopeType: 'project', matterId: 'matter-1', projectId: 'bad\u0000project' },
    ]
    for (const value of cases) {
      expect(() => { assertCadSourceScope(value, 'scope', failWith) }).toThrow(/project 作用域/u)
    }
  })

  it('rejects unknown scope discriminants', () => {
    expect(() => { assertCadSourceScope({ scopeType: 'tenant' }, 'scope', failWith) }).toThrow(/scopeType/u)
    expect(() => { assertCadSourceScope({}, 'scope', failWith) }).toThrow(/scopeType/u)
  })
})

describe('cad component registry contracts', () => {
  const validComponent = {
    componentId: 'cmp_base_a7c1',
    name: '底座',
    aliases: ['基座'],
    status: 'active',
  }

  function registryValue(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      schemaVersion: 1,
      scope: { scopeType: 'case', caseId: 'fixture-case' },
      components: [validComponent],
      ...overrides,
    }
  }

  it('accepts active and disabled components', () => {
    expect(() => { assertCadComponentRegistry(registryValue()) }).not.toThrow()
    expect(() => {
      assertCadComponentRegistry(registryValue({ components: [{ ...validComponent, status: 'disabled' }] }))
    }).not.toThrow()
  })

  it('rejects non-record registries, unsupported versions and non-array component lists', () => {
    for (const value of [null, 'registry', 1, []]) {
      expect(() => { assertCadComponentRegistry(value) }).toThrow(CadComponentRegistryError)
    }
    expect(() => { assertCadComponentRegistry(registryValue({ schemaVersion: 2 })) }).toThrow(/版本/u)
    expect(() => { assertCadComponentRegistry(registryValue({ components: 'none' })) }).toThrow(/components 必须是数组/u)
  })

  it('rejects malformed component entries', () => {
    expect(() => { assertCadComponentRegistry(registryValue({ components: [null] })) }).toThrow(/必须是对象/u)
    expect(() => {
      assertCadComponentRegistry(registryValue({ components: [{ ...validComponent, name: '' }] }))
    }).toThrow(/\.name/u)
    expect(() => {
      assertCadComponentRegistry(registryValue({ components: [{ ...validComponent, name: 'a'.repeat(257) }] }))
    }).toThrow(/\.name/u)
    expect(() => {
      assertCadComponentRegistry(registryValue({ components: [{ ...validComponent, name: 'bad\u0000name' }] }))
    }).toThrow(/\.name/u)
    expect(() => {
      assertCadComponentRegistry(registryValue({ components: [{ ...validComponent, aliases: 'none' }] }))
    }).toThrow(/aliases 必须是数组/u)
    expect(() => {
      assertCadComponentRegistry(registryValue({ components: [{ ...validComponent, aliases: ['底座'] }] }))
    }).toThrow(/不能重复名称/u)
    expect(() => {
      assertCadComponentRegistry(registryValue({ components: [{ ...validComponent, aliases: ['基座', '基座'] }] }))
    }).toThrow(/不能重复名称/u)
    expect(() => {
      assertCadComponentRegistry(registryValue({ components: [{ ...validComponent, status: 'archived' }] }))
    }).toThrow(/status 必须是 active/u)
  })

  it('rejects duplicate component ids', () => {
    expect(() => {
      assertCadComponentRegistry(registryValue({ components: [validComponent, { ...validComponent }] }))
    }).toThrow(/componentId 重复/u)
  })

  it('validates legacy migrations', () => {
    const migration = {
      legacyComponentId: '1',
      legacyNumeral: '1',
      componentId: 'cmp_base_a7c1',
      confirmed: true,
    }
    expect(() => { assertCadComponentRegistry(registryValue({ legacyMigrations: [migration] })) }).not.toThrow()
    expect(() => {
      assertCadComponentRegistry(registryValue({ legacyMigrations: 'none' }))
    }).toThrow(/legacyMigrations 必须是数组/u)
    expect(() => {
      assertCadComponentRegistry(registryValue({ legacyMigrations: [null] }))
    }).toThrow(/必须是对象/u)
    expect(() => {
      assertCadComponentRegistry(registryValue({
        legacyMigrations: [{ ...migration, componentId: 'cmp_unknown_x' }],
      }))
    }).toThrow(/不在登记表中/u)
    expect(() => {
      assertCadComponentRegistry(registryValue({ legacyMigrations: [migration, { ...migration }] }))
    }).toThrow(/重复迁移/u)
  })

  it('reports malformed JSON and creates an empty registry', () => {
    expect(() => parseCadComponentRegistryJson('{'))
      .toThrow(expect.objectContaining({ code: 'CAD_COMPONENT_REGISTRY_INVALID_JSON' }))
    const empty = createEmptyCadComponentRegistry({ scopeType: 'case', caseId: 'fixture-case' })
    expect(empty).toEqual({
      schemaVersion: 1,
      scope: { scopeType: 'case', caseId: 'fixture-case' },
      components: [],
    })
    expect(serializeCadComponentRegistry(empty)).toContain('"components":[]')
  })
})

describe('cad binding table contracts', () => {
  const SHA_A = 'a'.repeat(64)
  const SHA_B = 'b'.repeat(64)

  function bindingRegistry(): CadComponentRegistry {
    return parseCadComponentRegistryJson(registryText)
  }

  function bindingTable(): CadBindingTable {
    return parseCadBindingTableJson(bindingText, bindingRegistry())
  }

  function withFirstRow(patch: Record<string, unknown>): Record<string, unknown> {
    const table = bindingTable()
    const first = table.rows[0]!
    return { ...table, rows: [{ ...first, ...patch }, ...table.rows.slice(1)] }
  }

  function withFirstRule(rule: Record<string, unknown>): Record<string, unknown> {
    return withFirstRow({ anchorRules: [rule] })
  }

  it('validates every JSON value kind and nesting limit in rule params', () => {
    const reg = bindingRegistry()
    expect(() => {
      assertCadBindingTable(withFirstRule({
        ruleId: 'all-kinds',
        kind: 'material_surface',
        params: {
          text: 'value',
          count: 4,
          flag: true,
          empty: null,
          list: [1, 'x', { nested: true }],
        },
      }), reg)
    }).not.toThrow()
    expect(() => {
      assertCadBindingTable(withFirstRule({ ruleId: 'no-params', kind: 'material_surface' }), reg)
    }).not.toThrow()
    expect(() => {
      assertCadBindingTable(withFirstRule({
        ruleId: 'infinite',
        kind: 'material_surface',
        params: { value: Number.POSITIVE_INFINITY },
      }), reg)
    }).toThrow(/有限数/u)
    expect(() => {
      assertCadBindingTable(withFirstRule({
        ruleId: 'deep',
        kind: 'material_surface',
        params: { a: { b: { c: { d: { e: { f: 1 } } } } } },
      }), reg)
    }).toThrow(/嵌套过深/u)
    expect(() => {
      assertCadBindingTable(withFirstRule({
        ruleId: 'undefined-value',
        kind: 'material_surface',
        params: { value: undefined },
      }), reg)
    }).toThrow(/必须是 JSON 值/u)
    expect(() => {
      assertCadBindingTable(withFirstRule({
        ruleId: 'blank-key',
        kind: 'material_surface',
        params: { ' ': 1 },
      }), reg)
    }).toThrow(/含非法参数名/u)
    expect(() => {
      assertCadBindingTable(withFirstRule({
        ruleId: 'control-key',
        kind: 'material_surface',
        params: { 'bad\u0000key': 1 },
      }), reg)
    }).toThrow(/含非法参数名/u)
  })

  it('rejects non-object tables, unsupported versions, mismatched scopes and non-array rows', () => {
    const reg = bindingRegistry()
    for (const value of [null, 'table', 7, []]) {
      expect(() => { assertCadBindingTable(value, reg) }).toThrow(CadBindingError)
    }
    expect(() => { assertCadBindingTable({ ...bindingTable(), schemaVersion: 2 }, reg) })
      .toThrow(/版本/u)
    expect(() => {
      assertCadBindingTable({ ...bindingTable(), scope: { scopeType: 'case', caseId: 'other-case' } }, reg)
    }).toThrow(/作用域/u)
    expect(() => { assertCadBindingTable({ ...bindingTable(), rows: {} }, reg) })
      .toThrow(/rows 必须是数组/u)
  })

  it('validates immutable references', () => {
    const reg = bindingRegistry()
    expect(() => { assertCadBindingTable(bindingTable(), reg) }).not.toThrow()
    const invalidRefs: unknown[] = [
      'not-an-object',
      { ref: `cad_component_registry@${SHA_A}`, sha256: 7, mediaType: 'application/json' },
      { ref: `cad_component_registry@${SHA_A}`, sha256: 'short', mediaType: 'application/json' },
      { ref: `cad_source_bundle@${SHA_A}`, sha256: SHA_A, mediaType: 'application/json' },
      { ref: `cad_component_registry@${SHA_A}`, sha256: SHA_A, mediaType: 'text/plain' },
      { ref: `cad_component_registry@${SHA_A}`, sha256: SHA_A, mediaType: 'application/json', extra: true },
    ]
    for (const componentRegistry of invalidRefs) {
      expect(() => { assertCadBindingTable({ ...bindingTable(), componentRegistry }, reg) })
        .toThrow(CadBindingError)
    }
  })

  it('rejects malformed row, rule and anchor-rule fields', () => {
    const reg = bindingRegistry()
    const invalidPatches: Record<string, unknown>[] = [
      { providerId: '1bad' },
      { role: 'assembly' },
      { anchorRules: 'none' },
      { anchorRules: [] },
      {
        anchorRules: Array.from({ length: 33 }, (_, index) => ({
          ruleId: `rule-${String(index)}`,
          kind: 'material_surface',
        })),
      },
    ]
    for (const patch of invalidPatches) {
      expect(() => { assertCadBindingTable(withFirstRow(patch), reg) }).toThrow(CadBindingError)
    }
    expect(() => { assertCadBindingTable({ ...bindingTable(), rows: [null] }, reg) }).toThrow(CadBindingError)
    expect(() => { assertCadBindingTable(withFirstRow({ anchorRules: [null] }), reg) }).toThrow(CadBindingError)
    expect(() => {
      assertCadBindingTable(withFirstRule({ ruleId: 'bad id', kind: 'material_surface' }), reg)
    }).toThrow(CadBindingError)
    expect(() => {
      assertCadBindingTable(withFirstRule({ ruleId: 'valid-rule', kind: 'bad kind' }), reg)
    }).toThrow(CadBindingError)
    expect(() => {
      assertCadBindingTable(withFirstRule({ ruleId: 'valid-rule', kind: 'material_surface', params: [] }), reg)
    }).toThrow(CadBindingError)
  })

  it('validates optional row resolution objects', () => {
    const reg = bindingRegistry()
    const bundleRef = {
      ref: `cad_source_bundle@${SHA_B}`,
      sha256: SHA_B,
      mediaType: 'application/json',
    }
    expect(() => {
      assertCadBindingTable(withFirstRow({ resolution: { bundle: bundleRef, status: 'resolved' } }), reg)
    }).not.toThrow()
    const invalidResolutions = [
      null,
      'resolved',
      { bundle: bundleRef },
      { bundle: bundleRef, status: 7 },
      { bundle: bundleRef, status: 'done' },
      { bundle: 'bad-ref', status: 'resolved' },
    ]
    for (const resolution of invalidResolutions) {
      expect(() => { assertCadBindingTable(withFirstRow({ resolution }), reg) }).toThrow(CadBindingError)
    }
  })

  it('rejects malformed binding JSON and canonicalizes valid tables', () => {
    const reg = bindingRegistry()
    expect(() => parseCadBindingTableJson('{', reg))
      .toThrow(expect.objectContaining({ code: 'CAD_BINDING_INVALID_JSON' }))
    const parsed = parseCadBindingTableJson(bindingText, reg)
    expect(serializeCadBindingTable(parsed, reg)).toBe(bindingText)
  })
})

describe('cad geometry fact contracts', () => {
  const SHA = 'a'.repeat(64)
  const SHA_B = 'b'.repeat(64)
  const SHA_C = 'c'.repeat(64)

  function factBase(): Record<string, unknown> {
    return {
      schemaVersion: 1,
      providerId: 'cad-studio',
      algorithm: { name: 'geometry-query', version: '1.0.0' },
      bundleRef: { ref: `cad_source_bundle@${SHA}`, sha256: SHA, mediaType: 'application/json' },
      mappingRef: { ref: `cad_mapping_resolution@${SHA_B}`, sha256: SHA_B, mediaType: 'application/json' },
      stateRef: { ref: `cad_state_manifest@${SHA_C}`, sha256: SHA_C, mediaType: 'application/json' },
      unit: 'mm',
      evidenceContent: { ref: `figure-sources/${SHA}.json`, sha256: SHA, mediaType: 'application/json' },
    }
  }

  function presentFact(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      ...factBase(),
      kind: 'component_present',
      componentId: 'cmp_bracket',
      observation: 'observed',
      ...overrides,
    }
  }

  function openingFact(observation: string, opening?: unknown): Record<string, unknown> {
    const fact: Record<string, unknown> = {
      ...factBase(),
      kind: 'through_opening',
      componentId: 'cmp_bracket',
      observation,
    }
    if (opening !== undefined) fact['opening'] = opening
    return fact
  }

  function rangeFact(observation: string, range?: unknown): Record<string, unknown> {
    const fact: Record<string, unknown> = {
      ...factBase(),
      kind: 'spacing_range',
      components: ['cmp_a', 'cmp_b'],
      observation,
    }
    if (range !== undefined) fact['range'] = range
    return fact
  }

  it('rejects non-object and structurally invalid facts', () => {
    for (const value of [null, 'fact', 1, []]) {
      expect(() => { assertCadGeometryFact(value) }).toThrow(CadGeometryFactError)
    }
    expect(() => { assertCadGeometryFact(presentFact({ providerId: 7 })) }).toThrow(/providerId/u)
    expect(() => { assertCadGeometryFact(presentFact({ providerId: '   ' })) }).toThrow(/providerId/u)
    expect(() => { assertCadGeometryFact(presentFact({ providerId: 'bad\u0000id' })) }).toThrow(/providerId/u)
    expect(() => { assertCadGeometryFact(presentFact({ componentId: 'bad id' })) }).toThrow(/componentId/u)
    expect(() => { assertCadGeometryFact(presentFact({ componentId: '' })) }).toThrow(/componentId/u)
    expect(() => { assertCadGeometryFact(presentFact({ unit: 'cm' })) }).toThrow(/unit/u)
    expect(() => { assertCadGeometryFact({ ...factBase(), kind: 'unknown' }) }).toThrow(/kind/u)
    expect(() => { assertCadGeometryFact(omitKey(presentFact(), 'schemaVersion')) })
      .toThrow(expect.objectContaining({ code: 'CAD_GEOMETRY_FACT_UNSUPPORTED_VERSION' }))
  })

  it('validates resource and evidence references', () => {
    expect(() => { assertCadGeometryFact(presentFact()) }).not.toThrow()
    expect(() => { assertCadGeometryFact(omitKey(presentFact(), 'mappingRef')) }).not.toThrow()
    expect(() => { assertCadGeometryFact(omitKey(presentFact(), 'stateRef')) }).not.toThrow()
    expect(() => {
      assertCadGeometryFact(presentFact({
        bundleRef: { ref: `cad_source_bundle@${SHA}`, sha256: 'xyz', mediaType: 'application/json' },
      }))
    }).toThrow(/bundleRef\.sha256/u)
    expect(() => {
      assertCadGeometryFact(presentFact({
        bundleRef: { ref: `cad_source_bundle@${SHA}`, sha256: SHA, mediaType: 'text/plain' },
      }))
    }).toThrow(/bundleRef/u)
    expect(() => {
      assertCadGeometryFact(presentFact({
        bundleRef: { ref: `other@${SHA}`, sha256: SHA, mediaType: 'application/json' },
      }))
    }).toThrow(/bundleRef/u)
    expect(() => {
      assertCadGeometryFact(presentFact({
        stateRef: { ref: `cad_state_manifest@${SHA_C}`, sha256: 'xyz', mediaType: 'application/json' },
      }))
    }).toThrow(/stateRef/u)
    const evidence = { ref: `figure-sources/${SHA}.json`, sha256: SHA, mediaType: 'application/json' }
    expect(() => {
      assertCadGeometryFact(presentFact({ evidenceContent: { ...evidence, sha256: 'xyz' } }))
    }).toThrow(/evidenceContent\.sha256/u)
    expect(() => {
      assertCadGeometryFact(presentFact({ evidenceContent: { ...evidence, mediaType: 'image/png' } }))
    }).toThrow(/mediaType/u)
    expect(() => {
      assertCadGeometryFact(presentFact({ evidenceContent: { ...evidence, ref: 'other' } }))
    }).toThrow(/evidenceContent/u)
    expect(() => {
      assertCadGeometryFact(presentFact({
        evidenceContent: { ref: `sha256:${SHA}`, sha256: SHA, mediaType: 'application/json' },
      }))
    }).not.toThrow()
  })

  it('validates mapping references and accepted mapping names', () => {
    const mappingRef = (name: string, sha: string) => ({
      ref: `${name}@${sha}`,
      sha256: sha,
      mediaType: 'application/json',
    })
    expect(() => {
      assertCadGeometryFact(presentFact({ mappingRef: mappingRef('cad_mapping_resolution', SHA_B) }))
    }).not.toThrow()
    expect(() => {
      assertCadGeometryFact(presentFact({ mappingRef: mappingRef('cad_binding_table', SHA_B) }))
    }).not.toThrow()
    expect(() => {
      assertCadGeometryFact(presentFact({ mappingRef: mappingRef('cad_mapping_resolution', 'xyz') }))
    }).toThrow(/mappingRef/u)
    expect(() => {
      assertCadGeometryFact(presentFact({ mappingRef: mappingRef('other_mapping', SHA_B) }))
    }).toThrow(/mappingRef/u)
    expect(() => {
      assertCadGeometryFact(presentFact({
        mappingRef: {
          ...mappingRef('cad_binding_table', SHA_B),
          ref: `cad_binding_table@${SHA}`,
        },
      }))
    }).toThrow(/mappingRef/u)
    expect(() => {
      assertCadGeometryFact(presentFact({
        mappingRef: {
          ...mappingRef('cad_binding_table', SHA_B),
          mediaType: 'text/plain',
        },
      }))
    }).toThrow(/mappingRef/u)
  })

  it('validates component pairs', () => {
    const adjacent = (components: unknown): Record<string, unknown> => ({
      ...factBase(),
      kind: 'adjacent',
      components,
      observation: 'observed',
    })
    expect(() => { assertCadGeometryFact(adjacent(['cmp_a', 'cmp_b'])) }).not.toThrow()
    expect(() => { assertCadGeometryFact(adjacent('cmp_a')) }).toThrow(/两个部件标识/u)
    expect(() => { assertCadGeometryFact(adjacent(['cmp_a'])) }).toThrow(/两个部件标识/u)
    expect(() => { assertCadGeometryFact(adjacent(['cmp_a', 'cmp_b', 'cmp_c'])) }).toThrow(/两个部件标识/u)
    expect(() => { assertCadGeometryFact(adjacent(['cmp_a', 'cmp_a'])) }).toThrow(/不能相同/u)
    expect(() => { assertCadGeometryFact(adjacent(['bad id', 'cmp_b'])) }).toThrow(/components\[0\]/u)
  })

  it('validates through_opening measurements', () => {
    const validOpening = { axis: [0, 0, 1], centerMm: [0, 0, 0], diameterMm: 8 }
    expect(() => { assertCadGeometryFact(openingFact('observed', validOpening)) }).not.toThrow()
    expect(() => { assertCadGeometryFact(openingFact('absent')) }).not.toThrow()
    expect(() => { assertCadGeometryFact(openingFact('observed')) }).toThrow(/opening 测量/u)
    expect(() => { assertCadGeometryFact(openingFact('absent', validOpening)) }).toThrow(/不得携带/u)
    const invalidOpenings = [
      { axis: 'z', centerMm: [0, 0, 0], diameterMm: 8 },
      { axis: [0, 0], centerMm: [0, 0, 0], diameterMm: 8 },
      { axis: [0, 0, 0], centerMm: [0, 0, 0], diameterMm: 8 },
      { axis: [0, 0, 'z'], centerMm: [0, 0, 0], diameterMm: 8 },
      { axis: [0, 0, Number.NaN], centerMm: [0, 0, 0], diameterMm: 8 },
      { axis: [0, 0, 1], centerMm: 'center', diameterMm: 8 },
      { axis: [0, 0, 1], centerMm: [0, 0], diameterMm: 8 },
      { axis: [0, 0, 1], centerMm: [0, 0, 0], diameterMm: '8' },
      { axis: [0, 0, 1], centerMm: [0, 0, 0], diameterMm: Number.POSITIVE_INFINITY },
      { axis: [0, 0, 1], centerMm: [0, 0, 0], diameterMm: 0 },
      { axis: [0, 0, 1], centerMm: [0, 0, 0], diameterMm: -2 },
    ]
    for (const opening of invalidOpenings) {
      expect(() => { assertCadGeometryFact(openingFact('observed', opening)) }).toThrow(CadGeometryFactError)
    }
  })

  it('validates spacing_range measurements', () => {
    expect(() => {
      assertCadGeometryFact(rangeFact('observed', { minMm: 0, maxMm: 5 }))
    }).not.toThrow()
    expect(() => { assertCadGeometryFact(rangeFact('absent')) }).not.toThrow()
    expect(() => { assertCadGeometryFact(rangeFact('observed')) }).toThrow(/range 测量/u)
    expect(() => {
      assertCadGeometryFact(rangeFact('absent', { minMm: 1, maxMm: 2 }))
    }).toThrow(/不得携带/u)
    const invalidRanges = [
      { minMm: -1, maxMm: 2 },
      { minMm: 5, maxMm: 2 },
      { minMm: 'x', maxMm: 2 },
      { minMm: 1, maxMm: Number.NaN },
    ]
    for (const range of invalidRanges) {
      expect(() => { assertCadGeometryFact(rangeFact('observed', range)) }).toThrow(CadGeometryFactError)
    }
  })

  it('validates visible_in_state facts and their state manifest reference', () => {
    const visible: Record<string, unknown> = {
      ...factBase(),
      kind: 'visible_in_state',
      componentId: 'cmp_bracket',
      observation: 'observed',
    }
    expect(() => { assertCadGeometryFact(visible) }).not.toThrow()
    expect(() => {
      assertCadGeometryFact({
        ...visible,
        stateRef: { ref: `cad_state_manifest@${SHA_C}`, sha256: 'xyz', mediaType: 'application/json' },
      })
    }).toThrow(/stateRef/u)
  })
})

describe('cad claim confirmation contracts', () => {
  function confirmationPayload(): CadClaimConfirmation {
    return {
      version: 1,
      caseId: approvalCaseId('case-m3'),
      conclusions: [{
        featureRef: 'claim_1/feature_1',
        factSha256: 'a'.repeat(64),
        decision: 'supported',
        rationale: '底板贯穿孔与权项限定相对应',
      }],
      bundleSha256: 'b'.repeat(64),
      mappingSha256: 'c'.repeat(64),
      stateSha256: 'd'.repeat(64),
    }
  }

  it('round-trips valid confirmations and omits optional digests freely', () => {
    const valid = confirmationPayload()
    expect(() => { assertCadClaimConfirmation(valid) }).not.toThrow()
    const serialized = serializeCadClaimConfirmation(valid)
    expect(parseCadClaimConfirmationJson(serialized)).toEqual(valid)
    expect(cadClaimConfirmationDigest(valid)).toMatch(/^[0-9a-f]{64}$/u)
    const minimal: CadClaimConfirmation = {
      version: 1,
      caseId: valid.caseId,
      conclusions: valid.conclusions,
      bundleSha256: valid.bundleSha256,
    }
    expect(() => { assertCadClaimConfirmation(minimal) }).not.toThrow()
    expect(serializeCadClaimConfirmation(minimal)).not.toContain('mappingSha256')
  })

  it('rejects non-object payloads, missing or unsupported versions and extra fields', () => {
    const valid = confirmationPayload()
    expect(() => { assertCadClaimConfirmation(null) }).toThrow(CadClaimConfirmationError)
    expect(() => { assertCadClaimConfirmation(omitKey(valid, 'version')) })
      .toThrow(expect.objectContaining({ code: 'CAD_CLAIM_CONFIRMATION_UNSUPPORTED_VERSION' }))
    expect(() => { assertCadClaimConfirmation({ ...valid, version: 2 }) })
      .toThrow(expect.objectContaining({ code: 'CAD_CLAIM_CONFIRMATION_UNSUPPORTED_VERSION' }))
    expect(() => { assertCadClaimConfirmation({ ...valid, extra: true }) })
      .toThrow(/不是已支持字段/u)
    expect(() => { assertCadClaimConfirmation(omitKey(valid, 'caseId')) }).toThrow(/caseId 缺失/u)
  })

  it('rejects malformed case ids and digests', () => {
    const valid = confirmationPayload()
    for (const caseId of [7, '   ', 'bad\u0000case']) {
      expect(() => { assertCadClaimConfirmation({ ...valid, caseId }) }).toThrow(/caseId/u)
    }
    expect(() => { assertCadClaimConfirmation({ ...valid, bundleSha256: '' }) }).toThrow(/bundleSha256/u)
    for (const field of ['bundleSha256', 'mappingSha256', 'stateSha256'] as const) {
      expect(() => { assertCadClaimConfirmation({ ...valid, [field]: 'short' }) })
        .toThrow(new RegExp(field, 'u'))
    }
  })

  it('rejects non-array and empty conclusions', () => {
    const valid = confirmationPayload()
    expect(() => { assertCadClaimConfirmation({ ...valid, conclusions: 'none' }) }).toThrow(/conclusions/u)
    expect(() => { assertCadClaimConfirmation({ ...valid, conclusions: [] }) }).toThrow(/conclusions/u)
    expect(() => { assertCadClaimConfirmation({ ...valid, conclusions: [null] }) }).toThrow(/必须是对象/u)
  })

  it('rejects malformed conclusions, decisions and duplicate entries', () => {
    const valid = confirmationPayload()
    const conclusion = valid.conclusions[0]!
    expect(() => {
      assertCadClaimConfirmation({ ...valid, conclusions: [{ ...conclusion, featureRef: 7 }] })
    }).toThrow(/featureRef/u)
    expect(() => {
      assertCadClaimConfirmation({ ...valid, conclusions: [{ ...conclusion, featureRef: '   ' }] })
    }).toThrow(/featureRef/u)
    expect(() => {
      assertCadClaimConfirmation({ ...valid, conclusions: [{ ...conclusion, factSha256: 'xyz' }] })
    }).toThrow(/factSha256/u)
    expect(() => {
      assertCadClaimConfirmation({ ...valid, conclusions: [{ ...conclusion, decision: 7 }] })
    }).toThrow(/decision/u)
    expect(() => {
      assertCadClaimConfirmation({ ...valid, conclusions: [{ ...conclusion, decision: 'maybe' }] })
    }).toThrow(/decision/u)
    expect(() => {
      assertCadClaimConfirmation({ ...valid, conclusions: [{ ...conclusion, rationale: '' }] })
    }).toThrow(/rationale/u)
    expect(() => {
      assertCadClaimConfirmation({ ...valid, conclusions: [{ ...conclusion, extra: true }] })
    }).toThrow(/不是已支持字段/u)
    expect(() => {
      assertCadClaimConfirmation({ ...valid, conclusions: [conclusion, { ...conclusion }] })
    }).toThrow(/重复确认/u)
    expect(() => {
      assertCadClaimConfirmation({
        ...valid,
        conclusions: [conclusion, { ...conclusion, featureRef: 'claim_1/feature_2' }],
      })
    }).not.toThrow()
  })

  it('rejects malformed confirmation JSON', () => {
    expect(() => parseCadClaimConfirmationJson('{'))
      .toThrow(expect.objectContaining({ code: 'CAD_CLAIM_CONFIRMATION_INVALID_JSON' }))
  })
})
