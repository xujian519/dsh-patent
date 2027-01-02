---
kind: upgrade-guide
description: "patent-teams 插件在挂载时对持久化团队做冷恢复对账：清除死改派标记，被清理的团队在队长恢复时触发一次派发；新增 autoReconcileOnMount 键可关闭该行为。"
---

# Patent teams 在挂载时对账冷恢复遗留状态

[English](guide.md) | 中文

## 变更

此前，一个进程在改派中途死掉后持久化的 `reassigning` 标记会让任务永远无法被调度，直到队长恰好对该任务调用 `patent_teams_reassign_task`；重启后 open 任务也不会自行恢复，直到队长创建任务、发送消息或触发其他改动。`patent_teams_status` 与 `patent_teams_wait` 在任何情况下都保持只读。

现在，`patent-teams` 插件挂载时会对绝对 `stateDir` 下的全部持久化团队扫描一次：本进程未跟踪其 handoff id 的 `reassigning` 标记被清除，任务恢复为可派发的 `pending`（保留仍存在成员的定向指派）；已被移除成员认领的 open 任务退回公共池。每个被清理的团队会被登记，其队长在新进程中的首次上线会再跑一次对账并触发调度。本进程仍在进行的 handoff 与归档团队绝不触碰。相对 `stateDir` 的部署因挂载时无 workspace 而保持原行为。

依赖「死改派保持冻结、等队长手动处理」的队长与运维会观察到变化；进程内新建的团队不受影响。

## 迁移

1. 在 `cordis.yml` 或预设补丁的 `patent-teams` 行中确认新键：`autoReconcileOnMount` 默认为 `true`。仅当部署必须让死改派保持冻结、等队长介入时才设为 `false`。
2. 升级后用同一状态根重启一次 `dsh`。读取团队确认对账已生效：`patent_teams_status` 的 `lifecycle_warnings` 不再列出死改派，恢复的 `pending` 任务无需队长做任何改动即派发给空闲成员。
