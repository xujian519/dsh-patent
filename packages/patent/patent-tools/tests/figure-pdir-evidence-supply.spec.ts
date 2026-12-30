import { describe, expect, it } from 'vitest'
import { evidenceDigest } from '@deepseek-ai/dsh-patent-core'
import type {
  Annotation,
  AnnotationGroupId,
  AnnotationId,
  Component,
  ComponentId,
  DrawingView,
  EvidenceRef,
  FigureId,
  PdirSemantic,
  Relation,
  RelationId,
  ViewId,
} from '@deepseek-ai/dsh-patent-core'
import { attachSpecificationEvidence } from '../src/figure/pdir/evidence-supply.ts'
import { buildEvidenceCheck } from '../src/figure/evidence/check.ts'

/** 说明书证据供给：按标号匹配、关系方向、视图与标注回退。 */

const SPEC = [
  '## 具体实施方式',
  '',
  '壳体1与底座2固定连接。',
].join('\n')

const evidence = (quote: string): EvidenceRef => ({
  source: 'specification',
  quote,
  paragraph: '具体实施方式#1',
  documentDigest: 'a'.repeat(64),
  sourceContent: { ref: 'case:specification', sha256: 'a'.repeat(64), mediaType: 'text/plain' },
})

function component(id: string, numeral?: string, refs: readonly EvidenceRef[] = []): Component {
  return {
    id: id as ComponentId,
    name: id,
    kind: 'structure',
    evidence: refs,
    ...(numeral === undefined ? {} : { numeral }),
  }
}

