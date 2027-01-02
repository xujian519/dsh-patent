---
kind: upgrade-guide
description: "patent_teams_add_member 只登记成员而不 spawn；子代理在其首个就绪任务或消息到达时启动，并以该工作作为首条 prompt。新增 lazyMemberStart 键可恢复即加即启。"
---

# Patent team 成员在其首个工作项上懒启动

[English](guide.md) | 中文

## 变更

此前 `patent_teams_add_member` 立即 spawn 成员的子会话，每个成员在任何工作存在之前都会烧掉一轮空转的 welcome，且 `member-added` 会话事件立即携带真实会话 id。

现在成员以空会话 id 登记：在调度器第一次为该成员拿到就绪任务或未投递邮箱消息之前不存在子会话，这份工作的文本就是子会话的首条 prompt（取代 welcome）。`member-added` 会话事件推迟到首次 spawn，已登记未启动的成员不会出现在会话事件投影中；`patent_teams_status` 以 `activity: 'unspawned'` 展示它。`patent_teams_add_member` 返回 `member_id: ''`，其结果文本会说明成员将在首个工作项上启动。`patent_teams_remove_member` 与 `patent_teams_delete` 处理未启动成员时不中断、不退役任何会话。在 `patent-teams` 配置行将新键 `lazyMemberStart` 设为 `false` 可恢复即加即启。

用 `patent_teams_add_member` 返回的 `member_id` 打开成员会话的队长、断言 welcome 轮或即时 `member-added` 的脚本、以及按会话事件统计成员的 Web 团队视图会受到影响。

## 迁移

1. 更新把 `patent_teams_add_member` 的 `member_id` 当会话 id 使用的调用方：`''` 表示未启动，派发后改经 `patent_teams_status` 按成员名解析。
2. 若部署必须保持即加即启，在 `cordis.yml` 或预设补丁的 `patent-teams` 行设置 `lazyMemberStart: false`。
3. 按下述方式确认：添加一个没有就绪任务的成员后，`patent_teams_status` 报告其 `activity: 'unspawned'`，子代理列表中无其子会话；为它创建就绪任务后子会话启动，且首条回合内容即任务指派。
