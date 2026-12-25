import { describe, expect, it } from 'vitest'
import type { CadBindingTable } from '@deepseek-ai/dsh-patent-core'
import { checkCadBindings } from '../src/figure/cad-binding-checks.ts'
import type { CadMappingResolution } from '../src/figure/pdir/cad-mapping-resolver.ts'

const scope = { scopeType: 'case' as const, caseId: 'case-check' }
const registryRef = { ref: `cad_component_registry@${'a'.repeat(64)}`, sha256: 'a'.repeat(64), mediaType: 'application/json' as const }
const bundleRef = { ref: `cad_source_bundle@${'b'.repeat(64)}`, sha256: 'b'.repeat(64), mediaType: 'application/json' as const }
const bindingRef = { ref: `cad_binding_table@${'c'.repeat(64)}`, sha256: 'c'.repeat(64), mediaType: 'application/json' as const }

function table(componentIds: readonly string[]): CadBindingTable {
  return {
    schemaVersion: 1,
    scope,
    componentRegistry: registryRef,
    rows: componentIds.map(componentId => ({
      componentId,
      providerId: 'cad-studio',
      cadObject: `cad-studio://fixture/${componentId}`,
      role: 'part',
      anchorRules: [{ ruleId: 'primary', kind: 'material_surface' }],
    })),
  }
}

function resolution(componentIds: readonly string[], status: 'resolved' | 'missing' = 'resolved'): CadMappingResolution {
  return {
    schemaVersion: 1,
    checkVersion: 1,
    scope,
    bundle: bundleRef,
    componentRegistry: registryRef,
    bindingTable: bindingRef,
    providerId: 'cad-studio',
    adapterVersion: '0.50.0',
    numerals: componentIds.map((componentId, index) => ({ componentId, numeral: String(index + 1) })),
    rows: componentIds.map(componentId => ({
      componentId,
      providerId: 'cad-studio',
      cadObject: `cad-studio://fixture/${componentId}`,
      status,
      anchors: status === 'resolved' ? [{ ruleId: 'primary', point3d: [0, 0, 0] as const, model: 0 }] : [],
      ...(status === 'resolved' ? { selected: { ruleId: 'primary', point3d: [0, 0, 0] as const, model: 0 } } : {}),
    })),
  }
}

describe('CAD binding checks and four-state aggregation', () => {
  it('returns not_applicable for an old figure with no CAD mapping', () => {
    expect(checkCadBindings({ figureNumber: 1 })).toEqual({
      status: 'not_applicable',
      findings: [],
      assessmentIssues: [],
      summary: '未提供 CAD 部件映射，本检查不适用。',
    })
  })

  it('reports conflicting objects, shared numerals and required unmapped components as blocking failures', () => {
    const base = resolution(['cmp_a'])
    const conflict: CadMappingResolution = {
      ...base,
      rows: [...base.rows, { ...base.rows[0]!, cadObject: 'cad-studio://fixture/other' }],
    }
    const conflictReport = checkCadBindings({ figureNumber: 1, table: table(['cmp_a']), resolution: conflict })
    expect(conflictReport.findings).toEqual(expect.arrayContaining([
      expect.objectContaining({ check: 'binding-conflict', severity: 'blocking' }),
    ]))
    expect(conflictReport.status).toBe('failed')

    const shared = checkCadBindings({
      figureNumber: 1,
      table: table(['cmp_a', 'cmp_b']),
      resolution: resolution(['cmp_a', 'cmp_b']),
      components: [
        { componentId: 'cmp_a', numeral: '1', name: '壳体' },
        { componentId: 'cmp_b', numeral: '1', name: '底座' },
      ],
    })
    expect(shared.findings).toEqual(expect.arrayContaining([
      expect.objectContaining({ check: 'numeral-shared-by-unmapped-parts', severity: 'blocking' }),
    ]))
    expect(shared.status).toBe('failed')

    const unmapped = checkCadBindings({
      figureNumber: 1,
      table: table(['cmp_a']),
      resolution: resolution(['cmp_a']),
      components: [{ componentId: 'cmp_a' }, { componentId: 'cmp_b' }],
      requiredComponentIds: ['cmp_a', 'cmp_b'],
    })
    expect(unmapped.findings).toEqual(expect.arrayContaining([
      expect.objectContaining({ check: 'required-component-unmapped', severity: 'blocking' }),
    ]))
    expect(unmapped.status).toBe('failed')

    const unresolved = checkCadBindings({
      figureNumber: 1,
      table: table(['cmp_a']),
      resolution: resolution(['cmp_a'], 'missing'),
      requiredComponentIds: ['cmp_a'],
    })
    const unresolvedFinding = unresolved.findings.find(item => item.check === 'required-component-unmapped')
    expect(unresolvedFinding).toMatchObject({ check: 'required-component-unmapped', severity: 'blocking' })
    expect(unresolvedFinding?.message).toContain('missing')
  })

  it('keeps per-view occlusion advisory but treats manual/unassessed anchors as not_assessed and all-occluded as failed', () => {
    const covered = checkCadBindings({
      figureNumber: 1,
      table: table(['cmp_a']),
      resolution: resolution(['cmp_a']),
      components: [{ componentId: 'cmp_a' }],
      requiredComponentIds: ['cmp_a'],
      anchors: [
        { componentId: 'cmp_a', view: 'front', visibility: 'occluded' },
        { componentId: 'cmp_a', view: 'rear', visibility: 'visible' },
      ],
    })
    expect(covered.findings).toEqual([
      expect.objectContaining({ check: 'anchor-not-assessed', severity: 'advisory' }),
    ])
    expect(covered.status).toBe('passed')

    const manual = checkCadBindings({
      figureNumber: 1,
      table: table(['cmp_a']),
      resolution: resolution(['cmp_a']),
      components: [{ componentId: 'cmp_a' }],
      requiredComponentIds: ['cmp_a'],
      anchors: [{ componentId: 'cmp_a', view: 'front', visibility: 'not_assessed' }],
    })
    expect(manual.findings).toEqual([
      expect.objectContaining({ check: 'anchor-not-assessed', severity: 'manual' }),
    ])
    expect(manual.status).toBe('not_assessed')

    const blocked = checkCadBindings({
      figureNumber: 1,
      table: table(['cmp_a']),
      resolution: resolution(['cmp_a']),
      components: [{ componentId: 'cmp_a' }],
      requiredComponentIds: ['cmp_a'],
      anchors: [
        { componentId: 'cmp_a', view: 'front', visibility: 'occluded' },
        { componentId: 'cmp_a', view: 'rear', visibility: 'occluded' },
      ],
    })
    expect(blocked.findings).toEqual([
      expect.objectContaining({ check: 'anchor-not-assessed', severity: 'blocking' }),
    ])
    expect(blocked.status).toBe('failed')
  })
})
