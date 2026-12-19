import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {
  AnchorId,
  Annotation,
  AnnotationGroupId,
  AnnotationId,
  CaseId,
  Component,
  ComponentId,
  FigureId,
  Geometry,
  GeometryAnchor,
  PdirFigure,
  PdirSemantic,
  Relation,
  RelationId,
  ViewId,
} from '@deepseek-ai/dsh-patent-core'
import { caseSemanticDigest } from '../src/figure/pdir/expectation.ts'
import { SemanticApprovalError } from '../src/figure/semantics/approval.ts'
import { FigureSolverError, solveFigure } from '../src/figure/solver/index.ts'
import type { FigureLayout, FigureLayoutProvider, FigureLayoutRequest } from '../src/figure/solver/index.ts'

/** M3-1：Solver 核心、PDIR-G 结构与逐视图锚点。 */

const CASE_ID = brandString<CaseId>('case-solver')
const FIGURE_ID = brandString<FigureId>('figure:1')
const OTHER_FIGURE_ID = brandString<FigureId>('figure:2')
const VIEW_1 = brandString<ViewId>('view:1')
const VIEW_2 = brandString<ViewId>('view:2')
const VIEW_3 = brandString<ViewId>('view:3')
const COMPONENT_1 = brandString<ComponentId>('component:1')
const COMPONENT_2 = brandString<ComponentId>('component:2')
const RELATION_ID = brandString<RelationId>('relation:1:connects:2')
const ANNOTATION_ID = brandString<AnnotationId>('annotation:1')
const ANNOTATION_GROUP_ID = brandString<AnnotationGroupId>('annotation-group:1')
const ANCHOR_ID = brandString<AnchorId>('anchor:1')

const COMPONENTS: readonly Component[] = [
  { id: COMPONENT_1, name: '壳体', numeral: '1', kind: 'structure', evidence: [] },
  { id: COMPONENT_2, name: '底座', numeral: '2', kind: 'structure', evidence: [] },
]

const RELATIONS: readonly Relation[] = [{
  id: RELATION_ID,
  source: COMPONENT_1,
  target: COMPONENT_2,
  kind: 'connects',
  direction: 'undirected',
  evidence: [],
}]

const ANNOTATION: Annotation = {
  id: ANNOTATION_ID,
  groupId: ANNOTATION_GROUP_ID,
  kind: 'numeral',
  target: { kind: 'component', viewId: VIEW_1, componentId: COMPONENT_1 },
  evidence: [],
}

const FIGURE: PdirFigure = {
  id: FIGURE_ID,
  number: 1,
  typeId: 'dot.raw',
  views: [
    { id: VIEW_1, kind: 'primary', projection: 'first-angle', evidence: [] },
    { id: VIEW_2, kind: 'auxiliary', projection: 'first-angle', evidence: [] },
    { id: VIEW_3, kind: 'detail', projection: 'first-angle', evidence: [] },
  ],
  components: [COMPONENT_1, COMPONENT_2],
  relations: [RELATION_ID],
  payload: { version: 1, dot: 'digraph { a -> b }' },
  annotations: [ANNOTATION],
  constraints: [],
  issues: [],
}

const COMPONENT_ELEMENT: Geometry = {
  id: 'element:component',
  owner: { kind: 'component', id: COMPONENT_1 },
  viewId: VIEW_1,
  role: 'outline',
  shape: {
    kind: 'polyline',
    points: [{ xMm: 0, yMm: 0 }, { xMm: 10, yMm: 0 }, { xMm: 10, yMm: 10 }],
    closed: true,
  },
  appearance: { stylePointer: '/stroke/outline' },
  fill: 'none',
  lineStyle: 'solid',
  visibility: 'visible',
}

const RELATION_ELEMENT: Geometry = {
  id: 'element:relation',
  owner: { kind: 'relation', id: RELATION_ID },
  viewId: VIEW_1,
  role: 'edge',
  shape: { kind: 'line', from: { xMm: 10, yMm: 10 }, to: { xMm: 20, yMm: 20 } },
  appearance: { stylePointer: '/stroke/edge' },
  fill: 'none',
  lineStyle: 'solid',
  visibility: 'visible',
}

