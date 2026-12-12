---
kind: upgrade-guide
description: "本 fork 移除已发布的待办看板与 Synapse 会话地图三个包及其 cordis 行。"
---

# 待办看板与会话地图已移除

[English](guide.md) | 中文

## 变更

本 fork 不再发布三个包：`@deepseek-ai/dsh-client-ui-todo-board`（会话视图里的 `Board` 标签页）、`@deepseek-ai/dsh-client-synapse`（会话头部的「对话 / 会话地图」切换）、`@deepseek-ai/dsh-host-synapse`（`/synapse` 画布页面、`/synapse/api` 路由与已提交会话的投影存储）。仍插入这些模块名的 profile 与 overlay 会在加载时失败。Web 与桌面组合不再含 `ui-todo-board`、`synapse-client`、`synapse` 三行。

`todos` 与 `todosLatest` 两个会话投影保留：它们仍由 `dsh-tool-todo` 拥有，`todo_write` 行为不变。旧版本写下的画布文件留在 `<DSH 主目录>/synapse/workspaces.json`（默认 `~/.dsh/synapse/workspaces.json`）；本次变更之后没有代码再读取或改写它，不再需要画布状态时请自行删除。

## 迁移

1. 在全部 `cordis.yml`、overlay 与 patch 中搜索 `id: synapse`、`id: synapse-client`、`id: ui-todo-board`，删除对应行。
2. 从任意 `package.json` 的 `dependencies` / `devDependencies` 去掉 `@deepseek-ai/dsh-host-synapse`、`@deepseek-ai/dsh-client-synapse`、`@deepseek-ai/dsh-client-ui-todo-board` 并重新安装。
3. 删除对这三个包的 TypeScript 导入。跨会话看板改由读取 `todosLatest` 投影列的插件承担；会话地图改由自带宿主路由的插件承担。
4. 用 `pnpm dsh web`（或桌面 app）确认：进程无缺插件报错启动，会话头部没有「对话 / 会话地图」切换，视图环里没有 `Board` 标签页。
