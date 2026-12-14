---
kind: upgrade-guide
description: "专利制品子路径新增 createArtifactStore(rootDir) 与 case-outside-root 错误码；制品 API 版本升到 4。"
---

# 专利制品存储把案卷目录限制在工作根内

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-patent-workflow/artifacts` 新增 `createArtifactStore(rootDir)`，返回限制在案卷根内的四个读写操作（`putArtifact`、`putContentAddressed`、`getArtifact`、`listArtifacts`）。越出该根的 `caseDir`——包括经目录自身 symlink 到达的路径——以新增的 `ArtifactErrorCode` 成员 `case-outside-root` 拒绝。`createUnconfinedArtifactStore()` 是显式关闭校验的入口，供 `allowCasePath: true` 的部署使用。

`ARTIFACT_API_VERSION` 升为 4。

专利工具已经改为通过受限存储读写制品：`patent_workflow_run`、`flexible_plan`、`verify_patent_figure`、`record_figure_review`、`build_pdir_figure_artifact` 与工作流制品采集器。工具行为与配置键不变。

## 迁移

1. 对 `ArtifactErrorCode` 做穷尽 switch 的消费者必须补 `case-outside-root`，按无效输入失败处理：它表示调用方给出的案卷目录在工作根之外。
2. 用调用方提供的 `caseDir` 写入制品的消费者，应先用 `createArtifactStore(caseRoot)` 构造实例并在实例上调用操作。自由函数仍然导出，行为不变。
3. 允许路径形式案号的部署改用 `createUnconfinedArtifactStore()`；不需要改配置，行为与之前一致。
