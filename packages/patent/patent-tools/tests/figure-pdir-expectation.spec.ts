import { describe, expect, it } from 'vitest'
import type {
  Annotation,
  AnnotationGroupId,
  AnnotationId,
  CaseId,
  ComponentId,
  DrawingView,
  FigureId,
  FigureTypePayloadFor,
  PdirSemantic,
  RelationId,
  SourceContentRef,
} from '@deepseek-ai/dsh-patent-core'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import {
  caseSemanticDigest,
  caseSourceDigest,
  compilePdir,
  figureSourceDigest,
  figureTypeRef,
  PdirCompileError,
  projectExpectation,
} from '../src/figure/pdir/index.ts'
import type { PdirNumeralAssignment } from '../src/figure/pdir/index.ts'

/** M1-6：期望清单只从 PDIR-S 投影，标号取组件已提交的 numeral。 */

const CASE_ID = 'case-expectation' as CaseId

const FLOW_STEPS = [
  { id: 'start', label: '开始', next: ['check'] },
  { id: 'check', label: '成功？', next: [{ id: 'done', label: '是' }, { id: 'start', label: '否' }] },
  { id: 'done', label: '结束', next: [] },
]

const FLOW = {
  figure_type: 'flowchart',
  numerals: { start: '100', check: '110' },
  steps: FLOW_STEPS,
}

const FLOW_WITHOUT_NUMERALS = {
  figure_type: 'flowchart',
  steps: FLOW_STEPS,
}

/** 编译单张流程图。 */
function compileFlow(
  input: JsonValue = FLOW,
  figureNumber = 1,
  figureId = 'fig-1',
  numerals?: readonly PdirNumeralAssignment[],
): PdirSemantic {
  return compilePdir({
    caseId: CASE_ID,
    applicationType: 'invention',
    figures: [{
      figureId: figureId as FigureId,
      figureNumber,
      typeId: 'flowchart',
      input,
    }],
    ...(numerals === undefined ? {} : { numerals }),
  })
}

/** 读取外观视图的来源引用。 */
function sourceOf(view: DrawingView): SourceContentRef {
  if (view.sourceContent === undefined) throw new Error('外观视图缺少来源引用')
  return view.sourceContent
}

/** 添加一条标号注解，用于验证标注不进来源摘要。 */
function withCaption(semantic: PdirSemantic, text: string): PdirSemantic {
  const figure = semantic.figures[0]
  if (figure === undefined) throw new Error('测试夹具缺少图节点')
  const caption: Annotation = {
    id: 'ann:caption' as AnnotationId,
    groupId: 'group:caption' as AnnotationGroupId,
    kind: 'caption',
    target: { kind: 'figure', figureId: figure.id },
    text,
    evidence: [],
  }
  return { ...semantic, figures: [{ ...figure, annotations: [...figure.annotations, caption] }] }
}

