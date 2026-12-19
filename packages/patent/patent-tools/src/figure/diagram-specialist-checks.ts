/**
 * 软件、电路与曲线图型的专业专项检查：流程图（分支、不可达、循环与步骤对应）、
 * 状态图/框图/时序图（方向与先后）、电路图（未接引脚、极性与交叉不连接）与
 * 曲线图（量纲、图例与数据来源）。
 *
 * 检查只读 PDIR-S（必要时用同一布局模块取电路走线的几何交叉），不调用模型、
 * 不改写案件；工程疑点以 `advisory` 提示，只有确定性矛盾记 `failed`。调用方显式
 * 确认的循环、有意悬空和反向时序通过 `acknowledged` 传入，不会阻断。
 * @module @deepseek-ai/dsh-patent-tools/figure/diagram-specialist-checks
 */

import type {
  Component,
  ComponentId,
  FigureCheckStatus,
  FigureId,
  PdirFigure,
  PdirSemantic,
  Relation,
  RelationId,
} from '@deepseek-ai/dsh-patent-core'
import { layoutCircuitDiagram } from './primitives/circuit-layout.ts'
import type { CircuitDiagramInput, CircuitSymbolKind } from './primitives/circuit-layout.ts'
import type { VectorLayout, VectorPrimitive } from './primitives/vector-layout.ts'
import { componentIndex, relationIndex } from './pdir/shared.ts'
import { defaultRelationDirection } from './relations.ts'
import type { CircuitPayload, PlotPayload } from './pdir/payload-electrical-mechanical.ts'
import type {
  SequenceDiagramPayload,
  StateDiagramPayload,
} from './pdir/payload.ts'

/** 单项专项检查的稳定标识。 */
export type DiagramSpecialtyCheck =
  | 'diagram-type-unsupported'
  | 'flow-branch'
  | 'flow-unreachable'
  | 'flow-cycle-labeled'
  | 'flow-cycle-unlabeled'
  | 'flow-step-missing'
  | 'flow-step-unexpected'
  | 'flow-step-order'
  | 'flow-steps-not-assessed'
  | 'block-direction-mismatch'
  | 'block-disconnected'
  | 'block-cycle-labeled'
  | 'block-cycle-unlabeled'
  | 'sequence-direction-mismatch'
  | 'sequence-self-message'
  | 'sequence-return-without-call'
  | 'sequence-reverse-timing-acknowledged'
  | 'state-transition-undirected'
  | 'state-after-final'
  | 'state-unreachable'
  | 'state-initial-missing'
  | 'state-final-missing'
  | 'circuit-unconnected-component'
  | 'circuit-dangling-acknowledged'
  | 'circuit-polarity-ambiguous'
  | 'circuit-polarity-unmeasured'
  | 'circuit-crossing'
  | 'plot-unit-missing'
  | 'plot-range-invalid'
  | 'plot-point-out-of-range'
  | 'plot-legend-missing'
  | 'plot-data-source-missing'

/** 一条专项检查发现。 */
export type DiagramSpecialtyFinding = {
  readonly check: DiagramSpecialtyCheck
  readonly severity: 'blocking' | 'advisory'
  readonly status: FigureCheckStatus
  readonly message: string
  readonly figureId: FigureId
  readonly figureNumber: number
  readonly componentId?: ComponentId
  readonly relationId?: RelationId
  readonly ref?: string
}

/** 图型专项能力与限制（公开给工作台与复核人，不因其他图型通过而推定支持）。 */
export type DiagramSpecialtyProfile = {
  readonly supported: boolean
  readonly checks: readonly string[]
  readonly limitations: readonly string[]
}

/** 各图型的公开能力矩阵；未列出的图型一律视为不在 D3 专项范围。 */
export const DIAGRAM_SPECIALTY_PROFILES: Readonly<Record<string, DiagramSpecialtyProfile>> = {
  'software.flow': {
    supported: true,
    checks: ['分支节点', '不可达步骤', '已标注/未标注循环', '步骤对应'],
    limitations: ['只核对调用方给出的 expectedSteps 与步骤名称/顺序；不做语义等价判断'],
  },
  'software.state': {
    supported: true,
    checks: ['转移有向性', '终止后出边', '初始可达性', '初始/终止状态标注'],
    limitations: ['不判断转移条件语义是否充分；缺少初始/终止状态时相关检查记未评估'],
  },
  'system.block': {
    supported: true,
    checks: ['连接方向', '孤立块', '已标注/未标注循环'],
    limitations: ['不判断接口协议与信号时序，仅核对声明的连接方向和图的先后结构'],
  },
  'software.sequence': {
    supported: true,
    checks: ['消息方向', '反向时序与调用对应', '自环消息'],
    limitations: ['只按调用方声明的消息顺序核对返回是否先有调用，不推断协议时序'],
  },
  'electrical.circuit': {
    supported: true,
    checks: ['未接元件', '极性方向', '导线几何交叉与连接区分'],
    limitations: ['交叉只按走线几何提示为不连接，不代替网表电气规则检查'],
  },
  'mechanical.plot': {
    supported: true,
    checks: ['量纲/单位', '坐标范围', '数据点越界', '多序列图例', '数据来源'],
    limitations: ['不核对数据真实性或拟合质量；来源缺失记未评估'],
  },
}

