---
kind: upgrade-guide
description: "evaluate_evidence 现在对缺失或无效的配置规则资产失败，并报告规则加载状态与警告。"
---

# evaluate_evidence 报告规则资产状态

[English](guide.md) | 中文

## 变更

过去 `evaluate_evidence` 会丢弃规则加载器的 `source` 与 `warnings`，因此配置的 `ruleDirs` 未命中、不可读或无法解析 `evidence-rules.yaml` 时，工具仍以空规则列表成功返回。现在配置了 `ruleDirs` 但未命中可读资产或零规则时，会在判定前以 `setup_required` 失败；省略 `ruleDirs` 则保留显式空规则模式并报告警告。输出与渲染文本现在包含 `rulesEvaluated`、`rulesDegraded`、可选 `ruleSource` 与 `ruleWarnings`，部分规则加载警告不再看起来像干净的空规则集。

## 迁移

1. 修正或提供包含可读 `evidence-rules.yaml` 且至少定义一条规则的 `ruleDirs`；只有在有意使用空规则模式时才省略 `ruleDirs`。
2. 更新工具结果 schema 的消费者，接受新增的 `rulesEvaluated`、`rulesDegraded`、`ruleWarnings` 与可选 `ruleSource`，并把 `rulesEvaluated: false` 或警告视为降级而非干净结果。
3. 确认：缺失、损坏或零规则的配置资产以 `setup_required` 失败；合法资产报告 `rulesEvaluated: true` 并给出源路径；部分警告同时出现在结构化结果与渲染报告中。
