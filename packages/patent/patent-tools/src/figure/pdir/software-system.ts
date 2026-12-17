/**
 * 软件与系统图型插件：流程图、状态图、框图、组件层级图与时序图。
 *
 * `compile()` 把旧工具 JSON 提升为案件级 `Component`／`Relation`，并把图型
 * 语义写入版本化 payload；`projectLegacy()` 只从 PDIR 对象重建旧输入，
 * 不读取也不保存旧输入副本。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir/software-system
 */

import type {
  Component,
  ComponentId,
  PdirDocument,
  PdirFigure,
  RelationId,
} from '@deepseek-ai/dsh-patent-core'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type {
  FigureTypeCompileRequest,
  FigureTypeCompileResult,
  FigureTypePlugin,
} from '../pdir.ts'
import {
  BLOCK_DIAGRAM_PAYLOAD_SCHEMA,
  BLOCK_KINDS,
  COMPONENT_HIERARCHY_PAYLOAD_SCHEMA,
  FLOWCHART_PAYLOAD_SCHEMA,
  FLOWCHART_SHAPES,
  SEQUENCE_DIAGRAM_PAYLOAD_SCHEMA,
  SEQUENCE_MESSAGE_KINDS,
  STATE_DIAGRAM_PAYLOAD_SCHEMA,
  STATE_KINDS,
  type BlockDiagramPayload,
  type BlockKind,
  type ComponentHierarchyPayload,
  type FlowchartPayload,
  type FlowchartShape,
  type SequenceDiagramPayload,
  type SequenceMessageKind,
  type StateDiagramPayload,
  type StateKind,
} from './payload.ts'
import { assertPayloadMatchesSchema } from './schema.ts'
import { BLOCK_CONNECTION_KINDS, defaultRelationDirection } from '../relations.ts'
import type { BlockConnectionKind } from '../relations.ts'
import {
  buildComponents,
  buildFigure,
  buildRelations,
  componentIndex,
  evidenceIssue,
  inputRecord,
  optionalArray,
  optionalBoolean,
  optionalEnum,
  optionalPositiveNumber,
  optionalString,
  primaryView,
  PdirCompileError,
  readExplicitNumerals,
  requireArray,
  requireComponent,
  requireRecord,
  requireRelation,
  requireString,
  relationIndex,
  viewAnnotations,
  viewName,
  type ComponentInput,
  type RelationInput,
} from './shared.ts'

/** 图型中文名：`view_name` 缺省时作为视图名。 */
const TYPE_TITLES = {
  'software.flow': '流程图',
  'software.state': '状态图',
  'system.block': '方框图',
  'system.hierarchy': '结构示意图',
  'software.sequence': '时序图',
} as const

/** 流程图后继：纯 id 或带标签的对象。 */
type FlowNext = string | { readonly id: string; readonly label?: string }

/** 归一后的流程图步骤。 */
type FlowStep = {
  readonly id: string
  readonly label: string
  readonly shape: FlowchartShape
  readonly next: readonly FlowNext[]
}

/** 读取流程图步骤。 */
function readFlowSteps(record: Record<string, unknown>): readonly FlowStep[] {
  const raw = requireArray(record, 'steps', 'software.flow')
  if (raw.length === 0) throw new PdirCompileError('invalid-input', '流程图至少需要一个步骤')
  return raw.map((entry, index) => {
    const step = requireRecord(entry, 'software.flow', `第 ${String(index + 1)} 个步骤`)
    const id = requireString(step, 'id', 'software.flow')
    const label = requireString(step, 'label', 'software.flow')
    const shape = optionalEnum(step.shape, FLOWCHART_SHAPES, 'shape', 'software.flow', 'box')
    const next = requireArray(step, 'next', 'software.flow').map((candidate): FlowNext => {
      if (typeof candidate === 'string') return candidate
      const target = requireRecord(candidate, 'software.flow', 'next 条目')
      return {
        id: requireString(target, 'id', 'software.flow'),
        ...(target.label === undefined ? {} : { label: requireString(target, 'label', 'software.flow') }),
      }
    })
    return { id, label, shape, next }
  })
}