/** 检查输入。 */
export type DiagramSpecialtyInput = {
  /** 案件级 PDIR-S。 */
  readonly pdir: PdirSemantic
  /** 待检查的图 id。 */
  readonly figureId: FigureId
  /** 流程图期望步骤（名称或 id，按顺序）；缺省时步骤对应记未评估。 */
  readonly expectedSteps?: readonly string[]
  /** 人工明确确认的例外；匹配组件 id、标号或名称。 */
  readonly acknowledged?: {
    readonly unreachable?: readonly string[]
    readonly dangling?: readonly string[]
    readonly cycles?: readonly (readonly string[])[]
    readonly reverseTiming?: readonly string[]
  }
}

/** 单图专项检查报告。 */
export type DiagramSpecialtyReport = {
  readonly figureId: FigureId
  readonly figureNumber: number
  readonly typeId: string
  readonly status: FigureCheckStatus
  readonly profile: DiagramSpecialtyProfile | undefined
  readonly findings: readonly DiagramSpecialtyFinding[]
  readonly summary: string
}

/** 内部图上下文：图、文档索引与发现收集器。 */
type CheckContext = {
  readonly figure: PdirFigure
  readonly components: ReadonlyMap<string, Component>
  readonly relations: ReadonlyMap<string, Relation>
  readonly findings: DiagramSpecialtyFinding[]
}

/** 创建一条发现。 */
function issue(
  context: CheckContext,
  check: DiagramSpecialtyCheck,
  severity: DiagramSpecialtyFinding['severity'],
  status: FigureCheckStatus,
  message: string,
  extra: { readonly componentId?: ComponentId; readonly relationId?: RelationId; readonly ref?: string } = {},
): void {
  context.findings.push({
    check,
    severity,
    status,
    message,
    figureId: context.figure.id,
    figureNumber: context.figure.number,
    ...extra,
  })
}

/** 读取组件标签（名称或标号）用于消息与例外匹配。 */
function componentRefs(component: Component): readonly string[] {
  return [
    String(component.id),
    component.name,
    component.numeral ?? '',
  ].filter(value => value !== '')
}

/** 判断一个组件是否被例外列表确认。 */
function isAcknowledged(list: readonly string[] | undefined, component: Component): boolean {
  if (list === undefined) return false
  const refs = new Set(componentRefs(component))
  return list.some(entry => refs.has(entry))
}

/** 判断一条关系是否被例外列表按 id 或 `source→target` 文本确认。 */
function isRelationAcknowledged(
  list: readonly string[] | undefined,
  relation: Relation,
  components: ReadonlyMap<string, Component>,
): boolean {
  if (list === undefined) return false
  const source = components.get(String(relation.source))
  const target = components.get(String(relation.target))
  const keys = new Set<string>([
    String(relation.id),
    `${String(relation.source)}->${String(relation.target)}`,
    `${source?.numeral ?? String(relation.source)}->${target?.numeral ?? String(relation.target)}`,
  ])
  return list.some(entry => keys.has(entry))
}

/** 组件在图内的引用文本（标号优先，其次名称）。 */
function labelOf(component: Component): string {
  const numeral = component.numeral?.trim() ?? ''
  if (numeral !== '') return numeral
  if (component.name.trim() !== '') return component.name.trim()
  return String(component.id)
}