const VIEW_ELEMENT: Geometry = {
  id: 'element:view',
  owner: { kind: 'view', id: VIEW_1 },
  viewId: VIEW_1,
  role: 'view-name',
  shape: { kind: 'text', origin: { xMm: 5, yMm: 0 }, text: '主视图' },
  appearance: { stylePointer: '/text/view-name' },
  fill: 'solid',
  lineStyle: 'none',
  textAnchor: 'middle',
  textDirection: 'horizontal',
  visibility: 'visible',
}

const FIGURE_ELEMENT: Geometry = {
  id: 'element:figure',
  owner: { kind: 'figure', id: FIGURE_ID },
  role: 'caption',
  shape: { kind: 'text', origin: { xMm: 80, yMm: 110 }, text: '图1' },
  appearance: { stylePointer: '/text/caption' },
  fill: 'solid',
  lineStyle: 'none',
  textAnchor: 'middle',
  textDirection: 'horizontal',
  visibility: 'visible',
}

const ANNOTATION_ELEMENT: Geometry = {
  id: 'element:annotation',
  owner: { kind: 'annotation', id: ANNOTATION_ID },
  viewId: VIEW_1,
  role: 'numeral',
  shape: { kind: 'text', origin: { xMm: 12, yMm: 6 }, text: '1' },
  appearance: { stylePointer: '/text/numeral' },
  fill: 'solid',
  lineStyle: 'none',
  textAnchor: 'start',
  textDirection: 'horizontal',
  visibility: 'visible',
}

const ELEMENTS: readonly Geometry[] = [
  COMPONENT_ELEMENT,
  RELATION_ELEMENT,
  VIEW_ELEMENT,
  FIGURE_ELEMENT,
  ANNOTATION_ELEMENT,
]

const ANCHOR_1: GeometryAnchor = {
  id: ANCHOR_ID,
  viewId: VIEW_1,
  componentId: COMPONENT_1,
  point: { xMm: 5, yMm: 5 },
  visibility: 'visible',
  source: 'auto',
}

const ANCHORS: readonly GeometryAnchor[] = [
  ANCHOR_1,
  {
    id: ANCHOR_ID,
    viewId: VIEW_2,
    componentId: COMPONENT_1,
    point: { xMm: 6, yMm: 6 },
    visibility: 'occluded',
    source: 'explicit',
  },
]

/** 由标准图元与锚点构造一个候选布局。 */
function layoutOf(overrides: {
  readonly widthMm?: number
  readonly heightMm?: number
  readonly elements?: readonly Geometry[]
  readonly anchors?: readonly GeometryAnchor[]
} = {}): FigureLayout {
  return {
    widthMm: overrides.widthMm ?? 180,
    heightMm: overrides.heightMm ?? 120,
    elements: overrides.elements ?? ELEMENTS,
    anchors: overrides.anchors ?? ANCHORS,
  }
}

/** 标准图替换其中一个图元。 */
function withElement(index: number, element: Geometry): FigureLayout {
  return layoutOf({
    elements: ELEMENTS.map((candidate, position) => position === index ? element : candidate),
  })
}

/** 去掉图元声明的视图。 */
function withoutViewId(element: Geometry): Geometry {
  const { viewId: _viewId, ...withoutView } = element
  return withoutView
}

/** 删除指定字段，用于构造缺失呈现属性的布局。 */
function withoutFields<T extends object, K extends keyof T>(value: T, ...keys: readonly K[]): Omit<T, K> {
  const copy: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (!keys.includes(key as K)) copy[key] = entry
  }
  return copy as Omit<T, K>
}

/** 以给定图构造案件级 PDIR-S。 */
function pdirOf(figure: PdirFigure = FIGURE): PdirSemantic {
  return {
    document: {
      version: 1,
      caseId: CASE_ID,
      applicationType: 'invention',
      components: COMPONENTS,
      relations: RELATIONS,
      sources: [],
    },
    figures: [figure],
  }
}

/** 写入与当前语义摘要一致的本地确认。 */
function approved(pdir: PdirSemantic = pdirOf()): PdirSemantic {
  return {
    ...pdir,
    document: {
      ...pdir.document,
      semanticConfirmation: {
        status: 'approved',
        semanticDigest: caseSemanticDigest(pdir),
        approvalReceiptRef: `figure_review@${'a'.repeat(64)}`,
      },
    },
  }
}

