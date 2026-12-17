---
kind: upgrade-guide
description: "附图工具统一关系词汇，并新增关系检查与案级验收字段。"
---

# 附图工具统一关系词汇并新增关系状态

[English](guide.md) | 中文

## 变更

`analyze_patent_figure` 的 `connections[].kind` 改为 12 种 PDIR `RelationKind` 取值之一或 `unknown`（旧的 `mechanical` 映射为 `connects`），并新增可选 `connections[].direction`（`directed` 或 `undirected`）。模型可见工具 schema 与快照随之变化。

`generate_patent_figure` 支持可选 `connections[].kind`（`data_flow`、`control_flow`、`supports`、`connects`；缺省 `data_flow`，`data_flow`／`control_flow`／`supports` 为有向、`connects` 为无向）与剖视图可选 `sections.relations`，端点引用 `parts[].label` 的零件标签。

`compare_patent_figure_analysis` 两侧支持可选 `relations` 与 `figureNumber`，输出新增 `expectedRelationCount`、`actualRelationCount` 与 `relationStatus`，发现类型新增 `missing-relation`、`unexpected-relation`、`reversed-relation`、`relation-kind-mismatch`、`relation-figure-mismatch`。关系缺方向或类型为 `unknown` 时记 `not_assessed`。

`check_claim_figure_coverage` 的 binding 支持可选 `figure_number` 与 `relation`，各图支持可选 `relations`；输出新增 `referenceStatus`、`relationStatus` 与 `semanticReviewStatus` 及关系类发现码。旧布尔 `covered` 已删除，见[旧布尔删除](../patent-figure-legacy-booleans-removal/guide.zh.md)。

`verify_patent_figure` 新增可选 `parent_acceptance_ref`，把本次图记录合并进已有案件级验收文件并返回新的 `figure_acceptance@` 引用。

影响范围：钉住工具 schema 或快照的调用方，以及读取 `analyze_patent_figure` 连接类型的调用方。

## 迁移

1. 读取 `analyze_patent_figure` 连接时把 `mechanical` 改为 `connects`；缺 `direction` 按未评估处理，不要当作无方向通过。
2. 需要核对拓扑时给 `compare_patent_figure_analysis` 传 `relations`（已知方向时带 `direction`），并同时读取 `relationStatus` 与 `status`。
3. `check_claim_figure_coverage` 改读 `referenceStatus`、`relationStatus` 与 `semanticReviewStatus`；不提供各图 `relations` 时关系状态保持 `not_assessed`。
4. 多图聚合为一个案件级验收文件时传 `parent_acceptance_ref`。
5. 刷新钉住已变更工具 schema 的快照。

确认：`block_diagram` 连接带 `kind: "connects"` 时投影为无向 `connects` 关系；`analyze_patent_figure` 连接缺 `direction` 时得到 `relationStatus: "not_assessed"`；用 `parent_acceptance_ref` 添加第二张图后返回的文件含两张图记录。
