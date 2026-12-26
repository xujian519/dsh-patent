/**
 * 正式提交阻断规则清单。
 *
 * `blocking` 是独立于 `severity` 的规则级元数据：正式提交预检只按本清单判断，
 * 不把总体 `passed=true` 当作正式可提交结论。清单只纳入确定项；启发式 warning
 * 不因规则被标为阻断就自动升级——需要显式列出其严重级。
 * @module @deepseek-ai/dsh-patent-tools/tool/spec-blocking
 */

import type { SpecViolation } from './spec-types.ts'

/** 一条正式阻断规则及其生效严重级。 */
export type FormalBlockingRule = {
  readonly rule: string
  /** 阻断的严重级；缺省 `error`。 */
  readonly severities?: readonly SpecViolation['severity'][]
}

/**
 * 首期正式阻断规则。
 *
 * 结构、标题、摘要、禁止性条款与附图形式保持原成文预检的覆盖；新增数值范围端点、
 * 实用新型必备项以及图面/标号一致性的明确项。`figure_mark_consistency` 只阻断
 * error 级（悬空标号）；启发式 warning 仍只提示。`figure_numeral_table` 的
 * warning 是确定性的未登记标号，正式提交也阻断。
 */
export const FORMAL_BLOCKING_RULES: readonly FormalBlockingRule[] = [
  { rule: 'sections' },
  { rule: 'section_empty' },
  { rule: 'heading_set' },
  { rule: 'heading_duplicate' },
  { rule: 'section_order' },
  { rule: 'placeholder_content' },
  { rule: 'raw_markup' },
  { rule: 'declared_no_drawings_with_refs' },
  { rule: 'drawing_section_without_drawings' },
  { rule: 'utility_model_drawings' },
  { rule: 'utility_model_method_claim' },
  { rule: 'utility_model_composition' },
  { rule: 'utility_model_figure_content', severities: ['warning'] },
  { rule: 'figure_mark_parentheses' },
  { rule: 'figure_number_spacing' },
  { rule: 'figure_number_sequence' },
  { rule: 'figure_number_duplicate' },
  { rule: 'figure_reference_missing' },
  { rule: 'figure_description_name' },
  { rule: 'drawing_count' },
  { rule: 'figure_mark_consistency', severities: ['error'] },
  { rule: 'figure_numeral_table', severities: ['warning'] },
  { rule: 'abstract_heading' },
  { rule: 'abstract_keyword_line' },
  { rule: 'abstract_length', severities: ['error'] },
  { rule: 'abstract_mark_parentheses' },
  { rule: 'abstract_commercial_advertising' },
  { rule: 'abstract_drawing_number' },
  { rule: 'claim_citation_phrase' },
  { rule: 'commercial_advertising' },
  { rule: 'internal_leakage' },
  { rule: 'title_length', severities: ['error'] },
  { rule: 'title_prohibited_word' },
  { rule: 'numeric_range_endpoints' },
]

const BLOCKING_SEVERITIES = new Map(
  FORMAL_BLOCKING_RULES.map(entry => [entry.rule, new Set(entry.severities ?? ['error'])]),
)

/**
 * 判断一条违规是否阻断正式提交。
 * @param violation - 违规的规则号与严重级。
 * @returns 命中正式阻断规则且严重级在生效范围内时为 true。
 */
export function isFormalBlockingViolation(violation: Pick<SpecViolation, 'rule' | 'severity'>): boolean {
  return BLOCKING_SEVERITIES.get(violation.rule)?.has(violation.severity) ?? false
}
