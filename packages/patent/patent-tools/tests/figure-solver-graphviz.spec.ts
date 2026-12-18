import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {
  CaseId,
  Component,
  ComponentId,
  FigureId,
  Geometry,
  PdirFigure,
  PdirSemantic,
  RelationId,
  Shape,
} from '@deepseek-ai/dsh-patent-core'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { instance } from '@viz-js/viz'
import { GraphvizLayoutError, parseGraphvizLayout } from '../src/figure/graphviz-layout.ts'
import type { GraphvizLayout } from '../src/figure/graphviz-layout.ts'
import { resolveDrawingStyle } from '../src/figure/style.ts'
import { compilePdir } from '../src/figure/pdir/compile.ts'
import { caseSemanticDigest } from '../src/figure/pdir/expectation.ts'
import { SemanticApprovalError } from '../src/figure/semantics/approval.ts'
import { FigureSolverError, GraphvizLayoutRenderError } from '../src/figure/solver/contracts.ts'
import { solveGraphvizFigure } from '../src/figure/solver/graphviz.ts'
import {
  BLOCK_LAYOUT_SOURCE,
  BLOCK_TYPE_ID,
  captureGraphvizLayout,
  FLOWCHART_LAYOUT_SOURCE,
  FLOWCHART_TYPE_ID,
  graphvizLayoutSourceFor,
  GRAPHVIZ_LAYOUT_SOURCES,
  HIERARCHY_LAYOUT_SOURCE,
  HIERARCHY_TYPE_ID,
  STATE_LAYOUT_SOURCE,
  STATE_TYPE_ID,
} from '../src/figure/solver/providers/graphviz.ts'
import type { GraphvizLayoutSource } from '../src/figure/solver/providers/graphviz.ts'
import type { FigureLayoutRequest } from '../src/figure/solver/contracts.ts'
import { loadManifest } from './figure-baseline-harness.ts'

/** M3-3：Graphviz 图型的布局结果回写为 PDIR-G，且与同一 DOT 的 SVG 输出等价。 */

const CASE_ID = brandString<CaseId>('case-graphviz-solver')
const FIGURE_ID = brandString<FigureId>('figure:1')
const MM_PER_PT = 25.4 / 72
/** P0-6 登记的点坐标容差，换算为毫米。 */
const DOT_TOLERANCE_MM = loadManifest().tolerances.equivalent.dotPt * MM_PER_PT
const viz = await instance()

/** 渲染 Graphviz json 布局文本。 */
async function renderLayout(dot: string): Promise<string> {
  return viz.renderString(dot, { format: 'json', engine: 'dot' })
}

/** 渲染 Graphviz SVG。 */
async function renderSvg(dot: string): Promise<string> {
  return viz.renderString(dot, { format: 'svg', engine: 'dot' })
}

/** 流程图工具输入：椭圆、矩形、菱形与平行四边形。 */
function flowchartInput(): JsonValue {
  return {
    figure_type: 'flowchart',
    steps: [
      { id: 'start', label: '开始', shape: 'ellipse', next: ['s1'] },
      { id: 's1', label: '处理', next: [{ id: 'd', label: '是' }] },
      { id: 'd', label: '成功？', shape: 'diamond', next: [{ id: 'done', label: '是' }] },
      { id: 'done', label: '结束', shape: 'parallelogram', next: [] },
    ],
  }
}

/** 状态图工具输入：初态、圆角框与双圆终态。 */
function stateInput(): JsonValue {
  return {
    figure_type: 'state_diagram',
    states: [
      { id: 'init', label: '', kind: 'initial' },
      { id: 'idle', label: '待机' },
      { id: 'done', label: '完成', kind: 'final' },
    ],
    transitions: [
      { from: 'init', to: 'idle' },
      { from: 'idle', to: 'done', label: '完成' },
    ],
  }
}

/** 框图工具输入：输入块与存储块。 */
function blockInput(): JsonValue {
  return {
    figure_type: 'block_diagram',
    blocks: [
      { id: 'input', label: '输入设备', type: 'input' },
      { id: 'store', label: '存储', type: 'storage' },
    ],
    connections: [{ from: 'input', to: 'store', label: '数据' }],
  }
}

/** 层级图工具输入：两层层级。 */
function hierarchyInput(): JsonValue {
  return {
    figure_type: 'component_hierarchy',
    tree: [{ id: 'root', label: '系统', children: [{ id: 'part', label: '部件' }] }],
  }
}

/** 编译单图，不写语义确认。 */
function compiledFigure(typeId: string, input: JsonValue): PdirSemantic {
  return compilePdir({
    caseId: CASE_ID,
    applicationType: 'invention',
    figures: [{ figureId: FIGURE_ID, figureNumber: 1, typeId, input }],
  })
}