/** 把流程图旧输入编译为 PDIR-S。 */
function compileFlowchart(request: FigureTypeCompileRequest): FigureTypeCompileResult {
  const record = inputRecord(request.input, 'software.flow')
  const steps = readFlowSteps(record)
  const numerals = readExplicitNumerals(record, 'software.flow')
  const { components, ids } = buildComponents(
    steps.map(step => ({ id: step.id, name: step.label, kind: 'control' })),
    numerals,
    'software.flow',
  )
  const known = new Set(ids.map(id => id as string))
  const relationInputs: RelationInput[] = []
  for (const step of steps) {
    for (const next of step.next) {
      const target = typeof next === 'string' ? next : next.id
      relationInputs.push({
        source: step.id,
        target,
        kind: 'data_flow',
        ...(typeof next === 'string' || next.label === undefined ? {} : { label: next.label }),
      })
    }
  }
  const { relations, ids: relationIds } = buildRelations(request.figureId, relationInputs, known, 'software.flow')
  const payload: FlowchartPayload = {
    version: 1,
    flowchart: {
      steps: steps.map((step, index) => ({ componentId: ids[index] as ComponentId, shape: step.shape })),
    },
  }
  const issues = [evidenceIssue(request.figureId)]
  return {
    figure: buildFigure({
      figureId: request.figureId,
      figureNumber: request.figureNumber,
      typeId: 'software.flow',
      view: primaryView(request.figureId, viewName(record, TYPE_TITLES['software.flow'], 'software.flow')),
      componentIds: ids,
      relationIds,
      payload,
      annotations: viewAnnotations(request.figureId, record, 'software.flow'),
      issues,
    }),
    components,
    relations,
    issues,
  }
}

/** 把 PDIR-S 流程节点投影回旧工具输入。 */
function projectFlowchart(figure: PdirFigure, document: PdirDocument): JsonValue {
  assertPayloadMatchesSchema(FLOWCHART_PAYLOAD_SCHEMA, figure.payload, 'software.flow')
  const payload = figure.payload as FlowchartPayload
  if (payload.flowchart.steps.length !== figure.components.length) {
    throw new PdirCompileError('invalid-pdir', 'software.flow 的 payload 步骤数与图组件数不符')
  }
  const components = componentIndex(document)
  const relations = relationIndex(document)
  const shapeById = new Map(payload.flowchart.steps.map(step => [step.componentId, step.shape]))
  const figureRelations = figure.relations.map(id => requireRelation(relations, id, 'software.flow'))
  const steps = figure.components.map((id) => {
    const component = requireComponent(components, id, 'software.flow')
    const shape = shapeById.get(id)
    if (shape === undefined) throw new PdirCompileError('invalid-pdir', `software.flow 缺少步骤符号：${id}`)
    const next = figureRelations
      .filter(relation => relation.source === id)
      .map(relation => relation.label === undefined ? String(relation.target) : { id: String(relation.target), label: relation.label })
    return { id: String(id), label: component.name, shape, next }
  })
  return { figure_type: 'flowchart', steps }
}

/** 归一后的状态。 */
type State = { readonly id: string; readonly label: string; readonly kind: StateKind }

/** 归一后的状态转移。 */
type Transition = { readonly from: string; readonly to: string; readonly label?: string }

/** 读取状态与转移。 */
function readStates(record: Record<string, unknown>): { states: readonly State[]; transitions: readonly Transition[] } {
  const rawStates = requireArray(record, 'states', 'software.state')
  if (rawStates.length === 0) throw new PdirCompileError('invalid-input', '状态图至少需要一个状态')
  const states = rawStates.map((entry, index) => {
    const state = requireRecord(entry, 'software.state', `第 ${String(index + 1)} 个状态`)
    return {
      id: requireString(state, 'id', 'software.state'),
      label: requireString(state, 'label', 'software.state'),
      kind: optionalEnum(state.kind, STATE_KINDS, 'kind', 'software.state', 'normal'),
    }
  })
  const transitions = optionalArray(record, 'transitions', 'software.state').map((entry, index) => {
    const transition = requireRecord(entry, 'software.state', `第 ${String(index + 1)} 条转移`)
    const label = optionalString(transition, 'label', 'software.state')
    return {
      from: requireString(transition, 'from', 'software.state'),
      to: requireString(transition, 'to', 'software.state'),
      ...(label === undefined ? {} : { label }),
    }
  })
  return { states, transitions }
}