/** 有向图中查找环（返回环上的节点引用列表）。 */
function findCycles(
  nodes: readonly Component[],
  edges: readonly Relation[],
  components: ReadonlyMap<string, Component>,
): { readonly nodes: readonly Component[]; readonly edges: readonly Relation[] }[] {
  const outgoing = new Map<string, Relation[]>()
  for (const edge of edges) {
    const source = String(edge.source)
    const list = outgoing.get(source)
    if (list === undefined) outgoing.set(source, [edge])
    else list.push(edge)
  }
  const state = new Map<string, 'visiting' | 'done'>()
  const stack: string[] = []
  const stackEdges: Relation[] = []
  const cycles: { readonly nodes: readonly Component[]; readonly edges: readonly Relation[] }[] = []
  const seen = new Set<string>()
  const visit = (nodeId: string): void => {
    state.set(nodeId, 'visiting')
    stack.push(nodeId)
    for (const edge of outgoing.get(nodeId) ?? []) {
      const targetId = String(edge.target)
      const targetState = state.get(targetId)
      if (targetState === 'visiting') {
        const start = stack.lastIndexOf(targetId)
        const cycleNodes = stack.slice(start)
        const cycleEdges = [...stackEdges.slice(start), edge]
        const key = [...cycleNodes].sort().join('\u0000')
        if (!seen.has(key)) {
          seen.add(key)
          cycles.push({
            nodes: cycleNodes.map(id => components.get(id)).filter((item): item is Component => item !== undefined),
            edges: cycleEdges,
          })
        }
      } else if (targetState === undefined) {
        stackEdges.push(edge)
        visit(targetId)
        stackEdges.pop()
      }
    }
    stack.pop()
    state.set(nodeId, 'done')
  }
  for (const node of nodes) {
    if (state.get(String(node.id)) === undefined) visit(String(node.id))
  }
  return cycles
}

/** 判断环是否被 acknowledged.cycles 中某组按引用完全覆盖。 */
function cycleAcknowledged(
  cycleNodes: readonly Component[],
  acknowledged: readonly (readonly string[])[] | undefined,
): boolean {
  if (acknowledged === undefined) return false
  return acknowledged.some((group) => {
    if (group.length === 0) return false
    const groupRefs = new Set(group)
    // 每一枚环上节点都必须被该组引用命中（允许组同时包含环外节点）；子集不能放行整个环。
    return cycleNodes.every(node => componentRefs(node).some(ref => groupRefs.has(ref)))
  })
}

/** 报告环：已确认或每条边已标注为提示，否则阻断。 */
function reportCycles(
  context: CheckContext,
  nodes: readonly Component[],
  edges: readonly Relation[],
  options: {
    readonly acknowledged: readonly (readonly string[])[] | undefined
    readonly unlabeledCheck: DiagramSpecialtyCheck
    readonly labeledCheck: DiagramSpecialtyCheck
    readonly subject: string
  },
): void {
  for (const cycle of findCycles(nodes, edges, context.components)) {
    const labels = cycle.nodes.map(labelOf).join(' → ')
    if (cycleAcknowledged(cycle.nodes, options.acknowledged)) {
      issue(context, options.labeledCheck, 'advisory', 'passed', `${options.subject}循环已由人工确认：${labels}`)
      continue
    }
    const allLabeled = cycle.edges.every(edge => (edge.label?.trim() ?? '') !== '')
    if (allLabeled) {
      issue(context, options.labeledCheck, 'advisory', 'passed', `${options.subject}循环的每条边均有标注：${labels}`)
    } else {
      issue(context, options.unlabeledCheck, 'blocking', 'failed', `${options.subject}存在未标注的循环：${labels}`, {
        ref: labels,
      })
    }
  }
}

/** 读取当前图的部件与关系实体。 */
function figureNodesAndEdges(context: CheckContext): {
  readonly nodes: readonly Component[]
  readonly edges: readonly Relation[]
} {
  const nodes = context.figure.components
    .map(id => context.components.get(String(id)))
    .filter((item): item is Component => item !== undefined)
  const edges = context.figure.relations
    .map(id => context.relations.get(String(id)))
    .filter((item): item is Relation => item !== undefined)
  return { nodes, edges }
}

/** 从入口集合沿有向关系广度优先遍历可达节点。 */
function reachableIds(
  starts: readonly string[],
  outgoing: ReadonlyMap<string, Relation[]>,
): Set<string> {
  const visited = new Set<string>()
  const queue = [...starts]
  while (queue.length > 0) {
    const current = queue.shift() as string
    if (visited.has(current)) continue
    visited.add(current)
    for (const edge of outgoing.get(current) ?? []) {
      const target = String(edge.target)
      if (!visited.has(target)) queue.push(target)
    }
  }
  return visited
}