/** 写入与当前 PDIR 绑定的语义确认。 */
function approve(pdir: PdirSemantic): PdirSemantic {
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

/** 编译并审批单图。 */
function approvedPdir(typeId: string, input: JsonValue): PdirSemantic {
  return approve(compiledFigure(typeId, input))
}

/** 取图与文档的布局请求。 */
function requestOf(pdir: PdirSemantic): FigureLayoutRequest {
  const figure = pdir.figures[0]
  if (figure === undefined) throw new Error('test pdir has no figure')
  return { figure, document: pdir.document, style: resolveDrawingStyle({ office: 'cnipa', typeId: figure.typeId }) }
}

/** 取已登记的布局来源；缺失即测试夹具错误。 */
function sourceOf(typeId: string): GraphvizLayoutSource {
  const source = graphvizLayoutSourceFor(typeId)
  if (source === undefined) throw new Error(`missing layout source: ${typeId}`)
  return source
}

/** 解析 SVG 的 viewBox 宽高。 */
function svgViewBox(svg: string): readonly [number, number] {
  const match = /viewBox="([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+)"/.exec(svg)
  if (match === null) throw new Error('SVG has no viewBox')
  return [Number(match[3]), Number(match[4])]
}

/** 取 Graphviz 节点组里的多边形顶点（SVG 用户单位）。 */
function svgNodePolygon(svg: string, id: string): readonly (readonly [number, number])[] {
  const group = new RegExp(
    `<g id="node[^"]*" class="node">\\s*<title>${id}</title>([\\s\\S]*?)</g>`,
  ).exec(svg)
  if (group === null) throw new Error(`SVG has no node group: ${id}`)
  const polygon = /<polygon[^>]*points="([^"]+)"/.exec(group[1] as string)
  if (polygon === null) throw new Error(`SVG node has no polygon: ${id}`)
  return (polygon[1] as string).trim().split(/\s+/).map((pair) => {
    const [x, y] = pair.split(',').map(Number)
    return [x as number, y as number] as const
  })
}

/** 取某部件、某形状的图元。 */
function componentShape(
  geometry: { readonly elements: readonly Geometry[] },
  id: string,
  kind: Shape['kind'],
): readonly Geometry[] {
  return geometry.elements.filter(element =>
    element.owner.kind === 'component' && String(element.owner.id) === id && element.shape.kind === kind)
}

/** 取某关系、某形状的图元。 */
function relationShapes(
  geometry: { readonly elements: readonly Geometry[] },
  kind: Shape['kind'],
): readonly Geometry[] {
  return geometry.elements.filter(element => element.owner.kind === 'relation' && element.shape.kind === kind)
}

/** 合成一份只保留指定节点与边的布局，供分支用例使用。 */
function syntheticLayout(
  nodes: GraphvizLayout['nodes'],
  edges: GraphvizLayout['edges'],
  bounds: GraphvizLayout['bounds'] = { x0Pt: 0, y0Pt: 0, x1Pt: 100, y1Pt: 100 },
): GraphvizLayout {
  return { bounds, nodes, edges }
}

/** 流程图三条边的空绘制结果。 */
function emptyFlowEdges(): GraphvizLayout['edges'] {
  return [
    { tail: 'start', head: 's1', outlines: [], texts: [] },
    { tail: 's1', head: 'd', outlines: [], texts: [] },
    { tail: 'd', head: 'done', outlines: [], texts: [] },
  ]
}

/** 用真实 Graphviz 求解一张图。 */
async function solve(typeId: string, input: JsonValue): Promise<{
  readonly pdir: PdirSemantic
  readonly geometry: Awaited<ReturnType<typeof solveGraphvizFigure>>
}> {
  const pdir = approvedPdir(typeId, input)
  const geometry = await solveGraphvizFigure(pdir, FIGURE_ID, { fontName: 'Helvetica' }, renderLayout)
  return { pdir, geometry }
}

