/**
 * 电气与机械图型的版本化 payload：`electrical.circuit`、`mechanical.plot`、
 * `mechanical.section`、`mechanical.structure`。
 *
 * payload 只保存 PDIR-S 组件与关系装不下的图型语义：电路符号、网格位置、曲线
 * 序列、剖视轮廓与剖面线、结构线稿的模型引用与视图需求。节点名、标号、关系
 * 端点与标签属于案件级 `Component`／`Relation`，不在这里复制。
 *
 * 剖视的来源模型在此保留路径与媒体类型；模型字节摘要属于案件级
 * `PdirDocument.sources`，由能读取文件的编译步骤登记，影子编译不伪造摘要。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir/payload-electrical-mechanical
 */

import type { ComponentId, SourceContentRef } from '@deepseek-ai/dsh-patent-core'
import { CIRCUIT_SYMBOL_KINDS } from '../circuit-diagram.ts'
import type { CircuitSymbolKind } from '../circuit-diagram.ts'
import type { PlotDiagramInput } from '../plot-diagram.ts'
import type { CuttingMark, SectionBreakLine } from '../section-diagram.ts'
import { STRUCTURE_VIEWS } from '../freecad-structure-script.ts'
import type { StructureViewName } from '../freecad-structure-script.ts'
import { STRUCTURE_LINE_WIDTH_SERIES } from '../structure-svg-postprocess.ts'
import type { StructureHiddenLineStyle } from '../structure-svg-postprocess.ts'
import type { FigureTypePayloadSchema } from '../pdir.ts'

/** 电路图 payload：按图面顺序保存每个元件的符号与网格位置。 */
export type CircuitPayload = {
  readonly version: 1
  readonly circuit: {
    readonly components: readonly {
      readonly componentId: ComponentId
      readonly kind: CircuitSymbolKind
      readonly col: number
      readonly row: number
    }[]
    readonly cellWidthMm?: number
    readonly cellHeightMm?: number
  }
}

/** 曲线图标记形状。 */
export type PlotMarker = NonNullable<PlotDiagramInput['series'][number]['marker']>

/** 曲线图标记形状白名单。 */
export const PLOT_MARKERS = (['none', 'circle', 'square', 'triangle'] as const) satisfies readonly PlotMarker[]

/** 曲线图刻度数下界；编译期 reader 与 payload schema 共用。 */
export const PLOT_TICK_COUNT_MIN = 2

/** 曲线图刻度数上界；编译期 reader 与 payload schema 共用。 */
export const PLOT_TICK_COUNT_MAX = 11

/** 一条曲线序列；标记形状已展开为有效值。 */
export type PlotSeriesPayload = {
  readonly name?: string
  readonly points: readonly (readonly [number, number])[]
  readonly marker: PlotMarker
}

/** 曲线图 payload：数据序列与坐标轴语义；画布尺寸属于落版选项。 */
export type PlotPayload = {
  readonly version: 1
  readonly plot: {
    readonly series: readonly PlotSeriesPayload[]
    readonly xLabel: string
    readonly yLabel: string
    readonly xUnit?: string
    readonly yUnit?: string
    readonly xRange?: readonly [number, number]
    readonly yRange?: readonly [number, number]
    readonly tickCount?: number
    readonly showGrid?: boolean
    readonly dataSource?: string
  }
}

/** 图面毫米坐标点。 */
export type SectionPoint = readonly [number, number]

/** 剖视线段（中心线、剖面线）。 */
export type SectionSegmentPayload = {
  readonly from: SectionPoint
  readonly to: SectionPoint
}

/** 剖面线方向。 */
export const SECTION_HATCH_DIRECTIONS = ['forward', 'backward'] as const

/** 剖面线方向。 */
export type SectionHatchDirection = (typeof SECTION_HATCH_DIRECTIONS)[number]

