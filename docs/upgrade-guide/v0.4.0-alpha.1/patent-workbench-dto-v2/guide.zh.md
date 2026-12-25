---
kind: upgrade-guide
description: "专利工作台 DTO 现为 `WORKBENCH_DTO_V2`、版本号为 `2`；覆盖矩阵可携带经校验的不可变几何事实引用与观察摘要。"
---

# 专利工作台 DTO 升级到版本 2

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-patent-core` 中的 `WorkbenchDtoVersion` 现在解析为 `WORKBENCH_DTO_V2`（`2`）；`WORKBENCH_DTO_V1` 继续导出为历史词汇。`CaseSummary`、`FigureCaseSnapshot`、`FigureIssue`、`AnnotationPatchRequest`、`AnnotationPatchResult` 及其项目级变体现在在请求与结果中携带 `version: 2`。比较工作台 `version` 字段与 `1` 或构造 `version: 1` 请求的代码必须改用 `WORKBENCH_DTO_V2`。

V2 覆盖矩阵类型在特征上增加可选 `geometryFactRefs`，在矩阵行上增加可选 `geometryFacts` 观察摘要。工作台读取器只从当前制品已校验的不可变文档来源解析这些事实；调用方不再在 Remote 请求中提供 `geometryFacts` 载荷。矩阵行仍由既有五态规则决定，缺失或未校验的事实来源保持 `not_assessed`。

## 迁移

1. 导入 `WORKBENCH_DTO_V2` 并用于所有工作台请求和版本断言；`WORKBENCH_DTO_V1` 只保留给历史词汇或迁移夹具。
2. 把断言 `version === 1` 的工作台客户端与快照更新为期望 `2`，包括项目级请求以及标注或审批结果。
3. 从 `readCoverageMatrix` 与 `readProjectCoverageMatrix` 请求中移除客户端提供的 `geometryFacts` 数组；保留特征上的不可变几何事实引用，并让引用的 JSON 事实通过制品的已校验来源可读。
4. 运行 `pnpm run typecheck` 与受影响的工作台测试；确认 legacy 与项目读取中的覆盖矩阵行只有在事实来源存在且摘要校验通过时才报告观察结果，否则为 `not_assessed`。
