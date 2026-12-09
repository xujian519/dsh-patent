import { describe, expect, it } from 'vitest'
import type {
  AnchorId,
  Annotation,
  AnnotationId,
  ComponentId,
  FigureId,
  FigureTypePayload,
  PdirFigure,
  PdirGeometry,
  PdirSemantic,
  ViewId,
} from '@deepseek-ai/dsh-patent-core'
import {
  buildAnalysisComparison,
  buildAnnotationCheck,
} from '../src/figure/annotation-check.ts'
import {
  assertGeometryMatchesPdir,
  parsePdirGeometryJson,
  PdirGeometryError,
} from '../src/figure/pdir/geometry.ts'

const FIGURE_ID = 'fig-1' as FigureId
const VIEW_ID = 'view-1' as ViewId
const COMPONENT_ID = 'c1' as ComponentId
const ANNOTATION_ID = 'ann-1' as AnnotationId

const payload: FigureTypePayload = { version: 1, dot: 'digraph { c1 }' }

function figure(annotations: readonly Annotation[]): PdirFigure {
  return {
    id: FIGURE_ID,
    number: 1,
    typeId: 'dot.raw',
    views: [{ id: VIEW_ID, kind: 'primary', projection: 'first-angle', evidence: [] }],
    components: [COMPONENT_ID],
    relations: [],
    payload,
    annotations,
    constraints: [],
    issues: [],
  }
}

function pdir(annotations: readonly Annotation[]): PdirSemantic {
  return {
    document: {
      version: 1,
      caseId: 'case-1' as never,
      applicationType: 'invention',
      components: [{ id: COMPONENT_ID, name: '壳体', numeral: '1', kind: 'structure', evidence: [] }],
      relations: [],
      sources: [],
    },
    figures: [figure(annotations)],
  }
}

function geometry(elements: PdirGeometry['elements'], anchors: PdirGeometry['anchors'] = []): PdirGeometry {
  return { figureId: FIGURE_ID, widthMm: 100, heightMm: 100, elements, anchors }
}

function numeralAnnotation(target: Annotation['target']): Annotation {
  return {
    id: ANNOTATION_ID,
    groupId: 'group-1' as never,
    kind: 'numeral',
    target,
    text: '1',
    evidence: [],
  }
}

function textElement(ownerId: string, text: string): PdirGeometry['elements'][number] {
  return {
    id: 'geom:text:1',
    owner: { kind: 'annotation', id: ownerId as never },
    role: 'numeral',
    shape: { kind: 'text', origin: { xMm: 10, yMm: 15 }, text },
    appearance: { stylePointer: '#/text' },
  }
}

function leaderElement(ownerId: string, x: number, y: number): PdirGeometry['elements'][number] {
  return {
    id: 'geom:leader:1',
    owner: { kind: 'annotation', id: ownerId as never },
    viewId: VIEW_ID,
    role: 'leader',
    shape: { kind: 'line', from: { xMm: x, yMm: y }, to: { xMm: 30, yMm: 30 } },
    appearance: { stylePointer: '#/line' },
  }
}

const componentOutline: PdirGeometry['elements'][number] = {
  id: 'geom:outline:1',
  owner: { kind: 'component', id: COMPONENT_ID },
  viewId: VIEW_ID,
  role: 'outline',
  shape: {
    kind: 'polyline',
    points: [
      { xMm: 0, yMm: 0 },
      { xMm: 20, yMm: 0 },
      { xMm: 20, yMm: 20 },
      { xMm: 0, yMm: 20 },
    ],
    closed: true,
  },
  appearance: { stylePointer: '#/outline' },
}

