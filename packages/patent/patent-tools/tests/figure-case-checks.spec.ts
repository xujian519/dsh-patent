import { describe, expect, it } from 'vitest'
import type {
  CaseId,
  ComponentId,
  FigureId,
  PdirSemantic,
  RelationId,
  RelationKind,
} from '@deepseek-ai/dsh-patent-core'
import { buildDrawingArtifactV2, buildLegacyDrawingArtifact } from '../src/figure/artifact.ts'
import { buildFigureAcceptanceFile } from '../src/figure/acceptance.ts'
import type { FigureChecks } from '@deepseek-ai/dsh-patent-core'
import {
  computeCaseChecks,
  deriveClaimBindings,
  evaluateCaseReview,
  figureMarkEntriesFromArtifacts,
  splitClaimTexts,
  verifyCaseChecksForAcceptance,
} from '../src/figure/case-checks.ts'
import { defaultRelationDirection } from '../src/figure/relations.ts'
import type { DrawingArtifact } from '@deepseek-ai/dsh-patent-core'

const CASE_ID = 'case-1' as CaseId

/** 测用的通过检查报告。 */
function checksFixture(): FigureChecks {
  const report = {
    status: 'passed' as const,
    findings: [],
    assessmentIssues: [],
    summary: 'passed',
  }
  return {
    renderCheck: report,
    annotationCheck: report,
    analysisComparison: report,
    reproducibilityCheck: report,
    evidenceCheck: { ...report, objects: [] },
  }
}

/** 建一张含指定部件与关系的 v2 制品。 */
function artifactFor(
  figureNumber: number,
  components: readonly { id: string; name: string; numeral: string }[],
  relations: readonly { id: string; source: string; target: string; kind: RelationKind }[],
  typeId: 'software.flow' | 'dot.raw' = 'software.flow',
): DrawingArtifact {
  const figureId = `fig-${String(figureNumber)}` as FigureId
  const pdir: PdirSemantic = {
    document: {
      version: 1,
      caseId: CASE_ID,
      applicationType: 'invention',
      components: components.map(component => ({
        id: component.id as ComponentId,
        name: component.name,
        numeral: component.numeral,
        kind: 'structure' as const,
        evidence: [],
      })),
      relations: relations.map(relation => ({
        id: relation.id as RelationId,
        source: relation.source as ComponentId,
        target: relation.target as ComponentId,
        kind: relation.kind,
        direction: defaultRelationDirection(relation.kind),
        evidence: [],
      })),
      sources: [],
    },
    figures: [{
      id: figureId,
      number: figureNumber,
      typeId,
      views: [],
      components: components.map(component => component.id as ComponentId),
      relations: relations.map(relation => relation.id as RelationId),
      payload: { version: 1, dot: 'digraph {}' },
      annotations: [],
      constraints: [],
      issues: [],
    }],
  }
  return buildDrawingArtifactV2({
    pdir,
    figureId,
    styleRef: { id: 'cnipa', version: 1, digest: 'c'.repeat(64), chain: [], overrides: [] },
    engine: { renderer: 'svg-emitter', version: '1', environment: { fontFiles: [], platform: 'darwin' } },
    configDigest: 'e'.repeat(64),
    ruleVersion: '1',
    chain: { checkedSvgSha256: 'a'.repeat(64), deliveredSvgSha256: 'a'.repeat(64) },
  })
}

const CLAIMS = [
  '1. 一种装置，其特征在于，壳体（1）与盖板（2）连接，壳体（1）支撑螺栓（3），盖板（2）与底座（4）相邻。',
]