/** 剖面线参数；`none` 表示该轮廓不是被剖切实体。 */
export type SectionHatch =
  | {
    readonly angleDeg: number
    readonly spacingMm: number
    readonly direction: SectionHatchDirection
  }
  | 'none'
  | 'solid'

/** 一个被剖切轮廓；`componentId` 指向案件级零件。 */
export type SectionPartPayload = {
  readonly componentId: ComponentId
  readonly partGroup?: string
  readonly outline?: readonly SectionPoint[]
  readonly anchor?: SectionPoint
  readonly holes?: readonly (readonly SectionPoint[])[]
  readonly hatchSegments?: readonly SectionSegmentPayload[]
  readonly hatch: SectionHatch
  readonly strokeWidthMm?: number
}

/** 剖视来源模型的媒体类型；`.brep` 没有专门媒体类型，按八位字节流记录。 */
export const SECTION_SOURCE_MEDIA_TYPES = [
  'model/step',
  'model/iges',
  'application/octet-stream',
] as const satisfies readonly SourceContentRef['mediaType'][]

/** 剖视来源模型的媒体类型。 */
export type SectionSourceMediaType = (typeof SECTION_SOURCE_MEDIA_TYPES)[number]

/** 剖视来源：模型路径、剖切平面与图面比例。 */
export type SectionSourcePayload = {
  readonly modelPath: string
  readonly mediaType: SectionSourceMediaType
  readonly plane: {
    readonly origin: readonly number[]
    readonly normal: readonly number[]
    readonly reference?: readonly number[]
  }
  readonly scale: number
  readonly partSizeMm?: readonly number[]
}

/** 剖切标记箭头方向白名单。 */
export const CUTTING_MARK_ARROWS = (['left', 'right', 'up', 'down'] as const) satisfies readonly CuttingMark['arrow'][]

/** 剖视断裂线线型白名单。 */
export const SECTION_BREAK_STYLES = (['zigzag', 'wavy'] as const) satisfies readonly NonNullable<SectionBreakLine['style']>[]

/** 断裂线齿数下界；编译期 reader 与 payload schema 共用。 */
export const SECTION_TEETH_MIN = 1

/** 剖视图 payload：轮廓、剖面线、来源与标注输入。 */
export type SectionPayload = {
  readonly version: 1
  readonly cross_section: {
    readonly outline?: readonly SectionPoint[]
    readonly parts: readonly SectionPartPayload[]
    readonly source?: SectionSourcePayload
    readonly labels: readonly {
      readonly text: string
      readonly at: SectionPoint
      readonly from?: SectionPoint
    }[]
    readonly centerlines: readonly SectionSegmentPayload[]
    readonly cuttingMarks: readonly {
      readonly id: string
      readonly from: SectionPoint
      readonly to: SectionPoint
      readonly arrow: CuttingMark['arrow']
    }[]
    readonly breakLines: readonly {
      readonly from: SectionPoint
      readonly to: SectionPoint
      readonly style?: NonNullable<SectionBreakLine['style']>
      readonly amplitudeMm?: number
      readonly teeth?: number
    }[]
    readonly labelFontSizeMm?: number
    readonly strokeWidthMm: number
    readonly thinStrokeWidthMm: number
  }
}

/** 结构线稿件号：所属组件与 3D 锚点；标号与部件名在案件级组件里。 */
export type StructureCalloutPayload = {
  readonly componentId: ComponentId
  readonly point3d?: readonly number[]
  readonly model?: number
}

/** 结构线稿局部放大视图。 */
export type StructureDetailPayload = {
  readonly base: StructureViewName
  readonly center: readonly number[]
  readonly radiusMm: number
  readonly scale?: number
  readonly reference?: string
}

/** 结构线稿视图中心线。 */
export type StructureCenterlinePayload = {
  readonly view: StructureViewName
  readonly from: SectionPoint
  readonly to: SectionPoint
}