describe('PDIR-G parsing', () => {
  it('round-trips a valid geometry document', () => {
    const text = JSON.stringify(geometry([textElement('ann-1', '1')]))
    const parsed = parsePdirGeometryJson(text)
    expect(parsed.figureId).toBe(FIGURE_ID)
    expect(parsed.elements).toHaveLength(1)
  })

  it('rejects malformed JSON, non-objects and bad shapes', () => {
    expect(() => parsePdirGeometryJson('{')).toThrow(PdirGeometryError)
    expect(() => parsePdirGeometryJson('[]')).toThrow(/JSON 对象/)
    expect(() => parsePdirGeometryJson(JSON.stringify({ ...geometry([]), widthMm: 0 })))
      .toThrow(/widthMm/)
    expect(() => parsePdirGeometryJson(JSON.stringify({
      ...geometry([]),
      elements: [{ ...textElement('ann-1', '1'), shape: { kind: 'text', origin: { xMm: 0, yMm: 0 } } }],
    }))).toThrow(/shape\.text/)
  })

  it('rejects duplicate element ids and anchor triples', () => {
    const element = textElement('ann-1', '1')
    expect(() => parsePdirGeometryJson(JSON.stringify(geometry([element, element]))))
      .toThrow(/重复/)
    const anchor = {
      id: 'a1' as AnchorId,
      viewId: VIEW_ID,
      componentId: COMPONENT_ID,
      point: { xMm: 1, yMm: 1 },
      visibility: 'visible' as const,
      source: 'auto' as const,
    }
    expect(() => parsePdirGeometryJson(JSON.stringify(geometry([], [anchor, anchor]))))
      .toThrow(/三元组重复/)
  })

  it('rejects references outside the figure', () => {
    const pdirValue = pdir([])
    expect(() => { assertGeometryMatchesPdir(geometry([], []), pdirValue, 'other') })
      .toThrow(/figureId/)
    const foreign: PdirGeometry = {
      ...geometry([{
        ...componentOutline,
        owner: { kind: 'component', id: 'missing' as never },
      }]),
    }
    expect(() => { assertGeometryMatchesPdir(foreign, pdirValue, FIGURE_ID) })
      .toThrow(/不在本图登记/)
  })
})

