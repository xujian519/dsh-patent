---
kind: upgrade-guide
description: "claim-strategy、enablement-report 与 claim-breadth 原子只在发明认知确认凭证与当前 PFIE 和原文匹配时保留 PFIE 发明认知。"
---

# PFIE 提示词阶段隐去未确认的发明认知

[English](guide.md) | 中文

## 变更

`claim-strategy`、`enablement-report` 与 `claim-breadth` 原子此前会把每条 `pfe_triples`（含 `insight`）发送给模型。现在三者共用一层过滤：凡未被传入的 `insight_confirmations` 凭证按当前 `pfe_triples` 与原文确认的节点，都会隐去 `insight` 字段。提示词只允许把已确认的发明认知视为发明人陈述；未确认的节点仍会展示给模型，但不含 `insight`。格式不合法的 `pfe_triples` 也不再原样进入提示词，而是回退到 `features` 或 `merge_result`。

向这些阶段注入带发明认知的 `pfe_triples` 的宿主插件与部署会受影响：在提供有效凭证之前，模型提示词中不再出现这些发明认知。

## 迁移

1. 在 `@deepseek-ai/dsh-patent-tools` 上启用 `pfieInsightConfirmationEnabled`，并同时配置 `pfieInsightConfirmationIssuer` 与 `pfieInsightConfirmationKey`，使 `record_insight_confirmation` 被注册。
2. 调用 `record_insight_confirmation`，为发明人确认的节点或候选取得 `insight_confirmation@<摘要>` 引用。凭证存储在 `<caseDir>/artifacts/` 下，并绑定去掉首尾空白后的原文，因此传入的原文须与工作流实际使用的一致。
3. 在 `flexible_plan` 的 `run` 中，把该引用通过 `insightConfirmations` 传入，同时通过 `pfeTriples` 传入当前 `pfe_triples`。`patent_workflow_run` 没有确认凭证入参，不能携带凭证。阶段 `params` 不能携带 `insight_confirmations`，`flexible_plan` 会剥离并忽略这个保留键。
4. 确认渲染后的提示词中，已确认节点保留 `insight`，未确认节点不含 `insight`，且针对不同原文签发的凭证会被忽略而不是被接受。
