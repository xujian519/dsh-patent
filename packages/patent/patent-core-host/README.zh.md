---
description: "纯专利核心库的主机与持久化适配：会话工作目录解析、案卷目录路径查找、JSON 文件存储、文件图检查点、claim-chart 持久化、证据规则加载、IPC 审查标准查表，以及基于文件的 claim-chart 源文读取端口。"
kind: "package-reference"
---

# @deepseek-ai/dsh-patent-core-host

[English](README.md) | 中文

## 概述

纯专利核心库 `@deepseek-ai/dsh-patent-core` 的主机与持久化适配：会话工作目录解析、案卷目录路径查找、JSON 文件存储、文件图检查点、claim-chart 持久化、证据规则加载、IPC 审查标准查表，以及基于文件的 claim-chart 源文读取端口。这里的每个模块都会读取 `node:fs` 或 Cordis 上下文，因此留在纯核心库之外；核心只通过 `StageProvider` 的 `claimCharts` 与 `chartSources` 端口访问文件。

## 目录

- [模块](#modules)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)

<a id="modules"></a>
## 模块

- 会话工作目录（`session-cwd.ts`）：`toolCwdResolver(ctx)` 与 `callCwd(deps, exec)` 依次按 `workingDirectory` 服务、会话头 cwd、`process.cwd()` 解析工具调用的路径基准。
- 案卷路径（`paths.ts`）：`CASE_ROOT_REL` 等目录约定、`caseRootDir`/`caseOutputsDir`/`caseWorkflowRunsDir`、`lookupCaseRoot`、`resolveConfinedPath` 与 `resolvePatentOutputDir`。
- 持久化（`persist-utils.ts`）：`assertSafeId`、`atomicWriteJson`、`readOptionalTextFile`、`writeImmutableText`、`StoredRecordError`、`parseStoredJsonRecord` 与 `JsonFileStore`。
- 文件图检查点（`checkpoint-store.ts`）：`JsonFileCheckpointStore` 在 `v2/` 下写入 `schemaVersion: 2` 记录，只把顶层无版本文件作为旧记录读取；未知版本、未知字段或 `id` 与文件名不一致都会被拒绝。检查点接受可选的 `runInstanceId` 与 `runCreatedAt` 字段，`list` 经 `sortGraphCheckpointsForResume` 排序，使最新运行排在恢复顺序末尾。
- claim-chart 持久化（`claim-chart-store.ts`）：`saveClaimChart`、`loadClaimChart` 与 `chartFileBase` 读写 `data/cases/<caseId>/outputs/claim-chart-<chartId>.{json,md}`；`claimChartStore` 将它们暴露为 `StageProvider.claimCharts` 端口。
- 证据规则加载器（`evidence-rule-loader.ts`）：`loadEvidenceRulesEngine(ruleDirs)` 从给定目录读取 `evidence-rules.yaml`，全部目录都找不到时回退默认权重并记警告。
- IPC 审查标准查表（`ipc-standards-loader.ts`）：加载随包的 `assets/ipc-standards.yaml` 索引，提供按部、按明细、按法条查询与 `formatStandardsAsContext`。
- 图表源文读取（`chart-source.ts`）：`resolveChartSourcePolicy` 与 `readChartSource` 执行允许根、文本扩展名、普通文件与字节上限规则；`chartSourcePort` 将它们暴露为 `StageProvider.chartSources` 端口。

<a id="model-experience"></a>
## 模型体验

无，因为本库只提供主机与持久化辅助；所有模型可见的 schema 与结果归调用它的专利包所有。

#### KV 缓存影响

独立；本库不贡献任何模型可见内容，因此既不填充也不使可复用的 KV 缓存前缀失效。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延后工作

- **仅提供文件存储** — `JsonFileStore` 与 `JsonFileCheckpointStore` 在调用方给出的目录里按 id 各存一个 JSON 文件；`ctx.storage` 接缝尚未在此接线。
- **旧检查点原地保留** — `JsonFileCheckpointStore` 将顶层无版本检查点作为旧记录读取，下一次保存写到 `v2/`，不移动、覆盖或删除旧文件。
- **IPC 标准资产随本包发布** — `assets/ipc-standards.yaml` 相对本包解析，`scripts/verify-ipc-standards-source.ts` 也按本包路径核对资产。

### 开发备注

无。