describe('case-checks', () => {
  it('derives claim reference and relation bindings from claim prose', () => {
    const bindings = deriveClaimBindings(CLAIMS)
    const relationBindings = bindings.filter(binding => binding.relation !== undefined)
    expect(bindings.some(binding => binding.relation === undefined && binding.refNumbers.join(',') === '1,2,3,4')).toBe(true)
    expect(relationBindings.map(binding => [binding.relation?.source, binding.relation?.target, binding.relation?.kind])).toEqual([
      ['1', '2', 'connects'],
      ['1', '3', 'supports'],
      ['2', '4', 'adjacent'],
    ])
  })

  it('computes all three case checks as passed for three figures matching claims', () => {
    const artifacts = [
      artifactFor(1, [
        { id: 'c1', name: '壳体', numeral: '1' },
        { id: 'c2', name: '盖板', numeral: '2' },
      ], [{ id: 'r1', source: 'c1', target: 'c2', kind: 'connects' }]),
      artifactFor(2, [
        { id: 'c1', name: '壳体', numeral: '1' },
        { id: 'c3', name: '螺栓', numeral: '3' },
      ], [{ id: 'r2', source: 'c1', target: 'c3', kind: 'supports' }]),
      artifactFor(3, [
        { id: 'c2', name: '盖板', numeral: '2' },
        { id: 'c4', name: '底座', numeral: '4' },
      ], [{ id: 'r3', source: 'c2', target: 'c4', kind: 'adjacent' }]),
    ]
    const figures = figureMarkEntriesFromArtifacts(artifacts)
    expect(figures.map(figure => figure.figureNumber)).toEqual([1, 2, 3])
    const computed = computeCaseChecks({ claims: CLAIMS, figures })
    expect(computed.checks.setConsistency.status).toBe('passed')
    expect(computed.checks.claimReferenceCheck.status).toBe('passed')
    expect(computed.checks.claimRelationCheck.status).toBe('passed')
    expect(computed.checks.claimReferenceCheck.summary).toContain('绑定 1 条')
    expect(computed.checks.claimReferenceCheck.summary).toContain('共 1 条权利要求技术特征')
  })

  it('treats escape-hatch figures as relation-unassessed instead of missing', () => {
    const artifacts = [
      artifactFor(
        1,
        [
          { id: 'c1', name: '壳体', numeral: '1' },
          { id: 'c2', name: '盖板', numeral: '2' },
        ],
        [{ id: 'r1', source: 'c1', target: 'c2', kind: 'connects' }],
        'dot.raw',
      ),
    ]
    const computed = computeCaseChecks({
      claims: ['1. 壳体（1）与盖板（2）连接。'],
      figures: figureMarkEntriesFromArtifacts(artifacts),
    })
    expect(computed.checks.claimRelationCheck.status).toBe('not_assessed')
    expect(computed.checks.claimRelationCheck.findings).toEqual([])
  })

  it('fails relation check when a declared relation is missing from the figures', () => {
    const artifacts = [
      artifactFor(1, [
        { id: 'c1', name: '壳体', numeral: '1' },
        { id: 'c2', name: '盖板', numeral: '2' },
        { id: 'c3', name: '螺栓', numeral: '3' },
        { id: 'c4', name: '底座', numeral: '4' },
      ], [{ id: 'r1', source: 'c1', target: 'c2', kind: 'connects' }]),
    ]
    const computed = computeCaseChecks({
      claims: CLAIMS,
      figures: figureMarkEntriesFromArtifacts(artifacts),
    })
    expect(computed.checks.claimReferenceCheck.status).toBe('passed')
    expect(computed.checks.claimRelationCheck.status).toBe('failed')
    expect(computed.checks.claimRelationCheck.findings.map(finding => finding.check)).toContain('missing-relation')
  })

  it('fails reference check when a claim references a mark missing from the figures', () => {
    const artifacts = [
      artifactFor(1, [{ id: 'c1', name: '壳体', numeral: '1' }], []),
    ]
    const bindings = deriveClaimBindings(['1. 一种装置，其特征在于，包括壳体（1）和盖板（2）。'])
    expect(bindings.some(binding => binding.relation !== undefined)).toBe(false)
    const computed = computeCaseChecks({
      claims: ['1. 一种装置，其特征在于，包括壳体（1）和盖板（2）。'],
      figures: figureMarkEntriesFromArtifacts(artifacts),
    })
    expect(computed.checks.claimReferenceCheck.status).toBe('failed')
    expect(computed.checks.claimReferenceCheck.findings.map(finding => finding.check)).toContain('ref-not-on-figure')
  })

  it('F-PAT-518：否定关系不生成正向关系绑定，双重否定与含否定字名称不误判', () => {
    const kinds = (claim: string): string[] => deriveClaimBindings([claim])
      .flatMap(binding => binding.relation === undefined ? [] : [binding.relation.kind])
    expect(kinds('1. 壳体（1）与盖板（2）连接。')).toEqual(['connects'])
    expect(kinds('1. 壳体（1）与盖板（2）不连接。')).toEqual([])
    expect(kinds('1. 壳体（1）不与盖板（2）连接。')).toEqual([])
    expect(kinds('1. 壳体（1）不直接电连接盖板（2）。')).toEqual([])
    expect(kinds('1. 壳体（1）与盖板（2）不直接电连接。')).toEqual([])
    expect(kinds('1. 壳体（1）未驱动盖板（2）。')).toEqual([])
    expect(kinds('1. 壳体（1）与盖板（2）不相邻。')).toEqual([])
    expect(kinds('1. 壳体（1）与盖板（2）不能连接。')).toEqual([])
    expect(kinds('1. 壳体（1）与盖板（2）不得连接。')).toEqual([])
    expect(kinds('1. 壳体（1）无法驱动盖板（2）。')).toEqual([])
    expect(kinds('1. 壳体（1）与盖板（2）没有连接。')).toEqual([])
    expect(kinds('1. 壳体（1）与盖板（2）不再连接。')).toEqual([])
    expect(kinds('1. 壳体（1）与盖板（2）无需连接。')).toEqual([])
    expect(kinds('1. 壳体（1）与盖板（2）无须连接。')).toEqual([])
    expect(kinds('1. 壳体（1）与盖板（2）不允许连接。')).toEqual([])
    expect(kinds('1. 壳体（1）与盖板（2）不准连接。')).toEqual([])
    expect(kinds('1. 壳体（1）与盖板（2）不必连接。')).toEqual([])
    expect(kinds('1. 壳体（1）与盖板（2）未曾连接。')).toEqual([])
    expect(kinds('1. 壳体（1）与盖板（2）不曾连接。')).toEqual([])
    expect(kinds('1. 壳体（1）与盖板（2）并非不连接。')).toEqual(['connects'])
    expect(kinds('1. 壳体（1）与盖板（2）不得不连接。')).toEqual(['connects'])
    expect(kinds('1. 不锈钢（1）与无缝管（2）连接。')).toEqual(['connects'])
    expect(kinds('1. 无线模块（1）与壳体（2）连接。')).toEqual(['connects'])
    expect(kinds('1. 壳体（1）与盖板（2）不连接，盖板（2）与底座（3）连接。')).toEqual(['connects'])
    expect(kinds('1. 壳体（1）与盖板（2）非常牢固地连接。')).toEqual(['connects'])
    expect(kinds('1. 壳体1与盖板2连接。')).toEqual(['connects'])
    expect(kinds('1. 壳体1与盖板2不连接。')).toEqual([])
    expect(kinds('1. 壳体（ 1 ）与盖板（ 2 ）连接。')).toEqual(['connects'])
    expect(kinds('1. 壳体（1）不与盖板（ 2 ）连接。')).toEqual([])
    const artifacts = [artifactFor(1, [
      { id: 'c1', name: '壳体', numeral: '1' },
      { id: 'c2', name: '盖板', numeral: '2' },
    ], [])]
    const computed = computeCaseChecks({
      claims: ['1. 壳体（1）与盖板（2）不连接。'],
      figures: figureMarkEntriesFromArtifacts(artifacts),
    })
    expect(computed.bindings.some(binding => binding.relation !== undefined)).toBe(false)
    expect(computed.checks.claimRelationCheck.findings).toEqual([])
    expect(computed.checks.claimRelationCheck.status).not.toBe('failed')
  })

  it('does not fabricate relations from a three-pair clause', () => {
    const bindings = deriveClaimBindings(['1. 一种装置，其特征在于，壳体（1）通过轴承（3）与盖板（2）连接。'])
    expect(bindings.some(binding => binding.relation !== undefined)).toBe(false)
  })

  it('recomputes the same case checks from a merged three-figure acceptance file', () => {
    const artifacts = [
      artifactFor(1, [
        { id: 'c1', name: '壳体', numeral: '1' },
        { id: 'c2', name: '盖板', numeral: '2' },
      ], [{ id: 'r1', source: 'c1', target: 'c2', kind: 'connects' }]),
      artifactFor(2, [
        { id: 'c1', name: '壳体', numeral: '1' },
        { id: 'c3', name: '螺栓', numeral: '3' },
      ], [{ id: 'r2', source: 'c1', target: 'c3', kind: 'supports' }]),
      artifactFor(3, [
        { id: 'c2', name: '盖板', numeral: '2' },
        { id: 'c4', name: '底座', numeral: '4' },
      ], [{ id: 'r3', source: 'c2', target: 'c4', kind: 'adjacent' }]),
    ]
    const computed = computeCaseChecks({
      claims: CLAIMS,
      figures: figureMarkEntriesFromArtifacts(artifacts),
    })
    const generatedBy = { tool: 'verify_patent_figure', version: '1' }
    const first = buildFigureAcceptanceFile({
      artifact: artifacts[0]!,
      checks: checksFixture(),
      generatedBy,
      caseChecks: computed.checks,
      claimBindings: computed.bindings,
    })
    const second = buildFigureAcceptanceFile({
      artifact: artifacts[1]!,
      checks: checksFixture(),
      generatedBy,
      caseChecks: computed.checks,
      claimBindings: computed.bindings,
      parent: first,
    })
    const third = buildFigureAcceptanceFile({
      artifact: artifacts[2]!,
      checks: checksFixture(),
      generatedBy,
      caseChecks: computed.checks,
      claimBindings: computed.bindings,
      parent: second,
    })
    const verified = verifyCaseChecksForAcceptance({
      acceptance: third,
      artifacts,
      claims: CLAIMS,
    })
    expect(verified.consistent).toBe(true)
    expect(verified.issues).toEqual([])

    const tampered = {
      ...third,
      case: {
        ...third.case,
        checks: {
          ...third.case.checks,
          setConsistency: { ...third.case.checks.setConsistency, status: 'failed' as const },
        },
      },
    }
    const mismatch = verifyCaseChecksForAcceptance({
      acceptance: tampered,
      artifacts,
      claims: CLAIMS,
    })
    expect(mismatch.consistent).toBe(false)
    expect(mismatch.issues[0]?.code).toBe('content-mismatch')
  })

  it('splits unnumbered claim text by line and skips blank lines', () => {
    expect(splitClaimTexts(['壳体\n\n  \n盖板'])).toEqual(['壳体', '盖板'])
  })

  it('omits bindings for claims without numeral references', () => {
    expect(deriveClaimBindings(['1. 一种装置，其特征在于，包括壳体。'])).toEqual([])
  })

  it('does not create relations from a single mark pair, non-verb clauses, repeated marks, or duplicates', () => {
    expect(deriveClaimBindings(['1. 一种装置，其特征在于，包括壳体（1）。'])).toHaveLength(1)
    expect(deriveClaimBindings(['1. 壳体（1）与盖板（2）贴合。']).some(binding => binding.relation !== undefined)).toBe(false)
    expect(deriveClaimBindings(['1. 壳体（1）与壳体（1）连接。']).some(binding => binding.relation !== undefined)).toBe(false)
    const duplicated = deriveClaimBindings(['1. 壳体（1）与盖板（2）连接，壳体（1）与盖板（2）连接。'])
    expect(duplicated.filter(binding => binding.relation !== undefined)).toHaveLength(1)
  })

  it('projects legacy artifacts and skips missing figures, components, and relations', () => {
    const legacy = buildLegacyDrawingArtifact({
      caseId: CASE_ID,
      figureId: 'legacy-1' as FigureId,
      figureNumber: 1,
      inputContent: { ref: 'figure-input.json', sha256: 'a'.repeat(64), mediaType: 'application/json' },
      typeRef: { id: 'mechanical.section', version: 1, registryVersion: 1, digest: 'b'.repeat(64) },
      styleRef: { id: 'cnipa', version: 1, digest: 'c'.repeat(64), chain: [], overrides: [] },
      engine: { renderer: 'svg-emitter', version: '1', environment: { fontFiles: [], platform: 'darwin' } },
      figureSourceDigest: 'd'.repeat(64),
      configDigest: 'e'.repeat(64),
      ruleVersion: '1',
      checkedSvgSha256: 'f'.repeat(64),
      deliveredSvgSha256: 'f'.repeat(64),
    })
    expect(figureMarkEntriesFromArtifacts([legacy])).toEqual([{ figureNumber: 1, components: [] }])

    const base = artifactFor(1, [{ id: 'c1', name: '壳体', numeral: '1' }], [])
    expect(figureMarkEntriesFromArtifacts([{ ...base, figureNumber: 99 }])).toEqual([{ figureNumber: 99, components: [] }])

    const malformedPdir: PdirSemantic = {
      document: {
        version: 1,
        caseId: CASE_ID,
        applicationType: 'invention',
        components: [
          { id: 'c1' as ComponentId, name: '壳体', numeral: '1', kind: 'structure', evidence: [] },
          { id: 'c2' as ComponentId, name: '未编号件', kind: 'structure', evidence: [] },
        ],
        relations: [
          {
            id: 'r1' as RelationId,
            source: 'c1' as ComponentId,
            target: 'c1' as ComponentId,
            kind: 'connects',
            direction: 'directed',
            evidence: [],
          },
        ],
        sources: [],
      },
      figures: [{
        id: 'fig-1' as FigureId,
        number: 1,
        typeId: 'software.flow',
        views: [],
        components: ['c1', 'missing', 'c2'].map(id => id as ComponentId),
        relations: ['r1', 'r-missing', 'r-no-numeral', 'r-no-target'].map(id => id as RelationId),
        payload: { version: 1, dot: 'digraph {}' },
        annotations: [],
        constraints: [],
        issues: [],
      }],
    }
    const malformed: DrawingArtifact = { ...base, pdir: malformedPdir }
    expect(figureMarkEntriesFromArtifacts([malformed])).toEqual([{
      figureNumber: 1,
      components: [{ refNumber: '1', name: '壳体' }],
      relations: [{ source: '1', target: '1', kind: 'connects', direction: 'directed' }],
    }])

    const malformedPdirWithRelations: PdirSemantic = {
      ...malformedPdir,
      document: {
        ...malformedPdir.document,
        relations: [
          ...malformedPdir.document.relations,
          {
            id: 'r-no-numeral' as RelationId,
            source: 'c2' as ComponentId,
            target: 'c1' as ComponentId,
            kind: 'connects',
            direction: 'directed',
            evidence: [],
          },
          {
            id: 'r-no-target' as RelationId,
            source: 'c1' as ComponentId,
            target: 'c-missing' as ComponentId,
            kind: 'connects',
            direction: 'directed',
            evidence: [],
          },
        ],
      },
    }
    const withRelations: DrawingArtifact = { ...base, pdir: malformedPdirWithRelations }
    expect(figureMarkEntriesFromArtifacts([withRelations])).toEqual([{
      figureNumber: 1,
      components: [{ refNumber: '1', name: '壳体' }],
      relations: [{ source: '1', target: '1', kind: 'connects', direction: 'directed' }],
    }])
  })

  it('computes checks from stored bindings and treats empty input as unassessed', () => {
    const fromBindings = computeCaseChecks({
      bindings: [{ claimId: 'claim_1', feature: '壳体', refNumbers: ['1'] }],
      figures: [{ figureNumber: 1, components: [{ refNumber: '1', name: '壳体' }], relations: [] }],
    })
    expect(fromBindings.checks.claimReferenceCheck.status).toBe('passed')

    const unassessed = computeCaseChecks({
      figures: [{ figureNumber: 1, components: [{ refNumber: '1', name: '壳体' }], relations: [] }],
    })
    expect(unassessed.checks.setConsistency.status).toBe('not_assessed')
    expect(unassessed.checks.claimReferenceCheck.status).toBe('not_assessed')
    expect(unassessed.checks.claimReferenceCheck.assessmentIssues[0]?.code).toBe('not-assessed')

    const scoped = computeCaseChecks({
      bindings: [{ claimId: 'claim_1', feature: '壳体', refNumbers: ['9'], figureNumber: 1 }],
      figures: [{ figureNumber: 1, components: [{ refNumber: '1', name: '壳体' }], relations: [] }],
    })
    expect(scoped.checks.claimReferenceCheck.status).toBe('failed')
    expect(scoped.checks.claimReferenceCheck.findings[0]?.locator).toEqual({ figureNumber: 1 })
  })

  it('verifies acceptance from stored bindings and reports failed and unassessed checks', () => {
    const bindings = [{
      claimId: 'claim_1',
      feature: '壳体（1）与盖板（2）连接',
      refNumbers: ['1', '2'],
      relation: { source: '1', target: '2', kind: 'connects' as const, direction: 'undirected' as const },
    }]
    const artifacts = [
      artifactFor(1, [
        { id: 'c1', name: '壳体', numeral: '1' },
        { id: 'c2', name: '盖板', numeral: '2' },
      ], [{ id: 'r1', source: 'c1', target: 'c2', kind: 'connects' }]),
    ]
    const computed = computeCaseChecks({ bindings, figures: figureMarkEntriesFromArtifacts(artifacts) })
    const acceptance = buildFigureAcceptanceFile({
      artifact: artifacts[0]!,
      checks: checksFixture(),
      generatedBy: { tool: 'verify_patent_figure', version: '1' },
      caseChecks: computed.checks,
      claimBindings: bindings,
    })
    const fromBindings = verifyCaseChecksForAcceptance({ acceptance, artifacts })
    expect(fromBindings.consistent).toBe(true)

    const failed = verifyCaseChecksForAcceptance({
      acceptance,
      artifacts,
      claims: ['1. 一种装置，其特征在于，包括壳体（9）。'],
    })
    expect(failed.consistent).toBe(false)
    expect(failed.issues.some(issue => issue.code === 'check-failed')).toBe(true)

    const emptyAcceptance = buildFigureAcceptanceFile({
      artifact: artifacts[0]!,
      checks: checksFixture(),
      generatedBy: { tool: 'verify_patent_figure', version: '1' },
      caseChecks: computeCaseChecks({ bindings: [], figures: [] }).checks,
      claimBindings: [],
    })
    const unassessed = verifyCaseChecksForAcceptance({ acceptance: emptyAcceptance, artifacts: [] })
    expect(unassessed.issues.some(issue => issue.code === 'not-assessed')).toBe(true)
  })
})

