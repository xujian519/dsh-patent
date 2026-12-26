---
kind: upgrade-guide
description: "主机与持久化助手从 `@deepseek-ai/dsh-patent-core` 迁入新包 `@deepseek-ai/dsh-patent-core-host`；claim-chart 原子只经 `StageProvider` 端口读取文件。"
---

# patent-core 主机助手迁至 dsh-patent-core-host

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-patent-core` 现在只保留纯计算，不再依赖 `node:fs` 或 Cordis。其主机与持久化助手迁入新包 `@deepseek-ai/dsh-patent-core-host`：

- 会话工作目录：`callCwd`、`toolCwdResolver`、`ToolCwdResolver`
- 案卷路径：`CASE_ROOT_REL`、`CASE_OUTPUTS_REL`、`CASE_WORKFLOW_RUNS_REL`、`MATTER_LAYOUT_DIRS`、`MATTER_LOG_FILENAME`、`caseRootDir`、`caseOutputsDir`、`caseWorkflowRunsDir`、`lookupCaseRoot`、`resolveConfinedPath`、`resolvePatentOutputDir`、`CaseRootLookup`、`CaseRootLookupInput`、`MatterLayoutDir`、`PatentWriteRoot`
- 持久化：`JsonFileStore`、`SAFE_ID_PATTERN`、`StoredRecordError`、`assertSafeId`、`atomicWriteJson`、`parseStoredJsonRecord`、`writeImmutableText`
- 检查点与图表持久化：`JsonFileCheckpointStore`、`chartFileBase`、`saveClaimChart`、`loadClaimChart`
- 加载与查表：`loadEvidenceRulesEngine`、`loadIpcStandards`、`queryIpcStandards`、`queryIpcDetail`、`queryByArticle`、`searchStandards`、`formatStandardsAsContext`、`IpcStandardsIndex`、`resolveChartSourcePolicy`、`readChartSource`、`ChartSourcePolicy`、`ChartSourceReadResult`

IPC 审查标准资产迁至 `@deepseek-ai/dsh-patent-core-host/assets/ipc-standards.yaml`。

`StageProvider` 新增可选的 `claimCharts` 与 `chartSources` 端口。`claim-chart` 原子不再导入 `node:fs`：带源文文件的目标需要 `chartSources`，非空 `caseId` 需要 `claimCharts`；缺端口时阶段降级，不会静默跳过文件操作。`@deepseek-ai/dsh-patent-core-host` 导出 `claimChartStore` 与 `chartSourcePort` 供绑定。

`patentFigureCapabilities` 的 Cordis `Context` 声明从 `patent-core` 迁至 `@deepseek-ai/dsh-patent-core-host`。

`renderChartMarkdown` 留在 `patent-core`；`@deepseek-ai/dsh-patent-core` 另新增导出 `DRAFT_NOTICE`、`GapKind`、`IpcStandardCard`、`isFiniteNumber`，以及端口/策略类型 `StageClaimChartStore`、`StageChartSourcePort`、`ChartSourcePolicy`、`ChartSourcePolicyResult`、`ChartSourceReadResult`。

## 迁移

1. 把上述符号的导入从 `@deepseek-ai/dsh-patent-core` 改为 `@deepseek-ai/dsh-patent-core-host`，并在消费包的依赖或对等依赖中加入宿主包。
2. 为 `claim-chart` 原子构造 `StageProvider` 的宿主需要绑定端口：

   ```ts
   import type { PatentModelPort, StageProvider } from '@deepseek-ai/dsh-patent-core'
   import { chartSourcePort, claimChartStore } from '@deepseek-ai/dsh-patent-core-host'

   declare const model: PatentModelPort
   declare const caseId: string

   const provider: StageProvider = {
     llm: model,
     caseId,
     claimCharts: claimChartStore,
     chartSources: chartSourcePort,
   }
   ```

3. 读写 `ctx.patentFigureCapabilities` 的包现在从 `@deepseek-ai/dsh-patent-core-host` 获得带类型的 `Context` 键；若此前仅通过 `patent-core` 获得声明，请在程序中导入该宿主包（或其类型）。
4. `JsonFileStore` 的落盘格式不变。`JsonFileCheckpointStore` 将顶层无版本记录作为旧输入读取，新写入落到 `v2/` 下的 `schemaVersion: 2` 记录，不移动或覆盖旧文件。
5. 运行 `pnpm run typecheck` 与受影响包的测试。