/** 结构线稿隐藏线线型白名单。 */
export const STRUCTURE_HIDDEN_LINE_STYLES = (['solid', 'dashed'] as const) satisfies readonly StructureHiddenLineStyle[]

/** 结构线稿与装配图共用的投影语义：模型引用、视图需求与件号锚点。 */
export type ProjectionPayloadSemantics = {
  readonly modelPaths: readonly string[]
  readonly views?: readonly StructureViewName[]
  readonly scale?: number
  readonly showHidden?: boolean
  readonly lineWidthMm?: number
  readonly hiddenLineStyle?: StructureHiddenLineStyle
  readonly exploded?: boolean
  readonly autoCenterlines?: boolean
  readonly callouts: readonly StructureCalloutPayload[]
  readonly details: readonly StructureDetailPayload[]
  readonly centerlines: readonly StructureCenterlinePayload[]
}

/** 结构线稿 payload：模型引用、视图需求与件号锚点。 */
export type StructurePayload = {
  readonly version: 1
  readonly structure: ProjectionPayloadSemantics
}

/** 装配图 payload：多零件模型投影、视图需求与件号锚点。 */
export type AssemblyPayload = {
  readonly version: 1
  readonly assembly: ProjectionPayloadSemantics
}

/** 电路图 payload schema。 */
export const CIRCUIT_PAYLOAD_SCHEMA: FigureTypePayloadSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['version', 'circuit'],
  properties: {
    version: { const: 1 },
    circuit: {
      type: 'object',
      additionalProperties: false,
      required: ['components'],
      properties: {
        components: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['componentId', 'kind', 'col', 'row'],
            properties: {
              componentId: { type: 'string', minLength: 1 },
              kind: { enum: [...CIRCUIT_SYMBOL_KINDS] },
              col: { type: 'integer', minimum: 0 },
              row: { type: 'integer', minimum: 0 },
            },
          },
        },
        cellWidthMm: { type: 'number', exclusiveMinimum: 0 },
        cellHeightMm: { type: 'number', exclusiveMinimum: 0 },
      },
    },
  },
}

/** 二元点 schema。 */
const POINT_SCHEMA: FigureTypePayloadSchema = {
  type: 'array',
  minItems: 2,
  maxItems: 2,
  items: { type: 'number' },
}

/** 三元模型坐标 schema。 */
const VEC3_SCHEMA: FigureTypePayloadSchema = {
  type: 'array',
  minItems: 3,
  maxItems: 3,
  items: { type: 'number' },
}

/** 曲线图 payload schema。 */
export const PLOT_PAYLOAD_SCHEMA: FigureTypePayloadSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['version', 'plot'],
  properties: {
    version: { const: 1 },
    plot: {
      type: 'object',
      additionalProperties: false,
      required: ['series', 'xLabel', 'yLabel'],
      properties: {
        series: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['points', 'marker'],
            properties: {
              name: { type: 'string' },
              points: { type: 'array', minItems: 1, items: POINT_SCHEMA },
              marker: { enum: [...PLOT_MARKERS] },
            },
          },
        },
        xLabel: { type: 'string' },
        yLabel: { type: 'string' },
        xUnit: { type: 'string' },
        yUnit: { type: 'string' },
        xRange: POINT_SCHEMA,
        yRange: POINT_SCHEMA,
        tickCount: { type: 'integer', minimum: PLOT_TICK_COUNT_MIN, maximum: PLOT_TICK_COUNT_MAX },
        showGrid: { type: 'boolean' },
        dataSource: { type: 'string', minLength: 1 },
      },
    },
  },
}

/** 剖面线 schema：参数对象、`none` 或涂黑 `solid`。 */
function sectionHatchSchema(kinds: readonly ('none' | 'solid')[]): FigureTypePayloadSchema {
  return {
    oneOf: [
      {
        type: 'object',
        additionalProperties: false,
        required: ['angleDeg', 'spacingMm', 'direction'],
        properties: {
          angleDeg: { type: 'number' },
          spacingMm: { type: 'number', exclusiveMinimum: 0 },
          direction: { enum: [...SECTION_HATCH_DIRECTIONS] },
        },
      },
      { enum: [...kinds] },
    ],
  }
}