/** 把状态图旧输入编译为 PDIR-S。 */
function compileStateDiagram(request: FigureTypeCompileRequest): FigureTypeCompileResult {
  const record = inputRecord(request.input, 'software.state')
  const { states, transitions } = readStates(record)
  const numerals = readExplicitNumerals(record, 'software.state')
  const { components, ids } = buildComponents(
    states.map(state => ({ id: state.id, name: state.label, kind: 'control' })),
    numerals,
    'software.state',
  )
  const known = new Set(ids.map(id => id as string))
  const { relations, ids: relationIds } = buildRelations(
    request.figureId,
    transitions.map(transition => ({
      source: transition.from,
      target: transition.to,
      kind: 'control_flow',
      ...(transition.label === undefined ? {} : { label: transition.label }),
    })),
    known,
    'software.state',
  )
  const payload: StateDiagramPayload = {
    version: 1,
    state_diagram: {
      states: states.map((state, index) => ({ componentId: ids[index] as ComponentId, kind: state.kind })),
    },
  }
  const issues = [evidenceIssue(request.figureId)]
  return {
    figure: buildFigure({
      figureId: request.figureId,
      figureNumber: request.figureNumber,
      typeId: 'software.state',
      view: primaryView(request.figureId, viewName(record, TYPE_TITLES['software.state'], 'software.state')),
      componentIds: ids,
      relationIds,
      payload,
      annotations: viewAnnotations(request.figureId, record, 'software.state'),
      issues,
    }),
    components,
    relations,
    issues,
  }
}

/** 把 PDIR-S 状态图节点投影回旧工具输入。 */
function projectStateDiagram(figure: PdirFigure, document: PdirDocument): JsonValue {
  assertPayloadMatchesSchema(STATE_DIAGRAM_PAYLOAD_SCHEMA, figure.payload, 'software.state')
  const payload = figure.payload as StateDiagramPayload
  if (payload.state_diagram.states.length !== figure.components.length) {
    throw new PdirCompileError('invalid-pdir', 'software.state 的 payload 状态数与图组件数不符')
  }
  const components = componentIndex(document)
  const relations = relationIndex(document)
  const kindById = new Map(payload.state_diagram.states.map(state => [state.componentId, state.kind]))
  const states = figure.components.map((id) => {
    const component = requireComponent(components, id, 'software.state')
    const kind = kindById.get(id)
    if (kind === undefined) throw new PdirCompileError('invalid-pdir', `software.state 缺少状态类型：${id}`)
    return { id: String(id), label: component.name, kind }
  })
  const transitions = figure.relations.map((id) => {
    const relation = requireRelation(relations, id, 'software.state')
    return {
      from: String(relation.source),
      to: String(relation.target),
      ...(relation.label === undefined ? {} : { label: relation.label }),
    }
  })
  return { figure_type: 'state_diagram', states, transitions }
}

/** 归一后的框图块。 */
type Block = { readonly id: string; readonly label: string; readonly type: BlockKind }

/** 归一后的框图连接。 */
type Connection = { readonly from: string; readonly to: string; readonly kind: BlockConnectionKind; readonly label?: string }

/** 读取框图的块与连接。 */
function readBlocks(record: Record<string, unknown>): { blocks: readonly Block[]; connections: readonly Connection[] } {
  const rawBlocks = requireArray(record, 'blocks', 'system.block')
  if (rawBlocks.length === 0) throw new PdirCompileError('invalid-input', '框图至少需要一个块')
  const blocks = rawBlocks.map((entry, index) => {
    const block = requireRecord(entry, 'system.block', `第 ${String(index + 1)} 个块`)
    return {
      id: requireString(block, 'id', 'system.block'),
      label: requireString(block, 'label', 'system.block'),
      type: optionalEnum(block.type, BLOCK_KINDS, 'type', 'system.block', 'default'),
    }
  })
  const connections = optionalArray(record, 'connections', 'system.block').map((entry, index) => {
    const connection = requireRecord(entry, 'system.block', `第 ${String(index + 1)} 条连接`)
    const label = optionalString(connection, 'label', 'system.block')
    const kind = optionalEnum(connection.kind, BLOCK_CONNECTION_KINDS, 'kind', 'system.block', 'data_flow')
    return {
      from: requireString(connection, 'from', 'system.block'),
      to: requireString(connection, 'to', 'system.block'),
      kind,
      ...(label === undefined ? {} : { label }),
    }
  })
  return { blocks, connections }
}

