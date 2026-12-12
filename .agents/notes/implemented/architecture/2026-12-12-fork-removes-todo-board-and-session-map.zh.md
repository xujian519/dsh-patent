# Agent Note：本 fork 移除待办看板与 Synapse 会话地图

Status: implemented

[English](2026-12-12-fork-removes-todo-board-and-session-map.md) | 中文

## 问题

本 fork 的产品组合里有两个几乎没人用的 Web 面：按 `todosLatest` 投影聚合各会话待办的 `Board` 标签页，以及在会话头部弹出 Synapse 画布的「对话 / 会话地图」切换。它们一共由三个包承担，69 个文件、约 9000 行：`@deepseek-ai/dsh-client-ui-todo-board`、`@deepseek-ai/dsh-client-synapse`、`@deepseek-ai/dsh-host-synapse`。两个面都挂在 `packages/bundle/web-app` 上，桌面 app 原样挂载同一组合，因此每次构建、每个目录条目、每条单测与 UI 快照都在为它们付费。

## 决策

删除这三个包及 `ui-todo-board`、`synapse-client`、`synapse` 三行。Web 组合与桌面 app 一起失去两个面，不存在第二处删除点。Web patch 与包依赖、tsconfig 别名与编译面引用、生成的 Cordis/config/module 图、客户端插槽目录、包目录、第三方声明、门禁基线、台账计数、双语 README、架构扩展点表与 UI 快照都随删除同步。

`todos` 与 `todosLatest` 投影留在 `dsh-tool-todo`：它们属于 todo 工具的模型可见契约，删一个投影列会改动两个 SDK 与 Remote 客户端读取的面。已落盘的画布文件 `<DSH 主目录>/synapse/workspaces.json` 保留在磁盘；本次变更不删除用户数据。

被推翻的 feature note `2026-09-02-cross-session-todo-board` 与 `2026-08-22-synapse-port-to-workspace-packages` 移入 `archived/feature/`。对外迁移写在 `docs/upgrade-guide/v0.3.0-alpha.1/remove-todo-board-and-session-map/`。

## 备选方案

- **只删三个组合行**：面对用户消失，但三个包继续编译、发布并进入每一份生成目录。
- **只砍会话地图、保留看板**：看板对 `todosLatest` 的唯一消费者就是它自己；退役一个面并不降低另一个面的成本。
- **随看板一起退役 `todosLatest` 投影**：它是经会话列表读取的投影列，不是看板私有状态；删除它会改动线上面可见的读取面，且没有产品收益。

## 后果

- 两个产品面都不再有 `conversation.view` 的 `board` 条目、`/synapse` 页面与 API、画布投影存储，以及「对话 / 会话地图」切换。
- 仍插入这三个模块名的 profile 或 overlay 会在加载时失败；迁移步骤见升级指南。
- 上游同步若把包带回，需要一次明确的 fork 决策来决定保留还是再次删除。
