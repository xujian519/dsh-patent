import { describe, expect, it } from 'vitest'
import type {
  CadGeometryFact,
  CaseId,
  Component,
  ComponentId,
  EvidenceRef,
  FigureId,
  PdirFigure,
  PdirSemantic,
  Relation,
  RelationId,
  SourceContentRef,
  ViewId,
} from '@deepseek-ai/dsh-patent-core'
import { cadGeometryFactDigest } from '@deepseek-ai/dsh-patent-core'
import { buildFeatureCoverageMatrix } from '../src/figure/feature-coverage-matrix.ts'
import type { FeatureCoverageFeature } from '../src/figure/feature-coverage-matrix.ts'
import { createFigurePlan } from '../src/figure/plan.ts'

const CASE_ID = 'case-d4' as CaseId
const FIGURE_ID = 'fig-1' as FigureId
const SOURCE: SourceContentRef = {
  ref: 'figure-sources/specification.md',
  sha256: 'a'.repeat(64),
  mediaType: 'text/plain',
}

function evidence(paragraph: string, quote: string): EvidenceRef {
  return {
    source: 'specification',
    paragraph,
    quote,
    documentDigest: SOURCE.sha256,
    sourceContent: SOURCE,
  }
}

function component(id: string, name: string, numeral: string | undefined, refs: readonly EvidenceRef[]): Component {
  return {
    id: id as ComponentId,
    name,
    ...(numeral === undefined ? {} : { numeral }),
    kind: 'structure',
    evidence: refs,
  }
}

function relation(
  id: string,
  source: string,
  target: string,
  kind: Relation['kind'],
  direction: Relation['direction'],
  refs: readonly EvidenceRef[],
): Relation {
  return {
    id: id as RelationId,
    source: source as ComponentId,
    target: target as ComponentId,
    kind,
    direction,
    evidence: refs,
  }
}

function figureOne(builder: {
  components?: readonly ComponentId[]
  relations?: readonly RelationId[]
  figures?: readonly Component[]
} = {}): PdirFigure {
  return {
    id: FIGURE_ID,
    number: 1,
    typeId: 'mechanical.section',
    views: [{
      id: 'view:fig-1' as ViewId,
      kind: 'primary',
      name: 'A-A',
      evidence: [evidence('具体实施方式#1', '壳体1支撑弹簧2')],
      projection: 'first-angle',
    }],
    components: builder.components ?? ['shell', 'spring', 'sleeve'].map(id => id as ComponentId),
    relations: builder.relations ?? ['rel-1', 'rel-2'].map(id => id as RelationId),
    payload: { version: 1, dot: 'digraph {}' },
    annotations: [],
    constraints: [],
    issues: [],
  }
}

function baseDocument(overrides: {
  components?: readonly Component[]
  relations?: readonly Relation[]
  figures?: readonly PdirFigure[]
} = {}): PdirSemantic {
  const components = overrides.components ?? [
    component('shell', '壳体', '1', [evidence('具体实施方式#1', '壳体1支撑所述弹簧2')]),
    component('spring', '弹簧', '2', [evidence('具体实施方式#1', '壳体1支撑所述弹簧2')]),
    component('sleeve', '限位套', '3', [evidence('具体实施方式#2', '弹簧2抵接限位套3')]),
  ]
  const relations = overrides.relations ?? [
    relation('rel-1', 'shell', 'spring', 'supports', 'directed', [evidence('具体实施方式#1', '壳体1支撑所述弹簧2')]),
    relation('rel-2', 'spring', 'sleeve', 'adjacent', 'directed', [evidence('具体实施方式#2', '弹簧2抵接限位套3')]),
  ]
  return {
    document: {
      version: 1,
      caseId: CASE_ID,
      applicationType: 'utility_model',
      components,
      relations,
      sources: [SOURCE],
    },
    figures: overrides.figures ?? [figureOne()],
  }
}

const SPEC_TEXT = [
  '## 具体实施方式',
  '',
  '壳体1支撑所述弹簧2。',
  '',
  '弹簧2抵接限位套3。',
  '',
  '涂层4用于防锈。',
  '',
  '采用铝合金材料制成。',
].join('\n')

const SPEC = { text: SPEC_TEXT, sourceRef: SOURCE.ref }