/** 把框图旧输入编译为 PDIR-S。 */
function compileBlockDiagram(request: FigureTypeCompileRequest): FigureTypeCompileResult {
  const record = inputRecord(request.input, 'system.block')
  const { blocks, connections } = readBlocks(record)
  const numerals = readExplicitNumerals(record, 'system.block')
  const { components, ids } = buildComponents(
    blocks.map(block => ({ id: block.id, name: block.label, kind: 'structure' })),
    numerals,
    'system.block',
  )
  const known = new Set(ids.map(id => id as string))
  const { relations, ids: relationIds } = buildRelations(
    request.figureId,
    connections.map(connection => ({
      source: connection.from,
      target: connection.to,
      kind: connection.kind,
      direction: defaultRelationDirection(connection.kind),
      ...(connection.label === undefined ? {} : { label: connection.label }),
    })),
    known,
    'system.block',
  )
  const payload: BlockDiagramPayload = {
    version: 1,
    block_diagram: {
      blocks: blocks.map((block, index) => ({ componentId: ids[index] as ComponentId, type: block.type })),
    },
  }
  const issues = [evidenceIssue(request.figureId)]
  return {
    figure: buildFigure({
      figureId: request.figureId,
      figureNumber: request.figureNumber,
      typeId: 'system.block',
      view: primaryView(request.figureId, viewName(record, TYPE_TITLES['system.block'], 'system.block')),
      componentIds: ids,
      relationIds,
      payload,
      annotations: viewAnnotations(request.figureId, record, 'system.block'),
      issues,
    }),
    components,
    relations,
    issues,
  }
}

/** 把 PDIR-S 框图节点投影回旧工具输入。 */
function projectBlockDiagram(figure: PdirFigure, document: PdirDocument): JsonValue {
  assertPayloadMatchesSchema(BLOCK_DIAGRAM_PAYLOAD_SCHEMA, figure.payload, 'system.block')
  const payload = figure.payload as BlockDiagramPayload
  if (payload.block_diagram.blocks.length !== figure.components.length) {
    throw new PdirCompileError('invalid-pdir', 'system.block 的 payload 块数与图组件数不符')
  }
  const components = componentIndex(document)
  const relations = relationIndex(document)
  const typeById = new Map(payload.block_diagram.blocks.map(block => [block.componentId, block.type]))
  const blocks = figure.components.map((id) => {
    const component = requireComponent(components, id, 'system.block')
    const type = typeById.get(id)
    if (type === undefined) throw new PdirCompileError('invalid-pdir', `system.block 缺少块类型：${id}`)
    return { id: String(id), label: component.name, type }
  })
  const connections = figure.relations.map((id) => {
    const relation = requireRelation(relations, id, 'system.block')
    if (!(BLOCK_CONNECTION_KINDS as readonly string[]).includes(relation.kind)) {
      throw new PdirCompileError('invalid-pdir', `system.block 的关系类型不受支持：${relation.kind}`)
    }
    const kind = relation.kind as BlockConnectionKind
    if (relation.direction !== defaultRelationDirection(kind)) {
      throw new PdirCompileError('invalid-pdir', `system.block 的关系方向与类型默认值不符：${kind}=${relation.direction}`)
    }
    return {
      from: String(relation.source),
      to: String(relation.target),
      ...(kind === 'data_flow' ? {} : { kind }),
      ...(relation.label === undefined ? {} : { label: relation.label }),
    }
  })
  return { figure_type: 'block_diagram', blocks, connections }
}

/** 归一后的层级节点。 */
type HierarchyNodeInput = {
  readonly id: string
  readonly label: string
  readonly children: readonly HierarchyNodeInput[]
}

/** 读取层级树。 */
function readHierarchyNode(value: unknown, position: string): HierarchyNodeInput {
  const node = requireRecord(value, 'system.hierarchy', position)
  const rawChildren = node.children
  if (rawChildren !== undefined && !Array.isArray(rawChildren)) {
    throw new PdirCompileError('invalid-input', `system.hierarchy 的 ${position}.children 必须是数组`)
  }
  return {
    id: requireString(node, 'id', 'system.hierarchy'),
    label: requireString(node, 'label', 'system.hierarchy'),
    children: (rawChildren ?? []).map((child, index) => readHierarchyNode(child, `${position} 的第 ${String(index + 1)} 个子节点`)),
  }
}

