---
kind: upgrade-guide
description: "附图比对与一致性报告增加四态 status；consistent 保留一个发布周期。"
---

# 附图检查改为四态状态

[English](guide.md) | 中文

## 变更

`compare_patent_figure_analysis` 与 `check_patent_figure_consistency` 现在返回 `status`：`passed`、`failed`、`not_assessed` 或 `not_applicable`。`consistent` 保留原形状，等于 `status === 'passed'`，因此未评估时为 `false`。

`compare_patent_figure_analysis` 在两侧都没有标号时返回 `not_assessed`。`check_patent_figure_consistency` 在缺少 `claim_context` 或没有可比的数字标号时返回 `not_assessed`。存在阻断缺陷且同时有未量测检查时，总状态为 `failed`。

`figure-consistency` 原子新增 `figure_consistency_status`；`figure_consistency_passed` 保留一个发布周期。原子改为写 `figure_consistency_scope: not_assessed`／`not_applicable`；`legal-gaps` 在一个发布周期内也读取旧拼写 `unassessed`／`not-applicable`，并优先读取新状态。

工具边界仍以 `invalid_tool_input` 拒绝空 `figures` 或空 `bindings`；纯函数对空输入可以返回 `not_assessed`。

影响范围：把 `consistent: true` 或空发现数组当成通过的工作流消费方，以及钉住旧工具描述的预期输出。

## 迁移

1. 改读 `status`，不要再以 `consistent` 或 `findings.length === 0` 判通过。`not_assessed` 与 `not_applicable` 既不是通过也不是失败。
2. 需要核权利要求/说明书对齐时，给 `check_patent_figure_consistency` 传 `claim_context`。
3. 工具边界保持 `figures` 与 `bindings` 非空；空数组仍是输入错误。
4. 更新钉住旧工具描述的预期输出。

确认：两侧组件都为空时返回 `status: "not_assessed"` 且 `consistent: false`；缺标时返回 `status: "failed"`；有标号且无缺陷时返回 `status: "passed"`。
