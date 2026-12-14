---
kind: upgrade-guide
description: "claim_chart_build 现在把目标正文送进模型请求，并拒绝 quote 无法在正文中核对的覆盖行。"
---

# 对照表覆盖判定必须有可核对正文

[English](guide.md) | 中文

## 变更

`claim_chart_build` 与 claim-chart 工作流阶段此前只用 `targets[].source_path` 在生成后核对引用：目标正文不进入模型请求，没有配置文件时，`literal`、`anticipation` 或 `literal-construction-dependent` 行即使 quote 为空也能通过校验。

现在目标正文作为一个隔离的数据块进入提示词：来自 `source_path` 文件或新增的 `targets[].text` 内联字段（两者都给时文件优先）。覆盖行必须给出逐字出现在该正文中的非空 quote，没有正文的目标只能映射为 `not-found` 或 `needs-evidence`。quote 与 pin-cite 按提示词实际给出的片段核对，被截断的目标不会拿模型没看过的正文通过校验。提示词预算由新增的阶段参数 `evidence_char_limit` 控制（整数，1–240000，默认 24000 码点，按目标共享）。内联 `text` 与源文件同受 `chart_source_max_bytes` 上限约束，并会写入图表文档，随流水线状态与落盘 JSON 持久化。工作流自行派生的目标——通知书引用文献（oa-response）或过滤后的 `prior_art` 命中（patentability）——不带正文，未显式传 `chart_targets` 的阶段只能产出 `not-found` 或 `needs-evidence` 行。`patent_workflow_run` 对既无 `source_path` 也无 `text` 的 product 目标自动把 `input` 作为内联证据附上。

此前能通过的、覆盖行 quote 为空的图表现在会被打回重做；重做仍失败时降级。

## 迁移

1. 为每个 `targets[]` 条目提供对比文件或产品正文：文件继续用 `source_path`，已有正文用 `text` 内联。`patent_workflow_run` 的 product 目标会自动继承 `input`。
2. 由通知书或过滤后文献自动派生目标的阶段没有正文；需要图表给出覆盖结论时，显式传带 `text` 或 `source_path` 的 `chart_targets`。
3. 重新生成图表。仍失败的覆盖行会指出 quote 无法核对或目标缺少正文；确实拿不到正文的目标改为 `not-found` 或 `needs-evidence`。
4. 长目标被截断、quote 落在片段之外时，在阶段参数中调大 `evidence_char_limit`。