describe('M3-3 Graphviz 布局回写', () => {
  it('解析真实 json 布局并登记四类来源', async () => {
    const pdir = approvedPdir(FLOWCHART_TYPE_ID, flowchartInput())
    const source = sourceOf(FLOWCHART_TYPE_ID)
    const dot = source.dot(requestOf(pdir), { fontName: 'Helvetica' })
    const layout = parseGraphvizLayout(await renderLayout(dot))
    expect(layout.nodes.map(node => node.id)).toEqual(['start', 's1', 'd', 'done'])
    expect(layout.nodes[0]?.outlines[0]?.kind).toBe('ellipse')
    expect(layout.nodes[1]?.texts[0]?.text).toBe('102. 处理')
    expect(layout.edges.map(edge => [edge.tail, edge.head])).toEqual([
      ['start', 's1'],
      ['s1', 'd'],
      ['d', 'done'],
    ])
    expect(layout.edges[1]?.texts[0]?.text).toBe('是')
    expect(layout.bounds.x1Pt).toBeGreaterThan(layout.bounds.x0Pt)
    expect(GRAPHVIZ_LAYOUT_SOURCES.map(source => source.typeId)).toEqual([
      FLOWCHART_TYPE_ID,
      STATE_TYPE_ID,
      BLOCK_TYPE_ID,
      HIERARCHY_TYPE_ID,
    ])
    expect(graphvizLayoutSourceFor('dot.raw')).toBeUndefined()
    expect(graphvizLayoutSourceFor('template.generic')).toBeUndefined()
    expect(graphvizLayoutSourceFor('electrical.circuit')).toBeUndefined()
    expect(FLOWCHART_LAYOUT_SOURCE).toBe(source)
    expect(STATE_LAYOUT_SOURCE.typeId).toBe(STATE_TYPE_ID)
    expect(BLOCK_LAYOUT_SOURCE.typeId).toBe(BLOCK_TYPE_ID)
    expect(HIERARCHY_LAYOUT_SOURCE.typeId).toBe(HIERARCHY_TYPE_ID)
  })

  it('流程图：画布与节点轮廓和同一 DOT 的 SVG 输出逐点一致', async () => {
    const pdir = approvedPdir(FLOWCHART_TYPE_ID, flowchartInput())
    const source = sourceOf(FLOWCHART_TYPE_ID)
    const dot = source.dot(requestOf(pdir), { fontName: 'Helvetica' })
    const svg = await renderSvg(dot)
    const layout = parseGraphvizLayout(await renderLayout(dot))
    const geometry = await solveGraphvizFigure(pdir, FIGURE_ID, { fontName: 'Helvetica' }, renderLayout)
    const [viewWidth, viewHeight] = svgViewBox(svg)
    const bbHeight = layout.bounds.y1Pt - layout.bounds.y0Pt
    expect(geometry.widthMm).toBeCloseTo((layout.bounds.x1Pt - layout.bounds.x0Pt) * MM_PER_PT, 6)
    expect(geometry.heightMm).toBeCloseTo(bbHeight * MM_PER_PT, 6)
    // Graphviz 的 SVG 视口按整数点取整，画布只承诺与 json 布局同值。
    expect(Math.abs(viewWidth - (layout.bounds.x1Pt - layout.bounds.x0Pt) - 8)).toBeLessThanOrEqual(0.5)
    expect(Math.abs(viewHeight - bbHeight - 8)).toBeLessThanOrEqual(0.5)
    const polygon = componentShape(geometry, 's1', 'polyline')[0]
    expect(polygon).toBeDefined()
    const shape = polygon?.shape
    expect(shape?.kind).toBe('polyline')
    if (shape?.kind !== 'polyline') return
    const expected = svgNodePolygon(svg, 's1').map(([x, y]) => ({
      xMm: (x - layout.bounds.x0Pt) * MM_PER_PT,
      yMm: (layout.bounds.y1Pt + y) * MM_PER_PT,
    }))
    // SVG 多边形重复首点闭合；PDIR-G 用 closed 标记，不重复点。
    const firstExpected = expected[0]
    const lastExpected = expected[expected.length - 1]
    const unclosed = firstExpected !== undefined && lastExpected !== undefined
      && firstExpected.xMm === lastExpected.xMm && firstExpected.yMm === lastExpected.yMm
      ? expected.slice(0, -1)
      : expected
    expect(shape.points).toHaveLength(unclosed.length)
    shape.points.forEach((actual, index) => {
      const expectedPoint = unclosed[index] as { readonly xMm: number; readonly yMm: number }
      expect(Math.abs(actual.xMm - expectedPoint.xMm)).toBeLessThanOrEqual(DOT_TOLERANCE_MM)
      expect(Math.abs(actual.yMm - expectedPoint.yMm)).toBeLessThanOrEqual(DOT_TOLERANCE_MM)
    })
    expect(componentShape(geometry, 'start', 'path')).toHaveLength(1)
    expect(componentShape(geometry, 'd', 'polyline')).toHaveLength(1)
    expect(componentShape(geometry, 'done', 'polyline')).toHaveLength(1)
    expect(relationShapes(geometry, 'path')).toHaveLength(3)
    expect(relationShapes(geometry, 'polyline')).toHaveLength(3)
    expect(geometry.anchors.map(anchor => anchor.componentId)).toEqual(['start', 's1', 'd', 'done'])
    expect(geometry.anchors.every(anchor => anchor.visibility === 'visible' && anchor.source === 'auto')).toBe(true)
    expect(geometry.anchors).toHaveLength(layout.nodes.length)
    for (const anchor of geometry.anchors) {
      const node = layout.nodes.find(candidate => candidate.id === String(anchor.componentId))
      expect(node).toBeDefined()
      if (node === undefined) continue
      expect(anchor.point.xMm).toBeCloseTo((node.center.xPt - layout.bounds.x0Pt) * MM_PER_PT, 9)
      expect(anchor.point.yMm).toBeCloseTo((layout.bounds.y1Pt - node.center.yPt) * MM_PER_PT, 9)
    }
  })

  it('状态图：初态为实心圆、终态为两个圆、圆角框为空心路径', async () => {
    const { geometry } = await solve(STATE_TYPE_ID, stateInput())
    const initial = componentShape(geometry, 'init', 'circle')
    expect(initial).toHaveLength(1)
    const circle = initial[0]?.shape
    expect(circle?.kind).toBe('circle')
    if (circle?.kind === 'circle') expect(circle.radiusMm).toBeCloseTo(9 * MM_PER_PT, 6)
    expect(initial[0]?.fill).toBe('solid')
    expect(initial[0]?.lineStyle).toBe('solid')
    expect(componentShape(geometry, 'idle', 'path')[0]?.fill).toBe('none')
    expect(relationShapes(geometry, 'polyline').every(element => element.fill === 'solid')).toBe(true)
    expect(geometry.version).toBe(2)
    expect(componentShape(geometry, 'init', 'text')).toHaveLength(0)
    expect(componentShape(geometry, 'idle', 'path')).toHaveLength(1)
    expect(componentShape(geometry, 'done', 'circle')).toHaveLength(2)
    expect(geometry.anchors).toHaveLength(3)
    const labels = relationShapes(geometry, 'text')
    expect(labels).toHaveLength(1)
    expect(labels[0]?.shape.kind === 'text' ? labels[0].shape.text : undefined).toBe('完成')
    expect(labels[0]?.textAnchor).toBe('middle')
  })

  it('框图：输入块为多边形、存储块为两条贝塞尔路径', async () => {
    const { geometry } = await solve(BLOCK_TYPE_ID, blockInput())
    const input = componentShape(geometry, 'input', 'polyline')
    expect(input).toHaveLength(1)
    expect(input[0]?.shape).toMatchObject({ kind: 'polyline', closed: true })
    const store = componentShape(geometry, 'store', 'path')
    expect(store).toHaveLength(2)
    for (const element of store) {
      expect(element.shape.kind).toBe('path')
      const d = element.shape.kind === 'path' ? element.shape.d : ''
      expect(d).toContain(' C ')
    }
    expect(relationShapes(geometry, 'path')).toHaveLength(1)
    expect(relationShapes(geometry, 'polyline')).toHaveLength(1)
    expect(relationShapes(geometry, 'text')).toHaveLength(1)
  })

  it('层级图：椭圆节点与父子边回写到部件与关系', async () => {
    const { pdir, geometry } = await solve(HIERARCHY_TYPE_ID, hierarchyInput())
    const figure = pdir.figures[0]
    expect(figure?.relations).toHaveLength(1)
    expect(componentShape(geometry, 'root', 'path')).toHaveLength(1)
    expect(componentShape(geometry, 'part', 'path')).toHaveLength(1)
    expect(relationShapes(geometry, 'path')).toHaveLength(1)
    expect(geometry.anchors.map(anchor => anchor.componentId)).toEqual(['root', 'part'])
  })

  it('文字对齐保留基线锚点与文字锚点，短贝塞尔退化为折线', () => {
    const pdir = approvedPdir(FLOWCHART_TYPE_ID, flowchartInput())
    const layout = syntheticLayout(
      [
        {
          id: 'start',
          center: { xPt: 10, yPt: 20 },
          outlines: [{ kind: 'bezier', points: [{ xPt: 0, yPt: 0 }, { xPt: 10, yPt: 0 }], fill: 'none', lineStyle: 'solid' }],
          texts: [
            { text: 'L', xPt: 10, yPt: 20, widthPt: 10, align: 'l' },
            { text: 'R', xPt: 30, yPt: 20, widthPt: 10, align: 'r' },
          ],
        },
      ],
      emptyFlowEdges(),
    )
    const result = captureGraphvizLayout(requestOf(pdir), layout)
    const texts = result.elements.filter(element => element.shape.kind === 'text')
    expect(texts.map(element => element.shape.kind === 'text' ? element.shape.origin.xMm : undefined)).toEqual([
      10 * MM_PER_PT,
      30 * MM_PER_PT,
    ])
    expect(texts.map(element => element.textAnchor)).toEqual(['start', 'end'])
    const path = result.elements.find(element => element.shape.kind === 'path')
    expect(path?.shape.kind === 'path' ? path.shape.d : '').toContain(' L ')
  })

  it('开口折线轮廓保留为折线', () => {
    const pdir = approvedPdir(FLOWCHART_TYPE_ID, flowchartInput())
    const layout = syntheticLayout(
      [
        {
          id: 's1',
          center: { xPt: 10, yPt: 20 },
          outlines: [{ kind: 'polyline', points: [{ xPt: 0, yPt: 0 }, { xPt: 10, yPt: 0 }], fill: 'none', lineStyle: 'solid' }],
          texts: [],
        },
      ],
      emptyFlowEdges(),
    )
    const result = captureGraphvizLayout(requestOf(pdir), layout)
    expect(result.elements.some(element => element.shape.kind === 'polyline')).toBe(true)
  })

  it('节点不在本图、边没有关系、关系未画成边、画布为空均失败', () => {
    const pdir = approvedPdir(FLOWCHART_TYPE_ID, flowchartInput())
    const request = requestOf(pdir)
    const unknownNode = syntheticLayout(
      [{ id: 'ghost', center: { xPt: 0, yPt: 0 }, outlines: [], texts: [] }],
      [],
    )
    expect(() => captureGraphvizLayout(request, unknownNode)).toThrow(FigureSolverError)
    const unknownEdge = syntheticLayout([], [{ tail: 'start', head: 'ghost', outlines: [], texts: [] }])
    expect(() => captureGraphvizLayout(request, unknownEdge)).toThrow(/没有对应的关系/)
    expect(() => captureGraphvizLayout(request, syntheticLayout([], []))).toThrow(/缺少关系的边/)
    expect(() => captureGraphvizLayout(request, syntheticLayout([], emptyFlowEdges(), {
      x0Pt: 10,
      y0Pt: 10,
      x1Pt: 10,
      y1Pt: 20,
    }))).toThrow(/画布为空/)
  })

  it('关系未登记在案件文档时失败', () => {
    const pdir = approve(compiledFigure(FLOWCHART_TYPE_ID, flowchartInput()))
    const figure = pdir.figures[0]
    if (figure === undefined) throw new Error('missing figure')
    const broken: PdirFigure = { ...figure, relations: [...figure.relations, brandString<RelationId>('rel:missing')] }
    expect(() => sourceOf(FLOWCHART_TYPE_ID).dot({ figure: broken, document: pdir.document }, { fontName: 'Helvetica' }))
      .toThrow(/关系未登记/)
    expect(() => captureGraphvizLayout({ ...requestOf(pdir), figure: broken }, syntheticLayout([], [])))
      .toThrow(/关系未登记/)
  })

  it('组件未登记时 DOT 重建失败', () => {
    const pdir = approvedPdir(FLOWCHART_TYPE_ID, flowchartInput())
    const request = requestOf(pdir)
    const document = { ...pdir.document, components: pdir.document.components.filter(component => component.id !== 'start') }
    const figure = request.figure
    expect(() => sourceOf(FLOWCHART_TYPE_ID).dot({ figure, document }, { fontName: 'Helvetica' }))
      .toThrow(/组件未登记/)
    const stateFigure = {
      ...figure,
      typeId: STATE_TYPE_ID,
      payload: { version: 1, state_diagram: { states: [{ componentId: figure.components[0] as Component['id'], kind: 'normal' }] } },
    } as PdirFigure
    expect(() => sourceOf(STATE_TYPE_ID).dot({ figure: stateFigure, document }, { fontName: 'Helvetica' }))
      .toThrow(/组件未登记/)
    const blockFigure = {
      ...figure,
      typeId: BLOCK_TYPE_ID,
      payload: { version: 1, block_diagram: { blocks: [{ componentId: figure.components[0] as Component['id'], type: 'input' }] } },
    } as PdirFigure
    expect(() => sourceOf(BLOCK_TYPE_ID).dot({ figure: blockFigure, document }, { fontName: 'Helvetica' }))
      .toThrow(/组件未登记/)
    const hierarchyFigure = { ...figure, typeId: HIERARCHY_TYPE_ID, payload: { version: 1 } } as PdirFigure
    expect(() => sourceOf(HIERARCHY_TYPE_ID).dot({ figure: hierarchyFigure, document }, { fontName: 'Helvetica' }))
      .toThrow(/组件未登记/)
  })

  it('层级图拒绝循环与图外父组件', () => {
    const pdir = approvedPdir(HIERARCHY_TYPE_ID, hierarchyInput())
    const figure = pdir.figures[0]
    if (figure === undefined) throw new Error('missing figure')
    const withParent = (parentOf: (id: string) => string | undefined): readonly Component[] =>
      pdir.document.components.map((component) => {
        const parent = parentOf(component.id)
        return { ...component, ...(parent === undefined ? {} : { parent: brandString<ComponentId>(parent) }) }
      })
    const cycle = { ...pdir.document, components: withParent(id => id === 'root' ? 'part' : 'root') }
    expect(() => sourceOf(HIERARCHY_TYPE_ID).dot({ figure, document: cycle }, { fontName: 'Helvetica' }))
      .toThrow(/不在本图/)
    const outside = { ...pdir.document, components: withParent(id => id === 'root' ? 'ghost' : undefined) }
    expect(() => sourceOf(HIERARCHY_TYPE_ID).dot({ figure, document: outside }, { fontName: 'Helvetica' }))
      .toThrow(/不在本图/)
  })

  it('字体字号与显式标号进入 DOT', () => {
    const input = { ...flowchartInput() as Record<string, JsonValue>, numerals: { start: '12' } }
    const pdir = approvedPdir(FLOWCHART_TYPE_ID, input)
    const dot = sourceOf(FLOWCHART_TYPE_ID).dot(requestOf(pdir), { fontName: 'Noto Sans CJK SC', fontPt: 12 })
    expect(dot).toContain('fontname="Noto Sans CJK SC"')
    expect(dot).toContain('fontsize=12')
    expect(dot).toContain('12. 开始')
  })

  it('未审批不出图，渲染器不会被调用', async () => {
    const pdir = compiledFigure(FLOWCHART_TYPE_ID, flowchartInput())
    let called = false
    await expect(solveGraphvizFigure(pdir, FIGURE_ID, { fontName: 'Helvetica' }, async () => {
      called = true
      return ''
    })).rejects.toBeInstanceOf(SemanticApprovalError)
    expect(called).toBe(false)
  })

  it('图不存在、图型无来源、渲染失败与布局非法都报求解失败', async () => {
    const pdir = approvedPdir(FLOWCHART_TYPE_ID, flowchartInput())
    await expect(solveGraphvizFigure(pdir, brandString<FigureId>('figure:missing'), { fontName: 'Helvetica' }, renderLayout))
      .rejects.toMatchObject({ code: 'figure-missing' })
    const raw = approvedPdir('dot.raw', { figure_type: 'raw_dot', dot: 'digraph { a -> b }' })
    await expect(solveGraphvizFigure(raw, FIGURE_ID, { fontName: 'Helvetica' }, renderLayout))
      .rejects.toThrow(/没有 Graphviz 布局来源/)
    await expect(solveGraphvizFigure(pdir, FIGURE_ID, { fontName: 'Helvetica' }, async () => {
      throw new Error('boom')
    })).rejects.toMatchObject({ code: 'render-failed', message: /Graphviz 布局渲染失败：boom/ })
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- drives the non-Error rejection branch
    await expect(solveGraphvizFigure(pdir, FIGURE_ID, { fontName: 'Helvetica' }, () => Promise.reject('plain-boom')))
      .rejects.toMatchObject({ code: 'render-failed', message: /Graphviz 布局渲染失败：plain-boom/ })
    await expect(solveGraphvizFigure(pdir, FIGURE_ID, { fontName: 'Helvetica' }, async () => 'not json'))
      .rejects.toBeInstanceOf(FigureSolverError)
  })

  it('渲染器的分类失败保留安装缺失、渲染失败与取消三类', async () => {
    const pdir = approvedPdir(FLOWCHART_TYPE_ID, flowchartInput())
    const solve = (code: 'not-installed' | 'render-failed' | 'aborted') =>
      solveGraphvizFigure(pdir, FIGURE_ID, { fontName: 'Helvetica' }, () => Promise.reject(new GraphvizLayoutRenderError(code, `${code}-reason`)))
    await expect(solve('not-installed')).rejects.toMatchObject({
      code: 'renderer-not-installed',
      message: 'Graphviz 布局渲染失败：not-installed-reason',
    })
    await expect(solve('render-failed')).rejects.toMatchObject({ code: 'render-failed' })
    await expect(solve('aborted')).rejects.toMatchObject({ code: 'aborted' })
  })
})

