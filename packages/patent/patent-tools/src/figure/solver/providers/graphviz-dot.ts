/**
 * Graphviz 图型的 PDIR-S → DOT 重建：流程图、状态图、框图与组件层级图。
 *
 * 重建只读案件级组件与关系以及版本化 payload，不保存或读取旧工具输入副本；
 * 得到的 DOT 与旧通路使用同一组 `build*DOT` 构造器，节点 id 保持为规范化后的
 * 组件 id，便于把 Graphviz 的布局结果按 id 回写到 PDIR-G。
 * @module @deepseek-ai/dsh-patent-tools/figure/solver/providers/graphviz-dot
 */

import type {
  Component,
  ComponentId,
  PdirDocument,
  PdirFigure,
  Relation,
  RelationId,
} from '@deepseek-ai/dsh-patent-core'
import {
  buildBlockDiagramDOT,
  buildComponentHierarchyDOT,
  buildFlowchartDOT,
  buildStateDiagramDOT,
} from '../../primitives/dot-builder.ts'
import type {
  BlockDiagramBlock,
  BlockDiagramConnection,
  FlowchartStep,
  HierarchyNode,
  StateNode,
  StateTransition,
} from '../../primitives/dot-builder.ts'
import type {
  BlockDiagramPayload,
  FlowchartPayload,
  StateDiagramPayload,
} from '../../pdir/payload.ts'
import { componentIndex, relationIndex } from '../../pdir/shared.ts'
import { FigureSolverError } from '../contracts.ts'
import type { FigureLayoutRequest } from '../contracts.ts'

/** DOT 重建的部署选项；字体族与字号来自解析后的体例。 */
export type GraphvizFigureOptions = {
  /** DOT 文本的字体名（含 CJK 时由调用方传入平台字体）。 */
  readonly fontName: string
  /** 正文字号（pt）；缺省沿用构造器的历史值。 */
  readonly fontPt?: number
}

/** 取被图引用的组件；未登记即 PDIR 不一致。 */
function requireComponent(index: ReadonlyMap<string, Component>, id: ComponentId): Component {
  const component = index.get(id)
  if (component === undefined) throw new FigureSolverError('layout-invalid', `图引用的组件未登记：${id}`)
  return component
}

/** 取被图引用的关系；未登记即 PDIR 不一致。 */
function requireRelation(index: ReadonlyMap<string, Relation>, id: RelationId): Relation {
  const relation = index.get(id)
  if (relation === undefined) throw new FigureSolverError('layout-invalid', `图引用的关系未登记：${id}`)
  return relation
}

/** 按图的关系顺序取出关系对象。 */
function figureRelations(figure: PdirFigure, document: PdirDocument): readonly Relation[] {
  const index = relationIndex(document)
  return figure.relations.map(id => requireRelation(index, id))
}

/** 旧输入的边端点与可选标签；状态转移与框图连接共用同一形状。 */
function relationEnds(relations: readonly Relation[]): { from: string; to: string; label?: string }[] {
  return relations.map(relation => ({
    from: String(relation.source),
    to: String(relation.target),
    ...(relation.label === undefined ? {} : { label: relation.label }),
  }))
}

/** 组件上的显式标号；未分配的组件交由 DOT 构造器按图号续号。 */
function numeralsOf(figure: PdirFigure, document: PdirDocument): Readonly<Record<string, string>> {
  const index = componentIndex(document)
  const numerals: Record<string, string> = {}
  for (const id of figure.components) {
    const component = requireComponent(index, id)
    if (component.numeral !== undefined) numerals[String(id)] = component.numeral
  }
  return numerals
}

/** 构造器共用的数值与字体选项。 */
function builderOptions(
  figure: PdirFigure,
  document: PdirDocument,
  options: GraphvizFigureOptions,
): {
  readonly figureNumber: number
  readonly numerals: Readonly<Record<string, string>>
  readonly fontName: string
  readonly fontPt?: number
} {
  return {
    figureNumber: figure.number,
    numerals: numeralsOf(figure, document),
    fontName: options.fontName,
    ...(options.fontPt === undefined ? {} : { fontPt: options.fontPt }),
  }
}

/**
 * 由流程图 PDIR-S 重建 DOT。
 * @param request - 图与案件级文档。
 * @param options - 字体族与字号。
 * @returns 与旧通路同构的 DOT 文本。
 * @throws FigureSolverError 载荷顺序与图组件不符、组件或关系未登记时。
 */