/** 流程图的专项检查。 */
function checkFlowchart(context: CheckContext, input: DiagramSpecialtyInput): void {
  const { nodes, edges } = figureNodesAndEdges(context)
  const outgoing = new Map<string, Relation[]>()
  const incoming = new Map<string, Relation[]>()
  for (const edge of edges) {
    const source = String(edge.source)
    const target = String(edge.target)
    outgoing.set(source, [...(outgoing.get(source) ?? []), edge])
    incoming.set(target, [...(incoming.get(target) ?? []), edge])
  }
  for (const node of nodes) {
    const degree = outgoing.get(String(node.id))?.length ?? 0
    if (degree > 1) {
      issue(context, 'flow-branch', 'advisory', 'passed', `步骤 ${labelOf(node)} 有 ${String(degree)} 条分支`, {
        componentId: node.id,
      })
    }
  }
  const entries = nodes.filter(node => (incoming.get(String(node.id))?.length ?? 0) === 0)
  const visited = reachableIds(entries.map(node => String(node.id)), outgoing)
  for (const node of nodes) {
    if (visited.has(String(node.id))) continue
    if (isAcknowledged(input.acknowledged?.unreachable, node) || isAcknowledged(input.acknowledged?.dangling, node)) {
      issue(context, 'flow-unreachable', 'advisory', 'passed', `步骤 ${labelOf(node)} 无可达入口，已由人工确认`, {
        componentId: node.id,
      })
    } else {
      issue(context, 'flow-unreachable', 'blocking', 'failed', `步骤 ${labelOf(node)} 从入口不可达`, {
        componentId: node.id,
      })
    }
  }
  reportCycles(context, nodes, edges, {
    acknowledged: input.acknowledged?.cycles,
    unlabeledCheck: 'flow-cycle-unlabeled',
    labeledCheck: 'flow-cycle-labeled',
    subject: '流程图',
  })
  if (input.expectedSteps === undefined) {
    issue(context, 'flow-steps-not-assessed', 'advisory', 'not_assessed', '未提供 expectedSteps，流程步骤对应未评估')
    return
  }
  const expected = input.expectedSteps.map(step => step.trim())
  const actual = nodes.map(node => ({ node, value: node.name.trim() === '' ? String(node.id) : node.name.trim() }))
  const matched = expected.map((step) => {
    const index = actual.findIndex(entry => entry.value === step || String(entry.node.id) === step)
    return index === -1 ? undefined : index
  })
  const missing = expected.filter((_, index) => matched[index] === undefined)
  if (missing.length > 0) {
    issue(context, 'flow-step-missing', 'blocking', 'failed', `流程图缺少期望步骤：${missing.join('、')}`, {
      ref: missing.join('、'),
    })
  }
  const used = new Set(matched.filter((index): index is number => index !== undefined))
  const extra = actual.filter((_, index) => !used.has(index))
  if (extra.length > 0) {
    issue(context, 'flow-step-unexpected', 'blocking', 'failed', `流程图存在未列入期望的步骤：${extra.map(entry => entry.value).join('、')}`, {
      ref: extra.map(entry => entry.value).join('、'),
    })
  }
  const expectedIds = matched.map(index =>
    index === undefined ? undefined : String((actual[index] as (typeof actual)[number]).node.id))
  const reachable = new Map<string, ReadonlySet<string>>()
  for (const id of expectedIds) {
    if (id === undefined || reachable.has(id)) continue
    reachable.set(id, reachableIds([id], outgoing))
  }
  const orderMismatch = expectedIds.some((earlierId, earlierIndex) => {
    if (earlierId === undefined) return false
    return expectedIds.slice(earlierIndex + 1).some((laterId) => {
      if (laterId === undefined || laterId === earlierId) return false
      const laterReachesEarlier = reachable.get(laterId)?.has(earlierId) === true
      const earlierReachesLater = reachable.get(earlierId)?.has(laterId) === true
      // 互相可达属于循环，交由循环检查处理；只有单向反向路径才算顺序颠倒。
      return laterReachesEarlier && !earlierReachesLater
    })
  })
  if (missing.length === 0 && extra.length === 0 && orderMismatch) {
    issue(context, 'flow-step-order', 'blocking', 'failed', `流程图步骤顺序与期望不一致：期望 ${expected.join(' → ')}`)
  }
}

/** 框图的专项检查。 */
function checkBlockDiagram(context: CheckContext, input: DiagramSpecialtyInput): void {
  const { nodes, edges } = figureNodesAndEdges(context)
  const connected = new Set<string>()
  for (const edge of edges) {
    connected.add(String(edge.source))
    connected.add(String(edge.target))
    const expected = defaultRelationDirection(edge.kind)
    if (edge.direction !== expected) {
      issue(context, 'block-direction-mismatch', 'blocking', 'failed',
        `框图连接 ${String(edge.id)} 的方向 ${edge.direction} 与类型 ${edge.kind} 的默认方向 ${expected} 不符`, {
          relationId: edge.id,
        })
    }
  }
  for (const node of nodes) {
    if (connected.has(String(node.id))) continue
    if (isAcknowledged(input.acknowledged?.dangling, node)) {
      issue(context, 'block-disconnected', 'advisory', 'passed', `框图块 ${labelOf(node)} 无连接，已由人工确认`, {
        componentId: node.id,
      })
    } else {
      issue(context, 'block-disconnected', 'blocking', 'failed', `框图块 ${labelOf(node)} 没有任何连接`, {
        componentId: node.id,
      })
    }
  }
  reportCycles(context, nodes, edges, {
    acknowledged: input.acknowledged?.cycles,
    unlabeledCheck: 'block-cycle-unlabeled',
    labeledCheck: 'block-cycle-labeled',
    subject: '框图',
  })
}

