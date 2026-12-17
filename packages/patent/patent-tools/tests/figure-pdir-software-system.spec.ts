import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { CaseId, ComponentId, FigureId, PdirDocument, RelationId } from '@deepseek-ai/dsh-patent-core'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import {
  BLOCK_DIAGRAM_PAYLOAD_SCHEMA,
  COMPONENT_HIERARCHY_PAYLOAD_SCHEMA,
  FLOWCHART_PAYLOAD_SCHEMA,
  PdirCompileError,
  PdirPayloadSchemaError,
  SEQUENCE_DIAGRAM_PAYLOAD_SCHEMA,
  SOFTWARE_FLOW_PLUGIN,
  SOFTWARE_SEQUENCE_PLUGIN,
  SOFTWARE_STATE_PLUGIN,
  SOFTWARE_SYSTEM_PLUGINS,
  STATE_DIAGRAM_PAYLOAD_SCHEMA,
  SYSTEM_BLOCK_PLUGIN,
  SYSTEM_HIERARCHY_PLUGIN,
  assertPayloadMatchesSchema,
} from '../src/figure/pdir/index.ts'
import type { FigureTypeCompileResult } from '../src/figure/pdir.ts'
import {
  buildBlockDiagramDOT,
  buildComponentHierarchyDOT,
  buildFlowchartDOT,
  buildStateDiagramDOT,
} from '../src/figure/dot-builder.ts'
import type {
  BlockDiagramBlock,
  BlockDiagramConnection,
  FlowchartStep,
  HierarchyNode,
  StateNode,
  StateTransition,
} from '../src/figure/dot-builder.ts'
import { buildRelations } from '../src/figure/pdir/shared.ts'
import { buildSequenceDiagram } from '../src/figure/sequence-diagram.ts'
import type { SequenceDiagramInput } from '../src/figure/sequence-diagram.ts'

/** M1-1：五个软件/系统图型的 payload、compile 与 projectLegacy。 */

const FIGURE_ID = 'fig-1' as FigureId

/** 读取 JSON 对象。 */
function recordOf(value: JsonValue | undefined): Record<string, JsonValue> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('expected JSON object')
  }
  return value
}

/** 读取 JSON 数组。 */
function arrayOf(value: JsonValue | undefined): JsonValue[] {
  if (!Array.isArray(value)) throw new Error('expected JSON array')
  return value
}

/** 读取字符串字段。 */
function stringOf(record: Record<string, JsonValue>, key: string): string {
  const value = record[key]
  if (typeof value !== 'string') throw new Error(`expected string field ${key}`)
  return value
}

/** 把投影结果收窄为流程图步骤。 */
function flowStepsOf(value: JsonValue): FlowchartStep[] {
  return arrayOf(recordOf(value).steps).map((entry) => {
    const step = recordOf(entry)
    return {
      id: stringOf(step, 'id'),
      label: stringOf(step, 'label'),
      shape: stringOf(step, 'shape') as NonNullable<FlowchartStep['shape']>,
      next: arrayOf(step.next).map(candidate => typeof candidate === 'string'
        ? candidate
        : { id: stringOf(recordOf(candidate), 'id'), label: stringOf(recordOf(candidate), 'label') }),
    }
  })
}

/** 把投影结果收窄为状态图输入。 */
function stateInputOf(value: JsonValue): { states: StateNode[]; transitions: StateTransition[] } {
  const record = recordOf(value)
  return {
    states: arrayOf(record.states).map((entry) => {
      const state = recordOf(entry)
      return { id: stringOf(state, 'id'), label: stringOf(state, 'label'), kind: stringOf(state, 'kind') as NonNullable<StateNode['kind']> }
    }),
    transitions: arrayOf(record.transitions).map((entry) => {
      const transition = recordOf(entry)
      const label = transition.label
      return {
        from: stringOf(transition, 'from'),
        to: stringOf(transition, 'to'),
        ...(typeof label === 'string' ? { label } : {}),
      }
    }),
  }
}

/** 把投影结果收窄为框图输入。 */
function blockInputOf(value: JsonValue): { blocks: BlockDiagramBlock[]; connections: BlockDiagramConnection[] } {
  const record = recordOf(value)
  return {
    blocks: arrayOf(record.blocks).map((entry) => {
      const block = recordOf(entry)
      return { id: stringOf(block, 'id'), label: stringOf(block, 'label'), type: stringOf(block, 'type') as NonNullable<BlockDiagramBlock['type']> }
    }),
    connections: arrayOf(record.connections).map((entry) => {
      const connection = recordOf(entry)
      const label = connection.label
      return {
        from: stringOf(connection, 'from'),
        to: stringOf(connection, 'to'),
        ...(typeof label === 'string' ? { label } : {}),
      }
    }),
  }
}

/** 把投影结果收窄为层级树。 */
function hierarchyOf(value: JsonValue): HierarchyNode[] {
  const node = (entry: JsonValue): HierarchyNode => {
    const record = recordOf(entry)
    const children = record.children
    return {
      id: stringOf(record, 'id'),
      label: stringOf(record, 'label'),
      ...(children === undefined ? {} : { children: arrayOf(children).map(node) }),
    }
  }
  return arrayOf(recordOf(value).tree).map(node)
}