describe('M3-3 Graphviz 布局解析边界', () => {
  /** 期望解析失败。 */
  function expectInvalid(json: unknown, message: RegExp): void {
    expect(() => parseGraphvizLayout(typeof json === 'string' ? json : JSON.stringify(json))).toThrow(message)
  }

  it('拒绝非 JSON、非对象与非法画布', () => {
    expect(() => parseGraphvizLayout('{')).toThrow(GraphvizLayoutError)
    expectInvalid([], /必须是对象/)
    expectInvalid({ objects: [], edges: [] }, /缺少 bb/)
    expectInvalid({ bb: '0,0,10', objects: [], edges: [] }, /不是四元组/)
    expectInvalid({ bb: '0,0,x,10', objects: [], edges: [] }, /第 3 项不是有限数/)
    expectInvalid({ bb: '0,0,0,10', objects: [], edges: [] }, /非空矩形/)
    expectInvalid({ bb: '0,0,10,0', objects: [], edges: [] }, /非空矩形/)
  })

  it('拒绝非法节点与绘制指令', () => {
    const base = { bb: '0,0,100,100', edges: [] }
    expectInvalid({ ...base, objects: {} }, /objects 必须是数组/)
    expectInvalid({ ...base, objects: [1] }, /节点 #1必须是对象/)
    expectInvalid({ ...base, objects: [{ pos: '1,2' }] }, /name 必须是字符串/)
    expectInvalid({ ...base, objects: [{ name: 'a', pos: 1 }] }, /pos 必须是字符串/)
    expectInvalid({ ...base, objects: [{ name: 'a', pos: 'x' }] }, /pos 不是 x,y 坐标/)
    expectInvalid({ ...base, objects: [{ name: 'a', pos: '1,2', _draw_: {} }] }, /_draw_ 必须是数组/)
    expectInvalid({ ...base, objects: [{ name: 'a', pos: '1,2', _draw_: [1] }] }, /第 1 条指令必须是对象/)
    expectInvalid({ ...base, objects: [{ name: 'a', pos: '1,2', _draw_: [{ op: 1 }] }] }, /op 必须是字符串/)
    expectInvalid({ ...base, objects: [{ name: 'a', pos: '1,2', _draw_: [{ op: 'p' }] }] }, /points\s*必须是数组/)
    expectInvalid({ ...base, objects: [{ name: 'a', pos: '1,2', _draw_: [{ op: 'p', points: [[1, 2]] }] }] }, /至少需要两个点/)
    expectInvalid({ ...base, objects: [{ name: 'a', pos: '1,2', _draw_: [{ op: 'p', points: [[1, 2], 3] }] }] }, /必须是 \[x, y\]/)
    expectInvalid({ ...base, objects: [{ name: 'a', pos: '1,2', _draw_: [{ op: 'p', points: [[1, 2], [3]] }] }] }, /必须是 \[x, y\]/)
    expectInvalid({ ...base, objects: [{ name: 'a', pos: '1,2', _draw_: [{ op: 'p', points: [[1, 2], ['3', 4]] }] }] }, /坐标必须是有限数/)
    expectInvalid({ ...base, objects: [{ name: 'a', pos: '1,2', _draw_: [{ op: 'p', points: [[1, 2], [3, Number.NaN]] }] }] }, /坐标必须是有限数/)
    expectInvalid({ ...base, objects: [{ name: 'a', pos: '1,2', _draw_: [{ op: 'e', rect: [1, 2, 3] }] }] }, /必须是四元素数组/)
    expectInvalid({ ...base, objects: [{ name: 'a', pos: '1,2', _draw_: [{ op: 'e', rect: [1, 2, 3, '4'] }] }] }, /第 4 项必须是有限数/)
    expectInvalid({ ...base, objects: [{ name: 'a', pos: '1,2', _draw_: [{ op: 'T', align: 'x' }] }] }, /align 只能是/)
    expectInvalid({ ...base, objects: [{ name: 'a', pos: '1,2', _draw_: [{ op: 'T', align: 'c' }] }] }, /pt\s*必须是/)
    expectInvalid({ ...base, objects: [{ name: 'a', pos: '1,2', _draw_: [{ op: 'T', align: 'c', pt: [1, 2] }] }] }, /text 必须是字符串/)
    expectInvalid({ ...base, objects: [{ name: 'a', pos: '1,2', _draw_: [{ op: 'T', align: 'c', pt: [1, 2], text: 'x' }] }] }, /width 必须是有限数/)
  })

  it('拒绝非法边', () => {
    const node = { name: 'a', pos: '1,2' }
    const base = { bb: '0,0,100,100', objects: [node] }
    expectInvalid({ ...base, edges: {} }, /edges 必须是数组/)
    expectInvalid({ ...base, edges: [1] }, /边 #1必须是对象/)
    expectInvalid({ ...base, edges: [{ head: 0 }] }, /tail 必须是有限数/)
    expectInvalid({ ...base, edges: [{ tail: 1.5, head: 0 }] }, /tail 索引越界/)
    expectInvalid({ ...base, edges: [{ tail: -1, head: 0 }] }, /tail 索引越界/)
    expectInvalid({ ...base, edges: [{ tail: 0, head: 2 }] }, /head 索引越界/)
    expectInvalid({ ...base, edges: [{ tail: 0, head: 0, _hdraw_: [{}] }] }, /op 必须是字符串/)
    expectInvalid({ ...base, edges: [{ tail: Number.NaN, head: 0 }] }, /tail 必须是有限数/)
  })

  it('解析开口折线、填充贝塞尔与左右对齐文字', () => {
    const layout = parseGraphvizLayout(JSON.stringify({
      bb: '0,0,100,100',
      objects: [{
        name: 'a',
        pos: '10,20',
        _draw_: [
          { op: 'L', points: [[0, 0], [10, 0]] },
          { op: 'B', points: [[0, 0], [1, 1], [2, 2], [3, 3]] },
          { op: 'T', align: 'l', pt: [1, 2], text: 'L', width: 3 },
          { op: 'T', align: 'r', pt: [1, 2], text: 'R', width: 3 },
          { op: 'unknown' },
        ],
      }],
      edges: [],
    }))
    expect(layout.nodes[0]?.outlines.map(outline => outline.kind)).toEqual(['polyline', 'bezier'])
    expect(layout.nodes[0]?.outlines.map(outline => outline.fill)).toEqual(['none', 'solid'])
    expect(layout.nodes[0]?.texts.map(text => text.align)).toEqual(['l', 'r'])
  })

  it('保留 S 指令线型与大小写填充，缺少 style 的 S 指令失败', () => {
    const layout = parseGraphvizLayout(JSON.stringify({
      bb: '0,0,100,100',
      objects: [{
        name: 'a',
        pos: '10,20',
        _draw_: [
          { op: 'S', style: 'dashed' },
          { op: 'b', points: [[0, 0], [1, 1], [2, 2], [3, 3]] },
          { op: 'S', style: 'dotted,rounded' },
          { op: 'e', rect: [5, 5, 2, 2] },
          { op: 'S', style: 'solid' },
          { op: 'p', points: [[0, 0], [1, 0], [1, 1]] },
          { op: 'S', style: 'bold,rounded' },
          { op: 'P', points: [[0, 0], [1, 0], [1, 1]] },
        ],
      }],
      edges: [],
    }))
    expect(layout.nodes[0]?.outlines.map(outline => outline.fill)).toEqual(['none', 'none', 'none', 'solid'])
    expect(layout.nodes[0]?.outlines.map(outline => outline.lineStyle))
      .toEqual(['dashed', 'dotted', 'solid', 'solid'])
    expect(() => parseGraphvizLayout(JSON.stringify({
      bb: '0,0,100,100',
      objects: [{ name: 'a', pos: '10,20', _draw_: [{ op: 'S' }] }],
      edges: [],
    }))).toThrow(/style 必须是字符串/)
  })
})

describe('M3-3 布局回写分支', () => {
  it('合成布局覆盖其余轮廓与文字分支', () => {
    const pdir = approvedPdir(FLOWCHART_TYPE_ID, flowchartInput())
    const request = requestOf(pdir)
    expect(() => captureGraphvizLayout(request, syntheticLayout(
      [{
        id: 's1',
        center: { xPt: 5, yPt: 5 },
        outlines: [
          { kind: 'bezier', points: [{ xPt: 0, yPt: 0 }, { xPt: 1, yPt: 1 }, { xPt: 2, yPt: 2 }, { xPt: 3, yPt: 3 }], fill: 'none', lineStyle: 'solid' },
          {
            kind: 'bezier',
            points: [{ xPt: 0, yPt: 0 }, { xPt: 1, yPt: 1 }, { xPt: 2, yPt: 2 }, { xPt: 3, yPt: 3 }, { xPt: 4, yPt: 4 }],
            fill: 'none',
            lineStyle: 'solid',
          },
          {
            kind: 'bezier',
            points: [
              { xPt: 0, yPt: 0 }, { xPt: 1, yPt: 1 }, { xPt: 2, yPt: 2 },
              { xPt: 3, yPt: 3 }, { xPt: 4, yPt: 4 }, { xPt: 5, yPt: 5 },
            ],
            fill: 'none',
            lineStyle: 'solid',
          },
          { kind: 'ellipse', center: { xPt: 5, yPt: 5 }, rxPt: 5, ryPt: 3, fill: 'none', lineStyle: 'solid' },
        ],
        texts: [],
      }],
      emptyFlowEdges(),
    ))).not.toThrow()
    const result = captureGraphvizLayout(request, syntheticLayout(
      [{
        id: 's1',
        center: { xPt: 5, yPt: 5 },
        outlines: [
          { kind: 'bezier', points: [{ xPt: 0, yPt: 0 }, { xPt: 1, yPt: 1 }, { xPt: 2, yPt: 2 }, { xPt: 3, yPt: 3 }, { xPt: 4, yPt: 4 }], fill: 'none', lineStyle: 'solid' },
        ],
        texts: [],
      }],
      emptyFlowEdges(),
    ))
    const path = result.elements.find(element => element.shape.kind === 'path')
    const d = path?.shape.kind === 'path' ? path.shape.d : ''
    // 5 个点 = 1 起点 + 3 控制点 + 1 补尾：C 必须带 6 个坐标，补尾改用 Q(4 个坐标)。
    expect(d).toContain(' Q ')
    for (const match of d.matchAll(/([A-Z])([^A-Z]*)/gu)) {
      const coordinates = match[2]?.trim().split(/\s+/u).filter(Boolean).length ?? 0
      if (match[1] === 'C') expect(coordinates).toBe(6)
      if (match[1] === 'Q') expect(coordinates).toBe(4)
    }
  })

  it('框图连接可无标签', () => {
    const pdir = approvedPdir(BLOCK_TYPE_ID, {
      figure_type: 'block_diagram',
      blocks: [
        { id: 'a', label: 'A', type: 'process' },
        { id: 'b', label: 'B', type: 'process' },
      ],
      connections: [{ from: 'a', to: 'b' }],
    })
    const dot = sourceOf(BLOCK_TYPE_ID).dot(requestOf(pdir), { fontName: 'Helvetica' })
    expect(dot).toContain('"a" -> "b";')
    expect(dot).not.toContain('label="数据"')
  })

  it('求解结果里每条关系只对应一条边', async () => {
    const pdir = approvedPdir(BLOCK_TYPE_ID, {
      figure_type: 'block_diagram',
      blocks: [
        { id: 'a', label: 'A', type: 'process' },
        { id: 'b', label: 'B', type: 'process' },
      ],
      connections: [
        { from: 'a', to: 'b', label: '一' },
        { from: 'a', to: 'b', label: '二' },
      ],
    })
    const figure = pdir.figures[0] as PdirFigure
    expect(figure.relations).toHaveLength(2)
    const geometry = await solveGraphvizFigure(pdir, FIGURE_ID, { fontName: 'Helvetica' }, renderLayout)
    const texts = relationShapes(geometry, 'text')
    expect(texts).toHaveLength(2)
    expect(new Set(texts.map(element => element.owner.id)).size).toBe(2)
  })
})
