# Agent Note: This fork removes the todo board and the Synapse session map

Status: implemented

English | [中文](2026-12-12-fork-removes-todo-board-and-session-map.zh.md)

## Problem

Two Web surfaces shipped in the fork's product composition and saw almost no use: the `Board` tab that aggregated every session's `todosLatest` projection, and the 对话/会话地图 switch that opened the Synapse canvas over the conversation header. Together they carried three packages, 69 files, and roughly 9000 lines: `@deepseek-ai/dsh-client-ui-todo-board`, `@deepseek-ai/dsh-client-synapse`, and `@deepseek-ai/dsh-host-synapse`. Both surfaces ride `packages/bundle/web-app`, which the Desktop app mounts unchanged, so every build, catalog entry, unit spec, and UI snapshot in the fork paid for them.

## Decision

Delete all three packages and their `ui-todo-board`, `synapse-client`, and `synapse` rows. The Web composition and the Desktop app lose both surfaces together; no second removal point exists. Web patch and package dependencies, tsconfig aliases and face references, generated Cordis/config/module graphs, client slot catalog, package catalogs, notices, gate baselines, ledger counters, bilingual READMEs, the architecture extension-point row, and the UI snapshots follow the deletion.

The `todos` and `todosLatest` projections stay with `dsh-tool-todo`: they belong to the todo tool's model-visible contract, and removing a projection column would change the reader surface that the two SDKs and Remote clients consume. The persisted canvas file `<DSH home>/synapse/workspaces.json` stays on disk; this change deletes no user data.

The superseded feature notes `2026-09-02-cross-session-todo-board` and `2026-08-22-synapse-port-to-workspace-packages` move to `archived/feature/`. The upgrade guide `docs/upgrade-guide/v0.3.0-alpha.1/remove-todo-board-and-session-map/` states the external migration.

## Alternatives considered

- **Delete only the three composition rows** — the surfaces disappear while three packages keep compiling, publishing, and entering every generated catalog.
- **Keep the board and drop only the session map** — the board's only consumer of `todosLatest` is the package itself; retiring one surface does not reduce the other's cost.
- **Retire the `todosLatest` projection with the board** — it is a session projection column read through the session list, not board-private state; deleting it changes a wire-visible reader surface for no product gain.

## Consequences

- No `conversation.view` `board` entry, no `/synapse` page or API, no canvas projection store, and no 对话/会话地图 switch in either product surface.
- A profile or overlay that still inserts one of the three module names fails at load; the upgrade guide carries the migration.
- Upstream syncs that reintroduce a package need an explicit fork decision to keep or re-delete it.