/** 状态图的专项检查。 */
function checkStateDiagram(context: CheckContext, input: DiagramSpecialtyInput): void {
  const payload = context.figure.payload as Partial<StateDiagramPayload>
  const kinds = new Map<string, string>(
    (payload.state_diagram?.states ?? []).map(item => [String(item.componentId), item.kind]),
  )
  const { nodes, edges } = figureNodesAndEdges(context)
  const initial = nodes.filter(node => kinds.get(String(node.id)) === 'initial')
  const final = nodes.filter(node => kinds.get(String(node.id)) === 'final')
  if (initial.length === 0) {
    issue(context, 'state-initial-missing', 'advisory', 'not_assessed', '状态图没有 initial 状态，初始可达性未评估')
  }
  if (final.length === 0) {
    issue(context, 'state-final-missing', 'advisory', 'not_assessed', '状态图没有 final 状态，终止先后未评估')
  }
  const outgoing = new Map<string, Relation[]>()
  for (const edge of edges) {
    const source = String(edge.source)
    outgoing.set(source, [...(outgoing.get(source) ?? []), edge])
    if (edge.direction !== 'directed') {
      issue(context, 'state-transition-undirected', 'blocking', 'failed',
        `状态转移 ${String(edge.id)} 必须是有向的，实际为 ${edge.direction}`, { relationId: edge.id })
    }
    if (kinds.get(source) === 'final') {
      issue(context, 'state-after-final', 'blocking', 'failed',
        `状态 ${labelOf(context.components.get(source) as Component)} 是 final 状态，不应再有出边 ${String(edge.id)}`, {
          relationId: edge.id,
        })
    }
  }
  if (initial.length > 0) {
    const visited = reachableIds(initial.map(node => String(node.id)), outgoing)
    for (const node of nodes) {
      if (visited.has(String(node.id)) || kinds.get(String(node.id)) === 'initial') continue
      if (isAcknowledged(input.acknowledged?.unreachable, node) || isAcknowledged(input.acknowledged?.dangling, node)) {
        issue(context, 'state-unreachable', 'advisory', 'passed', `状态 ${labelOf(node)} 从初始状态不可达，已由人工确认`, {
          componentId: node.id,
        })
      } else {
        issue(context, 'state-unreachable', 'blocking', 'failed', `状态 ${labelOf(node)} 从初始状态不可达`, {
          componentId: node.id,
        })
      }
    }
  }
}

/** 时序图的专项检查。 */
function checkSequenceDiagram(context: CheckContext, input: DiagramSpecialtyInput): void {
  const payload = context.figure.payload as Partial<SequenceDiagramPayload>
  const kinds = new Map<string, string>(
    (payload.sequence?.messages ?? []).map(item => [String(item.relationId), item.kind]),
  )
  const pendingReturns = new Map<string, number>()
  for (const relationId of context.figure.relations) {
    const relation = context.relations.get(String(relationId))
    if (relation === undefined) continue
    if (relation.direction !== 'directed') {
      issue(context, 'sequence-direction-mismatch', 'blocking', 'failed',
        `时序消息 ${String(relation.id)} 必须是有向的，实际为 ${relation.direction}`, { relationId: relation.id })
    }
    if (String(relation.source) === String(relation.target)) {
      issue(context, 'sequence-self-message', 'blocking', 'failed',
        `时序消息 ${String(relation.id)} 的起点与终点相同：${String(relation.source)}`, { relationId: relation.id })
      continue
    }
    const kind = kinds.get(String(relation.id)) ?? 'sync'
    const key = `${String(relation.source)}->${String(relation.target)}`
    const reverseKey = `${String(relation.target)}->${String(relation.source)}`
    if (kind === 'return') {
      const pending = pendingReturns.get(reverseKey) ?? 0
      if (pending > 0) {
        pendingReturns.set(reverseKey, pending - 1)
        continue
      }
      if (isRelationAcknowledged(input.acknowledged?.reverseTiming, relation, context.components)) {
        issue(context, 'sequence-reverse-timing-acknowledged', 'advisory', 'passed',
          `时序反向消息 ${key} 先于调用出现，已由人工确认`, { relationId: relation.id })
      } else {
        issue(context, 'sequence-return-without-call', 'blocking', 'failed',
          `时序返回消息 ${key} 之前没有反向调用`, { relationId: relation.id })
      }
      continue
    }
    pendingReturns.set(key, (pendingReturns.get(key) ?? 0) + 1)
  }
}

