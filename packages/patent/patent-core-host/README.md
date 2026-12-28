---
description: "Host and persistence adapters for the pure patent-core library: session working-directory resolution, case-directory path lookup, JSON file stores, file-backed graph checkpoints, claim-chart persistence, evidence-rule loading, IPC standards lookup, and the file-backed claim-chart source port."
kind: "package-reference"
---

# @deepseek-ai/dsh-patent-core-host

English | [中文](README.zh.md)

## Summary

Host and persistence adapters for `@deepseek-ai/dsh-patent-core`: session working-directory resolution, case-directory path lookup, JSON file stores, file-backed graph checkpoints, claim-chart persistence, evidence-rule loading, IPC standards lookup, and the file-backed claim-chart source port. Every module here reads `node:fs` or the Cordis context, so it stays outside the pure core library; the core reaches file access only through the `StageProvider` ports `claimCharts` and `chartSources`.

## Table of Contents

- [Modules](#modules)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="modules"></a>
## Modules

- Session working directory (`session-cwd.ts`): `toolCwdResolver(ctx)` and `callCwd(deps, exec)` resolve a tool call's path base from the `workingDirectory` service, the session header cwd, then `process.cwd()`.
- Case paths (`paths.ts`): `CASE_ROOT_REL` and the sibling directory conventions, `caseRootDir`/`caseOutputsDir`/`caseWorkflowRunsDir`, `lookupCaseRoot`, `resolveConfinedPath`, and `resolvePatentOutputDir`.
- Persistence (`persist-utils.ts`): `assertSafeId`, `atomicWriteJson`, `readOptionalTextFile`, `writeImmutableText`, `StoredRecordError`, `parseStoredJsonRecord`, and `JsonFileStore`.
- File-backed graph checkpoints (`checkpoint-store.ts`): `JsonFileCheckpointStore` writes `schemaVersion: 2` records under `v2/`, reads unversioned top-level files only as legacy inputs, rejects unknown versions and fields, and requires the record `id` to match its file name. Records accept optional `runInstanceId` and `runCreatedAt` fields, and `list` orders checkpoints with `sortGraphCheckpointsForResume` so the newest run leads the resume order.
- Claim-chart persistence (`claim-chart-store.ts`): `saveClaimChart`, `loadClaimChart`, and `chartFileBase` write and read `data/cases/<caseId>/outputs/claim-chart-<chartId>.{json,md}`; `claimChartStore` exposes them as the `StageProvider.claimCharts` port.
- Evidence rule loader (`evidence-rule-loader.ts`): `loadEvidenceRulesEngine(ruleDirs)` reads `evidence-rules.yaml` from the given directories and falls back to default weights with a warning when none is found.
- IPC standards lookup (`ipc-standards-loader.ts`): loads the shipped `assets/ipc-standards.yaml` index and exposes section, detail, and article queries plus `formatStandardsAsContext`.
- Chart-source reader (`chart-source.ts`): `resolveChartSourcePolicy` and `readChartSource` enforce allowed roots, text extensions, regular files, and byte caps; `chartSourcePort` exposes them as the `StageProvider.chartSources` port.

<a id="model-experience"></a>
## Model Experience

None, as the library only supplies host and persistence helpers; every model-facing schema and result is owned by the patent packages that call it.

#### KV Cache effect

Independent; the library contributes no model-visible content, so it never populates or invalidates a reusable KV-cache prefix.

## Known Limitations and Deferred Work

- **File-backed stores only** — `JsonFileStore` and `JsonFileCheckpointStore` persist one JSON file per id under the caller's directory; the `ctx.storage` seam is not wired here.
- **Legacy checkpoints stay in place** — `JsonFileCheckpointStore` reads an unversioned top-level checkpoint as a legacy input and writes its next save under `v2/`; it never moves, overwrites, or deletes the legacy file.
- **IPC standards asset ships here** — `assets/ipc-standards.yaml` resolves relative to this package, and `scripts/verify-ipc-standards-source.ts` checks the asset at this package's path.

### Dev Note

None.
