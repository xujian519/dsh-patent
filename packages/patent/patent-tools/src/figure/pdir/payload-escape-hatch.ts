/**
 * Escape hatch 图型的 opaque payload schema：`dot.raw` 与 `template.generic`。
 *
 * 这两类图型只用于旧通路投影：`dot.raw` 保存调用方给出的完整 DOT，`template.generic`
 * 保存内置模板名与可选的可重读模板内容引用。新案规划不得选择它们；可观测标记在
 * 插件对象的 `escapeHatch: true` 上，不进入 payload。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir/payload-escape-hatch
 */

import type { SourceContentRef } from '@deepseek-ai/dsh-patent-core'
import { DIAGRAM_TEMPLATE_NAMES } from '../dot-builder.ts'
import type { FigureTypePayloadSchema } from '../pdir.ts'

/** 可重读来源内容允许的媒体类型；与 `SourceContentRef.mediaType` 同步。 */
const SOURCE_MEDIA_TYPES = ([
  'application/json',
  'text/plain',
  'image/svg+xml',
  'model/step',
  'model/iges',
  'application/octet-stream',
] as const) satisfies readonly SourceContentRef['mediaType'][]

const SOURCE_CONTENT_SCHEMA: FigureTypePayloadSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['ref', 'sha256', 'mediaType'],
  properties: {
    ref: { type: 'string', minLength: 1 },
    sha256: { type: 'string', minLength: 64, maxLength: 64 },
    mediaType: { enum: [...SOURCE_MEDIA_TYPES] },
  },
}

/** 原始 DOT payload 的 JSON Schema。 */
export const DOT_RAW_PAYLOAD_SCHEMA: FigureTypePayloadSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['version', 'dot'],
  properties: {
    version: { const: 1 },
    dot: { type: 'string', minLength: 1 },
  },
}

/** 内置模板 payload 的 JSON Schema。 */
export const TEMPLATE_GENERIC_PAYLOAD_SCHEMA: FigureTypePayloadSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['version', 'template'],
  properties: {
    version: { const: 1 },
    template: { type: 'string', enum: [...DIAGRAM_TEMPLATE_NAMES] },
    sourceContent: SOURCE_CONTENT_SCHEMA,
  },
}