function relation(
  id: string,
  source: string,
  target: string,
  kind: Relation['kind'],
  direction: Relation['direction'] = 'directed',
  refs: readonly EvidenceRef[] = [],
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

function view(id: string, refs: readonly EvidenceRef[] = []): DrawingView {
  return {
    id: id as ViewId,
    kind: 'primary',
    name: id,
    projection: 'first-angle',
    evidence: refs,
  }
}

function annotation(id: string, target: Annotation['target'], refs: readonly EvidenceRef[] = []): Annotation {
  return {
    id: id as AnnotationId,
    groupId: id as AnnotationGroupId,
    kind: 'numeral',
    target,
    text: '1',
    evidence: refs,
  }
}

function pdir(input: {
  readonly components?: readonly Component[]
  readonly relations?: readonly Relation[]
  readonly views?: readonly DrawingView[]
  readonly annotations?: readonly Annotation[]
  readonly figureComponents?: readonly string[]
}): PdirSemantic {
  const components = input.components ?? [component('a', '1'), component('b', '2')]
  return {
    document: {
      version: 1,
      caseId: 'case-1' as never,
      applicationType: 'invention',
      components,
      relations: input.relations ?? [],
      sources: [],
    },
    figures: [{
      id: 'fig-1' as FigureId,
      number: 1,
      typeId: 'mechanical.section',
      views: input.views ?? [view('view:fig-1')],
      components: (input.figureComponents ?? components.map(item => String(item.id))) as ComponentId[],
      relations: [],
      payload: { version: 1, cross_section: {} } as never,
      annotations: input.annotations ?? [],
      constraints: [],
      issues: [],
    }],
  }
}

describe('attachSpecificationEvidence', () => {
  it('attaches component evidence by numeral and matches undirected relation endpoints', () => {
    const result = attachSpecificationEvidence(pdir({
      relations: [relation('rel:1', 'a', 'b', 'connects', 'undirected')],
    }), { specification: SPEC, sourceRef: 'case:specification' })
    expect(result.missing).toEqual([])
    expect(result.pdir.document.components.map(item => item.evidence.length)).toEqual([1, 1])
    expect(result.pdir.document.relations[0]?.evidence.length).toBe(1)
    expect(result.pdir.figures[0]?.views[0]?.evidence.length).toBe(1)
  })

  it('matches a directed relation only in the same direction', () => {
    const result = attachSpecificationEvidence(pdir({
      relations: [relation('rel:1', 'b', 'a', 'connects', 'directed')],
    }), { specification: SPEC, sourceRef: 'case:specification' })
    expect(result.missing.some(item => item.kind === 'relation')).toBe(true)
  })

  it('reports components without a numeral and relations whose endpoints lack one', () => {
    const result = attachSpecificationEvidence(pdir({
      components: [component('a'), component('b', '2')],
      relations: [relation('rel:1', 'a', 'b', 'connects')],
    }), { specification: SPEC, sourceRef: 'case:specification' })
    expect(result.missing.map(item => item.kind).sort()).toEqual(['component', 'relation'])
  })

  it('records a case-level evidence fallback instead of reporting it as a hit', () => {
    const result = attachSpecificationEvidence(pdir({
      components: [component('a')],
      views: [view('view:fig-1')],
      annotations: [annotation('ann:figure', { kind: 'figure', figureId: 'fig-1' as FigureId })],
    }), { specification: SPEC, sourceRef: 'case:specification' })
    // 本图没有带证据的部件，视图与图级标注回退到抽取结果；回退仍是合法供给，
    // 但必须留下 advisory：借用值不能读成对象自身的原文命中。
    expect(result.missing.some(item => item.kind === 'component')).toBe(true)
    expect(result.pdir.figures[0]?.views[0]?.evidence.length).toBeGreaterThan(0)
    expect(result.issues.some(issue =>
      issue.severity === 'advisory' && issue.message.includes('抽取结果中的部件') && issue.message.includes('借用'))).toBe(true)
  })

  it('rejects a specification source that conflicts with a compiled source', () => {
    const base = pdir({ components: [component('a', '1')] })
    const conflicting = {
      ...base,
      document: {
        ...base.document,
        sources: [{ ref: 'case:specification', sha256: 'b'.repeat(64), mediaType: 'text/plain' as const }],
      },
    }
    expect(() => attachSpecificationEvidence(conflicting, {
      specification: SPEC,
      sourceRef: 'case:specification',
    })).toThrow(/摘要或媒体类型不一致/u)
  })

  it('lists the specification source on the PDIR document', () => {
    const result = attachSpecificationEvidence(pdir({}), {
      specification: SPEC,
      sourceRef: 'case:specification',
    })
    expect(result.pdir.document.sources.map(source => source.ref)).toEqual(['case:specification'])
    expect(result.pdir.document.sources[0]?.sha256).toMatch(/^[0-9a-f]{64}$/u)
    expect(result.pdir.document.sources[0]?.mediaType).toBe('text/plain')
  })

  it('keeps an existing view evidence when no component evidence is available', () => {
    const viewEvidence = evidence('壳体1')
    const result = attachSpecificationEvidence(pdir({
      components: [component('a'), component('b')],
      views: [view('view:fig-1', [viewEvidence])],
    }), { specification: SPEC, sourceRef: 'case:specification' })
    expect(result.pdir.figures[0]?.views[0]?.evidence).toEqual([viewEvidence])
    expect(result.missing.length).toBeGreaterThan(0)
  })

  it('reports extraction issues and leaves every object missing without a specification structure', () => {
    const result = attachSpecificationEvidence(pdir({}), {
      specification: '没有章节的普通文本。',
      sourceRef: 'case:specification',
    })
    expect(result.issues.length).toBeGreaterThan(0)
    expect(result.missing.some(item => item.kind === 'component')).toBe(true)
    expect(result.missing.some(item => item.kind === 'view')).toBe(true)
  })

  it('does not match an undirected relation to unrelated endpoints', () => {
    const result = attachSpecificationEvidence(pdir({
      components: [component('a', '1'), component('b', '2'), component('c', '3')],
      relations: [relation('rel:1', 'a', 'c', 'connects', 'undirected')],
    }), { specification: SPEC, sourceRef: 'case:specification' })
    expect(result.missing.some(item => item.kind === 'relation')).toBe(true)
  })

  it('does not reverse-match when only one endpoint coincides', () => {
    const spec = ['## 具体实施方式', '', '底座2与盖板3固定连接。'].join('\n')
    const result = attachSpecificationEvidence(pdir({
      components: [component('a', '1'), component('b', '2'), component('c', '3')],
      relations: [relation('rel:1', 'a', 'b', 'connects', 'undirected')],
    }), { specification: spec, sourceRef: 'case:specification' })
    expect(result.missing.some(item => item.kind === 'relation')).toBe(true)
  })

  it('rejects a relation whose kind differs from the extracted relation', () => {
    const result = attachSpecificationEvidence(pdir({
      relations: [relation('rel:1', 'a', 'b', 'contains')],
    }), { specification: SPEC, sourceRef: 'case:specification' })
    expect(result.missing.some(item => item.kind === 'relation')).toBe(true)
  })

  it('falls back for an annotation targeting a view without evidence', () => {
    const result = attachSpecificationEvidence(pdir({
      components: [component('a', '1')],
      views: [view('view:fig-1')],
      annotations: [annotation('ann:view', { kind: 'view', viewId: 'view:fig-1' as ViewId })],
    }), { specification: SPEC, sourceRef: 'case:specification' })
    expect(result.pdir.figures[0]?.annotations[0]?.evidence.length).toBe(1)
  })

  it('records an advisory borrow when an annotation names an unregistered view', () => {
    const result = attachSpecificationEvidence(pdir({
      components: [component('a', '1')],
      annotations: [annotation('ann:view', { kind: 'view', viewId: 'view:missing' as ViewId })],
    }), { specification: SPEC, sourceRef: 'case:specification' })
    expect(result.pdir.figures[0]?.annotations[0]?.evidence.length).toBe(1)
    expect(result.issues.some(issue =>
      issue.severity === 'advisory' && issue.message.includes('本图部件 a') && issue.message.includes('借用'))).toBe(true)
  })

  it('gives a relation annotation only the target relation evidence, independent of component order', () => {
    const spec = ['## 具体实施方式', '', '壳体1为金属。底座2为塑料。壳体1支撑底座2。'].join('\n')
    for (const components of [
      [component('a', '1'), component('b', '2')],
      [component('b', '2'), component('a', '1')],
    ]) {
      const result = attachSpecificationEvidence(pdir({
        components,
        relations: [relation('rel:1', 'a', 'b', 'supports', 'directed')],
        annotations: [annotation('ann:relation', {
          kind: 'relation',
          viewId: 'view:fig-1' as ViewId,
          relationId: 'rel:1' as RelationId,
        })],
      }), { specification: spec, sourceRef: 'case:specification' })
      expect(result.missing).toEqual([])
      expect(result.issues).toEqual([])
      const attached = result.pdir.figures[0]?.annotations[0]?.evidence ?? []
      expect(attached.length).toBeGreaterThan(0)
      expect(attached.every(item => item.quote === '壳体1支撑底座2。')).toBe(true)
    }
  })

  it('borrows visibly when a relation annotation target is missing', () => {
    const result = attachSpecificationEvidence(pdir({
      components: [component('a', '1'), component('b', '2')],
      annotations: [annotation('ann:relation', {
        kind: 'relation',
        viewId: 'view:fig-1' as ViewId,
        relationId: 'rel:missing' as RelationId,
      })],
    }), { specification: SPEC, sourceRef: 'case:specification' })
    expect(result.pdir.figures[0]?.annotations[0]?.evidence.length).toBe(1)
    expect(result.issues.some(issue =>
      issue.severity === 'advisory' && issue.message.includes('标注 ann:relation') && issue.message.includes('借用本图部件 a'))).toBe(true)
  })

  it('borrows visibly for a figure annotation that uses component fallback', () => {
    const result = attachSpecificationEvidence(pdir({
      components: [component('a', '1')],
      annotations: [annotation('ann:figure', { kind: 'figure', figureId: 'fig-1' as FigureId })],
    }), { specification: SPEC, sourceRef: 'case:specification' })
    expect(result.pdir.figures[0]?.annotations[0]?.evidence.length).toBe(1)
    expect(result.issues.some(issue =>
      issue.severity === 'advisory' && issue.message.includes('标注 ann:figure') && issue.message.includes('借用本图部件 a'))).toBe(true)
  })

  it('attaches passive direction extraction to the reversed relation', () => {
    const spec = ['## 具体实施方式', '', '底座2由电机3驱动。'].join('\n')
    const result = attachSpecificationEvidence(pdir({
      components: [component('base', '2'), component('motor', '3')],
      relations: [relation('rel:1', 'motor', 'base', 'drives', 'directed')],
    }), { specification: spec, sourceRef: 'case:specification' })
    expect(result.missing.some(item => item.kind === 'relation')).toBe(false)
    expect(result.pdir.document.relations[0]?.evidence[0]?.quote).toBe('底座2由电机3驱动。')
  })

  it('does not attach a negated relation as positive evidence', () => {
    const spec = ['## 具体实施方式', '', '壳体1不支撑底座2。'].join('\n')
    const result = attachSpecificationEvidence(pdir({
      components: [component('a', '1'), component('b', '2')],
      relations: [relation('rel:1', 'a', 'b', 'supports', 'directed')],
    }), { specification: spec, sourceRef: 'case:specification' })
    expect(result.missing.some(item => item.kind === 'relation' && item.id === 'rel:1')).toBe(true)
    expect(result.pdir.document.relations[0]?.evidence).toEqual([])
  })

  it('feeds relation annotation evidence into buildEvidenceCheck semantic assessment', async () => {
    const spec = ['## 具体实施方式', '', '壳体1为金属。底座2为塑料。壳体1支撑底座2。'].join('\n')
    const attached = attachSpecificationEvidence(pdir({
      components: [component('a', '1'), component('b', '2')],
      relations: [relation('rel:1', 'a', 'b', 'supports', 'directed')],
      annotations: [annotation('ann:relation', {
        kind: 'relation',
        viewId: 'view:fig-1' as ViewId,
        relationId: 'rel:1' as RelationId,
      })],
    }), { specification: spec, sourceRef: 'case:specification' })
    const annotationEvidence = attached.pdir.figures[0]?.annotations[0]?.evidence[0]
    expect(annotationEvidence?.quote).toBe('壳体1支撑底座2。')
    const report = await buildEvidenceCheck({
      pdir: attached.pdir,
      read: () => spec,
      assessSemantics: async () => ({ semanticSupport: 'approved' }),
    })
    const annotationObject = report.objects.find(entry => entry.object.kind === 'annotation')
    expect(annotationObject?.assessments).toHaveLength(1)
    expect(annotationObject?.assessments[0]?.evidenceDigest).toBe(
      annotationEvidence === undefined ? undefined : evidenceDigest(annotationEvidence),
    )
  })

  it('reports an annotation without any available evidence', () => {
    const result = attachSpecificationEvidence(pdir({
      components: [component('a')],
      annotations: [annotation('ann:component', { kind: 'component', viewId: 'view:fig-1' as ViewId, componentId: 'a' as ComponentId })],
    }), {
      specification: '没有章节的普通文本。',
      sourceRef: 'case:specification',
    })
    expect(result.missing.some(item => item.kind === 'annotation')).toBe(true)
  })
})
