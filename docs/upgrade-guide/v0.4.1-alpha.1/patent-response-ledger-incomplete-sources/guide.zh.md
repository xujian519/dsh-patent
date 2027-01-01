---
kind: upgrade-guide
description: "response-ledger 新增 sourcesIncomplete，并把含畸形条目的必需源判为不完整且不再通过。"
---

# 答复账本对畸形必需源失败关闭

[English](guide.md) | 中文

## 变更

过去 `foldResponseLedger` 会跳过畸形条目，并只检查必需源是否为数组；因此当必需源的条目都缺少稳定标识（如 `response_check_violations` 条目缺 `ruleId`，或 `claim_lint_findings` 条目缺 `rule`）时，账本仍可能给出 `passed: true`。现在该源会记入 `ResponseLedgerSummary` 与 `response_ledger_matrix` 上新增的 `sourcesIncomplete` 数组；必需源不完整时 `passed` 与 `response_ledger_passed` 均为 `false`。非对象条目与缺少稳定标识都算畸形；`response_concision_violations` 不是数组时也会把 `response-check` 标为不完整。可选源 `parse-conflict` 的畸形条目会报告为不完整但不改变 `passed`。渲染报告会点名不完整的源并提示未完整折叠；`sourcesMissing` 只表示未提供源。

## 迁移

1. 解析 `response_ledger_matrix` 或依赖固定汇总字段的消费者，需要与 `sourcesMissing` 一并接受并处理新增的 `sourcesIncomplete` 数组。
2. 确保传入账本的每条结构化 finding 都带稳定标识：`response-check` 违规带 `ruleId`，换位审查分歧带 `relation`，`claim-lint` finding 带 `rule`，修改依据违规与解析冲突为有效对象。
3. 确认：畸形必需条目出现在 `sourcesIncomplete` 并使账本不通过；部分畸形源中的有效条目仍被折叠；可选解析冲突畸形会被报告但不使 `passed` 变为 `false`。