describe('annotation geometry check', () => {
  it('passes a figure-target numeral whose rendered text matches', () => {
    const annotations = [numeralAnnotation({ kind: 'figure', figureId: FIGURE_ID })]
    const report = buildAnnotationCheck({
      pdir: pdir(annotations),
      figureId: FIGURE_ID,
      geometry: geometry([textElement('ann-1', '1')]),
    })
    expect(report.status).toBe('passed')
    expect(report.annotations).toEqual([expect.objectContaining({
      annotationId: ANNOTATION_ID,
      numeral: '1',
      targetOwnership: 'not_applicable',
      targetVisibility: 'not_applicable',
      status: 'passed',
    })])
  })

  it('fails when the rendered text differs or is missing', () => {
    const annotations = [numeralAnnotation({ kind: 'figure', figureId: FIGURE_ID })]
    const mismatch = buildAnnotationCheck({
      pdir: pdir(annotations),
      figureId: FIGURE_ID,
      geometry: geometry([textElement('ann-1', '2')]),
    })
    expect(mismatch.status).toBe('failed')
    expect(mismatch.findings[0]?.check).toBe('annotation-text-mismatch')

    const missing = buildAnnotationCheck({
      pdir: pdir(annotations),
      figureId: FIGURE_ID,
      geometry: geometry([leaderElement('ann-1', 5, 5)]),
    })
    expect(missing.status).toBe('failed')
    expect(missing.findings[0]?.check).toBe('annotation-text-missing')
  })

  it('reports not_assessed when the annotation has no geometry', () => {
    const annotations = [numeralAnnotation({ kind: 'figure', figureId: FIGURE_ID })]
    const report = buildAnnotationCheck({
      pdir: pdir(annotations),
      figureId: FIGURE_ID,
      geometry: geometry([]),
    })
    expect(report.status).toBe('not_assessed')
    expect(report.assessmentIssues[0]?.code).toBe('annotation-geometry-missing')
  })

  it('checks a component-target leader against its anchor and visibility', () => {
    const annotations = [numeralAnnotation({
      kind: 'component',
      viewId: VIEW_ID,
      componentId: COMPONENT_ID,
      anchorId: 'a1' as never,
    })]
    const anchors = [{
      id: 'a1' as AnchorId,
      viewId: VIEW_ID,
      componentId: COMPONENT_ID,
      point: { xMm: 5, yMm: 5 },
      visibility: 'visible' as const,
      source: 'auto' as const,
    }]
    const report = buildAnnotationCheck({
      pdir: pdir(annotations),
      figureId: FIGURE_ID,
      geometry: geometry([textElement('ann-1', '1'), leaderElement('ann-1', 5, 5), componentOutline], anchors),
    })
    expect(report.status).toBe('passed')
    expect(report.annotations?.[0]).toEqual(expect.objectContaining({
      targetOwnership: 'passed',
      targetVisibility: 'visible',
      anchorSource: 'auto',
    }))
  })

  it('fails an occluded anchor and a leader outside the component', () => {
    const annotations = [numeralAnnotation({
      kind: 'component',
      viewId: VIEW_ID,
      componentId: COMPONENT_ID,
      anchorId: 'a1' as never,
    })]
    const anchors = [{
      id: 'a1' as AnchorId,
      viewId: VIEW_ID,
      componentId: COMPONENT_ID,
      point: { xMm: 5, yMm: 5 },
      visibility: 'occluded' as const,
      source: 'auto' as const,
    }]
    const occluded = buildAnnotationCheck({
      pdir: pdir(annotations),
      figureId: FIGURE_ID,
      geometry: geometry([textElement('ann-1', '1'), leaderElement('ann-1', 5, 5), componentOutline], anchors),
    })
    expect(occluded.status).toBe('failed')
    expect(occluded.findings[0]?.check).toBe('leader-target-not-visible')

    const implicit = buildAnnotationCheck({
      pdir: pdir([numeralAnnotation({ kind: 'component', viewId: VIEW_ID, componentId: COMPONENT_ID })]),
      figureId: FIGURE_ID,
      geometry: geometry([textElement('ann-1', '1'), leaderElement('ann-1', 5, 5), componentOutline], anchors),
    })
    expect(implicit.status).toBe('failed')
    expect(implicit.findings[0]?.check).toBe('leader-target-not-visible')
    expect(implicit.annotations?.[0]?.targetVisibility).toBe('occluded')

    const outside = buildAnnotationCheck({
      pdir: pdir(annotations),
      figureId: FIGURE_ID,
      geometry: geometry([textElement('ann-1', '1'), leaderElement('ann-1', 50, 50), componentOutline], anchors),
    })
    expect(outside.status).toBe('failed')
    expect(outside.findings.map(finding => finding.check)).toContain('leader-target-mismatch')
  })

  it('fails a declared anchor that is absent from the geometry', () => {
    const annotations = [numeralAnnotation({
      kind: 'component',
      viewId: VIEW_ID,
      componentId: COMPONENT_ID,
      anchorId: 'missing' as never,
    })]
    const report = buildAnnotationCheck({
      pdir: pdir(annotations),
      figureId: FIGURE_ID,
      geometry: geometry([textElement('ann-1', '1'), componentOutline]),
    })
    expect(report.status).toBe('failed')
    expect(report.findings[0]?.check).toBe('annotation-anchor-missing')
  })

  it('returns not_applicable when the figure has no annotations', () => {
    const report = buildAnnotationCheck({
      pdir: pdir([]),
      figureId: FIGURE_ID,
      geometry: geometry([]),
    })
    expect(report.status).toBe('not_applicable')
    expect(report.annotations).toEqual([])
  })
})

