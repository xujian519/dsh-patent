---
kind: upgrade-guide
description: "附图验收与成文门禁现在计算并强制案级一致性与权项检查。"
---

# 附图验收与成文门禁强制案级检查

[English](guide.md) | 中文

## 变更

`verify_patent_figure` 给出 `claims` 时，会推导权项绑定，按全案图 artifact 计算 `setConsistency`、`claimReferenceCheck` 与 `claimRelationCheck`，写入 `figure-acceptance.json` 的 `case.checks`，并把绑定持久化到 `case.claimBindings`。首次写验收未给 `claims` 时三项检查仍按原样为 `not_assessed`；后续合并沿用持久化的绑定。

`build_patent_filing` 与 `verify_patent_filing` 通过 `patentFigureCapabilities.caseChecks` 重算这三项检查。`figureEvidenceGate: error` 下，结论为 `failed`、`not_assessed` 或与记录不一致都会拒绝调用；`warning` 下结论进入提示或 `figureDelivery.issues`。成文需要草案 `claims` 文本，最终核验使用持久化的权项绑定。

`FigureCapabilityProviders` 新增 `caseChecks`；未提供该能力的自定义提供方在 error 门禁下报 `setup_required`。验收文件新增可选 `case.claimBindings`。

## 迁移

1. 为案卷写验收时，在首次（或最后一次）写盘给 `verify_patent_figure` 传 `claims`，以填充 `case.checks` 与 `case.claimBindings`；多图聚合仍按原方式传 `parent_acceptance_ref`。
2. 确保成文草案的 `claims` 与写验收时使用的 claims 一致，否则案级检查不一致，`figureEvidenceGate: error` 会拒绝。
3. 自定义 `patentFigureCapabilities` 时补上 `caseChecks` 复核方，否则正式成文报 `setup_required`。
4. 刷新钉住已变更工具描述的快照。

确认：验收文件里 `case.checks` 为通过且存在 `case.claimBindings`；`build_patent_filing` 与 `verify_patent_filing` 在 error 门禁下通过；修改权项标记或删除关系后对应检查失败并被门禁拒绝。