/** 把层级树展平成带父引用的节点与边。 */
function flattenHierarchy(tree: readonly HierarchyNodeInput[]): {
  readonly nodes: readonly ComponentInput[]
  readonly edges: readonly RelationInput[]
} {
  const nodes: ComponentInput[] = []
  const edges: RelationInput[] = []
  const visit = (node: HierarchyNodeInput, parent: string | undefined): void => {
    nodes.push({ id: node.id, name: node.label, kind: 'structure', ...(parent === undefined ? {} : { parent }) })
    if (parent !== undefined) edges.push({ source: parent, target: node.id, kind: 'contains' })
    for (const child of node.children) visit(child, node.id)
  }
  for (const node of tree) visit(node, undefined)
  return { nodes, edges }
}

/** 把组件层级图旧输入编译为 PDIR-S。 */
function compileHierarchy(request: FigureTypeCompileRequest): FigureTypeCompileResult {
  const record = inputRecord(request.input, 'system.hierarchy')
  const rawTree = requireArray(record, 'tree', 'system.hierarchy')
  if (rawTree.length === 0) throw new PdirCompileError('invalid-input', '层级图至少需要一个根节点')
  const tree = rawTree.map((node, index) => readHierarchyNode(node, `第 ${String(index + 1)} 个根节点`))
  const { nodes, edges } = flattenHierarchy(tree)
  const numerals = readExplicitNumerals(record, 'system.hierarchy')
  const { components, ids } = buildComponents(nodes, numerals, 'system.hierarchy')
  const known = new Set(ids.map(id => id as string))
  for (const component of components) {
    /* v8 ignore next 3 -- 父引用由 flattenHierarchy 从同一棵树生成；未登记父节点属于内部不变量漂移。 */
    if (component.parent !== undefined && !known.has(component.parent)) {
      throw new PdirCompileError('invalid-input', `system.hierarchy 的父节点未登记：${component.parent}`)
    }
  }
  const { relations, ids: relationIds } = buildRelations(request.figureId, edges, known, 'system.hierarchy')
  const payload: ComponentHierarchyPayload = { version: 1 }
  const issues = [evidenceIssue(request.figureId)]
  return {
    figure: buildFigure({
      figureId: request.figureId,
      figureNumber: request.figureNumber,
      typeId: 'system.hierarchy',
      view: primaryView(request.figureId, viewName(record, TYPE_TITLES['system.hierarchy'], 'system.hierarchy')),
      componentIds: ids,
      relationIds,
      payload,
      annotations: viewAnnotations(request.figureId, record, 'system.hierarchy'),
      issues,
    }),
    components,
    relations,
    issues,
  }
}

/** 投影出的层级节点；`children` 仅在非空时出现。 */
type ProjectedHierarchyNode = {
  readonly id: string
  readonly label: string
  readonly children?: ProjectedHierarchyNode[]
}

/** 把 PDIR-S 层级节点投影回旧工具输入。 */
function projectHierarchy(figure: PdirFigure, document: PdirDocument): JsonValue {
  assertPayloadMatchesSchema(COMPONENT_HIERARCHY_PAYLOAD_SCHEMA, figure.payload, 'system.hierarchy')
  const components = componentIndex(document)
  const byId = new Map<ComponentId, Component>()
  for (const id of figure.components) byId.set(id, requireComponent(components, id, 'system.hierarchy'))
  const inFigure = new Set(figure.components)
  for (const component of byId.values()) {
    if (component.parent !== undefined && !inFigure.has(component.parent)) {
      throw new PdirCompileError('invalid-pdir', `system.hierarchy 的父组件不在本图：${component.parent}`)
    }
  }
  const visited = new Set<ComponentId>()
  const childrenOf = (parent: ComponentId | undefined): ProjectedHierarchyNode[] =>
    figure.components
      .map(id => byId.get(id) as Component)
      .filter(component => component.parent === parent)
      .map((component) => {
        if (visited.has(component.id)) {
          throw new PdirCompileError('invalid-pdir', `system.hierarchy 存在循环或重复父引用：${component.id}`)
        }
        visited.add(component.id)
        const children = childrenOf(component.id)
        return {
          id: String(component.id),
          label: component.name,
          ...(children.length === 0 ? {} : { children }),
        }
      })
  const tree = childrenOf(undefined)
  const unreachable = [...inFigure].filter(id => !visited.has(id))
  if (unreachable.length > 0) {
    throw new PdirCompileError(
      'invalid-pdir',
      `system.hierarchy 的组件无法连到根节点（存在循环）：${unreachable.join('、')}`,
    )
  }
  return { figure_type: 'component_hierarchy', tree }
}