/** 线段 schema。 */
const SEGMENT_SCHEMA: FigureTypePayloadSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['from', 'to'],
  properties: { from: POINT_SCHEMA, to: POINT_SCHEMA },
}

/** 闭合轮廓 schema。 */
const POLYGON_SCHEMA: FigureTypePayloadSchema = {
  type: 'array',
  minItems: 3,
  items: POINT_SCHEMA,
}

/** 剖视图 payload schema 构造器；历史 schema 与当前 schema 共用同一份字段结构。 */
function sectionPayloadSchema(hatchSchema: FigureTypePayloadSchema): FigureTypePayloadSchema {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['version', 'cross_section'],
    properties: {
      version: { const: 1 },
      cross_section: {
        type: 'object',
        additionalProperties: false,
        required: ['parts', 'labels', 'centerlines', 'cuttingMarks', 'breakLines', 'strokeWidthMm', 'thinStrokeWidthMm'],
        properties: {
          outline: POLYGON_SCHEMA,
          parts: {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['componentId', 'hatch'],
              properties: {
                componentId: { type: 'string', minLength: 1 },
                partGroup: { type: 'string', minLength: 1 },
                outline: POLYGON_SCHEMA,
                anchor: POINT_SCHEMA,
                holes: { type: 'array', items: POLYGON_SCHEMA },
                hatchSegments: { type: 'array', items: SEGMENT_SCHEMA },
                hatch: hatchSchema,
                strokeWidthMm: { type: 'number', exclusiveMinimum: 0 },
              },
            },
          },
          source: {
            type: 'object',
            additionalProperties: false,
            required: ['modelPath', 'mediaType', 'plane', 'scale'],
            properties: {
              modelPath: { type: 'string', minLength: 1 },
              mediaType: { enum: [...SECTION_SOURCE_MEDIA_TYPES] },
              plane: {
                type: 'object',
                additionalProperties: false,
                required: ['origin', 'normal'],
                properties: {
                  origin: VEC3_SCHEMA,
                  normal: VEC3_SCHEMA,
                  reference: VEC3_SCHEMA,
                },
              },
              scale: { type: 'number', exclusiveMinimum: 0 },
              partSizeMm: VEC3_SCHEMA,
            },
          },
          labels: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['text', 'at'],
              properties: {
                text: { type: 'string' },
                at: POINT_SCHEMA,
                from: POINT_SCHEMA,
              },
            },
          },
          centerlines: { type: 'array', items: SEGMENT_SCHEMA },
          cuttingMarks: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['id', 'from', 'to', 'arrow'],
              properties: {
                id: { type: 'string', minLength: 1 },
                from: POINT_SCHEMA,
                to: POINT_SCHEMA,
                arrow: { enum: [...CUTTING_MARK_ARROWS] },
              },
            },
          },
          breakLines: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['from', 'to'],
              properties: {
                from: POINT_SCHEMA,
                to: POINT_SCHEMA,
                style: { enum: [...SECTION_BREAK_STYLES] },
                amplitudeMm: { type: 'number', exclusiveMinimum: 0 },
                teeth: { type: 'integer', minimum: SECTION_TEETH_MIN },
              },
            },
          },
          labelFontSizeMm: { type: 'number', exclusiveMinimum: 0 },
          strokeWidthMm: { type: 'number', exclusiveMinimum: 0 },
          thinStrokeWidthMm: { type: 'number', exclusiveMinimum: 0 },
        },
      },
    },
  }
}

/** 历史 v1 剖视图 payload schema（无涂黑变体），用于校验旧 typeRef 制品。 */
export const SECTION_PAYLOAD_SCHEMA_V1: FigureTypePayloadSchema = sectionPayloadSchema(sectionHatchSchema(['none']))