/** 把投影结果收窄为时序图输入。 */
function sequenceOf(value: JsonValue): SequenceDiagramInput {
  const sequence = recordOf(recordOf(value).sequence)
  return {
    participants: arrayOf(sequence.participants).map((entry) => {
      const participant = recordOf(entry)
      return { id: stringOf(participant, 'id'), label: stringOf(participant, 'label') }
    }),
    messages: arrayOf(sequence.messages).map((entry) => {
      const message = recordOf(entry)
      return {
        from: stringOf(message, 'from'),
        to: stringOf(message, 'to'),
        label: stringOf(message, 'label'),
        kind: stringOf(message, 'kind') as 'sync' | 'return' | 'async',
        activate: message.activate === true,
      }
    }),
    ...(sequence.box_width_mm === undefined ? {} : { boxWidthMm: sequence.box_width_mm as number }),
    ...(sequence.message_spacing_mm === undefined ? {} : { messageSpacingMm: sequence.message_spacing_mm as number }),
  }
}

/** 为单图编译结果建立案件文档。 */
function documentOf(result: FigureTypeCompileResult): PdirDocument {
  return {
    version: 1,
    caseId: 'case-1' as CaseId,
    applicationType: 'invention',
    components: result.components,
    relations: result.relations,
    sources: [],
  }
}

/** M1-1 登记的图型插件联合。 */
type SoftwareSystemPlugin = (typeof SOFTWARE_SYSTEM_PLUGINS)[number]

/** 编译并按图型插件投影。 */
function roundTrip(
  plugin: SoftwareSystemPlugin,
  input: JsonValue,
): { result: FigureTypeCompileResult; projected: JsonValue } {
  const result = plugin.compile({ figureId: FIGURE_ID, figureNumber: 1, input })
  const projected = plugin.projectLegacy(result.figure, documentOf(result))
  return { result, projected }
}

const FLOW_INPUT = {
  figure_type: 'flowchart',
  view_name: ' 处理流程 ',
  numerals: { start: '100', check: '110' },
  steps: [
    { id: 'start', label: '开始', shape: 'ellipse', next: ['check'] },
    { id: 'check', label: '成功？', shape: 'diamond', next: [{ id: 'done', label: '是' }, { id: 'start', label: '否' }] },
    { id: 'done', label: '结束', next: [] },
  ],
}

const STATE_INPUT = {
  figure_type: 'state_diagram',
  states: [
    { id: 'idle', label: '', kind: 'initial' },
    { id: 'running', label: '运行' },
    { id: 'done', label: '完成', kind: 'final' },
  ],
  transitions: [
    { from: 'idle', to: 'running', label: '启动' },
    { from: 'running', to: 'done' },
  ],
}

const BLOCK_INPUT = {
  figure_type: 'block_diagram',
  blocks: [
    { id: 'input', label: '输入', type: 'input' },
    { id: 'core', label: '处理' },
    { id: 'out', label: '输出', type: 'output' },
  ],
  connections: [
    { from: 'input', to: 'core', label: '数据' },
    { from: 'core', to: 'out' },
  ],
}

const HIERARCHY_INPUT = {
  figure_type: 'component_hierarchy',
  tree: [
    {
      id: 'system',
      label: '系统',
      children: [
        { id: 'board', label: '主板', children: [{ id: 'cpu', label: '处理器' }] },
        { id: 'power', label: '电源' },
      ],
    },
  ],
}

const SEQUENCE_INPUT = {
  figure_type: 'sequence_diagram',
  sequence: {
    participants: [{ id: 'client', label: '客户端' }, { id: 'server', label: '服务端' }],
    messages: [
      { from: 'client', to: 'server', label: '请求', kind: 'sync', activate: true },
      { from: 'server', to: 'client', label: '响应', kind: 'return' },
    ],
    box_width_mm: 36,
    message_spacing_mm: 12,
  },
}