/** 从布局图元中递归取出带关系归属的走线折线（电路走线固定为 polyline）。 */
function relationPolylines(
  primitives: readonly VectorPrimitive[],
): { readonly relationIndex: number; readonly points: readonly { readonly x: number; readonly y: number }[] }[] {
  const result: { readonly relationIndex: number; readonly points: readonly { readonly x: number; readonly y: number }[] }[] = []
  const visit = (primitive: VectorPrimitive): void => {
    if (primitive.kind === 'inline' || primitive.kind === 'group') {
      for (const child of primitive.children) visit(child)
      return
    }
    if (primitive.kind !== 'polyline' || primitive.owner?.kind !== 'relation') return
    result.push({ relationIndex: primitive.owner.index, points: primitive.points })
  }
  for (const primitive of primitives) visit(primitive)
  return result
}

/** 线段方向叉积。 */
function cross(
  ax: number, ay: number, bx: number, by: number,
): number {
  return ax * by - ay * bx
}

/** 两条线段的真交点（不把共享端点或端点接触算作交叉）。 */
function properIntersection(
  a: { readonly x: number; readonly y: number },
  b: { readonly x: number; readonly y: number },
  c: { readonly x: number; readonly y: number },
  d: { readonly x: number; readonly y: number },
): boolean {
  const r = { x: b.x - a.x, y: b.y - a.y }
  const s = { x: d.x - c.x, y: d.y - c.y }
  const denominator = cross(r.x, r.y, s.x, s.y)
  if (Math.abs(denominator) <= 1e-9) return false
  const t = cross(c.x - a.x, c.y - a.y, s.x, s.y) / denominator
  const u = cross(c.x - a.x, c.y - a.y, r.x, r.y) / denominator
  return t > 1e-6 && t < 1 - 1e-6 && u > 1e-6 && u < 1 - 1e-6
}

/** 两条走线是否有真交叉。 */
function wiresCross(
  left: readonly { readonly x: number; readonly y: number }[],
  right: readonly { readonly x: number; readonly y: number }[],
): boolean {
  for (let i = 0; i + 1 < left.length; i += 1) {
    for (let j = 0; j + 1 < right.length; j += 1) {
      if (properIntersection(left[i] as { x: number; y: number }, left[i + 1] as { x: number; y: number },
        right[j] as { x: number; y: number }, right[j + 1] as { x: number; y: number })) return true
    }
  }
  return false
}

