import { describe, expect, it } from 'vitest'
import type {
  CaseId,
  Component,
  ComponentId,
  FigureId,
  Geometry,
  PdirGeometry,
  PdirSemantic,
  Relation,
  RelationId,
} from '@deepseek-ai/dsh-patent-core'
import {
  reviewFigureVersion,
  type VersionReviewSnapshot,
} from '../src/figure/version-review.ts'

const CASE_ID = 'case-e2' as CaseId
const FIGURE_ID = 'fig-1' as FigureId

function component(
  id: string,
  name: string,
  numeral: string | undefined,
  kind: Component['kind'] = 'structure',
  parent?: string,
): Component {
  return {
    id: id as ComponentId,
    name,
    ...(numeral === undefined ? {} : { numeral }),
    kind,
    ...(parent === undefined ? {} : { parent: parent as ComponentId }),
    evidence: [],
  }
}

function relation(
  id: string,
  source: string,
  target: string,
  kind: Relation['kind'] = 'supports',
  options: { direction?: Relation['direction']; label?: string } = {},
): Relation {
  return {
    id: id as RelationId,
    source: source as ComponentId,
    target: target as ComponentId,
    kind,
    direction: options.direction ?? 'directed',
    ...(options.label === undefined ? {} : { label: options.label }),
    evidence: [],
  }
}

function pdirOf(input: {
  components?: readonly Component[]
  relations?: readonly Relation[]
  payload?: PdirSemantic['figures'][number]['payload']
} = {}): PdirSemantic {
  return {
    document: {
      version: 1,
      caseId: CASE_ID,
      applicationType: 'utility_model',
      components: input.components ?? [
        component('shell', '壳体', '1'),
        component('spring', '弹簧', '2'),
      ],
      relations: input.relations ?? [
        relation('r1', 'shell', 'spring', 'supports'),
      ],
      sources: [],
    },
    figures: [{
      id: FIGURE_ID,
      number: 1,
      typeId: 'mechanical.section',
      views: [{
        id: 'view:fig-1' as never,
        kind: 'primary',
        name: 'A-A',
        evidence: [],
        projection: 'first-angle',
      }],
      components: (input.components ?? [component('shell', '壳体', '1'), component('spring', '弹簧', '2')])
        .map(item => item.id),
      relations: (input.relations ?? [relation('r1', 'shell', 'spring', 'supports')]).map(item => item.id),
      payload: input.payload ?? { version: 1, dot: 'digraph {}' },
      annotations: [],
      constraints: [],
      issues: [],
    }],
  }
}

function geometryOf(elements: readonly Geometry[]): PdirGeometry {
  return {
    version: 2,
    figureId: FIGURE_ID,
    widthMm: 100,
    heightMm: 80,
    elements,
    anchors: [],
  }
}

function element(id: string, overrides: Partial<Geometry> = {}): Geometry {
  return {
    id,
    owner: { kind: 'component', id: 'shell' as ComponentId },
    viewId: 'view:fig-1' as never,
    role: 'outline',
    shape: { kind: 'line', from: { xMm: 0, yMm: 0 }, to: { xMm: 10, yMm: 0 } },
    appearance: { stylePointer: '/lineWidthsMm/outline' },
    fill: 'none',
    lineStyle: 'solid',
    visibility: 'visible',
    ...overrides,
  }
}

function snapshot(pdir: PdirSemantic, geometry?: PdirGeometry, tag = 'a'): VersionReviewSnapshot {
  return {
    artifactRef: `drawing_artifact@${tag.repeat(64)}`,
    artifactDigest: tag.repeat(64),
    semanticDigest: tag === 'a' ? '1'.repeat(64) : '2'.repeat(64),
    pdir,
    ...(geometry === undefined ? {} : { geometry }),
    svgSha256: tag.repeat(64),
  }
}

const DISCLOSURE = {
  sourceRef: 'figure-sources/original.md',
  text: [
    '## 具体实施方式',
    '',
    '壳体1支撑弹簧2。',
    '',
    '限位套3套在弹簧2外侧。',
  ].join('\n'),
}

