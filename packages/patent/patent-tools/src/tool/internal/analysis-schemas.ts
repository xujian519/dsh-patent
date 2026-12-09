/**
 * 附图分析与比对工具共用的 schema 片段。
 *
 * 这些片段只描述字段形状，不含行为；集中一处是为了让同一标号的输入输出在
 * `check_patent_figure_consistency`、`compare_patent_figure_analysis` 与
 * `verify_patent_figure` 之间保持同一口径，也避免逐字重复的 schema 被克隆门禁报出。
 * @module @deepseek-ai/dsh-patent-tools/tool/internal/analysis-schemas
 */

/**
 * 输入侧的标号条目：标号必填，名称可选。
 *
 * 字段名与 `analyze_patent_figure` 的输出（`refNumber` / `name` / `kind` /
 * `description`）一致，识图结果可以原样粘贴；`kind` 与 `description` 只被读回，
 * 不参与比对。
 */
export const MARK_COMPONENT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    refNumber: { type: 'string', required: true, description: '附图标记号（与图面一致）' },
    name: { type: 'string', description: '该标号的部件名称' },
    kind: { type: 'string', description: '组件类型（analyze_patent_figure 的输出可原样带入）' },
    description: { type: 'string', description: '组件功能描述（analyze_patent_figure 的输出可原样带入）' },
  },
} as const

/** 报告尾部共用字段：四态结论、摘要与一个发布周期的旧布尔结论。 */
export const REPORT_TAIL_FIELDS = {
  status: {
    type: 'string',
    required: true,
    enum: ['passed', 'failed', 'not_assessed', 'not_applicable'],
    description: '四态结论：passed 通过；failed 有阻断缺陷；not_assessed 未评估（输入不足或检查未执行）；not_applicable 本图/本程序不适用',
  },
  summary: { type: 'string', required: true },
  consistent: {
    type: 'boolean',
    required: true,
    description: '旧布尔结论，等于 status === "passed"；保留一个发布周期，门禁请改读 status',
  },
} as const

/** 发现条目的通用字段：检查名与说明，可选提示级标记。 */
export const FINDING_FIELDS = {
  check: { type: 'string', required: true },
  message: { type: 'string', required: true },
  /** 提示级：报告但不阻断交付；缺省为阻断级。 */
  advisory: { type: 'boolean' },
} as const

/** `findingListSchema` 的输出形状：固定数组外壳，条目字段由调用方给。 */
type FindingListSchema<P extends Record<string, unknown>> = {
  readonly type: 'array'
  readonly required: true
  readonly items: {
    readonly type: 'object'
    readonly additionalProperties: false
    readonly properties: P
  }
}

/**
 * 构造 findings 数组的 schema：外层固定（必填数组、条目禁止额外字段），字段由调用方给。
 * @param properties - 该工具发现条目的字段表。
 * @returns 可直接放进输出 schema 的 findings 片段。
 */
export function findingListSchema<const P extends Record<string, unknown>>(properties: P): FindingListSchema<P> {
  return {
    type: 'array',
    required: true,
    items: {
      type: 'object',
      additionalProperties: false,
      properties,
    },
  } as const
}