/** 电路图的专项检查。 */
function checkCircuitDiagram(context: CheckContext, input: DiagramSpecialtyInput): void {
  const payload = context.figure.payload as CircuitPayload
  const circuit = payload.circuit
  const componentName = new Map<string, string>()
  const connections = context.figure.relations.map((id) => {
    const relation = context.relations.get(String(id))
    if (relation === undefined) throw /* plain-error: compiled PDIR-S 的关系索引与图引用一致；此处未命中表示内部不变量被破坏 */ new Error(`missing relation ${String(id)}`)
    return relation
  })
  const connected = new Set<string>()
  const directions = new Map<string, Set<'in' | 'out'>>()
  for (const relation of connections) {
    const source = String(relation.source)
    const target = String(relation.target)
    connected.add(source)
    connected.add(target)
    const sourceDirections = directions.get(source) ?? new Set<'in' | 'out'>()
    sourceDirections.add('out')
    directions.set(source, sourceDirections)
    const targetDirections = directions.get(target) ?? new Set<'in' | 'out'>()
    targetDirections.add('in')
    directions.set(target, targetDirections)
  }
  const polarized = new Set<CircuitSymbolKind>(['diode', 'battery', 'voltage_source'])
  for (const entry of circuit.components) {
    const id = String(entry.componentId)
    const component = context.components.get(id)
    if (component === undefined) continue
    componentName.set(id, labelOf(component))
    const directionSet = directions.get(id) ?? new Set<'in' | 'out'>()
    const count = connections.filter(relation =>
      String(relation.source) === id || String(relation.target) === id).length
    if (count === 0) {
      if (isAcknowledged(input.acknowledged?.dangling, component)) {
        issue(context, 'circuit-dangling-acknowledged', 'advisory', 'passed',
          `元件 ${labelOf(component)} 未接线，已由人工确认`, { componentId: component.id })
      } else {
        issue(context, 'circuit-unconnected-component', 'blocking', 'failed',
          `元件 ${labelOf(component)} 没有任何接线`, { componentId: component.id })
      }
      continue
    }
    if (polarized.has(entry.kind)) {
      if (count === 1) {
        issue(context, 'circuit-polarity-unmeasured', 'advisory', 'not_assessed',
          `极性元件 ${labelOf(component)} 只有一个接线端，极性未评估`, { componentId: component.id })
      } else if (directionSet.size === 1) {
        issue(context, 'circuit-polarity-ambiguous', 'blocking', 'failed',
          `极性元件 ${labelOf(component)} 的所有接线方向相同，无法区分极性`, { componentId: component.id })
      }
    }
  }
  // 走线几何交叉只提示为「交叉不连接」：连接关系由调用方声明的 relations 决定。
  const diagram: CircuitDiagramInput = {
    components: circuit.components.map((entry) => {
      const component = context.components.get(String(entry.componentId))
      return {
        id: String(entry.componentId),
        kind: entry.kind,
        ...(component === undefined || component.name === '' ? {} : { label: component.name }),
        col: entry.col,
        row: entry.row,
      }
    }),
    connections: connections.map(relation => ({
      from: String(relation.source),
      to: String(relation.target),
      ...(relation.label === undefined ? {} : { label: relation.label }),
    })),
    ...(circuit.cellWidthMm === undefined ? {} : { cellWidthMm: circuit.cellWidthMm }),
    ...(circuit.cellHeightMm === undefined ? {} : { cellHeightMm: circuit.cellHeightMm }),
  }
  const viewId = context.figure.views[0]?.id
  if (viewId === undefined) return
  const layout: VectorLayout = layoutCircuitDiagram(
    diagram,
    {
      viewId,
      figureId: context.figure.id,
      componentIds: circuit.components.map(entry => entry.componentId),
      relationIds: context.figure.relations,
    },
  )
  const polylines = relationPolylines(layout.primitives)
  for (let i = 0; i < polylines.length; i += 1) {
    for (let j = i + 1; j < polylines.length; j += 1) {
      const left = polylines[i] as (typeof polylines)[number]
      const right = polylines[j] as (typeof polylines)[number]
      const leftRelation = connections[left.relationIndex] as Relation
      const rightRelation = connections[right.relationIndex] as Relation
      const leftEnds = new Set([String(leftRelation.source), String(leftRelation.target)])
      const rightEnds = new Set([String(rightRelation.source), String(rightRelation.target)])
      if ([...leftEnds].some(id => rightEnds.has(id))) continue
      if (!wiresCross(left.points, right.points)) continue
      issue(context, 'circuit-crossing', 'advisory', 'passed',
        `导线 ${componentName.get(String(leftRelation.source)) ?? String(leftRelation.source)}→${componentName.get(String(leftRelation.target)) ?? String(leftRelation.target)} 与 ${componentName.get(String(rightRelation.source)) ?? String(rightRelation.source)}→${componentName.get(String(rightRelation.target)) ?? String(rightRelation.target)} 交叉但不连接`, {
          relationId: rightRelation.id,
          ref: `${String(leftRelation.id)}×${String(rightRelation.id)}`,
        })
    }
  }
}