describe('E2 version review', () => {
  it('classifies reflow/layout shifts as layout-only without technical change', () => {
    const before = geometryOf([
      element('line-1'),
      element('label-1', {
        owner: { kind: 'annotation', id: 'ann-1' as never },
        role: 'numeral',
        shape: { kind: 'text', origin: { xMm: 4, yMm: 4 }, text: '1' },
        appearance: { stylePointer: '/fonts/numeralMm' },
        fill: 'solid',
        lineStyle: 'none',
        textAnchor: 'middle',
        textDirection: 'horizontal',
      }),
    ])
    const after = geometryOf([
      element('line-1', { shape: { kind: 'line', from: { xMm: 5, yMm: 6 }, to: { xMm: 15, yMm: 6 } } }),
      element('label-1', {
        owner: { kind: 'annotation', id: 'ann-1' as never },
        role: 'numeral',
        shape: { kind: 'text', origin: { xMm: 9, yMm: 10 }, text: '1' },
        appearance: { stylePointer: '/fonts/numeralMm' },
        fill: 'solid',
        lineStyle: 'none',
        textAnchor: 'middle',
        textDirection: 'horizontal',
      }),
      element('caption-1', {
        owner: { kind: 'annotation', id: 'ann-2' as never },
        role: 'caption',
        shape: { kind: 'text', origin: { xMm: 0, yMm: 70 }, text: '图1' },
        appearance: { stylePointer: '/fonts/captionMm' },
        fill: 'solid',
        lineStyle: 'none',
        textAnchor: 'middle',
        textDirection: 'horizontal',
      }),
    ])
    const result = reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: snapshot(pdirOf(), before, 'a'),
      current: snapshot(pdirOf(), after, 'b'),
    })
    expect(result.status).toBe('layout-only')
    expect(result.layoutOnly).toBe(true)
    expect(result.technicalChanged).toBe(false)
    expect(result.requiresProfessionalReview).toBe(false)
    expect(result.differences.map(diff => diff.category)).toEqual(['layout', 'layout', 'layout'])
    expect(result.differences.map(diff => diff.code).sort()).toEqual([
      'layout-element-added',
      'layout-shift',
      'layout-shift',
    ])
  })

  it('reports component, numeral, relation and geometry changes with original disclosure locations', () => {
    const beforePdir = pdirOf({
      relations: [
        relation('r1', 'shell', 'spring', 'supports'),
        relation('r6', 'shell', 'spring', 'adjacent'),
        relation('r7', 'shell', 'spring', 'supports'),
        relation('r8', 'shell', 'spring', 'supports', { label: '旧标签' }),
      ],
    })
    const afterPdir = pdirOf({
      components: [
        component('shell', '壳体', '10'),
        component('spring', '弹簧', '2', 'moving'),
        component('sleeve', '限位套', '3'),
        component('newpart', '新部件', '9'),
      ],
      relations: [
        relation('r1', 'spring', 'shell', 'supports'),
        relation('r2', 'spring', 'sleeve', 'adjacent'),
        relation('r3', 'shell', 'shell', 'contains', { direction: 'undirected', label: '包含' }),
        relation('r4', 'shell', 'spring', 'supports', { label: '支撑' }),
        relation('r5', 'shell', 'shell', 'contains'),
        relation('r6', 'shell', 'spring', 'connects'),
        relation('r7', 'shell', 'spring', 'supports', { direction: 'undirected' }),
        relation('r8', 'shell', 'spring', 'supports', { label: '新标签' }),
      ],
      payload: { version: 1, dot: 'digraph { changed }' },
    })
    const before = geometryOf([
      element('line-1'),
      element('circle-1', {
        shape: { kind: 'circle', center: { xMm: 5, yMm: 5 }, radiusMm: 2 },
      }),
      element('poly-1', {
        shape: {
          kind: 'polyline',
          points: [{ xMm: 0, yMm: 0 }, { xMm: 4, yMm: 0 }, { xMm: 4, yMm: 4 }],
          closed: false,
        },
      }),
      element('path-1', { shape: { kind: 'path', d: 'M 0 0 L 10 0 L 10 5' } }),
      element('raw-1', { shape: { kind: 'raw', svg: '<rect width="1" height="1"/>' } }),
      element('remove-line', {
        owner: { kind: 'figure', id: FIGURE_ID },
        role: 'decoration',
      }),
    ])
    const after = geometryOf([
      element('line-1', { shape: { kind: 'line', from: { xMm: 0, yMm: 0 }, to: { xMm: 20, yMm: 0 } } }),
      element('circle-1', {
        shape: { kind: 'circle', center: { xMm: 5, yMm: 5 }, radiusMm: 4 },
      }),
      element('poly-1', {
        shape: {
          kind: 'polyline',
          points: [{ xMm: 0, yMm: 0 }, { xMm: 8, yMm: 0 }, { xMm: 8, yMm: 4 }],
          closed: true,
        },
      }),
      element('path-1', { shape: { kind: 'path', d: 'M 0 0 L 20 0 L 20 5' } }),
      element('raw-1', { shape: { kind: 'raw', svg: '<rect width="2" height="1"/>' } }),
      element('new-line', {
        owner: { kind: 'figure', id: FIGURE_ID },
        role: 'decoration',
      }),
    ])
    const result = reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: snapshot(beforePdir, before, 'a'),
      current: snapshot(afterPdir, after, 'b'),
      originalDisclosure: DISCLOSURE,
    })
    expect(result.technicalChanged).toBe(true)
    expect(result.requiresProfessionalReview).toBe(true)
    expect(result.status).toBe('requires-professional-review')
    const byCode = new Map(result.differences.map(diff => [diff.code, diff]))
    expect(byCode.get('numeral-changed')).toMatchObject({ category: 'numerals', subjectKind: 'numeral' })
    expect(byCode.get('component-changed')).toMatchObject({ category: 'component-changed' })
    expect(byCode.get('component-added')).toMatchObject({ category: 'component-added' })
    const sleeveDiff = result.differences.find(diff => diff.code === 'component-added' && diff.subjectId === 'sleeve')!
    expect(sleeveDiff.originalDisclosure).toMatchObject({ found: true, paragraph: '具体实施方式#2' })
    const newPartDiff = result.differences.find(diff => diff.code === 'component-added' && diff.subjectId === 'newpart')!
    expect(newPartDiff.originalDisclosure).toMatchObject({ found: false })
    expect(newPartDiff.requiresProfessionalReview).toBe(true)
    expect(byCode.get('relation-added')).toMatchObject({ category: 'relation-added' })
    expect(byCode.get('relation-reversed')).toMatchObject({ category: 'relation-changed' })
    expect(byCode.get('relation-kind-changed')).toBeDefined()
    expect(byCode.get('relation-direction-changed')).toBeDefined()
    expect(byCode.get('relation-label-changed')).toBeDefined()
    expect(byCode.get('figure-payload-changed')).toMatchObject({ category: 'geometry-changed' })
    expect(result.differences.filter(diff => diff.code === 'geometry-element-changed')).toHaveLength(5)
    expect(result.differences.some(diff => diff.code === 'geometry-element-added')).toBe(true)
    expect(result.differences.some(diff => diff.code === 'geometry-element-removed')).toBe(true)
  })

  it('detects relation removal and relation endpoint changes without a label', () => {
    const before = pdirOf({
      relations: [
        relation('r1', 'shell', 'spring'),
        relation('r2', 'shell', 'spring'),
      ],
    })
    const after = pdirOf({
      relations: [
        relation('r2', 'spring', 'shell', 'connects'),
      ],
    })
    const result = reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: snapshot(before, geometryOf([element('line-1')]), 'a'),
      current: snapshot(after, geometryOf([element('line-1')]), 'b'),
      originalDisclosure: DISCLOSURE,
    })
    const codes = result.differences.map(diff => diff.code)
    expect(codes).toContain('relation-removed')
    expect(codes).toContain('relation-reversed')
    const endpointChanged = reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: snapshot(pdirOf({ relations: [relation('r1', 'shell', 'spring')] }), geometryOf([element('line-1')]), 'a'),
      current: snapshot(
        pdirOf({
          components: [
            component('shell', '壳体', '1'),
            component('spring', '弹簧', '2'),
            component('sleeve', '限位套', '3'),
          ],
          relations: [relation('r1', 'shell', 'sleeve')],
        }),
        geometryOf([element('line-1')]),
        'b',
      ),
      originalDisclosure: DISCLOSURE,
    })
    expect(endpointChanged.differences.some(diff => diff.code === 'relation-endpoints-changed')).toBe(true)
  })

  it('verifies claimed original quotes and marks fabricated later material as contradiction', () => {
    const pdir = pdirOf()
    const geometry = geometryOf([element('line-1')])
    const located = reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: snapshot(pdir, geometry, 'a'),
      current: snapshot(pdir, geometry, 'a'),
      originalDisclosure: DISCLOSURE,
      claimedOriginal: [{ subject: 'component', id: 'sleeve', quote: '限位套3套在弹簧2外侧' }],
    })
    expect(located.claimedOriginalFindings[0]).toMatchObject({
      status: 'located',
      location: { found: true, paragraph: '具体实施方式#2' },
    })
    expect(located.status).toBe('unchanged')

    const fabricated = reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: snapshot(pdir, geometry, 'a'),
      current: snapshot(pdir, geometry, 'a'),
      originalDisclosure: DISCLOSURE,
      claimedOriginal: [{ subject: 'component', id: 'newpart', quote: '新部件9是新增加的' }],
    })
    expect(fabricated.claimedOriginalFindings[0]).toMatchObject({ status: 'not-found' })
    expect(fabricated.status).toBe('contradiction')
    expect(fabricated.requiresProfessionalReview).toBe(true)

    const unverified = reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: snapshot(pdir, geometry, 'a'),
      current: snapshot(pdir, geometry, 'a'),
      claimedOriginal: [{ subject: 'relation', id: 'r1', quote: '壳体1支撑弹簧2' }],
    })
    expect(unverified.claimedOriginalFindings[0]).toMatchObject({ status: 'unverified' })
    expect(unverified.status).toBe('requires-professional-review')
  })

  it('separates receipt verification from digest binding and treats unverified receipts as unverified', () => {
    const pdir = pdirOf()
    const geometry = geometryOf([element('line-1')])
    const current = snapshot(pdir, geometry, 'b')
    const receiptRef = `figure_review@${'c'.repeat(64)}`
    const verifiedReceipt = (semanticDigest: string, artifactDigest: string) => ({
      receiptRef,
      verification: {
        receiptRef,
        scope: 'figure-delivery',
        issuer: 'host',
        decision: 'approved' as const,
        semanticDigest,
        artifactDigest,
      },
    })
    const valid = reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: current,
      current,
      previousReceipt: verifiedReceipt(current.semanticDigest, current.artifactDigest),
    })
    expect(valid.previousReceipt).toMatchObject({ status: 'verified', verified: true, boundToCurrent: true })

    const forged = reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: current,
      current,
      previousReceipt: {
        receiptRef,
        semanticDigest: current.semanticDigest,
        artifactDigest: current.artifactDigest,
      },
    })
    expect(forged.previousReceipt).toMatchObject({ status: 'unverified', verified: false, boundToCurrent: false })

    const unbound = reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: current,
      current,
      previousReceipt: { receiptRef },
    })
    expect(unbound.previousReceipt).toMatchObject({ status: 'unverified', verified: false, boundToCurrent: false })

    const rejected = reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: current,
      current,
      previousReceipt: {
        receiptRef,
        verification: {
          receiptRef,
          scope: 'figure-semantic',
          issuer: 'host',
          decision: 'rejected',
          semanticDigest: current.semanticDigest,
        },
      },
    })
    expect(rejected.previousReceipt).toMatchObject({ status: 'unverified', verified: false })

    const staleSemantic = reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: snapshot(pdir, geometry, 'a'),
      current,
      previousReceipt: verifiedReceipt('1'.repeat(64), current.artifactDigest),
    })
    expect(staleSemantic.previousReceipt).toMatchObject({ status: 'stale', verified: true, boundToCurrent: false })
    const staleArtifact = reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: snapshot(pdir, geometry, 'a'),
      current,
      previousReceipt: verifiedReceipt(current.semanticDigest, 'a'.repeat(64)),
    })
    expect(staleArtifact.previousReceipt?.status).toBe('stale')

    const artifactOnly = reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: current,
      current,
      previousReceipt: {
        receiptRef,
        verification: {
          receiptRef,
          scope: 'figure-delivery',
          issuer: 'host',
          decision: 'approved',
          artifactDigest: current.artifactDigest,
        },
      },
    })
    expect(artifactOnly.previousReceipt).toMatchObject({
      status: 'verified',
      verified: true,
      boundToCurrent: true,
    })

    const noBinding = reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: current,
      current,
      previousReceipt: {
        receiptRef,
        verification: {
          receiptRef,
          scope: 'figure-delivery',
          issuer: 'host',
          decision: 'approved',
        },
      },
    })
    expect(noBinding.previousReceipt).toMatchObject({
      status: 'stale',
      verified: true,
      boundToCurrent: false,
    })
  })

  it('reports every PDIR figure/component/geometry field change and flags unclassified digest drift', () => {
    const basePdir = pdirOf()
    const geometry = geometryOf([element('line-1')])
    const review = (mutated: PdirSemantic, afterGeometry = geometry, textMatch = false) => reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: snapshot(basePdir, geometry, 'a'),
      current: snapshot(mutated, afterGeometry, textMatch ? 'a' : 'b'),
    })
    const withFigure = (overrides: Partial<PdirSemantic['figures'][number]>): PdirSemantic => ({
      ...basePdir,
      figures: [{ ...basePdir.figures[0]!, ...overrides }],
    })
    const withComponent = (overrides: Partial<PdirSemantic['document']['components'][number]>): PdirSemantic => ({
      ...basePdir,
      document: {
        ...basePdir.document,
        components: [{
          ...basePdir.document.components[0]!,
          ...overrides,
        }, ...basePdir.document.components.slice(1)],
      },
    })
    const cases = [
      ['figure-type-changed', review(withFigure({ typeId: 'template.generic' }))],
      ['figure-views-changed', review(withFigure({
        views: [{ ...basePdir.figures[0]!.views[0]!, scale: 2 }],
      }))],
      ['figure-annotations-changed', review(withFigure({
        annotations: [{
          id: 'ann-1' as never,
          groupId: 'group-1' as never,
          kind: 'text' as const,
          target: { kind: 'figure' as const, figureId: FIGURE_ID },
          text: '说明',
          evidence: [],
        }],
      }))],
      ['figure-constraints-changed', review(withFigure({
        constraints: [{
          id: 'c-1',
          kind: 'parallel' as const,
          subjects: ['shell' as never],
          enforcement: 'check-only' as const,
        }],
      }))],
      ['figure-issues-changed', review(withFigure({
        issues: [{ code: 'not-assessed' as const, message: '未评估', severity: 'advisory' as const }],
      }))],
      ['figure-components-changed', review(withFigure({ components: ['shell' as never] }))],
      ['figure-relations-changed', review(withFigure({ relations: [] }))],
      ['figure-content-changed', review(withFigure({
        content: { content: 'structure', source: 'vector', purpose: '附图1' },
      }))],
      ['component-evidence-changed', review(withComponent({
        evidence: [{
          source: 'specification' as const,
          paragraph: '[0001]',
          quote: '壳体',
          documentDigest: 'a'.repeat(64),
          sourceContent: { ref: 'spec.md', sha256: 'b'.repeat(64), mediaType: 'text/plain' as const },
        }],
      }))],
      ['figure-number-changed', review(withFigure({ number: 2 }))],
      ['figure-canvas-changed', review(basePdir, { ...geometry, widthMm: 120 })],
      ['figure-anchors-changed', review(basePdir, {
        ...geometry,
        anchors: [{
          id: 'anchor-1' as never,
          viewId: 'view:fig-1' as never,
          componentId: 'shell' as never,
          point: { xMm: 1, yMm: 2 },
          visibility: 'visible' as const,
          source: 'auto' as const,
        }],
      })],
      ['geometry-element-ownership-changed', review(basePdir, geometryOf([
        element('line-1', { viewId: 'view:fig-2' as never }),
      ]))],
      ['geometry-element-ownership-changed', review(basePdir, geometryOf([
        element('line-1', { hatchGroup: 9 }),
      ]))],
    ] as const
    for (const [code, result] of cases) {
      expect(result.differences.map(diff => diff.code), code).toContain(code)
      expect(result.technicalChanged, code).toBe(true)
      expect(result.requiresProfessionalReview, code).toBe(true)
      expect(result.status, code).not.toBe('unchanged')
    }
    const drifted = reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: snapshot(basePdir, geometry, 'a'),
      current: snapshot(basePdir, geometry, 'b'),
    })
    expect(drifted.differences.map(diff => diff.code)).toEqual(['unclassified-semantic-change'])
    expect(drifted.status).toBe('requires-professional-review')
    expect(drifted.layoutOnly).toBe(false)
    const equivalent = review(basePdir, geometry, true)
    expect(equivalent.status).toBe('unchanged')
    expect(equivalent.technicalChanged).toBe(false)
    expect(equivalent.differences).toEqual([])
  })

  it('covers snapshots without optional fields, nameless components, relation labels and missing figures', () => {
    const beforePdir = pdirOf({
      components: [
        component('shell', '壳体', undefined),
        component('removed', '', undefined),
        component('before5', '旧号', '5'),
        component('names', '旧名', '1'),
        component('emptyName', '', '1'),
      ],
      relations: [
        relation('r1', 'shell', 'before5', 'supports'),
        relation('r-empty', 'missing-a', 'missing-b'),
      ],
    })
    const afterPdir = pdirOf({
      components: [
        component('shell', '壳体', '2'),
        component('added', '', undefined),
        component('before5', '新号', undefined),
        component('names', '新名', '1'),
        component('emptyName', '', '2'),
      ],
      relations: [
        relation('r1', 'shell', 'before5', 'supports'),
        relation('r-added', 'shell', 'added', 'supports', { label: '壳体1支撑弹簧2' }),
        relation('r-added2', 'added', 'shell', 'adjacent'),
        relation('r-orphan', 'missing-a', 'missing-b'),
        relation('r-empty', 'missing-a', 'missing-b'),
      ],
      payload: { version: 1, dot: 'digraph { changed }' },
    })
    const beforeGeometry = geometryOf([
      element('legacy', { fill: undefined as never, lineStyle: undefined as never, visibility: undefined as never }),
      element('empty-poly', { shape: { kind: 'polyline', points: [], closed: false } }),
      element('empty-path', { shape: { kind: 'path', d: 'Z' } }),
      element('presentation', {
        owner: { kind: 'annotation', id: 'ann' as never },
        role: 'numeral',
        shape: { kind: 'text', origin: { xMm: 0, yMm: 0 }, text: '1' },
        textAnchor: 'middle',
        textDirection: 'horizontal',
      }),
    ])
    const afterGeometry = geometryOf([
      element('legacy', { fill: undefined as never, lineStyle: undefined as never, visibility: undefined as never }),
      element('empty-poly', { shape: { kind: 'polyline', points: [], closed: false } }),
      element('empty-path', { shape: { kind: 'path', d: 'M' } }),
    ])
    const beforeSnapshot: VersionReviewSnapshot = {
      artifactDigest: 'a'.repeat(64),
      semanticDigest: '1'.repeat(64),
      pdir: {
        ...beforePdir,
        figures: [beforePdir.figures[0]!, { ...beforePdir.figures[0]!, id: 'fig-2' as FigureId, number: 2 }],
      },
      geometry: {
        ...beforeGeometry,
        elements: [...beforeGeometry.elements],
        anchors: [],
      },
    }
    const afterSnapshot: VersionReviewSnapshot = {
      artifactDigest: 'b'.repeat(64),
      semanticDigest: '2'.repeat(64),
      pdir: {
        ...afterPdir,
        figures: [afterPdir.figures[0]!, { ...afterPdir.figures[0]!, id: 'fig-3' as FigureId, number: 3 }],
      },
      geometry: {
        ...afterGeometry,
        elements: [...afterGeometry.elements],
        anchors: [],
      },
    }
    const result = reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: beforeSnapshot,
      current: afterSnapshot,
      originalDisclosure: DISCLOSURE,
      claimedOriginal: [
        { subject: 'component', id: 'heading', quote: '具体实施方式' },
        { subject: 'component', id: 'blank', quote: '   ' },
      ],
    })
    expect(result.original.artifactRef).toBeUndefined()
    expect(result.original.svgSha256).toBeUndefined()
    expect(result.current.artifactRef).toBeUndefined()
    const codes = result.differences.map(diff => diff.code)
    expect(codes).toContain('component-added')
    expect(codes).toContain('component-removed')
    expect(codes).toContain('numeral-changed')
    expect(codes).toContain('component-changed')
    expect(codes).toContain('relation-added')
    expect(codes).toContain('layout-element-removed')
    expect(codes).toContain('geometry-element-changed')
    expect(result.claimedOriginalFindings.find(finding => finding.id === 'heading')?.location).toMatchObject({
      found: true,
      sourceRef: DISCLOSURE.sourceRef,
    })
    expect(result.claimedOriginalFindings.find(finding => finding.id === 'blank')?.status).toBe('not-found')

    const noDisclosure = reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: snapshot(pdirOf(), geometryOf([element('line-1')]), 'a'),
      current: snapshot(
        pdirOf({
          components: [
            component('shell', '壳体', '1'),
            component('spring', '弹簧', '2'),
            component('extra', '新增', '9'),
          ],
          relations: [
            relation('r1', 'shell', 'spring', 'supports'),
            relation('r-new', 'shell', 'extra', 'supports'),
          ],
        }),
        geometryOf([element('line-1')]),
        'b',
      ),
      claimedOriginal: [],
    })
    expect(noDisclosure.differences.every(diff =>
      diff.category === 'component-added' || diff.category === 'relation-added'
        ? diff.originalDisclosure?.found === false
        : true)).toBe(true)

    const artifactOnlyDiff = reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: snapshot(pdirOf(), undefined, 'a'),
      current: {
        artifactDigest: 'c'.repeat(64),
        semanticDigest: '1'.repeat(64),
        pdir: pdirOf(),
      },
    })
    expect(artifactOnlyDiff.differences[0]).toMatchObject({ code: 'geometry-unavailable' })

    const labelLocation = reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: snapshot(pdirOf(), geometryOf([element('line-1')]), 'a'),
      current: snapshot(
        pdirOf({
          components: [
            component('shell', '壳体', '1'),
            component('spring', '弹簧', '2'),
            component('extra', '新增', '9'),
          ],
          relations: [
            relation('r1', 'shell', 'spring', 'supports'),
            relation('r-new', 'shell', 'extra', 'supports', { label: '壳体1支撑弹簧2' }),
          ],
        }),
        geometryOf([element('line-1')]),
        'b',
      ),
      originalDisclosure: DISCLOSURE,
    })
    expect(labelLocation.differences.find(diff => diff.code === 'relation-added')?.originalDisclosure)
      .toMatchObject({ found: true, paragraph: '具体实施方式#1' })

    const removedGeometry = reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: snapshot(pdirOf(), geometryOf([
        element('line-1'),
        element('label-1', {
          owner: { kind: 'annotation', id: 'ann-1' as never },
          role: 'numeral',
        }),
      ]), 'a'),
      current: snapshot(pdirOf(), geometryOf([element('line-1')]), 'b'),
    })
    expect(removedGeometry.differences.some(diff => diff.code === 'layout-element-removed')).toBe(true)
  })

  it('records ownership changes when view ids are absent on both sides', () => {
    const before = geometryOf([
      element('line-1', { viewId: undefined as never }),
    ])
    const after = geometryOf([
      element('line-1', { viewId: undefined as never, hatchGroup: 9 }),
    ])
    const result = reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: snapshot(pdirOf(), before, 'a'),
      current: snapshot(pdirOf(), after, 'b'),
    })
    expect(result.differences).toEqual([
      expect.objectContaining({
        code: 'geometry-element-ownership-changed',
        originalValue: '|',
        currentValue: '|9',
      }),
    ])
  })

  it('does not claim layout-only when geometry is unavailable, and reports unchanged cases', () => {
    const unavailable = reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: snapshot(pdirOf(), undefined, 'a'),
      current: snapshot(pdirOf(), undefined, 'b'),
    })
    expect(unavailable.differences).toEqual([
      expect.objectContaining({ code: 'geometry-unavailable', requiresProfessionalReview: true }),
    ])
    expect(unavailable.technicalChanged).toBe(true)

    const identical = reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: snapshot(pdirOf(), geometryOf([element('line-1')]), 'a'),
      current: snapshot(pdirOf(), geometryOf([element('line-1')]), 'a'),
    })
    const identicalWithoutGeometry = reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: snapshot(pdirOf(), undefined, 'a'),
      current: snapshot(pdirOf(), undefined, 'a'),
    })
    expect(identicalWithoutGeometry.differences).toEqual([])
    expect(identical.differences).toEqual([])
    expect(identical.status).toBe('unchanged')
    expect(identical.summary).toContain('无差异')
  })

  it('treats a fill-rule change on a compound path as a technical geometry change', () => {
    const solid = {
      role: 'hatch' as const,
      shape: {
        kind: 'path' as const,
        d: 'M 0 0 L 20 0 L 20 20 L 0 20 Z M 6 6 L 14 6 L 14 14 L 6 14 Z',
      },
      fill: 'solid' as const,
      lineStyle: 'none' as const,
    }
    const result = reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: snapshot(pdirOf(), geometryOf([element('solid-fill', solid)]), 'a'),
      current: snapshot(pdirOf(), geometryOf([element('solid-fill', { ...solid, fillRule: 'evenodd' })]), 'b'),
    })
    expect(result.technicalChanged).toBe(true)
    expect(result.differences).toEqual([
      expect.objectContaining({ code: 'geometry-element-changed', subjectId: 'solid-fill' }),
    ])
  })

  it('detects rotation, polyline/path shape changes and raw dimension changes while ignoring pure translation', () => {
    const rotatedLine = reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: snapshot(pdirOf(), geometryOf([
        element('line-1', { shape: { kind: 'line', from: { xMm: 0, yMm: 0 }, to: { xMm: 10, yMm: 0 } } }),
      ]), 'a'),
      current: snapshot(pdirOf(), geometryOf([
        element('line-1', { shape: { kind: 'line', from: { xMm: 0, yMm: 0 }, to: { xMm: 0, yMm: 10 } } }),
      ]), 'b'),
    })
    expect(rotatedLine.technicalChanged).toBe(true)
    expect(rotatedLine.differences.some(diff => diff.code === 'geometry-element-changed')).toBe(true)

    const translated = reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: snapshot(pdirOf(), geometryOf([
        element('poly-1', {
          shape: { kind: 'polyline', points: [{ xMm: 0, yMm: 0 }, { xMm: 4, yMm: 0 }, { xMm: 4, yMm: 4 }], closed: false },
        }),
        element('path-1', { shape: { kind: 'path', d: 'M 0 0 L 10 0 L 10 5' } }),
        element('raw-1', {
          owner: { kind: 'figure', id: FIGURE_ID },
          role: 'decoration',
          shape: { kind: 'raw', svg: '<rect x="1" y="2" width="3" height="4"/>' },
        }),
        element('raw-2', {
          owner: { kind: 'figure', id: FIGURE_ID },
          role: 'decoration',
          shape: { kind: 'raw', svg: '<path d="M 0 0 L 10 0"/>' },
        }),
        element('raw-3', {
          owner: { kind: 'figure', id: FIGURE_ID },
          role: 'decoration',
          shape: { kind: 'raw', svg: "<path d='M 0 5 L 10 5'/>" },
        }),
      ]), 'a'),
      current: snapshot(pdirOf(), geometryOf([
        element('poly-1', {
          shape: { kind: 'polyline', points: [{ xMm: 10, yMm: 10 }, { xMm: 14, yMm: 10 }, { xMm: 14, yMm: 14 }], closed: false },
        }),
        element('path-1', { shape: { kind: 'path', d: 'M 10 10 L 20 10 L 20 15' } }),
        element('raw-1', {
          owner: { kind: 'figure', id: FIGURE_ID },
          role: 'decoration',
          shape: { kind: 'raw', svg: '<rect x="9" y="8" width="3" height="4"/>' },
        }),
        element('raw-2', {
          owner: { kind: 'figure', id: FIGURE_ID },
          role: 'decoration',
          shape: { kind: 'raw', svg: '<path d="M 4 6 L 14 6"/>' },
        }),
        element('raw-3', {
          owner: { kind: 'figure', id: FIGURE_ID },
          role: 'decoration',
          shape: { kind: 'raw', svg: "<path d='M 9 9 L 19 9'/>" },
        }),
      ]), 'b'),
    })
    expect(translated.technicalChanged).toBe(false)
    expect(translated.layoutOnly).toBe(true)

    const shaped = reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: snapshot(pdirOf(), geometryOf([
        element('poly-1', {
          shape: { kind: 'polyline', points: [{ xMm: 0, yMm: 0 }, { xMm: 4, yMm: 0 }, { xMm: 4, yMm: 4 }], closed: false },
        }),
        element('path-1', { shape: { kind: 'path', d: 'M 0 0 L 10 0 L 10 5' } }),
      ]), 'a'),
      current: snapshot(pdirOf(), geometryOf([
        element('poly-1', {
          shape: { kind: 'polyline', points: [{ xMm: 0, yMm: 0 }, { xMm: 4, yMm: 4 }, { xMm: 4, yMm: 0 }], closed: false },
        }),
        element('path-1', { shape: { kind: 'path', d: 'M 0 0 L 10 5 L 10 0' } }),
      ]), 'b'),
    })
    expect(shaped.technicalChanged).toBe(true)
    expect(shaped.differences.filter(diff => diff.code === 'geometry-element-changed')).toHaveLength(2)

    const numeralOnly = reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: snapshot(pdirOf(), geometryOf([element('line-1')]), 'a'),
      current: snapshot(pdirOf({
        components: [component('shell', '壳体', '10'), component('spring', '弹簧', '2')],
      }), geometryOf([element('line-1')]), 'b'),
    })
    expect(numeralOnly.technicalChanged).toBe(true)
    expect(numeralOnly.layoutOnly).toBe(false)
    expect(numeralOnly.requiresProfessionalReview).toBe(true)
    expect(numeralOnly.status).toBe('requires-professional-review')

    const invalidPath = reviewFigureVersion({
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      original: snapshot(pdirOf(), geometryOf([
        element('path-1', { shape: { kind: 'path', d: 'M 0 0 X 1 1' } }),
      ]), 'a'),
      current: snapshot(pdirOf(), geometryOf([
        element('path-1', { shape: { kind: 'path', d: 'M 0 0 X 1 1' } }),
      ]), 'a'),
    })
    expect(invalidPath.technicalChanged).toBe(false)
    expect(invalidPath.differences).toEqual([])
    expect(invalidPath.status).toBe('unchanged')
  })
})