export function flowchartDot(request: Omit<FigureLayoutRequest, 'style'>, options: GraphvizFigureOptions): string {
  const { figure, document } = request
  const payload = figure.payload as FlowchartPayload
  const components = componentIndex(document)
  const relations = figureRelations(figure, document)
  const steps: FlowchartStep[] = payload.flowchart.steps.map((step) => {
    const component = requireComponent(components, step.componentId)
    const next = relations
      .filter(relation => relation.source === step.componentId)
      .map(relation => relation.label === undefined
        ? String(relation.target)
        : { id: String(relation.target), label: relation.label })
    return { id: String(step.componentId), label: component.name, shape: step.shape, next }
  })
  return buildFlowchartDOT(steps, builderOptions(figure, document, options))
}

/**
 * 由状态图 PDIR-S 重建 DOT。
 * @param request - 图与案件级文档。
 * @param options - 字体族与字号。
 * @returns 与旧通路同构的 DOT 文本。
 * @throws FigureSolverError 组件或关系未登记时。
 */
export function stateDot(request: Omit<FigureLayoutRequest, 'style'>, options: GraphvizFigureOptions): string {
  const { figure, document } = request
  const payload = figure.payload as StateDiagramPayload
  const components = componentIndex(document)
  const states: StateNode[] = payload.state_diagram.states.map((state) => {
    const component = requireComponent(components, state.componentId)
    return { id: String(state.componentId), label: component.name, kind: state.kind }
  })
  const transitions: StateTransition[] = relationEnds(figureRelations(figure, document))
  return buildStateDiagramDOT(states, transitions, builderOptions(figure, document, options))
}

/**
 * 由框图 PDIR-S 重建 DOT。
 * @param request - 图与案件级文档。
 * @param options - 字体族与字号。
 * @returns 与旧通路同构的 DOT 文本。
 * @throws FigureSolverError 组件或关系未登记时。
 */
export function blockDot(request: Omit<FigureLayoutRequest, 'style'>, options: GraphvizFigureOptions): string {
  const { figure, document } = request
  const payload = figure.payload as BlockDiagramPayload
  const components = componentIndex(document)
  const blocks: BlockDiagramBlock[] = payload.block_diagram.blocks.map((block) => {
    const component = requireComponent(components, block.componentId)
    return { id: String(block.componentId), label: component.name, type: block.type }
  })
  const connections: BlockDiagramConnection[] = relationEnds(figureRelations(figure, document))
  return buildBlockDiagramDOT(blocks, connections, builderOptions(figure, document, options))
}

/**
 * 由组件层级 PDIR-S 重建 DOT。
 *
 * 层级由组件的 `parent` 表达；根节点与本图组件顺序一致。父组件不在本图、
 * 循环父引用或重复引用都会使部分组件无法从根到达，按 PDIR 不一致失败。
 * @param request - 图与案件级文档。
 * @param options - 字体族与字号。
 * @returns 与旧通路同构的 DOT 文本。
 * @throws FigureSolverError 组件未登记、父组件越界或层级存在循环时。
 */
export function hierarchyDot(request: Omit<FigureLayoutRequest, 'style'>, options: GraphvizFigureOptions): string {
  const { figure, document } = request
  const components = componentIndex(document)
  const byId = new Map<ComponentId, Component>()
  const parents = new Map<ComponentId, ComponentId | undefined>()
  for (const id of figure.components) {
    const component = requireComponent(components, id)
    byId.set(id, component)
    parents.set(id, component.parent)
  }
  const visited = new Set<ComponentId>()
  const node = (id: ComponentId): HierarchyNode => {
    // node 只由本图组件列表调用，byId 覆盖这些 id。
    const component = byId.get(id) as Component
    visited.add(id)
    return {
      id: String(id),
      label: component.name,
      children: figure.components.filter(child => parents.get(child) === id).map(node),
    }
  }
  const tree = figure.components.filter(id => parents.get(id) === undefined).map(node)
  if (visited.size !== figure.components.length) {
    throw new FigureSolverError('layout-invalid', '层级图存在不在本图的父组件或循环父引用')
  }
  return buildComponentHierarchyDOT(tree, builderOptions(figure, document, options))
}
