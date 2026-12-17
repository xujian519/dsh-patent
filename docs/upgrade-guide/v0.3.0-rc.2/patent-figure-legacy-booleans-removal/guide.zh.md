---
kind: upgrade-guide
description: "比对、一致性与覆盖工具输出移除旧的 consistent 与 covered 布尔字段。"
---

# 移除附图的旧布尔字段 consistent 与 covered

[English](guide.md) | 中文

## 变更

`compare_patent_figure_analysis` 与 `check_patent_figure_consistency` 不再返回 `consistent`，改读 `status`（`status === 'passed'` 即旧的真值）。`check_claim_figure_coverage` 不再返回 `covered`，改读 `referenceStatus`、`relationStatus` 与 `semanticReviewStatus`。`@deepseek-ai/dsh-patent-tools` 导出的对应报告类型同步删除这两个字段。

工具输出 schema 使用 `additionalProperties: false`，仍钉住 `consistent` 或 `covered` 的调用方或快照会在校验或比对时失败。

影响范围：读取 `consistent` / `covered` 的 SDK 或脚本调用方，以及钉住这三个工具输出 schema 的夹具或快照。

## 迁移

1. `compare_patent_figure_analysis` 与 `check_patent_figure_consistency` 把 `result.consistent === true` 改为 `result.status === 'passed'`；`failed` / `not_assessed` / `not_applicable` 都不算通过。
2. `result.covered` 改为 `result.referenceStatus === 'passed'`；声明了关系时再检查 `result.relationStatus === 'passed'`；未经校验的 `semanticReviewStatus` 仍为 `not_assessed`。
3. 从夹具中移除 `consistent` / `covered`，并刷新保存的工具 schema。

确认：工具输出不再含 `consistent` 或 `covered`；通过比对或一致性结果带 `status: "passed"`；全部绑定的覆盖结果带 `referenceStatus: "passed"`。
