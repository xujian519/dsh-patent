/**
 * 软件与系统图型的版本化 payload：`software.flow`、`software.state`、
 * `system.block`、`system.hierarchy`、`software.sequence`。
 *
 * payload 只保存 PDIR-S 组件与关系装不下的图型语义：节点符号、状态类型、
 * 块类型、消息类型与激活标记、以及时序图的离散布局提示。节点名、标号、
 * 关系端点与标签属于案件级 `Component`／`Relation`，不在这里复制。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir/payload
 */

import type { ComponentId, RelationId } from '@deepseek-ai/dsh-patent-core'
import type { BlockDiagramBlock, FlowchartStep, StateNode } from '../dot-builder.ts'
import type { SequenceMessage } from '../sequence-diagram.ts'
import type { FigureTypePayloadSchema } from '../pdir.ts'

/** 流程图节点形状。 */
export const FLOWCHART_SHAPES = ([
  'box', 'ellipse', 'diamond', 'parallelogram', 'cylinder',
] as const) satisfies readonly NonNullable<FlowchartStep['shape']>[]

/** 流程图节点形状。 */
export type FlowchartShape = (typeof FLOWCHART_SHAPES)[number]

/** 状态图状态类型。 */
export const STATE_KINDS = (['normal', 'initial', 'final'] as const) satisfies readonly NonNullable<StateNode['kind']>[]

/** 状态图状态类型。 */
export type StateKind = (typeof STATE_KINDS)[number]

/** 框图块类型。 */
export const BLOCK_KINDS = ([
  'input', 'output', 'process', 'storage', 'decision', 'default',
] as const) satisfies readonly NonNullable<BlockDiagramBlock['type']>[]

/** 框图块类型。 */
export type BlockKind = (typeof BLOCK_KINDS)[number]

/** 时序图消息类型。 */
export const SEQUENCE_MESSAGE_KINDS = (['sync', 'return', 'async'] as const) satisfies readonly NonNullable<SequenceMessage['kind']>[]

/** 时序图消息类型。 */
export type SequenceMessageKind = (typeof SEQUENCE_MESSAGE_KINDS)[number]

/** 流程图 payload：按图面顺序保存每个步骤的符号。 */
export type FlowchartPayload = {
  readonly version: 1
  readonly flowchart: {
    readonly steps: readonly {
      readonly componentId: ComponentId
      readonly shape: FlowchartShape
    }[]
  }
}

/** 状态图 payload：按图面顺序保存每个状态的状态类型。 */
export type StateDiagramPayload = {
  readonly version: 1
  readonly state_diagram: {
    readonly states: readonly {
      readonly componentId: ComponentId
      readonly kind: StateKind
    }[]
  }
}

/** 框图 payload：按图面顺序保存每个块的类型。 */
export type BlockDiagramPayload = {
  readonly version: 1
  readonly block_diagram: {
    readonly blocks: readonly {
      readonly componentId: ComponentId
      readonly type: BlockKind
    }[]
  }
}

/** 组件层级图 payload：层级由 `Component.parent` 表达，payload 只保留版本。 */
export type ComponentHierarchyPayload = {
  readonly version: 1
}

/** 时序图 payload：消息顺序由 `figure.relations` 给出，类型与激活标记按关系 id 对齐。 */
export type SequenceDiagramPayload = {
  readonly version: 1
  readonly sequence: {
    readonly messages: readonly {
      readonly relationId: RelationId
      readonly kind: SequenceMessageKind
      readonly activate: boolean
    }[]
    readonly boxWidthMm?: number
    readonly messageSpacingMm?: number
  }
}

/** 流程图 payload schema。 */
export const FLOWCHART_PAYLOAD_SCHEMA: FigureTypePayloadSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['version', 'flowchart'],
  properties: {
    version: { const: 1 },
    flowchart: {
      type: 'object',
      additionalProperties: false,
      required: ['steps'],
      properties: {
        steps: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['componentId', 'shape'],
            properties: {
              componentId: { type: 'string', minLength: 1 },
              shape: { enum: [...FLOWCHART_SHAPES] },
            },
          },
        },
      },
    },
  },
}

/** 状态图 payload schema。 */
export const STATE_DIAGRAM_PAYLOAD_SCHEMA: FigureTypePayloadSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['version', 'state_diagram'],
  properties: {
    version: { const: 1 },
    state_diagram: {
      type: 'object',
      additionalProperties: false,
      required: ['states'],
      properties: {
        states: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['componentId', 'kind'],
            properties: {
              componentId: { type: 'string', minLength: 1 },
              kind: { enum: [...STATE_KINDS] },
            },
          },
        },
      },
    },
  },
}

/** 框图 payload schema。 */
export const BLOCK_DIAGRAM_PAYLOAD_SCHEMA: FigureTypePayloadSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['version', 'block_diagram'],
  properties: {
    version: { const: 1 },
    block_diagram: {
      type: 'object',
      additionalProperties: false,
      required: ['blocks'],
      properties: {
        blocks: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['componentId', 'type'],
            properties: {
              componentId: { type: 'string', minLength: 1 },
              type: { enum: [...BLOCK_KINDS] },
            },
          },
        },
      },
    },
  },
}

/** 组件层级图 payload schema。 */
export const COMPONENT_HIERARCHY_PAYLOAD_SCHEMA: FigureTypePayloadSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['version'],
  properties: { version: { const: 1 } },
}

/** 时序图 payload schema。 */
export const SEQUENCE_DIAGRAM_PAYLOAD_SCHEMA: FigureTypePayloadSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['version', 'sequence'],
  properties: {
    version: { const: 1 },
    sequence: {
      type: 'object',
      additionalProperties: false,
      required: ['messages'],
      properties: {
        messages: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['relationId', 'kind', 'activate'],
            properties: {
              relationId: { type: 'string', minLength: 1 },
              kind: { enum: [...SEQUENCE_MESSAGE_KINDS] },
              activate: { type: 'boolean' },
            },
          },
        },
        boxWidthMm: { type: 'number', exclusiveMinimum: 0 },
        messageSpacingMm: { type: 'number', exclusiveMinimum: 0 },
      },
    },
  },
}

declare module '@deepseek-ai/dsh-patent-core' {
  interface FigureTypePayloadMap {
    'software.flow': FlowchartPayload
    'software.state': StateDiagramPayload
    'system.block': BlockDiagramPayload
    'system.hierarchy': ComponentHierarchyPayload
    'software.sequence': SequenceDiagramPayload
  }
}

declare module '../pdir.ts' {
  interface FigureTypePayloadSchemaMap {
    'software.flow': typeof FLOWCHART_PAYLOAD_SCHEMA
    'software.state': typeof STATE_DIAGRAM_PAYLOAD_SCHEMA
    'system.block': typeof BLOCK_DIAGRAM_PAYLOAD_SCHEMA
    'system.hierarchy': typeof COMPONENT_HIERARCHY_PAYLOAD_SCHEMA
    'software.sequence': typeof SEQUENCE_DIAGRAM_PAYLOAD_SCHEMA
  }
}
