---
kind: upgrade-guide
description: "附图案级检查改为共用的按图收集服务：legacy 或 basic 图按图号记为未评估而非失败，局部图集合不能声称整案通过。"
---

# 附图案级检查按逐图证据判定

[English](guide.md) | 中文

## 变更

此前，`verify_patent_figure` 只在给出 `claims` 时写案级检查，把 legacy v1 制品当作没有标号，并且成文门禁在任一选中图为 `basic` 时跳过全部案级检查；交付引用也按数组位置配对图号。

现在案级检查由验收写盘、`build_patent_filing` 与 `verify_patent_filing` 共用的按图收集与按规则判断服务计算。`verify_patent_figure` 总是写入 `case.checks`；没有结构化 PDIR 图面事实的图（legacy v1 或只有 basic 数据）按图号与原因记为 `not_assessed`，不再当作失败；PDIR 图之间确定可判的冲突在存在 basic 图时仍报失败；全部图都是 basic 时案级规则对 basic 通路不适用。图序按交付记录中的显式图号处理；PDIR 声明的图多于验收文件覆盖范围时报告为局部结果，不冒充整案通过。

能力请求 `CaseCheckVerificationRequest.acceptance` 改为可选，复核方可以自行读取验收文件。`@deepseek-ai/dsh-patent-workflow/artifacts` 新增导出 `readFigureAcceptanceFile`，`ARTIFACT_API_VERSION` 升为 `7`。

受影响：检查已写出的 `figure-acceptance.json` 中 `case.checks` 的调用方、混合 PDIR/basic 的成文流程，以及读取 `ARTIFACT_API_VERSION` 的消费方。

## 迁移

1. 对变更前写出验收文件的混合 PDIR/basic 或 legacy 案件，逐图重新运行 `verify_patent_figure` 并给出 `claims`，用 `parent_acceptance_ref` 合并；新版本会记录按图原因与一致的案级检查。
2. 在 `figureEvidenceGate: error` 流程中，把剩余的 basic 图转为 v2 PDIR 制品，或让整案走 basic 通路；混合案件现在会因未评估图被拒绝，而不是静默通过。
3. 若消费方锁定 `ARTIFACT_API_VERSION`，把期望值更新为 `7`；artifacts 子路径没有其他导出变化。
4. 用改写后的验收文件重新运行 `build_patent_filing` 与 `verify_patent_filing`，确认案级检查状态与图号定位一致。
