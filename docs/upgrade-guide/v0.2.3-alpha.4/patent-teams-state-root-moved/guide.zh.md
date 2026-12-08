---
kind: upgrade-guide
description: "PatentTeams 的团队状态默认根移到 `<DSH_HOME>/patent-teams`，不再位于队长 workspace。"
---

# PatentTeams 状态根移出 workspace

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-patent-teams` 的 `stateDir` 默认值不再指向队长 workspace 内的目录。空 `stateDir`（新默认）解析为 `<DSH_HOME>/patent-teams`；绝对路径原样使用；相对路径仍按 workspace 解析以兼容旧配置。团队状态因此从 `<workspace>/.patent-teams/<teamId>/` 移到 `<DSH_HOME>/patent-teams/<teamId>/`。

这次移动让 `team.json` 留在 workspace-write 沙箱之外。每个成员都保留 `write`、`edit` 与 `bash`，这些工具只能修改会话 workspace 内的文件；状态根若在其中，成员就能直接改 `team.json`，绕过 attempt 能力、任务状态转换与质量门禁。查找在配置根缺失但发现 `<workspace>/.patent-teams` 时，会在错误里点名旧目录，而不是只报「没有团队」。

`DSH_PERMISSION_MODE=danger-full-access` 会移除沙箱，此防护依赖 workspace-write 默认。

## 迁移

1. 把每个已存在的 `<workspace>/.patent-teams` 目录移到 `<DSH_HOME>/patent-teams`（默认为 `~/.dsh/patent-teams`），保持团队子目录与 `retired-members.json` 原样。
2. 如确需保留旧位置，显式配置 `stateDir: .patent-teams`；这会恢复到 `<workspace>/.patent-teams`，同时放弃沙箱防护。
3. 重新打开队长会话并运行 `patent_teams_status`，确认能在新根下找到团队；查找失败但旧目录仍在时，错误会给出旧路径。
