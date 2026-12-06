/**
 * 外观设计图型 `appearance.view` 的版本化 payload。
 *
 * payload 只保存视图与附加视图的原始尺寸，数组顺序与 `PdirFigure.views` 一一
 * 对应：先基本视图，后附加视图。视图名称在 `DrawingView.name`，调用方矢量片段
 * 在 `DrawingView.sourceContent`，视图注记在 `Annotation`；这里不复制。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir/payload-appearance
 */

import type { FigureTypePayloadSchema } from '../pdir.ts'

/** 一个落版单元格的原始毫米尺寸。 */
export type AppearanceViewGeometry = {
  readonly widthMm: number
  readonly heightMm: number
}

/** 外观设计 payload：按 `PdirFigure.views` 顺序保存基本视图与附加视图尺寸。 */
export type AppearancePayload = {
  readonly version: 1
  readonly appearance: {
    /** 基本视图（六面正投影视图）的原始尺寸，顺序与视图列表前缀一致。 */
    readonly views: readonly AppearanceViewGeometry[]
    /** 附加视图（立体图/使用状态参考图）的原始尺寸，接在基本视图之后。 */
    readonly extras: readonly AppearanceViewGeometry[]
    /** 视图名文字高度（毫米）；缺省由体例决定。 */
    readonly captionFontMm?: number
  }
}

const VIEW_GEOMETRY_SCHEMA: FigureTypePayloadSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['widthMm', 'heightMm'],
  properties: {
    widthMm: { type: 'number', exclusiveMinimum: 0 },
    heightMm: { type: 'number', exclusiveMinimum: 0 },
  },
}

/** 外观设计 payload 的 JSON Schema。 */
export const APPEARANCE_PAYLOAD_SCHEMA: FigureTypePayloadSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['version', 'appearance'],
  properties: {
    version: { const: 1 },
    appearance: {
      type: 'object',
      additionalProperties: false,
      required: ['views', 'extras'],
      properties: {
        views: { type: 'array', minItems: 1, items: VIEW_GEOMETRY_SCHEMA },
        extras: { type: 'array', items: VIEW_GEOMETRY_SCHEMA },
        captionFontMm: { type: 'number', exclusiveMinimum: 0 },
      },
    },
  },
}

declare module '@deepseek-ai/dsh-patent-core' {
  interface FigureTypePayloadMap {
    'appearance.view': AppearancePayload
  }
}

declare module '../pdir.ts' {
  interface FigureTypePayloadSchemaMap {
    'appearance.view': typeof APPEARANCE_PAYLOAD_SCHEMA
  }
}