function planOf(overrides: { figureNumber?: number; components?: readonly string[] } = {}) {
  return createFigurePlan({
    version: 1,
    caseId: CASE_ID,
    applicationType: 'utility_model',
    items: [{
      figureNumber: overrides.figureNumber ?? 1,
      typeId: 'mechanical.section',
      purpose: 'A-A剖视',
      components: (overrides.components ?? ['shell', 'spring', 'sleeve']).map(id => id as ComponentId),
      views: [{ kind: 'section', name: 'A-A' }],
      rationale: '展示壳体、弹簧与限位套的装配关系',
    }],
    excluded: [],
  })
}

function build(
  features: readonly FeatureCoverageFeature[],
  overrides: Partial<Parameters<typeof buildFeatureCoverageMatrix>[0]> = {},
) {
  return buildFeatureCoverageMatrix({
    caseId: CASE_ID,
    pdir: baseDocument(),
    plan: planOf(),
    features,
    specification: SPEC,
    ...overrides,
  })
}

describe('D4 feature coverage matrix', () => {
  it('keeps the legacy row byte-for-byte when geometry fact refs are absent', () => {
    const matrix = build([{ claimId: 'claim_1', feature: '壳体1支撑弹簧2' }])
    expect(matrix.rows[0]).not.toHaveProperty('geometryFacts')
  })

  it('reports geometry fact observations without promoting or changing the original five-state status', () => {
    const fact: CadGeometryFact = {
      schemaVersion: 1,
      kind: 'component_present',
      providerId: 'cad-studio',
      algorithm: { name: 'geometry-query', version: '1' },
      bundleRef: { ref: `cad_source_bundle@${'1'.repeat(64)}`, sha256: '1'.repeat(64), mediaType: 'application/json' },
      unit: 'mm',
      evidenceContent: { ref: `figure-sources/${'2'.repeat(64)}.json`, sha256: '2'.repeat(64), mediaType: 'application/json' },
      observation: 'observed',
      componentId: 'cmp_bracket',
    }
    const factSha256 = cadGeometryFactDigest(fact)
    const ref: SourceContentRef = { ref: `sha256:${factSha256}`, sha256: factSha256, mediaType: 'application/json' }
    const matrix = build([{
      claimId: 'claim_1',
      feature: '不存在部件9',
      refNumbers: ['9'],
      figureNeeded: true,
      geometryFactRefs: [ref],
    }], { geometryFacts: [{ ref, fact }] })
    expect(matrix.rows[0]?.status).toBe('contradiction')
    expect(matrix.rows[0]?.geometryFacts).toEqual([{
      ref,
      factSha256,
      kind: 'component_present',
      observation: 'observed',
      providerId: 'cad-studio',
    }])
  })

  it('keeps unresolved and not_assessed facts out of any supported summary', () => {
    const ref: SourceContentRef = { ref: `sha256:${'3'.repeat(64)}`, sha256: '3'.repeat(64), mediaType: 'application/json' }
    const matrix = build([{
      claimId: 'claim_1',
      feature: '壳体1支撑弹簧2',
      geometryFactRefs: [ref],
    }])
    expect(matrix.rows[0]?.status).toBe('shown')
    expect(matrix.rows[0]?.geometryFacts).toEqual([{
      ref,
      factSha256: ref.sha256,
      observation: 'not_assessed',
    }])
  })

  it('maps claim features to specification paragraphs, figures, components/relations and evidence', () => {
    const matrix = build([
      {
        claimId: 'claim_1',
        feature: '壳体1支撑弹簧2',
        relation: { source: '1', target: '2', kind: 'supports', direction: 'directed' },
      },
      {
        claimId: 'claim_1',
        feature: '弹簧2抵接限位套3',
      },
    ])
    expect(matrix.complete).toBe(true)
    expect(matrix.degraded).toEqual([])
    expect(matrix.counts.shown).toBe(2)
    const first = matrix.rows[0]!
    expect(first.status).toBe('shown')
    expect(first.specification).toEqual({ paragraph: '具体实施方式#1', quote: '壳体1支撑所述弹簧2。' })
    expect(first.figures).toEqual([expect.objectContaining({
      figureNumber: 1,
      figureId: FIGURE_ID,
      viewIds: ['view:fig-1'],
    })])
    expect(first.evidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ objectKind: 'component', objectId: 'shell', source: 'specification' }),
      expect.objectContaining({ objectKind: 'relation', objectId: 'rel-1' }),
      expect.objectContaining({ objectKind: 'view', objectId: 'view:fig-1' }),
    ]))
    const second = matrix.rows[1]!
    expect(second.status).toBe('shown')
    expect(second.specification?.paragraph).toBe('具体实施方式#2')
    expect(second.figures[0]?.relations).toEqual(['rel-2'])
    expect(matrix.summary).toContain('已图示 2')
  })

  it('distinguishes no_figure_needed, text_only, pending_verification and contradiction', () => {
    const withDocOnly = baseDocument({
      components: [
        component('shell', '壳体', '1', [evidence('具体实施方式#1', '壳体1支撑所述弹簧2')]),
        component('spring', '弹簧', '2', [evidence('具体实施方式#1', '壳体1支撑所述弹簧2')]),
        component('sleeve', '限位套', '3', [evidence('具体实施方式#2', '弹簧2抵接限位套3')]),
        component('coating', '涂层', '4', [evidence('具体实施方式#3', '涂层4用于防锈')]),
      ],
    })
    const matrix = build([
      { claimId: 'claim_1', feature: '壳体1', figureNeeded: false },
      { claimId: 'claim_2', feature: '涂层4用于防锈' },
      { claimId: 'claim_3', feature: '采用铝合金材料制成' },
      { claimId: 'claim_4', feature: '一个未在说明书中出现的特征' },
      {
        claimId: 'claim_5',
        feature: '弹簧2支撑壳体1',
        relation: { source: '2', target: '1', kind: 'supports' },
      },
      {
        claimId: 'claim_6',
        feature: '壳体1连接弹簧2',
        relation: { source: '1', target: '2', kind: 'connects' },
      },
      {
        claimId: 'claim_7',
        feature: '壳体1直接抵接限位套3',
        relation: { source: '1', target: '3', kind: 'adjacent' },
      },
      { claimId: 'claim_8', feature: '标号9对应的部件', refNumbers: ['9'] },
      { claimId: 'claim_9', feature: '限位套2' },
    ], { pdir: withDocOnly })
    const statuses = matrix.rows.map(row => row.status)
    expect(statuses).toEqual([
      'no_figure_needed',
      'text_only',
      'text_only',
      'pending_verification',
      'contradiction',
      'contradiction',
      'contradiction',
      'contradiction',
      'contradiction',
    ])
    expect(matrix.rows[0]?.figures).toEqual([])
    expect(matrix.rows[0]?.evidence).toEqual([])
    expect(matrix.rows[1]?.specification?.paragraph).toBe('具体实施方式#3')
    expect(matrix.rows[4]?.issues.map(issue => issue.code)).toContain('relation-reversed')
    expect(matrix.rows[5]?.issues.map(issue => issue.code)).toContain('relation-kind-mismatch')
    expect(matrix.rows[6]?.issues.map(issue => issue.code)).toContain('relation-missing')
    expect(matrix.rows[7]?.issues.map(issue => issue.code)).toContain('component-not-found')
    expect(matrix.rows[8]?.issues.map(issue => issue.code)).toContain('numeral-name-mismatch')
    expect(matrix.rows[8]?.status).toBe('contradiction')
  })

  it('marks missing evidence and missing plan/specification as pending or degraded, never shown', () => {
    const noEvidence = baseDocument({
      components: [
        component('shell', '壳体', '1', []),
        component('spring', '弹簧', '2', [evidence('具体实施方式#1', '壳体1支撑所述弹簧2')]),
        component('sleeve', '限位套', '3', [evidence('具体实施方式#2', '弹簧2抵接限位套3')]),
      ],
    })
    const pending = build([{ claimId: 'claim_1', feature: '壳体1支撑弹簧2' }], { pdir: noEvidence })
    expect(pending.rows[0]?.status).toBe('pending_verification')
    expect(pending.rows[0]?.issues.map(issue => issue.code)).toContain('missing-evidence')

    const withoutSpec = buildFeatureCoverageMatrix({
      caseId: CASE_ID,
      pdir: baseDocument(),
      plan: planOf(),
      features: [{ claimId: 'claim_1', feature: '壳体1支撑弹簧2' }],
    })
    expect(withoutSpec.rows[0]?.status).toBe('pending_verification')
    expect(withoutSpec.degraded).toContain('未提供说明书：说明书段落列未评估')
    expect(withoutSpec.complete).toBe(false)

    const withoutPlan = buildFeatureCoverageMatrix({
      caseId: CASE_ID,
      pdir: baseDocument(),
      features: [{ claimId: 'claim_1', feature: '壳体1支撑弹簧2' }],
      specification: SPEC,
    })
    expect(withoutPlan.rows[0]?.status).toBe('shown')
    expect(withoutPlan.degraded.some(reason => reason.includes('FigurePlan'))).toBe(true)
    expect(withoutPlan.complete).toBe(false)

    const planMissingFigure = buildFeatureCoverageMatrix({
      caseId: CASE_ID,
      pdir: baseDocument(),
      plan: planOf({ figureNumber: 2 }),
      features: [{ claimId: 'claim_1', feature: '壳体1支撑弹簧2' }],
      specification: SPEC,
    })
    expect(planMissingFigure.degraded).toContain('FigurePlan 图 2 在 PDIR 中不存在')
    expect(planMissingFigure.degraded).toContain('PDIR 图 1 未列入 FigurePlan')
    expect(planMissingFigure.rows[0]?.status).toBe('contradiction')
    expect(planMissingFigure.rows[0]?.issues.map(issue => issue.code)).toContain('figure-not-in-plan')

    const planMissingComponent = buildFeatureCoverageMatrix({
      caseId: CASE_ID,
      pdir: baseDocument(),
      plan: planOf({ components: ['shell'] }),
      features: [{ claimId: 'claim_1', feature: '壳体1支撑弹簧2' }],
      specification: SPEC,
    })
    expect(planMissingComponent.rows[0]?.status).toBe('contradiction')
    expect(planMissingComponent.rows[0]?.issues.map(issue => issue.code)).toContain('plan-component-missing')

    const needsFigureOnlyText = build([{ claimId: 'claim_1', feature: '采用铝合金材料制成', figureNeeded: true }])
    expect(needsFigureOnlyText.rows[0]?.status).toBe('pending_verification')
    expect(needsFigureOnlyText.rows[0]?.issues).toEqual([
      expect.objectContaining({ code: 'figure-needed-not-shown', severity: 'blocking' }),
    ])
    expect(needsFigureOnlyText.complete).toBe(false)
    expect(needsFigureOnlyText.counts.pending_verification).toBe(1)
    expect(needsFigureOnlyText.summary).toContain('待核实 1')
  })

  it('selects the matching relation among multiple endpoint candidates regardless of order (F-PAT-380)', () => {
    const sharedEvidence = [evidence('具体实施方式#1', '壳体1支撑所述弹簧2')]
    const relations = [
      relation('rel-support', 'shell', 'spring', 'supports', 'directed', sharedEvidence),
      relation('rel-connect', 'shell', 'spring', 'connects', 'directed', sharedEvidence),
      relation('rel-adjacent', 'shell', 'spring', 'adjacent', 'undirected', sharedEvidence),
    ]
    const relationIds = ['rel-support', 'rel-connect', 'rel-adjacent'].map(id => id as RelationId)
    const features: readonly FeatureCoverageFeature[] = [
      { claimId: 'claim_1', feature: '壳体1支撑弹簧2', relation: { source: '1', target: '2', kind: 'connects', direction: 'directed' } },
      { claimId: 'claim_2', feature: '壳体1支撑弹簧2', relation: { source: '1', target: '2', kind: 'adjacent', direction: 'undirected' } },
      { claimId: 'claim_3', feature: '壳体1支撑弹簧2', relation: { source: '1', target: '2', direction: 'undirected' } },
      { claimId: 'claim_4', feature: '壳体1支撑弹簧2', relation: { source: '2', target: '1', kind: 'adjacent', direction: 'undirected' } },
      { claimId: 'claim_5', feature: '壳体1支撑弹簧2', relation: { source: '2', target: '1', kind: 'adjacent' } },
    ]
    for (const ordered of [relations, [...relations].reverse()]) {
      const matrix = build(features, {
        pdir: baseDocument({ relations: ordered, figures: [figureOne({ relations: relationIds })] }),
      })
      expect(matrix.rows.map(row => row.status)).toEqual(Array.from({ length: 5 }, () => 'shown'))
      expect(matrix.complete).toBe(true)
      expect(matrix.rows[0]?.figures[0]?.relations).toContain('rel-connect')
      for (const row of matrix.rows.slice(1)) {
        expect(row.figures[0]?.relations).toContain('rel-adjacent')
      }
    }

    const mismatches = build([
      { claimId: 'claim_1', feature: '壳体1支撑弹簧2', relation: { source: '1', target: '2', kind: 'supports', direction: 'undirected' } },
      { claimId: 'claim_2', feature: '壳体1支撑弹簧2', relation: { source: '2', target: '1', kind: 'supports', direction: 'undirected' } },
      { claimId: 'claim_3', feature: '壳体1支撑弹簧2', relation: { source: '2', target: '1', kind: 'connects', direction: 'undirected' } },
    ])
    expect(mismatches.rows[0]?.issues.map(issue => issue.code)).toContain('relation-direction-mismatch')
    expect(mismatches.rows[1]?.issues.map(issue => issue.code)).toContain('relation-direction-mismatch')
    expect(mismatches.rows[2]?.issues.map(issue => issue.code)).toContain('relation-kind-mismatch')
  })

  it('counts figureNeeded features without a figure as pending gaps and keeps complete consistent (F-PAT-381)', () => {
    const requiredText = build([{ claimId: 'claim_1', feature: '采用铝合金材料制成', figureNeeded: true }])
    expect(requiredText.rows[0]?.status).toBe('pending_verification')
    expect(requiredText.rows[0]?.issues).toEqual([
      expect.objectContaining({ code: 'figure-needed-not-shown', severity: 'blocking' }),
    ])
    expect(requiredText.complete).toBe(false)
    expect(requiredText.counts.pending_verification).toBe(1)
    expect(requiredText.summary).toContain('待核实 1')

    const optionalText = build([{ claimId: 'claim_1', feature: '采用铝合金材料制成' }])
    expect(optionalText.rows[0]?.status).toBe('text_only')
    expect(optionalText.rows[0]?.issues).toEqual([])
    expect(optionalText.complete).toBe(true)

    const shownRequired = build([{ claimId: 'claim_1', feature: '壳体1支撑弹簧2', figureNeeded: true }])
    expect(shownRequired.rows[0]?.status).toBe('shown')
    expect(shownRequired.complete).toBe(true)
    expect(shownRequired.counts.shown).toBe(1)

    const noFigureNeeded = build([{ claimId: 'claim_1', feature: '壳体1', figureNeeded: false }])
    expect(noFigureNeeded.rows[0]?.status).toBe('no_figure_needed')
    expect(noFigureNeeded.complete).toBe(true)

    const partial = build([
      { claimId: 'claim_1', feature: '壳体1支撑弹簧2', figureNeeded: true },
      { claimId: 'claim_2', feature: '采用铝合金材料制成', figureNeeded: true },
    ])
    expect(partial.rows.map(row => row.status)).toEqual(['shown', 'pending_verification'])
    expect(partial.complete).toBe(false)
    expect(partial.counts.shown).toBe(1)
    expect(partial.counts.pending_verification).toBe(1)
    expect(partial.summary).toContain('待核实 1')
    expect(partial.rows[1]?.issues).toEqual([
      expect.objectContaining({ code: 'figure-needed-not-shown', severity: 'blocking' }),
    ])

    const mixed = build([
      {
        claimId: 'claim_1',
        feature: '壳体1连接弹簧2',
        relation: { source: '1', target: '2', kind: 'connects' },
        figureNeeded: true,
      },
      { claimId: 'claim_2', feature: '采用铝合金材料制成', figureNeeded: true },
    ])
    expect(mixed.rows.map(row => row.status)).toEqual(['contradiction', 'pending_verification'])
    expect(mixed.complete).toBe(false)
    expect(mixed.counts.contradiction).toBe(1)
    expect(mixed.counts.pending_verification).toBe(1)
    expect(mixed.summary).toContain('矛盾 1')
    expect(mixed.summary).toContain('待核实 1')

    const withoutSpec = buildFeatureCoverageMatrix({
      caseId: CASE_ID,
      pdir: baseDocument(),
      plan: planOf(),
      features: [{ claimId: 'claim_1', feature: '采用铝合金材料制成', figureNeeded: true }],
    })
    expect(withoutSpec.rows[0]?.status).toBe('pending_verification')
    expect(withoutSpec.rows[0]?.issues).toEqual([
      expect.objectContaining({ code: 'figure-needed-not-shown', severity: 'blocking' }),
    ])
    expect(withoutSpec.complete).toBe(false)
    expect(withoutSpec.counts.pending_verification).toBe(1)
  })

  it('preserves customer drawing original regions and requires confirmation and source', () => {
    const feature: FeatureCoverageFeature[] = [{ claimId: 'claim_1', feature: '壳体1支撑弹簧2' }]
    const missing = build(feature, { customerFigureNumbers: [1] })
    expect(missing.rows[0]?.status).toBe('pending_verification')
    expect(missing.rows[0]?.issues.map(issue => issue.code)).toContain('original-region-missing')

    const unconfirmed = build(feature, {
      customerFigureNumbers: [1],
      originalRegions: [{
        figureNumber: 1,
        componentRef: '1',
        region: { xMm: 10, yMm: 20, widthMm: 30, heightMm: 40 },
        confirmed: false,
        sourceQuote: '客户来图第1页',
      }],
    })
    expect(unconfirmed.rows[0]?.status).toBe('pending_verification')
    expect(unconfirmed.rows[0]?.issues.map(issue => issue.code)).toContain('original-region-unconfirmed')
    expect(unconfirmed.rows[0]?.originalRegions?.[0]?.region).toEqual({ xMm: 10, yMm: 20, widthMm: 30, heightMm: 40 })

    const noSource = build(feature, {
      customerFigureNumbers: [1],
      originalRegions: [{
        figureNumber: 1,
        region: { xMm: 10, yMm: 20, widthMm: 30, heightMm: 40 },
        confirmed: true,
      }],
    })
    expect(noSource.rows[0]?.status).toBe('pending_verification')
    expect(noSource.rows[0]?.issues.map(issue => issue.code)).toContain('original-region-no-source')

    const confirmed = build(feature, {
      customerFigureNumbers: [1],
      originalRegions: [{
        figureNumber: 1,
        componentRef: '壳体',
        region: { xMm: 10, yMm: 20, widthMm: 30, heightMm: 40 },
        confirmed: true,
        sourceQuote: '客户来图第1页',
      }],
    })
    expect(confirmed.rows[0]?.status).toBe('shown')
    expect(confirmed.rows[0]?.originalRegions).toEqual([{
      figureNumber: 1,
      componentRef: '壳体',
      region: { xMm: 10, yMm: 20, widthMm: 30, heightMm: 40 },
      confirmed: true,
      sourceQuote: '客户来图第1页',
    }])
  })

  it('covers evidence source variants, relation binding edge cases and figure/region filters', () => {
    const drawingEvidence: EvidenceRef = {
      source: 'drawing',
      locator: 'model:1',
      quote: '图中壳体1',
      documentDigest: SOURCE.sha256,
      sourceContent: SOURCE,
    }
    const userEvidence: EvidenceRef = {
      source: 'user-confirmed',
      confirmedBy: '代理师',
      confirmedAt: '2026-12-19T00:00:00.000Z',
      basis: '确认记录',
      confirmationReceiptRef: `figure_review@${'b'.repeat(64)}`,
      quote: '人工确认壳体1',
      documentDigest: SOURCE.sha256,
      sourceContent: SOURCE,
    }
    const pdir = baseDocument({
      components: [
        component('shell', '壳体', '1', [drawingEvidence, userEvidence, evidence('具体实施方式#1', '壳体1')]),
        component('spring', '弹簧', '2', [evidence('具体实施方式#1', '弹簧2')]),
        component('sleeve', '限位套', '3', [evidence('具体实施方式#2', '限位套3')]),
        component('coating', '涂层', '4', [evidence('具体实施方式#3', '涂层4')]),
        component('blank', '', '', [evidence('具体实施方式#1', '壳体1')]),
        component('named', '底板', '', [evidence('具体实施方式#1', '壳体1')]),
        component('nonum', '无号', undefined, [evidence('具体实施方式#1', '壳体1')]),
        component('nameless', '', '7', [evidence('具体实施方式#1', '壳体1')]),
      ],
      relations: [
        relation('rel-1', 'shell', 'spring', 'supports', 'directed', [evidence('具体实施方式#1', '壳体1')]),
        relation('rel-2', 'shell', 'sleeve', 'adjacent', 'directed', []),
      ],
    })
    const matrix = build([
      { claimId: 'c1', feature: '壳体1支撑弹簧2', refNumbers: [''] },
      { claimId: 'c2', feature: '壳体1', refNumbers: ['1', '1'] },
      { claimId: 'c3', feature: '连接关系', relation: { source: '1', target: '2', kind: 'supports' } },
      { claimId: 'c4', feature: '壳体1连接弹簧2', relation: { source: '1', target: '2', direction: 'undirected' } },
      { claimId: 'c5', feature: '端点缺失', relation: { source: '9', target: '2' } },
      { claimId: 'c6', feature: '名称标签缺失', relation: { source: 'named', target: 'shell', kind: 'supports' } },
      { claimId: 'c7', feature: '空名称缺失', relation: { source: 'blank', target: 'shell', kind: 'supports' } },
      { claimId: 'c8', feature: '底座9' },
      { claimId: 'c9', feature: '底座2' },
      { claimId: 'c10', feature: '壳体1与涂层4' },
      { claimId: 'c11', feature: '壳体1抵接限位套3', relation: { source: '1', target: '3', kind: 'adjacent' } },
      { claimId: 'c12', feature: '无号' },
      { claimId: 'c13', feature: '底座7' },
      { claimId: 'c14', feature: '无号关系', relation: { source: 'nonum', target: 'shell', kind: 'supports' } },
    ], { pdir, plan: undefined })
    expect(matrix.rows[0]?.issues.map(issue => issue.code)).toContain('component-not-found')
    expect(matrix.rows[1]?.status).toBe('shown')
    expect(matrix.rows[1]?.evidence.some(item => item.locator === 'model:1')).toBe(true)
    expect(matrix.rows[1]?.evidence.some(item => item.paragraph === undefined && item.locator === undefined)).toBe(true)
    expect(matrix.rows[2]?.status).toBe('shown')
    expect(matrix.rows[3]?.issues.map(issue => issue.code)).toContain('relation-direction-mismatch')
    expect(matrix.rows[4]?.issues.map(issue => issue.code)).toContain('relation-endpoint-not-found')
    expect(matrix.rows[5]?.issues.map(issue => issue.code)).toContain('relation-missing')
    expect(matrix.rows[5]?.issues[0]?.message).toContain('底板')
    expect(matrix.rows[6]?.issues[0]?.message).toContain('blank')
    expect(matrix.rows[7]?.issues.map(issue => issue.code)).toContain('component-not-matched')
    expect(matrix.rows[8]?.issues.map(issue => issue.code)).toContain('numeral-name-mismatch')
    expect(matrix.rows[9]?.status).toBe('shown')
    expect(matrix.rows[10]?.status).toBe('pending_verification')
    expect(matrix.rows[10]?.issues.map(issue => issue.code)).toContain('missing-evidence')
    expect(matrix.rows[11]?.status).toBe('pending_verification')
    expect(matrix.rows[12]?.issues[0]?.message).toContain('未命名部件')
    expect(matrix.rows[13]?.issues[0]?.message).toContain('无号')

    const numeralOnlyParagraph = build([{ claimId: 'c1', feature: '壳体' }], {
      pdir: baseDocument({
        components: [
          component('shell', '壳体', '1', [evidence('具体实施方式#1', '壳体1')]),
          component('spring', '弹簧', '2', [evidence('具体实施方式#1', '壳体1')]),
        ],
        relations: [relation('rel-1', 'shell', 'spring', 'supports', 'directed', [evidence('具体实施方式#1', '壳体1')])],
      }),
      plan: undefined,
      specification: { text: '## 具体实施方式\n\n标号 1 单独出现。', sourceRef: SOURCE.ref },
    })
    expect(numeralOnlyParagraph.rows[0]?.specification?.paragraph).toBe('具体实施方式#1')

    const numeralLessParagraph = build([{ claimId: 'c1', feature: '无号与弹簧' }], {
      pdir: baseDocument({
        components: [
          component('nonum', '无号', undefined, [evidence('具体实施方式#1', '壳体1')]),
          component('spring', '弹簧', '2', [evidence('具体实施方式#1', '壳体1')]),
        ],
        relations: [relation('rel-1', 'nonum', 'spring', 'supports', 'directed', [evidence('具体实施方式#1', '壳体1')])],
      }),
      plan: undefined,
      specification: { text: '## 具体实施方式\n\n标号 2 单独出现。', sourceRef: SOURCE.ref },
    })
    expect(numeralLessParagraph.rows[0]?.specification?.paragraph).toBe('具体实施方式#1')

    const relationOutsideFigure = build([{ claimId: 'c1', feature: '壳体1与限位套3' }], {
      pdir: {
        ...baseDocument({
          components: [
            component('shell', '壳体', '1', [evidence('具体实施方式#1', '壳体1')]),
            component('spring', '弹簧', '2', [evidence('具体实施方式#1', '壳体1')]),
            component('sleeve', '限位套', '3', [evidence('具体实施方式#2', '限位套3')]),
          ],
          relations: [
            relation('rel-1', 'shell', 'spring', 'supports', 'directed', [evidence('具体实施方式#1', '壳体1')]),
            relation('rel-2', 'shell', 'sleeve', 'adjacent', 'directed', [evidence('具体实施方式#1', '壳体1')]),
          ],
        }),
        figures: [figureOne({ relations: ['rel-1' as RelationId] })],
      },
      plan: undefined,
    })
    expect(relationOutsideFigure.rows[0]?.status).toBe('shown')

    const relationOnly = build([{ claimId: 'c1', feature: '没有部件名的特征' }], {
      pdir: baseDocument({
        components: [
          component('shell', '壳体', '1', [evidence('具体实施方式#1', '壳体1')]),
          component('spring', '弹簧', '2', [evidence('具体实施方式#1', '壳体1')]),
          component('sleeve', '限位套', '3', [evidence('具体实施方式#2', '限位套3')]),
        ],
        relations: [relation('rel-1', 'shell', 'spring', 'supports', 'directed', [evidence('具体实施方式#1', '壳体1')])],
      }),
    })
    expect(relationOnly.rows[0]?.status).toBe('pending_verification')

    const regionFilters = build([{ claimId: 'c1', feature: '壳体1支撑弹簧2' }], {
      customerFigureNumbers: [1],
      originalRegions: [
        { figureNumber: 2, region: { xMm: 0, yMm: 0, widthMm: 1, heightMm: 1 }, confirmed: true, sourceQuote: '其他图' },
        { figureNumber: 1, componentRef: 'shell', region: { xMm: 1, yMm: 1, widthMm: 2, heightMm: 2 }, confirmed: true, sourceQuote: '来图' },
        { figureNumber: 1, componentRef: '不存在', region: { xMm: 3, yMm: 3, widthMm: 1, heightMm: 1 }, confirmed: true, sourceQuote: '忽略' },
      ],
    })
    expect(regionFilters.rows[0]?.status).toBe('shown')
    expect(regionFilters.rows[0]?.originalRegions).toHaveLength(1)
    expect(regionFilters.rows[0]?.originalRegions?.[0]?.componentRef).toBe('shell')
  })

  it('keeps the matrix degraded when the case has no figures and leaves unmatched features unforced', () => {
    const figureless = baseDocument({ figures: [] })
    const matrix = build([
      { claimId: 'claim_1', feature: '采用铝合金材料制成' },
      { claimId: 'claim_2', feature: '壳体1支撑弹簧2' },
    ], { pdir: figureless, plan: undefined })
    expect(matrix.rows.map(row => row.status)).toEqual(['text_only', 'text_only'])
    expect(matrix.rows[1]?.figures).toEqual([])
    expect(matrix.degraded.some(reason => reason.includes('FigurePlan'))).toBe(true)
    expect(matrix.complete).toBe(false)

    const customerUnconfirmed = build([{ claimId: 'claim_1', feature: '采用塑料制成', figureNeeded: false }], {
      customerFigureNumbers: [1],
      originalRegions: [{ figureNumber: 1, region: { xMm: 0, yMm: 0, widthMm: 1, heightMm: 1 }, confirmed: false }],
    })
    expect(customerUnconfirmed.degraded).toContain('客户来图图 1 的原始区域尚未经人工确认')
    expect(customerUnconfirmed.degraded).toContain('客户来图图 1 的原始区域缺少来源说明')
    expect(customerUnconfirmed.complete).toBe(false)
    const customerMissing = build([{ claimId: 'claim_1', feature: '采用塑料制成', figureNeeded: false }], {
      customerFigureNumbers: [2],
    })
    expect(customerMissing.degraded).toContain('客户来图图 2 缺少原始区域')
    expect(customerMissing.complete).toBe(false)

    const emptyFeatures = build([])
    expect(emptyFeatures.rows).toEqual([])
    expect(emptyFeatures.complete).toBe(false)
    expect(emptyFeatures.summary).toContain('已图示 0')
  })
})