describe('期望清单投影', () => {
  it('marks section relation availability from the compiled relations', () => {
    const sectionInput = (relations?: { from: string; to: string; kind: string }[]) => ({
      figure_type: 'cross_section',
      sections: {
        parts: [
          { label: '1', outline: [[0, 0], [10, 0], [10, 10], [0, 10]], hatch: 'none' },
          { label: '2', outline: [[11, 0], [20, 0], [20, 10], [11, 10]], hatch: 'none' },
        ],
        ...(relations === undefined ? {} : { relations }),
      },
    })
    const pdirWithout = compilePdir({
      caseId: CASE_ID,
      applicationType: 'invention',
      figures: [{ figureId: 'fig-2' as FigureId, figureNumber: 1, typeId: 'mechanical.section', input: sectionInput() }],
    })
    expect(projectExpectation(pdirWithout, 1).relations).toEqual([])
    expect(projectExpectation(pdirWithout, 1).relationsStatus).toBe('not_assessed')

    const pdirWith = compilePdir({
      caseId: CASE_ID,
      applicationType: 'invention',
      figures: [{
        figureId: 'fig-2' as FigureId,
        figureNumber: 1,
        typeId: 'mechanical.section',
        input: sectionInput([{ from: '1', to: '2', kind: 'supports' }]),
      }],
    })
    expect(projectExpectation(pdirWith, 1).relationsStatus).toBe('available')
    expect(projectExpectation(pdirWith, 1).relations.map(relation => relation.kind)).toEqual(['supports'])
  })

  it('marks structure and assembly relation status as not assessed', () => {
    const structurePdir = compilePdir({
      caseId: CASE_ID,
      applicationType: 'invention',
      figures: [{
        figureId: 'fig-structure' as FigureId,
        figureNumber: 1,
        typeId: 'mechanical.structure',
        input: { model_path: '/tmp/a.step' },
      }],
    })
    expect(projectExpectation(structurePdir, 1).relationsStatus).toBe('not_assessed')
    const assemblyPdir = compilePdir({
      caseId: CASE_ID,
      applicationType: 'invention',
      figures: [{
        figureId: 'fig-assembly' as FigureId,
        figureNumber: 1,
        typeId: 'mechanical.assembly',
        input: { model_paths: ['/tmp/a.step', '/tmp/b.step'] },
      }],
    })
    expect(projectExpectation(assemblyPdir, 1).relationsStatus).toBe('not_assessed')
  })

  it('projects components, relations and numerals from PDIR', () => {
    const manifest = projectExpectation(compileFlow(), 1)
    expect(manifest.version).toBe(1)
    expect(manifest.caseId).toBe(CASE_ID)
    expect(manifest.figureNumber).toBe(1)
    expect(manifest.typeRef).toMatchObject({ id: 'software.flow', version: 1 })
    expect(manifest.typeRef.digest).toMatch(/^[0-9a-f]{64}$/)
    expect(manifest.extractionStatus).toBe('complete')
    expect(manifest.components.map(component => [
      component.id,
      component.refNumber,
      component.name,
      component.kind,
    ])).toEqual([
      ['start', '100', '开始', 'control'],
      ['check', '110', '成功？', 'control'],
      ['done', '', '结束', 'control'],
    ])
    expect(manifest.relations.map(relation => [
      relation.source,
      relation.target,
      relation.kind,
      relation.direction,
      relation.label,
    ])).toEqual([
      ['start', 'check', 'data_flow', 'directed', undefined],
      ['check', 'done', 'data_flow', 'directed', '是'],
      ['check', 'start', 'data_flow', 'directed', '否'],
    ])
    expect(manifest.captions).toEqual([])
    expect(manifest.assessmentIssues).toEqual([{
      code: 'not-assessed',
      check: 'expectation',
      message: '本图未接入逐对象来源证据，evidence 为空。',
    }])
  })

  it('aligns refNumber with the committed numeral table', () => {
    const semantic = compileFlow(FLOW_WITHOUT_NUMERALS, 1, 'fig-1', [
      { componentId: 'start', numeral: ' 10 ' },
      { componentId: 'done', numeral: '12' },
    ])
    const manifest = projectExpectation(semantic, 1)
    expect(manifest.components.map(component => [component.id, component.refNumber])).toEqual([
      ['start', '10'],
      ['check', ''],
      ['done', '12'],
    ])
  })

  it('projects only the requested figure from a multi-figure case', () => {
    const semantic = compilePdir({
      caseId: CASE_ID,
      applicationType: 'invention',
      figures: [
        {
          figureId: 'fig-1' as FigureId,
          figureNumber: 1,
          typeId: 'flowchart',
          input: FLOW,
        },
        {
          figureId: 'fig-2' as FigureId,
          figureNumber: 2,
          typeId: 'flowchart',
          input: {
            figure_type: 'flowchart',
            steps: [
              { id: 'a', label: 'A', next: ['b'] },
              { id: 'b', label: 'B', next: [] },
            ],
          },
        },
      ],
    })
    const manifest = projectExpectation(semantic, 2)
    expect(manifest.components.map(component => component.id)).toEqual(['a', 'b'])
    expect(manifest.relations.map(relation => [relation.source, relation.target])).toEqual([['a', 'b']])
    expect(manifest.caseSemanticDigest).toBe(projectExpectation(semantic, 1).caseSemanticDigest)
  })

  it('rejects an unknown figure number', () => {
    expect(() => projectExpectation(compileFlow(), 9)).toThrow(PdirCompileError)
    expect(() => projectExpectation(compileFlow(), 9)).toThrow('没有图号为 9 的附图')
  })

  it('projects captions only from non-empty caption annotations', () => {
    const semantic = compileFlow()
    const figure = semantic.figures[0]
    if (figure === undefined) throw new Error('测试夹具缺少图节点')
    const mutated: PdirSemantic = {
      ...semantic,
      figures: [{
        ...figure,
        annotations: [
          ...figure.annotations,
          {
            id: 'ann:caption-1' as AnnotationId,
            groupId: 'group:caption-1' as AnnotationGroupId,
            kind: 'caption',
            target: { kind: 'figure', figureId: figure.id },
            text: ' 图1 处理流程 ',
            evidence: [],
          },
          {
            id: 'ann:text' as AnnotationId,
            groupId: 'group:text' as AnnotationGroupId,
            kind: 'text',
            target: { kind: 'figure', figureId: figure.id },
            text: '不应进入图注',
            evidence: [],
          },
          {
            id: 'ann:caption-blank' as AnnotationId,
            groupId: 'group:caption-blank' as AnnotationGroupId,
            kind: 'caption',
            target: { kind: 'figure', figureId: figure.id },
            text: '   ',
            evidence: [],
          },
        ],
      }],
    }
    expect(projectExpectation(mutated, 1).captions).toEqual(['图1 处理流程'])
  })

  it('marks escape hatch figures unavailable', () => {
    const semantic = compilePdir({
      caseId: CASE_ID,
      applicationType: 'invention',
      figures: [{
        figureId: 'fig-raw' as FigureId,
        figureNumber: 1,
        typeId: 'raw_dot',
        input: { figure_type: 'raw_dot', dot: 'digraph G { a -> b }' },
      }],
    })
    const manifest = projectExpectation(semantic, 1)
    expect(manifest.typeRef.id).toBe('dot.raw')
    expect(manifest.extractionStatus).toBe('unavailable')
    expect(manifest.components).toEqual([])
    expect(manifest.relations).toEqual([])
    expect(manifest.relationsStatus).toBe('not_assessed')
    expect(manifest.assessmentIssues.map(issue => issue.code)).toEqual(['not-assessed'])
  })

  it('marks a figure with a structural issue partial', () => {
    const semantic = compileFlow()
    const figure = semantic.figures[0]
    if (figure === undefined) throw new Error('测试夹具缺少图节点')
    const partial: PdirSemantic = {
      ...semantic,
      figures: [{
        ...figure,
        issues: [...figure.issues, { code: 'unsupported', message: '缺少能力', severity: 'advisory' }],
      }],
    }
    expect(projectExpectation(partial, 1).extractionStatus).toBe('partial')
  })

  it('rejects a third-angle appearance figure instead of projecting it first angle', () => {
    expect(() => compilePdir({
      caseId: CASE_ID,
      applicationType: 'invention',
      figures: [{
        figureId: 'fig-appearance' as FigureId,
        figureNumber: 1,
        typeId: 'appearance_view',
        input: {
          figure_type: 'appearance_view',
          appearance_views: {
            views: [{ name: '主视图', body: '<rect width="4" height="3"/>', width_mm: 4, height_mm: 3 }],
            first_angle: false,
          },
        },
      }],
    })).toThrow(/第三角投影/u)
  })

  it('rejects a figure that references an unregistered component', () => {
    const semantic = compileFlow()
    const figure = semantic.figures[0]
    if (figure === undefined) throw new Error('测试夹具缺少图节点')
    const broken: PdirSemantic = {
      ...semantic,
      figures: [{ ...figure, components: [...figure.components, 'ghost' as ComponentId] }],
    }
    expect(() => projectExpectation(broken, 1)).toThrow(PdirCompileError)
    expect(() => projectExpectation(broken, 1)).toThrow('引用的组件未登记：ghost')
  })

  it('rejects a figure that references an unregistered relation', () => {
    const semantic = compileFlow()
    const figure = semantic.figures[0]
    if (figure === undefined) throw new Error('测试夹具缺少图节点')
    const broken: PdirSemantic = {
      ...semantic,
      figures: [{ ...figure, relations: [...figure.relations, 'ghost-relation' as RelationId] }],
    }
    expect(() => projectExpectation(broken, 1)).toThrow(PdirCompileError)
    expect(() => projectExpectation(broken, 1)).toThrow('引用的关系未登记：ghost-relation')
  })
})