describe('case review partial evidence and figure-order decoupling', () => {
  const basicReason = '图 2 的 legacy v1 制品只有标号分配表，没有图面标号分析结果，无法核验图面标号一致性；请改用 v2 PDIR 制品'
  const generatedBy = { tool: 'verify_patent_figure', version: '1' }

  it('keeps determinable PDIR conflicts when another figure is basic', () => {
    const first = figureMarkEntriesFromArtifacts([
      artifactFor(1, [{ id: 'c1', name: '壳体', numeral: '1' }], []),
    ])[0]!
    const second = figureMarkEntriesFromArtifacts([
      artifactFor(2, [{ id: 'c1', name: '底座', numeral: '1' }], []),
    ])[0]!
    const reviewed = evaluateCaseReview({
      figures: [
        { figureNumber: 1, marks: first },
        { figureNumber: 2, marks: second },
        { figureNumber: 3, unavailableReason: basicReason },
      ],
    })
    expect(reviewed.applicable).toBe(true)
    expect(reviewed.checks.setConsistency.status).toBe('failed')
    expect(reviewed.checks.setConsistency.findings.map(finding => finding.check)).toContain('name-conflict')
    expect(reviewed.checks.setConsistency.assessmentIssues).toContainEqual(expect.objectContaining({
      figureNumber: 3,
      message: basicReason,
    }))
  })

  it('reports unassessed claim rules per figure and lists all-basic cases as not applicable', () => {
    const artifact = artifactFor(1, [{ id: 'c1', name: '壳体', numeral: '1' }], [])
    const marks = figureMarkEntriesFromArtifacts([artifact])[0]!
    const figures = [
      { figureNumber: 1, marks },
      { figureNumber: 2, unavailableReason: basicReason },
    ]
    const computed = evaluateCaseReview({
      claims: ['1. 一种装置，其特征在于，包括壳体（1）。'],
      figures,
    })
    expect(computed.checks.setConsistency.status).toBe('not_assessed')
    expect(computed.checks.claimReferenceCheck.status).toBe('not_assessed')
    expect(computed.checks.claimReferenceCheck.findings).toEqual([])
    expect(computed.checks.claimReferenceCheck.assessmentIssues).toContainEqual(expect.objectContaining({
      figureNumber: 2,
      message: basicReason,
    }))
    const acceptance = buildFigureAcceptanceFile({
      artifact,
      checks: checksFixture(),
      generatedBy,
      caseChecks: computed.checks,
      claimBindings: computed.bindings,
    })
    const verified = verifyCaseChecksForAcceptance({
      acceptance,
      artifacts: [],
      figures,
    })
    expect(verified.consistent).toBe(true)
    expect(verified.issues).toContainEqual(expect.objectContaining({
      code: 'not-assessed',
      check: 'claimReferenceCheck',
      figureNumber: 2,
      message: basicReason,
    }))

    const basicOnly = evaluateCaseReview({
      claims: ['1. 一种装置，其特征在于，壳体（1）与盖板（2）连接。'],
      figures: [{ figureNumber: 1, unavailableReason: basicReason }],
    })
    expect(basicOnly.applicable).toBe(false)
    expect(basicOnly.checks.setConsistency.status).toBe('not_assessed')
    expect(basicOnly.checks.claimReferenceCheck.status).toBe('not_assessed')
    expect(basicOnly.checks.claimRelationCheck.status).toBe('not_assessed')
    const basicAcceptance = buildFigureAcceptanceFile({
      artifact,
      checks: checksFixture(),
      generatedBy,
    })
    const basicVerified = verifyCaseChecksForAcceptance({
      acceptance: basicAcceptance,
      artifacts: [],
      figures: [{ figureNumber: 1, unavailableReason: basicReason }],
    })
    expect(basicVerified.consistent).toBe(true)
    expect(basicVerified.issues).toEqual([])
    expect(basicVerified.checks.setConsistency.status).toBe('not_assessed')
  })

  it('keeps scoped claim reference and relation direction failures despite a basic figure', () => {
    const artifact = artifactFor(
      1,
      [
        { id: 'c1', name: '壳体', numeral: '1' },
        { id: 'c2', name: '盖板', numeral: '2' },
      ],
      [{ id: 'r1', source: 'c1', target: 'c2', kind: 'supports' }],
    )
    const marks = figureMarkEntriesFromArtifacts([artifact])[0]!
    const reviewed = evaluateCaseReview({
      bindings: [
        { claimId: 'claim_1', feature: '壳体', refNumbers: ['9'], figureNumber: 1 },
        {
          claimId: 'claim_2',
          feature: '盖板支撑壳体',
          refNumbers: ['1', '2'],
          figureNumber: 1,
          relation: { source: '2', target: '1', kind: 'supports', direction: 'directed' },
        },
      ],
      figures: [
        { figureNumber: 1, marks },
        { figureNumber: 2, unavailableReason: basicReason },
      ],
    })
    expect(reviewed.checks.claimReferenceCheck.status).toBe('failed')
    expect(reviewed.checks.claimReferenceCheck.findings[0]?.locator).toEqual({ figureNumber: 1 })
    expect(reviewed.checks.claimRelationCheck.status).toBe('failed')
    expect(reviewed.checks.claimRelationCheck.findings.map(finding => finding.check)).toContain('reversed-relation')
  })

  it('does not false-report when figure order changes with synchronized numbers and bindings', () => {
    const artifacts = [
      artifactFor(1, [{ id: 'c1', name: '壳体', numeral: '1' }], []),
      artifactFor(2, [{ id: 'c2', name: '盖板', numeral: '2' }], []),
    ]
    const claims = ['1. 一种装置，其特征在于，包括壳体（1）和盖板（2）。']
    const computed = computeCaseChecks({ claims, figures: figureMarkEntriesFromArtifacts(artifacts) })
    const acceptance = buildFigureAcceptanceFile({
      artifact: artifacts[0]!,
      checks: checksFixture(),
      generatedBy,
      caseChecks: computed.checks,
      claimBindings: computed.bindings,
    })
    const forward = verifyCaseChecksForAcceptance({ acceptance, artifacts })
    const reversed = verifyCaseChecksForAcceptance({ acceptance, artifacts: [...artifacts].reverse() })
    expect(forward.consistent).toBe(true)
    expect(reversed.consistent).toBe(true)
    expect(reversed.issues).toEqual([])
    expect(reversed.checks).toEqual(forward.checks)
    expect(reversed.unavailableFigures).toEqual([])
  })

  it('locates a figure declared by PDIR but missing from the acceptance file', () => {
    const base = artifactFor(1, [{ id: 'c1', name: '壳体', numeral: '1' }], [])
    const baseFigure = base.pdir.figures[0]!
    const declared: DrawingArtifact = {
      ...base,
      pdir: {
        ...base.pdir,
        figures: [
          baseFigure,
          { ...baseFigure, id: 'fig-2' as FigureId, number: 2 },
        ],
      },
    }
    const acceptance = buildFigureAcceptanceFile({
      artifact: base,
      checks: checksFixture(),
      generatedBy,
      caseChecks: computeCaseChecks({ figures: [] }).checks,
    })
    const verified = verifyCaseChecksForAcceptance({
      acceptance,
      artifacts: [declared],
      claims: ['1. 一种装置，其特征在于，包括壳体（1）。'],
    })
    expect(verified.applicable).toBe(true)
    const missingFigure = verified.unavailableFigures.find(figure => figure.figureNumber === 2)
    expect(missingFigure).toBeDefined()
    expect(missingFigure?.reason).toContain('缺少同案的验收记录')
    const missingIssue = verified.issues.find(issue => issue.code === 'not-assessed' && issue.figureNumber === 2)
    expect(missingIssue).toBeDefined()
    expect(missingIssue?.message).toContain('图 2 缺少同案的验收记录')
  })
})