/** 固定返回一个布局的提供方。 */
function providerOf(layout: FigureLayout = layoutOf()): FigureLayoutProvider {
  return { typeId: 'dot.raw', layout: () => layout }
}

/** 断言布局被拒且消息可定位。 */
function expectLayoutError(layout: FigureLayout, fragment: string, figure: PdirFigure = FIGURE): void {
  try {
    solveFigure(approved(pdirOf(figure)), FIGURE_ID, providerOf(layout))
  } catch (error) {
    expect(error).toBeInstanceOf(FigureSolverError)
    expect((error as FigureSolverError).code).toBe('layout-invalid')
    expect((error as FigureSolverError).message).toContain(fragment)
    return
  }
  throw new Error('expected FigureSolverError')
}

describe('Solver 核心', () => {
  it('把批准后的 PDIR-S 求解为全毫米 PDIR-G 并保留五类 owner', () => {
    let request: FigureLayoutRequest | undefined
    const provider: FigureLayoutProvider = {
      typeId: 'dot.raw',
      layout: (input) => {
        request = input
        return layoutOf()
      },
    }
    const pdir = approved()
    const { geometry } = solveFigure(pdir, FIGURE_ID, provider)
    expect(geometry).toEqual({
      version: 2,
      figureId: FIGURE_ID,
      widthMm: 180,
      heightMm: 120,
      elements: ELEMENTS,
      anchors: ANCHORS,
    })
    expect(geometry.elements.map(element => element.owner.kind))
      .toEqual(['component', 'relation', 'view', 'figure', 'annotation'])
    expect(request?.figure).toBe(pdir.figures[0])
    expect(request?.document).toBe(pdir.document)
  })

  it('接受图级标注、圆与路径图元', () => {
    const figure = {
      ...FIGURE,
      annotations: [{
        ...ANNOTATION,
        target: { kind: 'figure' as const, figureId: FIGURE_ID },
      }],
    }
    const layout = layoutOf({
      elements: [
        withoutViewId(ANNOTATION_ELEMENT),
        {
          ...COMPONENT_ELEMENT,
          id: 'element:circle',
          owner: { kind: 'component', id: COMPONENT_2 },
          shape: { kind: 'circle', center: { xMm: 20, yMm: 20 }, radiusMm: 5 },
        },
        {
          ...COMPONENT_ELEMENT,
          id: 'element:path',
          shape: { kind: 'path', d: 'M 0 0 L 1 1' },
        },
      ],
    })
    const { geometry } = solveFigure(approved(pdirOf(figure)), FIGURE_ID, providerOf(layout))
    expect(geometry.elements.map(element => element.id))
      .toEqual(['element:annotation', 'element:circle', 'element:path'])
  })

  it('图不存在时失败', () => {
    expect(() => solveFigure(approved(), OTHER_FIGURE_ID, providerOf()))
      .toThrow(new FigureSolverError('figure-missing', `PDIR 中没有图 ${OTHER_FIGURE_ID}`))
    try {
      solveFigure(approved(), OTHER_FIGURE_ID, providerOf())
    } catch (error) {
      expect(error).toMatchObject({ code: 'figure-missing' })
    }
  })

  it('提供方图型与图不一致时失败', () => {
    const provider: FigureLayoutProvider = { typeId: 'software.flow', layout: () => layoutOf() }
    expect(() => solveFigure(approved(), FIGURE_ID, provider)).toThrow(FigureSolverError)
    expect(() => solveFigure(approved(), FIGURE_ID, provider)).toThrow(/登记为 software\.flow/)
  })

  it('未取得语义确认时不调用布局提供方', () => {
    let called = false
    const provider: FigureLayoutProvider = {
      typeId: 'dot.raw',
      layout: () => {
        called = true
        return layoutOf()
      },
    }
    expect(() => solveFigure(pdirOf(), FIGURE_ID, provider)).toThrow(SemanticApprovalError)
    expect(() => solveFigure(pdirOf(), FIGURE_ID, provider)).toThrow(/尚未取得 figure-semantic 审批/)
    expect(called).toBe(false)
  })
})