/** 归一后的时序图参与者。 */
type Participant = { readonly id: string; readonly label: string }

/** 归一后的时序图消息。 */
type Message = {
  readonly from: string
  readonly to: string
  readonly label: string
  readonly kind: SequenceMessageKind
  readonly activate: boolean
}

/** 读取时序图输入。 */
function readSequence(record: Record<string, unknown>): {
  readonly participants: readonly Participant[]
  readonly messages: readonly Message[]
} {
  const sequence = requireRecord(record.sequence, 'software.sequence', 'sequence')
  const rawParticipants = requireArray(sequence, 'participants', 'software.sequence')
  if (rawParticipants.length === 0) throw new PdirCompileError('invalid-input', '时序图的参与者列表为空')
  const participants = rawParticipants.map((entry, index) => {
    const participant = requireRecord(entry, 'software.sequence', `第 ${String(index + 1)} 个参与者`)
    return {
      id: requireString(participant, 'id', 'software.sequence'),
      label: requireString(participant, 'label', 'software.sequence'),
    }
  })
  const ids = new Set(participants.map(participant => participant.id.trim()))
  if (ids.size !== participants.length) throw new PdirCompileError('invalid-input', '时序图的参与者 id 重复')
  const messages = requireArray(sequence, 'messages', 'software.sequence').map((entry, index) => {
    const message = requireRecord(entry, 'software.sequence', `第 ${String(index + 1)} 条消息`)
    const from = requireString(message, 'from', 'software.sequence').trim()
    const to = requireString(message, 'to', 'software.sequence').trim()
    const label = requireString(message, 'label', 'software.sequence')
    if (!ids.has(from)) throw new PdirCompileError('invalid-input', `时序图消息的起点不是已声明的参与者：${from}`)
    if (!ids.has(to)) throw new PdirCompileError('invalid-input', `时序图消息的终点不是已声明的参与者：${to}`)
    if (from === to) throw new PdirCompileError('invalid-input', `时序图不支持自环消息：${from}`)
    if (label.trim() === '') throw new PdirCompileError('invalid-input', `第 ${String(index + 1)} 条消息的名字不能为空`)
    return {
      from,
      to,
      label,
      kind: optionalEnum(message.kind, SEQUENCE_MESSAGE_KINDS, 'kind', 'software.sequence', 'sync'),
      activate: optionalBoolean(message, 'activate', 'software.sequence') ?? false,
    }
  })
  return { participants, messages }
}

/** 把时序图旧输入编译为 PDIR-S。 */
function compileSequence(request: FigureTypeCompileRequest): FigureTypeCompileResult {
  const record = inputRecord(request.input, 'software.sequence')
  const { participants, messages } = readSequence(record)
  const sequence = requireRecord(record.sequence, 'software.sequence', 'sequence')
  const numerals = readExplicitNumerals(record, 'software.sequence')
  const { components, ids } = buildComponents(
    participants.map(participant => ({ id: participant.id, name: participant.label, kind: 'structure' })),
    numerals,
    'software.sequence',
  )
  const known = new Set(ids.map(id => id as string))
  const { relations, ids: relationIds } = buildRelations(
    request.figureId,
    messages.map(message => ({ source: message.from, target: message.to, kind: 'message', label: message.label })),
    known,
    'software.sequence',
  )
  const boxWidthMm = optionalPositiveNumber(sequence, 'box_width_mm', 'software.sequence')
  const messageSpacingMm = optionalPositiveNumber(sequence, 'message_spacing_mm', 'software.sequence')
  const payload: SequenceDiagramPayload = {
    version: 1,
    sequence: {
      messages: messages.map((message, index) => ({
        relationId: relationIds[index] as RelationId,
        kind: message.kind,
        activate: message.activate,
      })),
      ...(boxWidthMm === undefined ? {} : { boxWidthMm }),
      ...(messageSpacingMm === undefined ? {} : { messageSpacingMm }),
    },
  }
  const issues = [evidenceIssue(request.figureId)]
  return {
    figure: buildFigure({
      figureId: request.figureId,
      figureNumber: request.figureNumber,
      typeId: 'software.sequence',
      view: primaryView(request.figureId, viewName(record, TYPE_TITLES['software.sequence'], 'software.sequence')),
      componentIds: ids,
      relationIds,
      payload,
      annotations: viewAnnotations(request.figureId, record, 'software.sequence'),
      issues,
    }),
    components,
    relations,
    issues,
  }
}