describe('软件与系统图型 payload', () => {
  it('registers five versioned drawing-type plugins', () => {
    expect(SOFTWARE_SYSTEM_PLUGINS.map(plugin => plugin.typeId)).toEqual([
      'software.flow', 'software.state', 'system.block', 'system.hierarchy', 'software.sequence',
    ])
    for (const plugin of SOFTWARE_SYSTEM_PLUGINS) expect(plugin.version).toBe(1)
  })

  it('compiles flowchart components, relations and symbols', () => {
    const { result, projected } = roundTrip(SOFTWARE_FLOW_PLUGIN, FLOW_INPUT)
    expect(result.figure.typeId).toBe('software.flow')
    expect(result.figure.views[0]?.name).toBe('处理流程')
    expect(result.components.map(component => [component.id, component.name, component.numeral])).toEqual([
      ['start', '开始', '100'],
      ['check', '成功？', '110'],
      ['done', '结束', undefined],
    ])
    expect(result.relations.map(relation => [relation.source, relation.target, relation.kind, relation.label])).toEqual([
      ['start', 'check', 'data_flow', undefined],
      ['check', 'done', 'data_flow', '是'],
      ['check', 'start', 'data_flow', '否'],
    ])
    expect(result.figure.payload).toEqual({
      version: 1,
      flowchart: {
        steps: [
          { componentId: 'start', shape: 'ellipse' },
          { componentId: 'check', shape: 'diamond' },
          { componentId: 'done', shape: 'box' },
        ],
      },
    })
    expect(projected).toEqual({
      figure_type: 'flowchart',
      steps: [
        { id: 'start', label: '开始', shape: 'ellipse', next: ['check'] },
        { id: 'check', label: '成功？', shape: 'diamond', next: [{ id: 'done', label: '是' }, { id: 'start', label: '否' }] },
        { id: 'done', label: '结束', shape: 'box', next: [] },
      ],
    })
    expect(buildFlowchartDOT(flowStepsOf(projected))).toBe(buildFlowchartDOT(FLOW_INPUT.steps as FlowchartStep[]))
  })

  it('compiles state kinds and transition labels', () => {
    const { result, projected } = roundTrip(SOFTWARE_STATE_PLUGIN, STATE_INPUT)
    expect(result.figure.views[0]?.name).toBe('状态图')
    expect(result.components.map(component => [component.id, component.name])).toEqual([
      ['idle', ''], ['running', '运行'], ['done', '完成'],
    ])
    expect(result.figure.payload).toEqual({
      version: 1,
      state_diagram: {
        states: [
          { componentId: 'idle', kind: 'initial' },
          { componentId: 'running', kind: 'normal' },
          { componentId: 'done', kind: 'final' },
        ],
      },
    })
    expect(result.relations.map(relation => [relation.source, relation.target, relation.label])).toEqual([
      ['idle', 'running', '启动'],
      ['running', 'done', undefined],
    ])
    expect(projected).toEqual({
      figure_type: 'state_diagram',
      states: [
        { id: 'idle', label: '', kind: 'initial' },
        { id: 'running', label: '运行', kind: 'normal' },
        { id: 'done', label: '完成', kind: 'final' },
      ],
      transitions: [
        { from: 'idle', to: 'running', label: '启动' },
        { from: 'running', to: 'done' },
      ],
    })
    const input = stateInputOf(projected)
    expect(buildStateDiagramDOT(input.states, input.transitions)).toBe(
      buildStateDiagramDOT(STATE_INPUT.states as StateNode[], STATE_INPUT.transitions as StateTransition[]),
    )
  })

  it('compiles block types and connection labels', () => {
    const { result, projected } = roundTrip(SYSTEM_BLOCK_PLUGIN, BLOCK_INPUT)
    expect(result.figure.views[0]?.name).toBe('方框图')
    expect(result.figure.payload).toEqual({
      version: 1,
      block_diagram: {
        blocks: [
          { componentId: 'input', type: 'input' },
          { componentId: 'core', type: 'default' },
          { componentId: 'out', type: 'output' },
        ],
      },
    })
    expect(projected).toEqual({
      figure_type: 'block_diagram',
      blocks: [
        { id: 'input', label: '输入', type: 'input' },
        { id: 'core', label: '处理', type: 'default' },
        { id: 'out', label: '输出', type: 'output' },
      ],
      connections: [
        { from: 'input', to: 'core', label: '数据' },
        { from: 'core', to: 'out' },
      ],
    })
    const input = blockInputOf(projected)
    expect(buildBlockDiagramDOT(input.blocks, input.connections)).toBe(
      buildBlockDiagramDOT(BLOCK_INPUT.blocks as BlockDiagramBlock[], BLOCK_INPUT.connections as BlockDiagramConnection[]),
    )
  })

  it('carries block connection kinds into PDIR relations and back', () => {
    const { result, projected } = roundTrip(SYSTEM_BLOCK_PLUGIN, {
      ...BLOCK_INPUT,
      connections: [
        { from: 'input', to: 'core', label: '数据' },
        { from: 'core', to: 'out', kind: 'connects' },
        { from: 'input', to: 'out', kind: 'control_flow' },
      ],
    })
    expect(result.relations.map(relation => [
      relation.source,
      relation.target,
      relation.kind,
      relation.direction,
    ])).toEqual([
      ['input', 'core', 'data_flow', 'directed'],
      ['core', 'out', 'connects', 'undirected'],
      ['input', 'out', 'control_flow', 'directed'],
    ])
    expect(recordOf(projected).connections).toEqual([
      { from: 'input', to: 'core', label: '数据' },
      { from: 'core', to: 'out', kind: 'connects' },
      { from: 'input', to: 'out', kind: 'control_flow' },
    ])
  })

  it('compiles hierarchy parents and reconstructs the tree', () => {
    const { result, projected } = roundTrip(SYSTEM_HIERARCHY_PLUGIN, HIERARCHY_INPUT)
    expect(result.figure.views[0]?.name).toBe('结构示意图')
    expect(result.components.map(component => [component.id, component.name, component.parent])).toEqual([
      ['system', '系统', undefined],
      ['board', '主板', 'system'],
      ['cpu', '处理器', 'board'],
      ['power', '电源', 'system'],
    ])
    expect(result.relations.map(relation => [relation.source, relation.target, relation.kind])).toEqual([
      ['system', 'board', 'contains'],
      ['board', 'cpu', 'contains'],
      ['system', 'power', 'contains'],
    ])
    expect(result.figure.payload).toEqual({ version: 1 })
    expect(projected).toEqual(HIERARCHY_INPUT)
    expect(buildComponentHierarchyDOT(hierarchyOf(projected))).toBe(
      buildComponentHierarchyDOT(HIERARCHY_INPUT.tree as HierarchyNode[]),
    )
  })

  it('rejects a hierarchy whose components form a cycle away from the root', () => {
    const { result } = roundTrip(SYSTEM_HIERARCHY_PLUGIN, HIERARCHY_INPUT)
    const document = documentOf(result)
    const cyclic = {
      ...document,
      components: document.components.map(component => component.id === 'system'
        ? { ...component, parent: 'cpu' as ComponentId }
        : component),
    }
    expect(() => SYSTEM_HIERARCHY_PLUGIN.projectLegacy(result.figure, cyclic)).toThrow(/连到根|循环/u)
  })

  it('compiles sequence messages and layout hints', () => {
    const { result, projected } = roundTrip(SOFTWARE_SEQUENCE_PLUGIN, SEQUENCE_INPUT)
    expect(result.figure.views[0]?.name).toBe('时序图')
    expect(result.components.map(component => [component.id, component.name, component.kind])).toEqual([
      ['client', '客户端', 'structure'],
      ['server', '服务端', 'structure'],
    ])
    expect(result.relations.map(relation => [relation.source, relation.target, relation.kind, relation.label])).toEqual([
      ['client', 'server', 'message', '请求'],
      ['server', 'client', 'message', '响应'],
    ])
    expect(result.figure.payload).toEqual({
      version: 1,
      sequence: {
        messages: [
          { relationId: 'rel:fig-1:0', kind: 'sync', activate: true },
          { relationId: 'rel:fig-1:1', kind: 'return', activate: false },
        ],
        boxWidthMm: 36,
        messageSpacingMm: 12,
      },
    })
    expect(projected).toEqual({
      figure_type: 'sequence_diagram',
      sequence: {
        participants: [{ id: 'client', label: '客户端' }, { id: 'server', label: '服务端' }],
        messages: [
          { from: 'client', to: 'server', label: '请求', kind: 'sync', activate: true },
          { from: 'server', to: 'client', label: '响应', kind: 'return', activate: false },
        ],
        box_width_mm: 36,
        message_spacing_mm: 12,
      },
    })
    const input = sequenceOf(projected)
    const original = sequenceOf({ figure_type: 'sequence_diagram', sequence: SEQUENCE_INPUT.sequence })
    expect(buildSequenceDiagram(input)).toEqual(buildSequenceDiagram(original))
  })

  it('expands omitted optional arrays and enum defaults', () => {
    const state = SOFTWARE_STATE_PLUGIN.compile({
      figureId: FIGURE_ID,
      figureNumber: 1,
      input: { states: [{ id: 'only', label: '唯一状态' }] },
    })
    expect(state.relations).toEqual([])
    expect(state.figure.payload).toMatchObject({ state_diagram: { states: [{ componentId: 'only', kind: 'normal' }] } })

    const block = SYSTEM_BLOCK_PLUGIN.compile({
      figureId: FIGURE_ID,
      figureNumber: 1,
      input: { blocks: [{ id: 'only', label: '唯一模块' }] },
    })
    expect(block.relations).toEqual([])
    expect(block.figure.payload).toMatchObject({ block_diagram: { blocks: [{ componentId: 'only', type: 'default' }] } })

    const unlabeled = SOFTWARE_FLOW_PLUGIN.compile({
      figureId: FIGURE_ID,
      figureNumber: 1,
      input: {
        steps: [
          { id: 'a', label: 'A', next: [{ id: 'b' }] },
          { id: 'b', label: 'B', next: [] },
        ],
      },
    })
    expect(unlabeled.relations[0]?.label).toBeUndefined()

    const sequence = SOFTWARE_SEQUENCE_PLUGIN.compile({
      figureId: FIGURE_ID,
      figureNumber: 1,
      input: {
        sequence: {
          participants: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
          messages: [{ from: 'a', to: 'b', label: '通知' }],
        },
      },
    })
    expect(sequence.figure.payload).toMatchObject({
      sequence: { messages: [{ relationId: 'rel:fig-1:0', kind: 'sync', activate: false }] },
    })
  })

  it('projects from PDIR rather than returning the stored input', () => {
    const { result, projected } = roundTrip(SOFTWARE_FLOW_PLUGIN, FLOW_INPUT)
    const document = documentOf(result)
    const payload = result.figure.payload
    if (!('flowchart' in payload)) throw new Error('expected flowchart payload')
    const mutated: PdirDocument = {
      ...document,
      components: document.components.map(component =>
        component.id === 'check' ? { ...component, name: '是否完成' } : component),
      relations: document.relations.map(relation =>
        relation.label === '是' ? { ...relation, label: '成功' } : relation),
    }
    const mutatedFigure = {
      ...result.figure,
      payload: {
        ...payload,
        flowchart: { steps: payload.flowchart.steps.map(step => step.componentId === 'done' ? { ...step, shape: 'ellipse' as const } : step) },
      },
    }
    expect(SOFTWARE_FLOW_PLUGIN.projectLegacy(mutatedFigure, mutated)).toMatchObject({
      steps: [
        { id: 'start', label: '开始' },
        { id: 'check', label: '是否完成', next: [{ id: 'done', label: '成功' }, { id: 'start', label: '否' }] },
        { id: 'done', shape: 'ellipse' },
      ],
    })
    expect(projected).toEqual(SOFTWARE_FLOW_PLUGIN.projectLegacy(result.figure, document))
  })

  it('validates every compiled payload against its registered schema', () => {
    const cases: readonly [SoftwareSystemPlugin, JsonValue][] = [
      [SOFTWARE_FLOW_PLUGIN, FLOW_INPUT],
      [SOFTWARE_STATE_PLUGIN, STATE_INPUT],
      [SYSTEM_BLOCK_PLUGIN, BLOCK_INPUT],
      [SYSTEM_HIERARCHY_PLUGIN, HIERARCHY_INPUT],
      [SOFTWARE_SEQUENCE_PLUGIN, SEQUENCE_INPUT],
    ]
    for (const [plugin, input] of cases) {
      const result = plugin.compile({ figureId: FIGURE_ID, figureNumber: 1, input })
      expect(() => {
        assertPayloadMatchesSchema(plugin.payloadSchema, result.figure.payload, plugin.typeId)
      }).not.toThrow()
    }
  })

  it('rejects schema drift and version mismatches', () => {
    expect(() => {
      assertPayloadMatchesSchema(FLOWCHART_PAYLOAD_SCHEMA, { version: 2, flowchart: { steps: [] } }, 'software.flow')
    }).toThrow(PdirPayloadSchemaError)
    expect(() => {
      assertPayloadMatchesSchema(FLOWCHART_PAYLOAD_SCHEMA, {
        version: 1,
        flowchart: { steps: [{ componentId: 'a', shape: 'box', extra: true }] },
      }, 'software.flow')
    }).toThrow(PdirPayloadSchemaError)
    expect(() => {
      assertPayloadMatchesSchema(STATE_DIAGRAM_PAYLOAD_SCHEMA, {
        version: 1,
        state_diagram: { states: [{ componentId: 'a', kind: 'paused' }] },
      }, 'software.state')
    }).toThrow(PdirPayloadSchemaError)
    expect(() => {
      assertPayloadMatchesSchema(BLOCK_DIAGRAM_PAYLOAD_SCHEMA, {
        version: 1,
        block_diagram: { blocks: [{ componentId: 'a' }] },
      }, 'system.block')
    }).toThrow(PdirPayloadSchemaError)
    expect(() => {
      assertPayloadMatchesSchema(COMPONENT_HIERARCHY_PAYLOAD_SCHEMA, { version: 1, children: [] }, 'system.hierarchy')
    }).toThrow(PdirPayloadSchemaError)
    expect(() => {
      assertPayloadMatchesSchema(SEQUENCE_DIAGRAM_PAYLOAD_SCHEMA, {
        version: 1,
        sequence: { messages: [{ relationId: 'r', kind: 'sync', activate: false }], boxWidthMm: 0 },
      }, 'software.sequence')
    }).toThrow(PdirPayloadSchemaError)
    expect(() => {
      assertPayloadMatchesSchema({ type: 'object', unknownKeyword: true }, {}, 'test')
    }).toThrow(PdirPayloadSchemaError)
  })

  it('matches the coverage matrix payload targets', () => {
    const matrix = readFileSync(new URL('../src/figure/contracts/coverage-matrix.md', import.meta.url), 'utf8')
    const sections = new Map<string, string[]>()
    let current: string | undefined
    for (const line of matrix.split('\n')) {
      const heading = /^## (.+)$/.exec(line)
      if (heading !== null) {
        const name = heading[1]
        if (name === undefined) continue
        current = name
        sections.set(current, [])
        continue
      }
      if (current === undefined) continue
      const row = /^\| `([^`]+)` \| (.*?) \|/.exec(line)
      const target = row?.[2]?.trim().replace(/^`|`$/g, '')
      if (target?.startsWith('PDIR-S payload.')) {
        sections.get(current)?.push(target.slice('PDIR-S payload.'.length))
      }
    }
    const schemaPaths = (schema: JsonValue, prefix: string): string[] => {
      if (typeof schema !== 'object' || schema === null || Array.isArray(schema)) return []
      const properties = schema.properties
      if (typeof properties !== 'object' || properties === null || Array.isArray(properties)) return []
      return Object.entries(properties).flatMap(([key, child]) => {
        const path = prefix === '' ? key : `${prefix}.${key}`
        if (typeof child !== 'object' || child === null || Array.isArray(child)) return [path]
        if (child.type === 'object') return schemaPaths(child, path)
        if (child.type === 'array' && typeof child.items === 'object' && child.items !== null && !Array.isArray(child.items)) {
          return schemaPaths(child.items, `${path}[]`)
        }
        return [path]
      })
    }
    const matrixPayloadFields = (section: string): string[] =>
      (sections.get(section) ?? []).slice().sort()
    const schemaFields = (schema: JsonValue): string[] =>
      schemaPaths(schema, '')
        .filter(path => path !== 'version' && !path.endsWith('.componentId') && !path.endsWith('.relationId'))
        .sort()
    expect(schemaFields(FLOWCHART_PAYLOAD_SCHEMA)).toEqual(matrixPayloadFields('flowchart'))
    expect(schemaFields(STATE_DIAGRAM_PAYLOAD_SCHEMA)).toEqual(matrixPayloadFields('state_diagram'))
    expect(schemaFields(BLOCK_DIAGRAM_PAYLOAD_SCHEMA)).toEqual(matrixPayloadFields('block_diagram'))
    expect(schemaFields(COMPONENT_HIERARCHY_PAYLOAD_SCHEMA)).toEqual(matrixPayloadFields('component_hierarchy'))
    expect(schemaFields(SEQUENCE_DIAGRAM_PAYLOAD_SCHEMA)).toEqual(matrixPayloadFields('sequence_diagram'))
  })

  it('rejects empty structural collections and malformed fields', () => {
    const failures: readonly [SoftwareSystemPlugin, JsonValue, string][] = [
      [SOFTWARE_FLOW_PLUGIN, {}, '缺少数组字段 steps'],
      [SOFTWARE_FLOW_PLUGIN, { steps: [] }, '至少需要一个步骤'],
      [SOFTWARE_FLOW_PLUGIN, { steps: [null] }, '必须是对象'],
      [SOFTWARE_FLOW_PLUGIN, { steps: [{ id: 1, label: 'A', next: [] }] }, 'id 必须是字符串'],
      [SOFTWARE_FLOW_PLUGIN, { steps: [{ id: 'a', label: 'A', next: [{}] }] }, 'id 必须是字符串'],
      [SOFTWARE_STATE_PLUGIN, { states: [] }, '至少需要一个状态'],
      [SOFTWARE_STATE_PLUGIN, { states: [{ id: 'a', label: 'A' }], transitions: {} }, 'transitions 必须是数组'],
      [SOFTWARE_STATE_PLUGIN, { states: [{ id: 'a', label: 'A' }], transitions: [{ from: 'a', to: 'a', label: 1 }] }, 'label 必须是字符串'],
      [SOFTWARE_STATE_PLUGIN, { states: [{ id: 'a', label: 1 }] }, 'label 必须是字符串'],
      [SYSTEM_BLOCK_PLUGIN, { blocks: [] }, '至少需要一个块'],
      [SYSTEM_BLOCK_PLUGIN, { blocks: [{ id: 'a', label: 'A' }], connections: {} }, 'connections 必须是数组'],
      [SYSTEM_HIERARCHY_PLUGIN, { tree: [] }, '至少需要一个根节点'],
      [SYSTEM_HIERARCHY_PLUGIN, { tree: [{ id: 'a', label: 'A', children: {} }] }, 'children 必须是数组'],
      [SYSTEM_HIERARCHY_PLUGIN, { tree: [null] }, '必须是对象'],
      [SOFTWARE_SEQUENCE_PLUGIN, {}, '的sequence必须是对象'],
      [SOFTWARE_SEQUENCE_PLUGIN, { sequence: { participants: [], messages: [] } }, '参与者列表为空'],
      [SOFTWARE_SEQUENCE_PLUGIN, {
        sequence: { participants: [{ id: 'a', label: 'A' }, { id: ' a ', label: 'B' }], messages: [] },
      }, '参与者 id 重复'],
      [SOFTWARE_SEQUENCE_PLUGIN, {
        sequence: { participants: [{ id: 'a', label: 'A' }], messages: [{ from: 'b', to: 'a', label: 'X' }] },
      }, '起点不是已声明的参与者'],
      [SOFTWARE_SEQUENCE_PLUGIN, {
        sequence: { participants: [{ id: 'a', label: 'A' }], messages: [{ from: 'a', to: 'b', label: 'X' }] },
      }, '终点不是已声明的参与者'],
      [SOFTWARE_SEQUENCE_PLUGIN, {
        sequence: { participants: [{ id: 'a', label: 'A' }], messages: [{ from: 'a', to: 'a', label: ' ' }] },
      }, '不支持自环'],
      [SOFTWARE_SEQUENCE_PLUGIN, {
        sequence: { participants: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], messages: [{ from: 'a', to: 'b', label: ' ' }] },
      }, '名字不能为空'],
      [SOFTWARE_SEQUENCE_PLUGIN, { sequence: { participants: [{ id: 'a', label: 'A' }] } }, '缺少数组字段 messages'],
      [SOFTWARE_SEQUENCE_PLUGIN, { sequence: { participants: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], messages: [{ from: 'a', to: 'b', label: 'X', activate: 'yes' }] } }, 'activate 必须是布尔值'],
    ]
    for (const [plugin, input, message] of failures) {
      expect(() => plugin.compile({ figureId: FIGURE_ID, figureNumber: 1, input })).toThrow(message)
    }
    expect(() => SOFTWARE_FLOW_PLUGIN.compile({ figureId: FIGURE_ID, figureNumber: 1, input: 1 }))
      .toThrow('输入必须是 JSON 对象')
    expect(() => SOFTWARE_FLOW_PLUGIN.compile({
      figureId: FIGURE_ID,
      figureNumber: 1,
      input: { numerals: [], steps: [{ id: 'a', label: 'A', next: [] }] },
    })).toThrow('numerals 必须是对象')
    expect(() => SOFTWARE_FLOW_PLUGIN.compile({
      figureId: FIGURE_ID,
      figureNumber: 1,
      input: { numerals: { a: { value: 1 } }, steps: [{ id: 'a', label: 'A', next: [] }] },
    })).toThrow('必须是标号字符串或数字')
    expect(() => SOFTWARE_FLOW_PLUGIN.compile({
      figureId: FIGURE_ID,
      figureNumber: 1,
      input: { numerals: { a: ' ' }, steps: [{ id: 'a', label: 'A', next: [] }] },
    })).toThrow('不能为空')
    expect(() => SOFTWARE_FLOW_PLUGIN.compile({
      figureId: FIGURE_ID,
      figureNumber: 1,
      input: { numerals: { '': '100' }, steps: [{ id: 'a', label: 'A', next: [] }] },
    })).toThrow('组件 id 不合法')
    const numericNumeral = SOFTWARE_FLOW_PLUGIN.compile({
      figureId: FIGURE_ID,
      figureNumber: 1,
      input: { numerals: { a: 100 }, steps: [{ id: 'a', label: 'A', next: [] }] },
    })
    expect(numericNumeral.components[0]?.numeral).toBe('100')
    expect(() => SOFTWARE_SEQUENCE_PLUGIN.compile({
      figureId: FIGURE_ID,
      figureNumber: 1,
      input: {
        sequence: {
          participants: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
          messages: [{ from: 'a', to: 'b', label: 'X' }],
          box_width_mm: 0,
        },
      },
    })).toThrow('box_width_mm 必须是正有限数')
  })

  it('rejects relations whose source component is absent', () => {
    expect(() => buildRelations(
      FIGURE_ID,
      [{ source: 'missing', target: 'a', kind: 'data_flow' }],
      new Set(['a']),
      'test',
    )).toThrow('关系起点不存在')
  })

  it('rejects inconsistent PDIR during projection', () => {
    const flow = SOFTWARE_FLOW_PLUGIN.compile({ figureId: FIGURE_ID, figureNumber: 1, input: FLOW_INPUT })
    const flowDocument = documentOf(flow)
    const flowPayload = flow.figure.payload
    if (!('flowchart' in flowPayload)) throw new Error('expected flowchart payload')
    expect(() => SOFTWARE_FLOW_PLUGIN.projectLegacy({
      ...flow.figure,
      payload: { ...flowPayload, flowchart: { steps: flowPayload.flowchart.steps.slice(0, 1) } },
    }, flowDocument)).toThrow('payload 步骤数与图组件数不符')
    expect(() => SOFTWARE_FLOW_PLUGIN.projectLegacy({
      ...flow.figure,
      payload: {
        ...flowPayload,
        flowchart: { steps: flowPayload.flowchart.steps.map((step, index) => index === 0 ? { ...step, componentId: 'other' as ComponentId } : step) },
      },
    }, flowDocument)).toThrow('缺少步骤符号')
    expect(() => SOFTWARE_FLOW_PLUGIN.projectLegacy(flow.figure, {
      ...flowDocument,
      components: flowDocument.components.filter(component => component.id !== 'check'),
    })).toThrow('引用的组件未登记')
    expect(() => SOFTWARE_FLOW_PLUGIN.projectLegacy({
      ...flow.figure,
      relations: [...flow.figure.relations, 'rel:missing' as RelationId],
    }, flowDocument)).toThrow('引用的关系未登记')

    const state = SOFTWARE_STATE_PLUGIN.compile({ figureId: FIGURE_ID, figureNumber: 1, input: STATE_INPUT })
    const stateDocument = documentOf(state)
    const statePayload = state.figure.payload
    if (!('state_diagram' in statePayload)) throw new Error('expected state payload')
    expect(() => SOFTWARE_STATE_PLUGIN.projectLegacy({
      ...state.figure,
      payload: { ...statePayload, state_diagram: { states: statePayload.state_diagram.states.slice(0, 1) } },
    }, stateDocument)).toThrow('payload 状态数与图组件数不符')
    expect(() => SOFTWARE_STATE_PLUGIN.projectLegacy({
      ...state.figure,
      payload: {
        ...statePayload,
        state_diagram: { states: statePayload.state_diagram.states.map((entry, index) => index === 0 ? { ...entry, componentId: 'other' as ComponentId } : entry) },
      },
    }, stateDocument)).toThrow('缺少状态类型')

    const block = SYSTEM_BLOCK_PLUGIN.compile({ figureId: FIGURE_ID, figureNumber: 1, input: BLOCK_INPUT })
    const blockDocument = documentOf(block)
    const blockPayload = block.figure.payload
    if (!('block_diagram' in blockPayload)) throw new Error('expected block payload')
    expect(() => SYSTEM_BLOCK_PLUGIN.projectLegacy({
      ...block.figure,
      payload: { ...blockPayload, block_diagram: { blocks: blockPayload.block_diagram.blocks.slice(0, 1) } },
    }, blockDocument)).toThrow('payload 块数与图组件数不符')
    expect(() => SYSTEM_BLOCK_PLUGIN.projectLegacy({
      ...block.figure,
      payload: {
        ...blockPayload,
        block_diagram: { blocks: blockPayload.block_diagram.blocks.map((entry, index) => index === 0 ? { ...entry, componentId: 'other' as ComponentId } : entry) },
      },
    }, blockDocument)).toThrow('缺少块类型')

    const hierarchy = SYSTEM_HIERARCHY_PLUGIN.compile({ figureId: FIGURE_ID, figureNumber: 1, input: HIERARCHY_INPUT })
    const hierarchyDocument = documentOf(hierarchy)
    expect(() => SYSTEM_HIERARCHY_PLUGIN.projectLegacy(hierarchy.figure, {
      ...hierarchyDocument,
      components: hierarchyDocument.components.map(component =>
        component.id === 'board' ? { ...component, parent: 'outside' as never } : component),
    })).toThrow('父组件不在本图')
    expect(() => SYSTEM_HIERARCHY_PLUGIN.projectLegacy({
      ...hierarchy.figure,
      components: hierarchy.figure.components.flatMap(id => id === 'board' ? [id, id] : [id]),
    }, hierarchyDocument)).toThrow('循环或重复父引用')

    const unlabeled = SOFTWARE_FLOW_PLUGIN.compile({
      figureId: FIGURE_ID,
      figureNumber: 1,
      input: {
        steps: [
          { id: 'a', label: 'A', next: [{ id: 'b' }] },
          { id: 'b', label: 'B', next: [] },
        ],
      },
    })
    expect(unlabeled.relations[0]?.label).toBeUndefined()

    const sequence = SOFTWARE_SEQUENCE_PLUGIN.compile({ figureId: FIGURE_ID, figureNumber: 1, input: SEQUENCE_INPUT })
    const sequenceDocument = documentOf(sequence)
    const sequencePayload = sequence.figure.payload
    if (!('sequence' in sequencePayload)) throw new Error('expected sequence payload')
    expect(() => SOFTWARE_SEQUENCE_PLUGIN.projectLegacy({
      ...sequence.figure,
      payload: { ...sequencePayload, sequence: { ...sequencePayload.sequence, messages: sequencePayload.sequence.messages.slice(0, 1) } },
    }, sequenceDocument)).toThrow('payload 消息数与图关系数不符')
    expect(() => SOFTWARE_SEQUENCE_PLUGIN.projectLegacy({
      ...sequence.figure,
      payload: {
        ...sequencePayload,
        sequence: {
          ...sequencePayload.sequence,
          messages: sequencePayload.sequence.messages.map((entry, index) => index === 0 ? { ...entry, relationId: 'rel:other' as RelationId } : entry),
        },
      },
    }, sequenceDocument)).toThrow('缺少消息类型')
    const withoutLabel = sequenceDocument.relations.map((relation) => {
      if (relation.label !== '请求') return relation
      const { label: _label, ...rest } = relation
      return rest
    })
    expect(() => SOFTWARE_SEQUENCE_PLUGIN.projectLegacy(sequence.figure, {
      ...sequenceDocument,
      relations: withoutLabel,
    })).toThrow('消息缺少文字')
  })

  it('omits absent sequence layout hints after projection', () => {
    const input = {
      sequence: {
        participants: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
        messages: [{ from: 'a', to: 'b', label: 'X' }],
      },
    }
    const compiled = SOFTWARE_SEQUENCE_PLUGIN.compile({ figureId: FIGURE_ID, figureNumber: 1, input })
    const projected = SOFTWARE_SEQUENCE_PLUGIN.projectLegacy(compiled.figure, documentOf(compiled))
    expect(recordOf(recordOf(projected).sequence)).not.toHaveProperty('box_width_mm')
    expect(recordOf(recordOf(projected).sequence)).not.toHaveProperty('message_spacing_mm')
  })

  it('rejects unsupported block relation kinds and non-default directions when projecting', () => {
    const { result } = roundTrip(SYSTEM_BLOCK_PLUGIN, BLOCK_INPUT)
    const document = documentOf(result)
    const badKind = {
      ...document,
      relations: document.relations.map(relation => ({ ...relation, kind: 'contains' as const })),
    }
    expect(() => SYSTEM_BLOCK_PLUGIN.projectLegacy(result.figure, badKind)).toThrow('关系类型不受支持')
    const badDirection = {
      ...document,
      relations: document.relations.map(relation => ({ ...relation, direction: 'undirected' as const })),
    }
    expect(() => SYSTEM_BLOCK_PLUGIN.projectLegacy(result.figure, badDirection)).toThrow('关系方向与类型默认值不符')
  })

  it('fails loud on invalid legacy input', () => {
    const cases: readonly [SoftwareSystemPlugin, JsonValue, string][] = [
      [SOFTWARE_FLOW_PLUGIN, { steps: [{ id: 'a', label: 'A', next: ['missing'] }] }, '关系终点不存在'],
      [SOFTWARE_STATE_PLUGIN, {
        states: [{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }],
        transitions: [],
      }, '组件 id 重复'],
      [SYSTEM_BLOCK_PLUGIN, { blocks: [{ id: 'a', label: 'A', type: 'widget' }], connections: [] }, 'type 非法'],
      [SYSTEM_HIERARCHY_PLUGIN, {
        tree: [{ id: 'a', label: 'A', children: [{ id: 'a', label: 'B' }] }],
      }, '组件 id 重复'],
      [SOFTWARE_SEQUENCE_PLUGIN, {
        sequence: {
          participants: [{ id: 'a', label: 'A' }],
          messages: [{ from: 'a', to: 'a', label: '自环' }],
        },
      }, '不支持自环'],
    ]
    for (const [plugin, input, message] of cases) {
      expect(() => plugin.compile({ figureId: FIGURE_ID, figureNumber: 1, input }))
        .toThrow(new RegExp(message))
      try {
        plugin.compile({ figureId: FIGURE_ID, figureNumber: 1, input })
      } catch (error) {
        expect(error).toBeInstanceOf(PdirCompileError)
        expect((error as PdirCompileError).code).toBe('invalid-input')
      }
    }
  })
})
