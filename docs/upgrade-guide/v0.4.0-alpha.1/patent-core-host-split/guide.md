---
kind: upgrade-guide
description: "Host and persistence helpers move out of `@deepseek-ai/dsh-patent-core` into the new `@deepseek-ai/dsh-patent-core-host`; the claim-chart atom reads files only through `StageProvider` ports."
---

# Patent-core host helpers move to dsh-patent-core-host

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-patent-core` now keeps only pure computation with no `node:fs` or Cordis dependency. Its host and persistence helpers moved to the new `@deepseek-ai/dsh-patent-core-host`:

- session cwd: `callCwd`, `toolCwdResolver`, `ToolCwdResolver`
- case paths: `CASE_ROOT_REL`, `CASE_OUTPUTS_REL`, `CASE_WORKFLOW_RUNS_REL`, `MATTER_LAYOUT_DIRS`, `MATTER_LOG_FILENAME`, `caseRootDir`, `caseOutputsDir`, `caseWorkflowRunsDir`, `lookupCaseRoot`, `resolveConfinedPath`, `resolvePatentOutputDir`, `CaseRootLookup`, `CaseRootLookupInput`, `MatterLayoutDir`, `PatentWriteRoot`
- persistence: `JsonFileStore`, `SAFE_ID_PATTERN`, `StoredRecordError`, `assertSafeId`, `atomicWriteJson`, `parseStoredJsonRecord`, `writeImmutableText`
- checkpoints and chart persistence: `JsonFileCheckpointStore`, `chartFileBase`, `saveClaimChart`, `loadClaimChart`
- loaders and lookup: `loadEvidenceRulesEngine`, `loadIpcStandards`, `queryIpcStandards`, `queryIpcDetail`, `queryByArticle`, `searchStandards`, `formatStandardsAsContext`, `IpcStandardsIndex`, `resolveChartSourcePolicy`, `readChartSource`, `ChartSourcePolicy`, `ChartSourceReadResult`

The IPC standards asset moved to `@deepseek-ai/dsh-patent-core-host/assets/ipc-standards.yaml`.

`StageProvider` gains optional `claimCharts` and `chartSources` ports. The `claim-chart` atom no longer imports `node:fs`: source-file targets require `chartSources`, and a non-empty `caseId` requires `claimCharts`; omitting either degrades the stage instead of silently skipping file work. `@deepseek-ai/dsh-patent-core-host` exports `claimChartStore` and `chartSourcePort` for this binding.

The `patentFigureCapabilities` Cordis `Context` augmentation moved from `patent-core` to `@deepseek-ai/dsh-patent-core-host`.

`renderChartMarkdown` stays in `patent-core`, and `@deepseek-ai/dsh-patent-core` now also exports `DRAFT_NOTICE`, `GapKind`, `IpcStandardCard`, `isFiniteNumber`, and the port/policy types `StageClaimChartStore`, `StageChartSourcePort`, `ChartSourcePolicy`, `ChartSourcePolicyResult`, and `ChartSourceReadResult`.

## Migration

1. Change imports of the symbols above from `@deepseek-ai/dsh-patent-core` to `@deepseek-ai/dsh-patent-core-host`, and add the host package to the consuming package's dependencies or peer dependencies.
2. Where a host builds a `StageProvider` for the `claim-chart` atom, bind the ports:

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

3. A package that reads or publishes `ctx.patentFigureCapabilities` now gets its typed `Context` key from `@deepseek-ai/dsh-patent-core-host`, which carries the augmentation; add that package's types to the program (import it) if it was previously in scope only through `patent-core`.
4. `JsonFileStore` keeps its persisted file format. `JsonFileCheckpointStore` reads unversioned top-level records as legacy inputs and writes new `schemaVersion: 2` records under `v2/`; it does not move or overwrite the legacy files.
5. Run `pnpm run typecheck` and the affected package tests.