/** 把 PDIR-S 时序节点投影回旧工具输入。 */
function projectSequence(figure: PdirFigure, document: PdirDocument): JsonValue {
  assertPayloadMatchesSchema(SEQUENCE_DIAGRAM_PAYLOAD_SCHEMA, figure.payload, 'software.sequence')
  const payload = figure.payload as SequenceDiagramPayload
  if (payload.sequence.messages.length !== figure.relations.length) {
    throw new PdirCompileError('invalid-pdir', 'software.sequence 的 payload 消息数与图关系数不符')
  }
  const components = componentIndex(document)
  const relations = relationIndex(document)
  const messageById = new Map(payload.sequence.messages.map(message => [message.relationId, message]))
  const participants = figure.components.map((id) => {
    const component = requireComponent(components, id, 'software.sequence')
    return { id: String(id), label: component.name }
  })
  const messages = figure.relations.map((id) => {
    const relation = requireRelation(relations, id, 'software.sequence')
    const message = messageById.get(id)
    if (message === undefined) throw new PdirCompileError('invalid-pdir', `software.sequence 缺少消息类型：${id}`)
    if (relation.label === undefined) {
      throw new PdirCompileError('invalid-pdir', `software.sequence 的消息缺少文字：${id}`)
    }
    return {
      from: String(relation.source),
      to: String(relation.target),
      label: relation.label,
      kind: message.kind,
      activate: message.activate,
    }
  })
  return {
    figure_type: 'sequence_diagram',
    sequence: {
      participants,
      messages,
      ...(payload.sequence.boxWidthMm === undefined ? {} : { box_width_mm: payload.sequence.boxWidthMm }),
      ...(payload.sequence.messageSpacingMm === undefined ? {} : { message_spacing_mm: payload.sequence.messageSpacingMm }),
    },
  }
}

/** 流程图插件。 */
export const SOFTWARE_FLOW_PLUGIN: FigureTypePlugin<'software.flow'> = {
  typeId: 'software.flow',
  version: 1,
  payloadSchema: FLOWCHART_PAYLOAD_SCHEMA,
  compile: compileFlowchart,
  projectLegacy: projectFlowchart,
}

/** 状态图插件。 */
export const SOFTWARE_STATE_PLUGIN: FigureTypePlugin<'software.state'> = {
  typeId: 'software.state',
  version: 1,
  payloadSchema: STATE_DIAGRAM_PAYLOAD_SCHEMA,
  compile: compileStateDiagram,
  projectLegacy: projectStateDiagram,
}

/** 框图插件。 */
export const SYSTEM_BLOCK_PLUGIN: FigureTypePlugin<'system.block'> = {
  typeId: 'system.block',
  version: 1,
  payloadSchema: BLOCK_DIAGRAM_PAYLOAD_SCHEMA,
  compile: compileBlockDiagram,
  projectLegacy: projectBlockDiagram,
}

/** 组件层级图插件。 */
export const SYSTEM_HIERARCHY_PLUGIN: FigureTypePlugin<'system.hierarchy'> = {
  typeId: 'system.hierarchy',
  version: 1,
  payloadSchema: COMPONENT_HIERARCHY_PAYLOAD_SCHEMA,
  compile: compileHierarchy,
  projectLegacy: projectHierarchy,
}

/** 时序图插件。 */
export const SOFTWARE_SEQUENCE_PLUGIN: FigureTypePlugin<'software.sequence'> = {
  typeId: 'software.sequence',
  version: 1,
  payloadSchema: SEQUENCE_DIAGRAM_PAYLOAD_SCHEMA,
  compile: compileSequence,
  projectLegacy: projectSequence,
}

/** M1-1 登记的全部图型插件。 */
export const SOFTWARE_SYSTEM_PLUGINS = [
  SOFTWARE_FLOW_PLUGIN,
  SOFTWARE_STATE_PLUGIN,
  SYSTEM_BLOCK_PLUGIN,
  SYSTEM_HIERARCHY_PLUGIN,
  SOFTWARE_SEQUENCE_PLUGIN,
] as const