describe('case check partial summaries and failure locators', () => {
  it('summarizes partial case checks with missing and duplicate figure numbers', () => {
    const result = evaluateCaseReview({
      claims: ['1. 壳体（1）与盖板（2）连接。'],
      figures: [
        { figureNumber: 1, marks: { figureNumber: 1, components: [{ refNumber: '1', name: '壳体' }] } },
        { figureNumber: 1 },
        { figureNumber: 4, marks: { figureNumber: 4, components: [{ refNumber: '1', name: '壳体' }] } },
      ],
    })
    expect(result.checks.setConsistency.summary).toContain('重复图号')
    expect(result.checks.setConsistency.summary).toContain('缺失图号')
    expect(result.unavailableFigures).toEqual([
      expect.objectContaining({
        figureNumber: 1,
        reason: '图 1 缺少结构化图面数据，无法参与整案检查',
      }),
    ])
  })

  it('carries figureNumber from a failed check finding into acceptance issues', () => {
    const artifacts = [artifactFor(1, [{ id: 'c1', name: '壳体', numeral: '1' }], [])]
    const computed = computeCaseChecks({
      bindings: [{ claimId: 'claim_1', feature: '壳体', refNumbers: ['9'], figureNumber: 1 }],
      figures: figureMarkEntriesFromArtifacts(artifacts),
    })
    const acceptance = buildFigureAcceptanceFile({
      artifact: artifacts[0]!,
      checks: checksFixture(),
      generatedBy: { tool: 'verify_patent_figure', version: '1' },
      caseChecks: computed.checks,
      claimBindings: computed.bindings,
    })
    const verified = verifyCaseChecksForAcceptance({ acceptance, artifacts })
    const issue = verified.issues.find(candidate =>
      candidate.code === 'check-failed' && candidate.check === 'claimReferenceCheck' && candidate.figureNumber === 1)
    expect(issue?.message).toContain('图 1：')
  })
})