describe('Solver 结构校验', () => {
  const invalidLayouts: readonly { readonly name: string; readonly layout: FigureLayout; readonly message: string }[] = [
    { name: '画布宽为零', layout: layoutOf({ widthMm: 0 }), message: '画布宽必须为正有限数' },
    { name: '画布高非有限', layout: layoutOf({ heightMm: Number.NaN }), message: '画布高必须为正有限数' },
    { name: '没有图元', layout: layoutOf({ elements: [] }), message: '至少需要一个图元' },
    {
      name: '图元 id 为空',
      layout: withElement(0, { ...COMPONENT_ELEMENT, id: '' }),
      message: '图元 id 不能为空',
    },
    {
      name: '图元 id 重复',
      layout: layoutOf({ elements: [COMPONENT_ELEMENT, COMPONENT_ELEMENT] }),
      message: '图元 id 重复',
    },
    {
      name: '外观引用为空',
      layout: withElement(0, { ...COMPONENT_ELEMENT, appearance: { stylePointer: '' } }),
      message: 'stylePointer 不能为空',
    },
    {
      name: '缺少填充与线型',
      layout: withElement(0, withoutFields(COMPONENT_ELEMENT, 'fill', 'lineStyle')),
      message: '必须声明 fill 与 lineStyle',
    },
    {
      name: '缺少可见性',
      layout: withElement(0, withoutFields(COMPONENT_ELEMENT, 'visibility')),
      message: '必须声明 visibility',
    },
    {
      name: '文字缺少锚点与方向',
      layout: withElement(2, withoutFields(VIEW_ELEMENT, 'textAnchor', 'textDirection')),
      message: '必须声明 textAnchor 与 textDirection',
    },
    {
      name: '文字只声明锚点',
      layout: withElement(2, withoutFields(VIEW_ELEMENT, 'textDirection')),
      message: '必须同时声明',
    },
    {
      name: '非文字声明文字锚点',
      layout: withElement(0, { ...COMPONENT_ELEMENT, textAnchor: 'middle' }),
      message: '只有文字图元',
    },
    {
      name: 'owner id 为空',
      layout: withElement(0, {
        ...COMPONENT_ELEMENT,
        owner: { kind: 'component', id: brandString<ComponentId>('') },
      }),
      message: 'owner id 不能为空',
    },
    {
      name: '部件未在本图登记',
      layout: withElement(0, {
        ...COMPONENT_ELEMENT,
        owner: { kind: 'component', id: brandString<ComponentId>('component:9') },
      }),
      message: '未在本图登记',
    },
    {
      name: '关系未在本图登记',
      layout: withElement(1, {
        ...RELATION_ELEMENT,
        owner: { kind: 'relation', id: brandString<RelationId>('relation:9') },
      }),
      message: '未在本图登记',
    },
    {
      name: '视图内图元缺少 viewId',
      layout: withElement(0, withoutViewId(COMPONENT_ELEMENT)),
      message: '必须声明 viewId',
    },
    {
      name: '视图 owner 不在本图',
      layout: withElement(2, {
        ...VIEW_ELEMENT,
        owner: { kind: 'view', id: brandString<ViewId>('view:9') },
        viewId: brandString<ViewId>('view:9'),
      }),
      message: '不在图 figure:1 的视图中',
    },
    {
      name: '视图 owner 与 viewId 不一致',
      layout: withElement(2, { ...VIEW_ELEMENT, viewId: VIEW_2 }),
      message: '必须等于视图 owner',
    },
    {
      name: '图 owner 不是本图',
      layout: withElement(3, {
        ...FIGURE_ELEMENT,
        owner: { kind: 'figure', id: OTHER_FIGURE_ID },
      }),
      message: '不是本图 figure:1',
    },
    {
      name: '图级图元带 viewId',
      layout: withElement(3, { ...FIGURE_ELEMENT, viewId: VIEW_1 }),
      message: '图级图元，不得声明 viewId',
    },
    {
      name: '标注 owner 未登记',
      layout: withElement(4, {
        ...ANNOTATION_ELEMENT,
        owner: { kind: 'annotation', id: brandString<AnnotationId>('annotation:9') },
      }),
      message: '未在本图登记',
    },
    {
      name: '线条坐标非有限',
      layout: withElement(1, {
        ...RELATION_ELEMENT,
        shape: { kind: 'line', from: { xMm: Number.NaN, yMm: 0 }, to: { xMm: 1, yMm: 1 } },
      }),
      message: '必须是有限数（毫米）',
    },
    {
      name: '折线没有点',
      layout: withElement(0, { ...COMPONENT_ELEMENT, shape: { kind: 'polyline', points: [], closed: false } }),
      message: '折线至少需要一个点',
    },
    {
      name: '折线点非有限',
      layout: withElement(0, {
        ...COMPONENT_ELEMENT,
        shape: { kind: 'polyline', points: [{ xMm: 0, yMm: Number.POSITIVE_INFINITY }], closed: false },
      }),
      message: '必须是有限数（毫米）',
    },
    {
      name: '圆半径为零',
      layout: withElement(0, {
        ...COMPONENT_ELEMENT,
        shape: { kind: 'circle', center: { xMm: 0, yMm: 0 }, radiusMm: 0 },
      }),
      message: '半径必须为正数',
    },
    {
      name: '路径为空',
      layout: withElement(0, { ...COMPONENT_ELEMENT, shape: { kind: 'path', d: '  ' } }),
      message: '路径 d 不能为空',
    },
    {
      name: 'SVG 片段为空',
      layout: withElement(0, { ...COMPONENT_ELEMENT, shape: { kind: 'raw', svg: '  ' } }),
      message: 'SVG 片段不能为空',
    },
    {
      name: '文字为空',
      layout: withElement(2, {
        ...VIEW_ELEMENT,
        shape: { kind: 'text', origin: { xMm: 0, yMm: 0 }, text: '  ' },
      }),
      message: '文字不能为空',
    },
    {
      name: '锚点 id 为空',
      layout: layoutOf({
        anchors: [{ ...ANCHOR_1, id: brandString<AnchorId>('') }],
      }),
      message: '锚点 id 不能为空',
    },
    {
      name: '锚点视图不在本图',
      layout: layoutOf({ anchors: [{ ...ANCHOR_1, viewId: brandString<ViewId>('view:9') }] }),
      message: '不在图 figure:1 的视图中',
    },
    {
      name: '锚点部件未在本图登记',
      layout: layoutOf({
        anchors: [{ ...ANCHOR_1, componentId: brandString<ComponentId>('component:9') }],
      }),
      message: '未在本图登记',
    },
    {
      name: '锚点坐标非有限',
      layout: layoutOf({ anchors: [{ ...ANCHOR_1, point: { xMm: Number.NaN, yMm: 0 } }] }),
      message: '必须是有限数（毫米）',
    },
    {
      name: '锚点三元组重复',
      layout: layoutOf({ anchors: [ANCHOR_1, ANCHOR_1] }),
      message: '锚点三元组重复',
    },
    {
      name: '图元完全落在画布外',
      layout: withElement(0, {
        ...COMPONENT_ELEMENT,
        shape: { kind: 'line', from: { xMm: -10, yMm: -10 }, to: { xMm: -5, yMm: -5 } },
      }),
      message: '完全落在画布',
    },
    {
      name: '锚点越出画布',
      layout: layoutOf({ anchors: [{ ...ANCHOR_1, point: { xMm: 181, yMm: 5 } }] }),
      message: '越出画布',
    },
  ]

  it.each(invalidLayouts)('$name 被拒绝', ({ layout, message }) => {
    expectLayoutError(layout, message)
  })

  it('图元部分越出画布时仍接受', () => {
    const layout = withElement(0, {
      ...COMPONENT_ELEMENT,
      shape: { kind: 'line', from: { xMm: -1, yMm: 10 }, to: { xMm: 10, yMm: 10 } },
    })
    expect(() => solveFigure(approved(pdirOf(FIGURE)), FIGURE_ID, providerOf(layout))).not.toThrow()
  })

  it.each([
    ['绝对 L', 'M -60 10 L -50 10'],
    ['相对 l', 'm -60 10 l 10 0'],
    ['三次贝塞尔控制点在画布外', 'M -60 10 C -55 10 -50 10 -45 10'],
    ['二次贝塞尔控制点在画布外', 'M -60 10 Q -55 10 -50 10'],
    ['平滑贝塞尔控制点在画布外', 'M -60 10 S -55 10 -50 10'],
    ['绝对圆弧端点在画布外', 'M -60 10 A 5 5 0 1 0 -50 10'],
    ['相对圆弧端点在画布外', 'M -60 10 a 5 5 0 1 0 10 0'],
    ['H/V 在画布外', 'M -60 10 H -50 V 20'],
    ['相对 h/v 在画布外', 'M -60 10 h 10 v 10'],
    ['Z 闭合路径在画布外', 'M -60 10 H -50 V 20 Z'],
  ])('path 按命令解析后拒绝画布外的图元：%s', (_name, d) => {
    expectLayoutError(layoutOf({
      elements: [...ELEMENTS, { ...COMPONENT_ELEMENT, id: 'element:path', shape: { kind: 'path', d } }],
    }), '完全落在画布')
  })

  it.each([
    ['未知命令', 'X -60 10'],
    ['无法分词的内容', '中'],
    ['参数不足', 'M 10'],
    ['参数中夹命令字母', 'M 10 L 20 20'],
    ['Z 后出现裸数字', 'Z 5 5'],
    ['M 的隐式 L 参数', 'M 10 10 20 20'],
    ['只有 Z', 'Z'],
  ])('path 无法量测时跳过画布判定：%s', (_name, d) => {
    expect(() => solveFigure(approved(pdirOf(FIGURE)), FIGURE_ID, providerOf(layoutOf({
      elements: [...ELEMENTS, { ...COMPONENT_ELEMENT, id: 'element:path', shape: { kind: 'path', d } }],
    })))).not.toThrow()
  })

  it('圆、文字与 raw 图元按各自口径量测', () => {
    const accept = (shape: Geometry['shape']): void => {
      const element = shape.kind === 'text'
        ? { ...COMPONENT_ELEMENT, id: 'element:shape', shape, textAnchor: 'start' as const, textDirection: 'horizontal' as const }
        : { ...COMPONENT_ELEMENT, id: 'element:shape', shape }
      expect(() => solveFigure(approved(pdirOf(FIGURE)), FIGURE_ID, providerOf(layoutOf({
        elements: [...ELEMENTS, element],
      })))).not.toThrow()
    }
    accept({ kind: 'circle', center: { xMm: 5, yMm: 5 }, radiusMm: 1 })
    accept({ kind: 'text', origin: { xMm: 5, yMm: 5 }, text: 'x' })
    accept({ kind: 'raw', svg: '<g/>' })
    expectLayoutError(layoutOf({
      elements: [...ELEMENTS, {
        ...COMPONENT_ELEMENT,
        id: 'element:circle',
        shape: { kind: 'circle', center: { xMm: -10, yMm: 10 }, radiusMm: 2 },
      }],
    }), '完全落在画布')
    expectLayoutError(layoutOf({
      elements: [...ELEMENTS, {
        ...COMPONENT_ELEMENT,
        id: 'element:text',
        shape: { kind: 'text', origin: { xMm: -10, yMm: -10 }, text: 'x' },
        textAnchor: 'start',
        textDirection: 'horizontal',
      }],
    }), '完全落在画布')
  })

  it('图级标注目标不是本图时失败', () => {
    const figure = {
      ...FIGURE,
      annotations: [{
        ...ANNOTATION,
        target: { kind: 'figure' as const, figureId: OTHER_FIGURE_ID },
      }],
    }
    expectLayoutError(
      withElement(4, withoutViewId(ANNOTATION_ELEMENT)),
      '不是本图 figure:1',
      figure,
    )
  })

  it('图级标注的目标并不携带 viewId 时失败', () => {
    const figure = {
      ...FIGURE,
      annotations: [{
        ...ANNOTATION,
        target: { kind: 'figure' as const, figureId: FIGURE_ID },
      }],
    }
    expectLayoutError(
      withElement(4, { ...ANNOTATION_ELEMENT, viewId: VIEW_1 }),
      '图级标注，不得声明 viewId',
      figure,
    )
  })

  it('标注目标视图与图元视图不一致时失败', () => {
    expectLayoutError(
      withElement(4, { ...ANNOTATION_ELEMENT, viewId: VIEW_2 }),
      '必须等于标注目标视图',
    )
  })

  it('标注目标视图不在本图时失败', () => {
    const view9 = brandString<ViewId>('view:9')
    const figure = {
      ...FIGURE,
      annotations: [{
        ...ANNOTATION,
        target: { kind: 'view' as const, viewId: view9 },
      }],
    }
    expectLayoutError(
      withElement(4, { ...ANNOTATION_ELEMENT, viewId: view9 }),
      '不在图 figure:1 的视图中',
      figure,
    )
  })
})
