/**
 * 附图工具共用的关系 JSON Schema 片段。
 *
 * 关系输入与输出字段在 `analyze_patent_figure`、`generate_patent_figure`、
 * `compare_patent_figure_analysis`、`check_claim_figure_coverage` 等工具间保持同形，
 * 集中一处定义，避免枚举与必填字段各自漂移。
 * @module @deepseek-ai/dsh-patent-tools/tool/internal/relation-schemas
 */

import { ANALYSIS_RELATION_KINDS, RELATION_DIRECTIONS } from '../../figure/relations.ts'

/** 关系输入条目的公共字段：端点、类型与方向。 */
export const RELATION_INPUT_PROPERTIES = {
  source: { type: 'string', required: true, description: '源部件标号' },
  target: { type: 'string', required: true, description: '目标部件标号' },
  kind: {
    type: 'string',
    required: true,
    enum: ANALYSIS_RELATION_KINDS,
    description: '关系类型：权威 12 种 relation 词汇，无法判断用 unknown',
  },
  direction: {
    type: 'string',
    enum: RELATION_DIRECTIONS,
    description: '关系方向；识图侧缺省视为无法判断，声明侧缺省按关系类型取默认方向',
  },
} as const

/** 工具输入的关系条目：公共字段加可选说明（`analyze_patent_figure` 输出可原样带入）。 */
export const RELATION_INPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ...RELATION_INPUT_PROPERTIES,
    description: { type: 'string', description: '关系说明（可选）' },
  },
} as const

/** 带图号的关系输入条目；用于多图关系比对。 */
export const RELATION_FIGURE_INPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ...RELATION_INPUT_PROPERTIES,
    description: { type: 'string', description: '关系说明（可选）' },
    figureNumber: { type: 'integer', description: '图号；缺省取所在侧的 figureNumber' },
  },
} as const

/** 工具输出的关系条目：与 `analyze_patent_figure` 的 `connections` 同形。 */
export const RELATION_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ...RELATION_INPUT_PROPERTIES,
    description: { type: 'string', required: true, description: '关系描述' },
  },
} as const