/** 当前剖视图 payload schema。 */
export const SECTION_PAYLOAD_SCHEMA: FigureTypePayloadSchema = sectionPayloadSchema(sectionHatchSchema(['none', 'solid']))

/**
 * 构造结构线稿/装配图的 payload schema。
 * @param key - 语义载荷键（`structure` 或 `assembly`）。
 * @param minModels - 模型路径最少项数；装配图至少两个零件。
 * @param requireCalloutModel - 件号是否必须声明所属零件下标。
 * @returns 版本化 payload schema。
 */
function projectionPayloadSchema(
  key: 'structure' | 'assembly',
  minModels: number,
  requireCalloutModel: boolean,
): FigureTypePayloadSchema {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['version', key],
    properties: {
      version: { const: 1 },
      [key]: {
        type: 'object',
        additionalProperties: false,
        required: ['modelPaths', 'callouts', 'details', 'centerlines'],
        properties: {
          modelPaths: { type: 'array', minItems: minModels, items: { type: 'string', minLength: 1 } },
          views: { type: 'array', minItems: 1, items: { enum: [...STRUCTURE_VIEWS] } },
          scale: { type: 'number', exclusiveMinimum: 0 },
          showHidden: { type: 'boolean' },
          lineWidthMm: { enum: [...STRUCTURE_LINE_WIDTH_SERIES] },
          hiddenLineStyle: { enum: [...STRUCTURE_HIDDEN_LINE_STYLES] },
          exploded: { type: 'boolean' },
          autoCenterlines: { type: 'boolean' },
          callouts: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: requireCalloutModel ? ['componentId', 'model'] : ['componentId'],
              properties: {
                componentId: { type: 'string', minLength: 1 },
                point3d: VEC3_SCHEMA,
                model: { type: 'integer', minimum: 0 },
              },
            },
          },
          details: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['base', 'center', 'radiusMm'],
              properties: {
                base: { enum: [...STRUCTURE_VIEWS] },
                center: VEC3_SCHEMA,
                radiusMm: { type: 'number', exclusiveMinimum: 0 },
                scale: { type: 'number', exclusiveMinimum: 0 },
                reference: { type: 'string' },
              },
            },
          },
          centerlines: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['view', 'from', 'to'],
              properties: {
                view: { enum: [...STRUCTURE_VIEWS] },
                from: POINT_SCHEMA,
                to: POINT_SCHEMA,
              },
            },
          },
        },
      },
    },
  }
}

/** 结构线稿 payload schema。 */
export const STRUCTURE_PAYLOAD_SCHEMA: FigureTypePayloadSchema = projectionPayloadSchema('structure', 1, false)

/** 装配图 payload schema；要求至少两个零件且件号写明所属零件。 */
export const ASSEMBLY_PAYLOAD_SCHEMA: FigureTypePayloadSchema = projectionPayloadSchema('assembly', 2, true)

declare module '@deepseek-ai/dsh-patent-core' {
  interface FigureTypePayloadMap {
    'electrical.circuit': CircuitPayload
    'mechanical.plot': PlotPayload
    'mechanical.section': SectionPayload
    'mechanical.assembly': AssemblyPayload
    'mechanical.structure': StructurePayload
  }
}

declare module '../pdir.ts' {
  interface FigureTypePayloadSchemaMap {
    'electrical.circuit': typeof CIRCUIT_PAYLOAD_SCHEMA
    'mechanical.plot': typeof PLOT_PAYLOAD_SCHEMA
    'mechanical.section': typeof SECTION_PAYLOAD_SCHEMA
    'mechanical.assembly': typeof ASSEMBLY_PAYLOAD_SCHEMA
    'mechanical.structure': typeof STRUCTURE_PAYLOAD_SCHEMA
  }
}