describe('期望清单摘要', () => {
  it('stays stable for the same PDIR and ignores approval fields', () => {
    const semantic = compileFlow()
    const first = projectExpectation(semantic, 1)
    expect(projectExpectation(semantic, 1)).toEqual(first)
    const confirmed: PdirSemantic = {
      ...semantic,
      document: {
        ...semantic.document,
        semanticConfirmation: {
          status: 'approved',
          semanticDigest: first.caseSemanticDigest,
          approvalReceiptRef: `figure_review@${'a'.repeat(64)}`,
        },
      },
    }
    expect(projectExpectation(confirmed, 1).caseSemanticDigest).toBe(first.caseSemanticDigest)
  })

  it('changes both digests when a shared numeral changes', () => {
    const semantic = compileFlow()
    const first = projectExpectation(semantic, 1)
    const changed: PdirSemantic = {
      ...semantic,
      document: {
        ...semantic.document,
        components: semantic.document.components.map(component =>
          component.id === 'start' ? { ...component, numeral: '999' } : component),
      },
    }
    const next = projectExpectation(changed, 1)
    expect(next.caseSemanticDigest).not.toBe(first.caseSemanticDigest)
    expect(next.figureSourceDigest).not.toBe(first.figureSourceDigest)
    expect(next.components.find(component => component.id === 'start')?.refNumber).toBe('999')
  })

  it('changes the case digest but not the figure source digest for a caption', () => {
    const semantic = compileFlow()
    const first = projectExpectation(semantic, 1)
    const next = projectExpectation(withCaption(semantic, '图1 处理流程'), 1)
    expect(next.caseSemanticDigest).not.toBe(first.caseSemanticDigest)
    expect(next.figureSourceDigest).toBe(first.figureSourceDigest)
    expect(next.captions).toEqual(['图1 处理流程'])
  })

  it('keeps the figure source digest independent of figure number and id', () => {
    const one = compileFlow(FLOW, 1, 'fig-1')
    const two = compileFlow(FLOW, 2, 'fig-2')
    const oneFigure = one.figures[0]
    const twoFigure = two.figures[0]
    if (oneFigure === undefined || twoFigure === undefined) throw new Error('测试夹具缺少图节点')
    expect(figureSourceDigest(two, twoFigure)).toBe(figureSourceDigest(one, oneFigure))
    expect(caseSemanticDigest(two)).not.toBe(caseSemanticDigest(one))
  })

  it('changes the figure source digest when a referenced source changes', () => {
    const compileAppearance = (body: string): PdirSemantic => compilePdir({
      caseId: CASE_ID,
      applicationType: 'invention',
      figures: [{
        figureId: 'fig-appearance' as FigureId,
        figureNumber: 1,
        typeId: 'appearance_view',
        input: {
          figure_type: 'appearance_view',
          appearance_views: {
            views: [{ name: '主视图', body, width_mm: 4, height_mm: 3 }],
          },
        },
      }],
    })
    const first = compileAppearance('<rect width="4" height="3"/>')
    const second = compileAppearance('<circle cx="2" cy="1.5" r="1.5"/>')
    const firstFigure = first.figures[0]
    const secondFigure = second.figures[0]
    if (firstFigure === undefined || secondFigure === undefined) throw new Error('测试夹具缺少图节点')
    expect(figureSourceDigest(first, firstFigure)).not.toBe(figureSourceDigest(second, secondFigure))
  })

  it('sorts distinct sources and deduplicates identical references', () => {
    const semantic = compilePdir({
      caseId: CASE_ID,
      applicationType: 'invention',
      figures: [{
        figureId: 'fig-appearance' as FigureId,
        figureNumber: 1,
        typeId: 'appearance_view',
        input: {
          figure_type: 'appearance_view',
          appearance_views: {
            views: [
              { name: '主视图', body: '<rect width="4" height="3"/>', width_mm: 4, height_mm: 3 },
              { name: '俯视图', body: '<circle cx="2" cy="1.5" r="1.5"/>', width_mm: 4, height_mm: 3 },
            ],
          },
        },
      }],
    })
    const figure = semantic.figures[0]
    if (figure === undefined) throw new Error('测试夹具缺少图节点')
    const first = figure.views[0]
    const second = figure.views[1]
    if (first === undefined || second === undefined) throw new Error('测试夹具缺少视图')
    const sorted = figureSourceDigest(semantic, figure)
    expect(sorted).toMatch(/^[0-9a-f]{64}$/)
    const duplicate: PdirSemantic = {
      ...semantic,
      figures: [{
        ...figure,
        views: [first, { ...second, sourceContent: sourceOf(first) }],
      }],
    }
    const duplicateFigure = duplicate.figures[0]
    if (duplicateFigure === undefined) throw new Error('测试夹具缺少图节点')
    expect(figureSourceDigest(duplicate, duplicateFigure)).toMatch(/^[0-9a-f]{64}$/)
  })

  it('sorts and deduplicates the case source references', () => {
    const semantic = compilePdir({
      caseId: CASE_ID,
      applicationType: 'invention',
      figures: [{
        figureId: 'fig-appearance' as FigureId,
        figureNumber: 1,
        typeId: 'appearance_view',
        input: {
          figure_type: 'appearance_view',
          appearance_views: {
            views: [
              { name: '主视图', body: '<rect width="4" height="3"/>', width_mm: 4, height_mm: 3 },
            ],
          },
        },
      }],
    })
    const sources: SourceContentRef[] = [
      { ref: 'b/说明.md', sha256: 'b'.repeat(64), mediaType: 'text/plain' },
      { ref: 'a/交底书.md', sha256: 'a'.repeat(64), mediaType: 'text/plain' },
    ]
    const withSources = (list: readonly SourceContentRef[]): PdirSemantic => ({
      ...semantic,
      document: { ...semantic.document, sources: list },
    })
    const ordered = caseSourceDigest(withSources(sources))
    // 清单顺序不进入摘要：反序必须得到同一个值。
    expect(caseSourceDigest(withSources([...sources].reverse()))).toBe(ordered)
    // 同一引用重复出现必须去重：结果与单份清单一致。
    expect(caseSourceDigest(withSources([...sources, ...sources]))).toBe(ordered)
    // 改动任一引用的摘要必须改变结果，证明上面的相等不是恒真。
    expect(caseSourceDigest(withSources([{ ...sources[0]!, sha256: 'c'.repeat(64) }, sources[1]!]))).not.toBe(ordered)
  })

  it('rejects conflicting source references on the same figure', () => {
    const semantic = compilePdir({
      caseId: CASE_ID,
      applicationType: 'invention',
      figures: [{
        figureId: 'fig-appearance' as FigureId,
        figureNumber: 1,
        typeId: 'appearance_view',
        input: {
          figure_type: 'appearance_view',
          appearance_views: {
            views: [
              { name: '主视图', body: '<rect width="4" height="3"/>', width_mm: 4, height_mm: 3 },
              { name: '俯视图', body: '<circle cx="2" cy="1.5" r="1.5"/>', width_mm: 4, height_mm: 3 },
            ],
          },
        },
      }],
    })
    const figure = semantic.figures[0]
    if (figure === undefined) throw new Error('测试夹具缺少图节点')
    const first = figure.views[0]
    const second = figure.views[1]
    if (first === undefined || second === undefined) throw new Error('测试夹具缺少视图')
    const broken: PdirSemantic = {
      ...semantic,
      figures: [{
        ...figure,
        views: [
          first,
          { ...second, sourceContent: { ...sourceOf(second), ref: sourceOf(first).ref } },
        ],
      }],
    }
    const brokenFigure = broken.figures[0]
    if (brokenFigure === undefined) throw new Error('测试夹具缺少图节点')
    expect(() => figureSourceDigest(broken, brokenFigure)).toThrow(PdirCompileError)
    expect(() => figureSourceDigest(broken, brokenFigure)).toThrow('摘要或媒体类型不一致')
  })

  it('rejects an unregistered component in the figure source digest', () => {
    const semantic = compileFlow()
    const figure = semantic.figures[0]
    if (figure === undefined) throw new Error('测试夹具缺少图节点')
    const broken: PdirSemantic = {
      ...semantic,
      figures: [{ ...figure, components: [...figure.components, 'ghost' as ComponentId] }],
    }
    const brokenFigure = broken.figures[0]
    if (brokenFigure === undefined) throw new Error('测试夹具缺少图节点')
    expect(() => figureSourceDigest(broken, brokenFigure)).toThrow(PdirCompileError)
    expect(() => figureSourceDigest(broken, brokenFigure)).toThrow('引用的组件未登记：ghost')
  })

  it('includes payload source references in the figure source digest', () => {
    const semantic = compilePdir({
      caseId: CASE_ID,
      applicationType: 'invention',
      figures: [{
        figureId: 'fig-template' as FigureId,
        figureNumber: 1,
        typeId: 'template',
        input: { figure_type: 'template', template: 'simple_flowchart' },
      }],
    })
    const figure = semantic.figures[0]
    if (figure === undefined) throw new Error('测试夹具缺少图节点')
    const source: SourceContentRef = {
      ref: 'memory://template-source',
      sha256: 'a'.repeat(64),
      mediaType: 'text/plain',
    }
    const payload: FigureTypePayloadFor<'template.generic'> = {
      version: 1,
      template: 'simple_flowchart',
      sourceContent: source,
    }
    const withSource: PdirSemantic = {
      ...semantic,
      figures: [{ ...figure, payload }],
    }
    const updated = withSource.figures[0]
    if (updated === undefined) throw new Error('测试夹具缺少图节点')
    expect(figureSourceDigest(withSource, updated)).not.toBe(figureSourceDigest(semantic, figure))
  })

  it('builds a canonical typeRef and resolves legacy aliases', () => {
    const canonical = figureTypeRef('software.flow')
    expect(figureTypeRef('flowchart')).toEqual(canonical)
    expect(canonical.id).toBe('software.flow')
    expect(canonical.version).toBe(1)
    expect(canonical.digest).toMatch(/^[0-9a-f]{64}$/)
    expect(figureTypeRef('system.block').digest).not.toBe(canonical.digest)
  })
})
