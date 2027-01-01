---
kind: upgrade-guide
description: "ClaimDiffReport 新增 comparable，response_diff 不再把无法解析的权项文本报告为一致或未修改。"
---

# 权项差异报告区分无法比较的输入

[English](guide.md) | 中文

## 变更

`ClaimDiffReport` 与 `response_diff` 工具输出新增 `comparable`。只有两侧均为空或都解析出至少一项权利要求时才为 true。任一非空侧解析失败时 `comparable` 为 false、`changed` 为 true，差异条目不能作为未修改的证据；`formatClaimDiffReport` 输出无法比较说明，不再写两版权项文本一致或本次未修改权利要求。两侧均为空时保持 `comparable: true` 与 `changed: false`，并渲染中性的空输入说明。

## 迁移

1. 在构造的 `ClaimDiffReport` 与工具输出 schema 夹具中补上 `comparable`。
2. 修正把 `changed === false` 当作无修改证据、同时 `previousParsed` 或 `nextParsed` 为 false 的调用方；先检查 `comparable`。
3. 确认不可解析的一对文本得到 `comparable: false` 且 `changed: true`，一致且已解析的权项得到 `comparable: true` 且 `changed: false`，无法比较时渲染文本绝不声称一致。