/** 曲线图的专项检查。 */
function checkPlotDiagram(context: CheckContext): void {
  const payload = context.figure.payload as PlotPayload
  const plot = payload.plot
  if ((plot.xUnit?.trim() ?? '') === '' || (plot.yUnit?.trim() ?? '') === '') {
    issue(context, 'plot-unit-missing', 'blocking', 'failed',
      '曲线图必须给出 x_unit 与 y_unit（无量纲请明确写 1 或「无量纲」）')
  }
  const checkRange = (name: 'x_range' | 'y_range', range: readonly [number, number] | undefined): void => {
    if (range === undefined) return
    if (!(range[0] < range[1])) {
      issue(context, 'plot-range-invalid', 'blocking', 'failed', `曲线图 ${name} 必须满足最小值小于最大值`)
    }
  }
  checkRange('x_range', plot.xRange)
  checkRange('y_range', plot.yRange)
  for (const [index, series] of plot.series.entries()) {
    for (const point of series.points) {
      if (plot.xRange !== undefined && (point[0] < plot.xRange[0] || point[0] > plot.xRange[1])) {
        issue(context, 'plot-point-out-of-range', 'blocking', 'failed',
          `曲线图第 ${String(index + 1)} 条序列数据点 x=${String(point[0])} 超出 x_range`)
      }
      if (plot.yRange !== undefined && (point[1] < plot.yRange[0] || point[1] > plot.yRange[1])) {
        issue(context, 'plot-point-out-of-range', 'blocking', 'failed',
          `曲线图第 ${String(index + 1)} 条序列数据点 y=${String(point[1])} 超出 y_range`)
      }
    }
  }
  if (plot.series.length > 1) {
    const unnamed = plot.series
      .map((series, index) => ({ series, index }))
      .filter(entry => (entry.series.name?.trim() ?? '') === '')
    if (unnamed.length > 0) {
      issue(context, 'plot-legend-missing', 'blocking', 'failed',
        `曲线图有多条序列时每条都必须有名称以生成图例：缺少第 ${unnamed.map(entry => String(entry.index + 1)).join('、')} 条`)
    }
  }
  if ((plot.dataSource?.trim() ?? '') === '') {
    issue(context, 'plot-data-source-missing', 'advisory', 'not_assessed', '曲线图缺少数据来源（data_source），来源核对未评估')
  }
}

/**
 * 对一张图执行 D3 专业专项检查。
 *
 * 只处理在 {@link DIAGRAM_SPECIALTY_PROFILES} 登记的图型；其他图型返回
 * `not_applicable`，不因别的图型通过而推断支持。调用方可用 `acknowledged`
 * 明确标注循环、有意悬空与反向时序；`expectedSteps` 用于流程图步骤对应。
 * @param input - PDIR-S、图 id、可选期望步骤与人工确认例外。
 * @returns 图型能力档案、四态结论与逐条发现。
 * @throws Error 图 id 不在 PDIR-S 中时。
 */
export function checkDiagramSpecialty(input: DiagramSpecialtyInput): DiagramSpecialtyReport {
  const figure = input.pdir.figures.find(candidate => candidate.id === input.figureId)
  if (figure === undefined) {
    throw /* plain-error: 纯检查器按调用方给出的图号在 PDIR 中查找，未命中时按契约报错 */ new Error(`PDIR 中没有图 ${String(input.figureId)}`)
  }
  const components = new Map<string, Component>(
    [...componentIndex(input.pdir.document)].map(([key, value]) => [key, value]),
  )
  const relations = new Map<string, Relation>(
    [...relationIndex(input.pdir.document)].map(([key, value]) => [key, value]),
  )
  const context: CheckContext = { figure, components, relations, findings: [] }
  const profile = DIAGRAM_SPECIALTY_PROFILES[figure.typeId]
  if (profile === undefined || !profile.supported) {
    issue(context, 'diagram-type-unsupported', 'advisory', 'not_applicable',
      `图型 ${figure.typeId} 不在 D3 专业专项检查范围内`)
    return assembleReport(figure, undefined, context.findings)
  }
  switch (figure.typeId) {
    case 'software.flow':
      checkFlowchart(context, input)
      break
    case 'system.block':
      checkBlockDiagram(context, input)
      break
    case 'software.state':
      checkStateDiagram(context, input)
      break
    case 'software.sequence':
      checkSequenceDiagram(context, input)
      break
    case 'electrical.circuit':
      checkCircuitDiagram(context, input)
      break
    case 'mechanical.plot':
      checkPlotDiagram(context)
      break
  }
  return assembleReport(figure, profile, context.findings)
}

/** 汇总状态与摘要。 */
function assembleReport(
  figure: PdirFigure,
  profile: DiagramSpecialtyProfile | undefined,
  findings: readonly DiagramSpecialtyFinding[],
): DiagramSpecialtyReport {
  let status: FigureCheckStatus = 'passed'
  if (findings.some(finding => finding.status === 'failed')) status = 'failed'
  else if (findings.some(finding => finding.status === 'not_assessed')) status = 'not_assessed'
  else if (profile === undefined) status = 'not_applicable'
  const blocking = findings.filter(finding => finding.status === 'failed').length
  const advisory = findings.filter(finding => finding.status !== 'failed' && finding.status !== 'passed').length
  const summary = profile === undefined
    ? `图型 ${figure.typeId} 不在 D3 专业专项检查范围内（${String(findings.length)} 条说明）。`
    : `图型 ${figure.typeId} 专项检查：${status}（阻断 ${String(blocking)} 条，提示/未评估 ${String(advisory)} 条）。`
  return {
    figureId: figure.id,
    figureNumber: figure.number,
    typeId: figure.typeId,
    status,
    profile,
    findings,
    summary,
  }
}