describe('analysis comparison', () => {
  it('passes when expected and rendered numerals match', () => {
    const report = buildAnalysisComparison({
      pdir: pdir([]),
      figureId: FIGURE_ID,
      geometry: geometry([textElement('ann-1', '1')]),
    })
    expect(report.status).toBe('passed')
    expect(report.findings).toEqual([])
  })

  it('reports missing and unexpected marks', () => {
    const missing = buildAnalysisComparison({
      pdir: pdir([]),
      figureId: FIGURE_ID,
      geometry: geometry([]),
    })
    expect(missing.status).toBe('failed')
    expect(missing.findings[0]?.check).toBe('missing-mark')

    const unexpected = buildAnalysisComparison({
      pdir: pdir([]),
      figureId: FIGURE_ID,
      geometry: geometry([textElement('ann-1', '1'), textElement('ann-2', '2')]),
    })
    expect(unexpected.findings.map(finding => finding.check)).toContain('unexpected-mark')
  })

  it('does not treat two empty sides as a pass', () => {
    const base = pdir([])
    const { numeral: _numeral, ...component } = base.document.components[0]!
    const emptyPdir: PdirSemantic = {
      ...base,
      document: { ...base.document, components: [component] },
    }
    const report = buildAnalysisComparison({
      pdir: emptyPdir,
      figureId: FIGURE_ID,
      geometry: geometry([]),
    })
    expect(report.status).toBe('not_assessed')
  })
  it('checks a relation- or view-target annotation without component ownership', () => {
    for (const target of [
      { kind: 'relation' as const, viewId: VIEW_ID, relationId: 'r1' as never },
      { kind: 'view' as const, viewId: VIEW_ID },
    ]) {
      const annotations = [numeralAnnotation(target)]
      const report = buildAnnotationCheck({
        pdir: pdir(annotations),
        figureId: FIGURE_ID,
        geometry: geometry([{ ...textElement('ann-1', '1'), viewId: VIEW_ID }]),
      })
      expect(report.status).toBe('passed')
      expect(report.annotations?.[0]).toEqual(expect.objectContaining({
        viewId: VIEW_ID,
        targetOwnership: 'not_applicable',
        targetVisibility: 'not_applicable',
      }))
    }
  })

  it('falls back to the target component numeral when the annotation has no text', () => {
    const { text: _text, ...annotation } = numeralAnnotation({
      kind: 'component',
      viewId: VIEW_ID,
      componentId: COMPONENT_ID,
    })
    const report = buildAnnotationCheck({
      pdir: pdir([annotation]),
      figureId: FIGURE_ID,
      geometry: geometry([{ ...textElement('ann-1', '1'), viewId: VIEW_ID }]),
    })
    expect(report.status).toBe('passed')
    expect(report.annotations?.[0]?.numeral).toBe('1')
  })

  it('marks a component-target annotation without geometry as not_assessed', () => {
    const annotations = [numeralAnnotation({
      kind: 'component',
      viewId: VIEW_ID,
      componentId: COMPONENT_ID,
    })]
    const report = buildAnnotationCheck({
      pdir: pdir(annotations),
      figureId: FIGURE_ID,
      geometry: geometry([]),
    })
    expect(report.status).toBe('not_assessed')
    expect(report.annotations?.[0]).toEqual(expect.objectContaining({
      targetOwnership: 'not_assessed',
      targetVisibility: 'not_assessed',
    }))
  })

  it('reports an unassessed anchor visibility and an invalid leader shape', () => {
    const annotations = [numeralAnnotation({
      kind: 'component',
      viewId: VIEW_ID,
      componentId: COMPONENT_ID,
      anchorId: 'a1' as never,
    })]
    const anchors = [{
      id: 'a1' as AnchorId,
      viewId: VIEW_ID,
      componentId: COMPONENT_ID,
      point: { xMm: 5, yMm: 5 },
      visibility: 'not_assessed' as const,
      source: 'auto' as const,
    }]
    const unassessed = buildAnnotationCheck({
      pdir: pdir(annotations),
      figureId: FIGURE_ID,
      geometry: geometry([textElement('ann-1', '1'), leaderElement('ann-1', 5, 5), componentOutline], anchors),
    })
    expect(unassessed.status).toBe('not_assessed')
    expect(unassessed.assessmentIssues[0]?.code).toBe('annotation-visibility-not-assessed')

    const invalidLeader = {
      ...leaderElement('ann-1', 5, 5),
      shape: { kind: 'circle' as const, center: { xMm: 5, yMm: 5 }, radiusMm: 1 },
    }
    const invalid = buildAnnotationCheck({
      pdir: pdir(annotations),
      figureId: FIGURE_ID,
      geometry: geometry([textElement('ann-1', '1'), invalidLeader, componentOutline], anchors),
    })
    expect(invalid.findings.map(finding => finding.check)).toContain('leader-geometry-invalid')
  })

  it('matches the nearest anchor when the annotation omits anchorId', () => {
    const annotations = [numeralAnnotation({
      kind: 'component',
      viewId: VIEW_ID,
      componentId: COMPONENT_ID,
    })]
    const anchors = [{
      id: 'a1' as AnchorId,
      viewId: VIEW_ID,
      componentId: COMPONENT_ID,
      point: { xMm: 5, yMm: 5 },
      visibility: 'visible' as const,
      source: 'explicit' as const,
    }]
    const report = buildAnnotationCheck({
      pdir: pdir(annotations),
      figureId: FIGURE_ID,
      geometry: geometry([textElement('ann-1', '1'), leaderElement('ann-1', 5, 5), componentOutline], anchors),
    })
    expect(report.status).toBe('passed')
    expect(report.annotations?.[0]).toEqual(expect.objectContaining({
      targetOwnership: 'passed',
      targetVisibility: 'visible',
      anchorSource: 'explicit',
    }))
  })

  it('accepts a leader inside the material without any anchor', () => {
    const annotations = [numeralAnnotation({
      kind: 'component',
      viewId: VIEW_ID,
      componentId: COMPONENT_ID,
    })]
    const report = buildAnnotationCheck({
      pdir: pdir(annotations),
      figureId: FIGURE_ID,
      geometry: geometry([textElement('ann-1', '1'), leaderElement('ann-1', 5, 5), componentOutline]),
    })
    expect(report.status).toBe('not_assessed')
    expect(report.annotations?.[0]?.targetOwnership).toBe('passed')
    expect(report.assessmentIssues[0]?.code).toBe('annotation-anchor-unbound')
  })

  it('fails a leader outside every anchor and every component outline', () => {
    const annotations = [numeralAnnotation({
      kind: 'component',
      viewId: VIEW_ID,
      componentId: COMPONENT_ID,
    })]
    const report = buildAnnotationCheck({
      pdir: pdir(annotations),
      figureId: FIGURE_ID,
      geometry: geometry([textElement('ann-1', '1'), leaderElement('ann-1', 50, 50), componentOutline]),
    })
    expect(report.status).toBe('failed')
    expect(report.findings[0]?.check).toBe('leader-target-mismatch')
  })

  it('accepts a leader inside a circular component outline', () => {
    const annotations = [numeralAnnotation({
      kind: 'component',
      viewId: VIEW_ID,
      componentId: COMPONENT_ID,
    })]
    const circle: PdirGeometry['elements'][number] = {
      id: 'geom:circle:1',
      owner: { kind: 'component', id: COMPONENT_ID },
      viewId: VIEW_ID,
      role: 'outline',
      shape: { kind: 'circle', center: { xMm: 5, yMm: 5 }, radiusMm: 5 },
      appearance: { stylePointer: '#/outline' },
    }
    const report = buildAnnotationCheck({
      pdir: pdir(annotations),
      figureId: FIGURE_ID,
      geometry: geometry([textElement('ann-1', '1'), leaderElement('ann-1', 6, 6), circle]),
    })
    expect(report.status).toBe('not_assessed')
    expect(report.annotations?.[0]?.targetOwnership).toBe('passed')
  })

  it('rejects a missing figure instead of silently reporting no annotations', () => {
    const empty: PdirSemantic = { ...pdir([]), figures: [] }
    expect(() => buildAnnotationCheck({ pdir: empty, figureId: FIGURE_ID, geometry: geometry([]) }))
      .toThrow(/没有附图/)
  })

  it('skips components without a valid numeral and non-mark texts in analysis', () => {
    const base = pdir([])
    const component = { ...base.document.components[0]!, numeral: 'abc' }
    const value: PdirSemantic = {
      ...base,
      document: { ...base.document, components: [component] },
    }
    const report = buildAnalysisComparison({
      pdir: value,
      figureId: FIGURE_ID,
      geometry: geometry([
        { ...componentOutline, role: 'outline' },
        { ...textElement('ann-1', '1'), owner: { kind: 'figure', id: FIGURE_ID } },
        { ...textElement('ann-2', 'abc') },
      ]),
    })
    expect(report.status).toBe('not_assessed')
  })

  it('omits a numeral for a text annotation that has no expected text', () => {
    const { text: _text, ...annotation } = numeralAnnotation({
      kind: 'relation',
      viewId: VIEW_ID,
      relationId: 'r1' as never,
    })
    const report = buildAnnotationCheck({
      pdir: pdir([annotation]),
      figureId: FIGURE_ID,
      geometry: geometry([{ ...textElement('ann-1', '1'), viewId: VIEW_ID }]),
    })
    expect(report.status).toBe('passed')
    expect(report.annotations?.[0]).toEqual(expect.objectContaining({ viewId: VIEW_ID }))
    expect(report.annotations?.[0]?.numeral).toBeUndefined()
  })

  it('accepts a polyline leader and picks the nearest of several anchors', () => {
    const annotations = [numeralAnnotation({
      kind: 'component',
      viewId: VIEW_ID,
      componentId: COMPONENT_ID,
    })]
    const anchors = [
      {
        id: 'a1' as AnchorId,
        viewId: VIEW_ID,
        componentId: COMPONENT_ID,
        point: { xMm: 5, yMm: 5 },
        visibility: 'visible' as const,
        source: 'auto' as const,
      },
      {
        id: 'a2' as AnchorId,
        viewId: VIEW_ID,
        componentId: COMPONENT_ID,
        point: { xMm: 50, yMm: 50 },
        visibility: 'occluded' as const,
        source: 'auto' as const,
      },
    ]
    const leader = {
      ...leaderElement('ann-1', 5, 5),
      shape: {
        kind: 'polyline' as const,
        points: [{ xMm: 5, yMm: 5 }, { xMm: 10, yMm: 10 }],
        closed: false,
      },
    }
    const report = buildAnnotationCheck({
      pdir: pdir(annotations),
      figureId: FIGURE_ID,
      geometry: geometry([textElement('ann-1', '1'), leader, componentOutline], anchors),
    })
    expect(report.annotations?.[0]).toEqual(expect.objectContaining({
      targetVisibility: 'visible',
      anchorSource: 'auto',
    }))
  })

  it('rejects a leader outside a small circular component', () => {
    const annotations = [numeralAnnotation({
      kind: 'component',
      viewId: VIEW_ID,
      componentId: COMPONENT_ID,
    })]
    const circle: PdirGeometry['elements'][number] = {
      id: 'geom:circle:1',
      owner: { kind: 'component', id: COMPONENT_ID },
      viewId: VIEW_ID,
      role: 'outline',
      shape: { kind: 'circle', center: { xMm: 5, yMm: 5 }, radiusMm: 1 },
      appearance: { stylePointer: '#/outline' },
    }
    const report = buildAnnotationCheck({
      pdir: pdir(annotations),
      figureId: FIGURE_ID,
      geometry: geometry([
        textElement('ann-1', '1'),
        { ...textElement('ann-2', '2'), owner: { kind: 'component', id: COMPONENT_ID }, viewId: VIEW_ID },
        leaderElement('ann-1', 8, 8),
        circle,
      ]),
    })
    expect(report.status).toBe('failed')
    expect(report.findings[0]?.check).toBe('leader-target-mismatch')
  })

  it('reports a missing mark without a name suffix', () => {
    const base = pdir([])
    const component = { ...base.document.components[0]!, name: '' }
    const value: PdirSemantic = {
      ...base,
      document: { ...base.document, components: [component] },
    }
    const report = buildAnalysisComparison({
      pdir: value,
      figureId: FIGURE_ID,
      geometry: geometry([]),
    })
    expect(report.findings[0]?.message).toContain('标号 1 在期望中出现')
    expect(report.findings[0]?.message).not.toContain('（')
  })

  it('does not treat an empty expectation as a failed comparison', () => {
    const base = pdir([])
    const component = { ...base.document.components[0]!, numeral: 'abc' }
    const value: PdirSemantic = {
      ...base,
      document: { ...base.document, components: [component] },
    }
    const report = buildAnalysisComparison({
      pdir: value,
      figureId: FIGURE_ID,
      geometry: geometry([textElement('ann-1', '1')]),
    })
    expect(report.status).toBe('not_assessed')
    expect(report.assessmentIssues[0]?.code).toBe('not-assessed')
  })

})
