import { describe, expect, it } from 'vitest'
import type {
  CaseId,
  ComponentId,
  FigureId,
  PdirSemantic,
  RelationId,
  RelationKind,
} from '@deepseek-ai/dsh-patent-core'
import { buildDrawingArtifactV2 } from '../src/figure/artifact.ts'
import { buildFigureAcceptanceFile } from '../src/figure/acceptance.ts'
import type { FigureChecks } from '@deepseek-ai/dsh-patent-core'
import {
  computeCaseChecks,
  deriveClaimBindings,
  figureMarkEntriesFromArtifacts,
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
})
