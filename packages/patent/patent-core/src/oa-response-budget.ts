/**
 * 审查意见答复正文的篇幅预算，供 `patent_oa_response_v1` 的 draft 指引与
 * `patent-document` 的槽位配额共用。
 *
 * 计数口径为去掉空白后的可见字符，不含表格与权利要求全文；该口径由 `patent-tools` 的
 * `visibleChars` 执行，`slop-gate`、`tighten` 与评测的篇幅观测吃的是同一份实现。
 *
 * 数值由 10 份真实答复稿定标（2026-10-31，样本与分布见计划的 P2-07）：散文 P50 = 1918、
 * P90 = 3938、最大 5955，按「P90 > 4000 上调、P90 ≤ 2500 下调、其余保持」的规则落回
 * **保持 4000**。这份预算对中位数的稿子约有一倍余量，对复杂案（3000–6000 字）刚好够用。
 *
 * `packages/patent/patent-document` 的 `OA_RESPONSE_SLOT_QUOTAS` 由本表按 × 1.25 推导，
 * 两处不再手工同步。
 * @module @deepseek-ai/dsh-patent-core/oa-response-budget
 */

/** 审查意见答复正文的篇幅预算（可见字符与条目数）。 */
export const OA_RESPONSE_DRAFT_BUDGET = {
  /** 正文总量。 */
  total: 4000,
  /** 一、总体立场。 */
  position: 200,
  /** 三、本案事实：每小节条目数、每项句数。 */
  factItems: 5,
  factSentences: 2,
  /** 四、适用规则：R 条数。 */
  ruleItems: 6,
  /** 五、意见陈述：新颖性、创造性各节字数。 */
  argumentNovelty: 1200,
  argumentInventiveness: 1200,
  /** 五、5.3 其他争点：条数。 */
  otherIssues: 3,
  /** 八、结论与请求。 */
  conclusion: 150,
} as const
