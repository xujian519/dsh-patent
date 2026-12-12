---
kind: upgrade-guide
description: "Removes the published todo-board and Synapse session-map packages and their cordis rows from this fork."
---

# Todo board and session map removed

English | [中文](guide.zh.md)

## Change

This fork no longer ships three packages: `@deepseek-ai/dsh-client-ui-todo-board` (the `Board` conversation view tab), `@deepseek-ai/dsh-client-synapse` (the 对话/会话地图 switch in the conversation header), and `@deepseek-ai/dsh-host-synapse` (the `/synapse` canvas page, its `/synapse/api` routes, and the committed-session projection store). Profiles and overlays that insert any of these module names fail at load. The Web and Desktop compositions lose the `ui-todo-board`, `synapse-client`, and `synapse` rows.

The `todos` and `todosLatest` session projections stay: `dsh-tool-todo` still owns them, and `todo_write` behaves as before. A canvas file written by an earlier release stays on disk at `<DSH home>/synapse/workspaces.json` (by default `~/.dsh/synapse/workspaces.json`); nothing reads or rewrites it after this change, so delete it yourself when you no longer need the canvas state.

## Migration

1. Search every `cordis.yml`, overlay, and patch for `id: synapse`, `id: synapse-client`, or `id: ui-todo-board` and delete those rows.
2. Remove `@deepseek-ai/dsh-host-synapse`, `@deepseek-ai/dsh-client-synapse`, and `@deepseek-ai/dsh-client-ui-todo-board` from any `package.json` `dependencies` / `devDependencies` and reinstall.
3. Drop TypeScript imports of those three packages. A cross-session board belongs in a plugin that reads the `todosLatest` session projection column; a session map belongs in a plugin that mounts its own host route.
4. Confirm with `pnpm dsh web` (or the Desktop app): the process boots without a missing-plugin error, the conversation header carries no 对话/会话地图 switch, and the view ring offers no `Board` tab.
