# Agent Note: 上游 dsh-v0.4.0-alpha.3 与 rc.1 同步

Status: implemented

[English](2026-12-27-upstream-dsh-v0.4.0-rc.1-sync.md) | 中文

## Problem

上游在 fork 的 `dsh-v0.4.0-alpha.1` 合并基线之后发布了 `dsh-v0.4.0-alpha.3` 与 `dsh-v0.4.0-rc.1`，而被跳过的 `dsh-v0.4.0-alpha.2` 发布仍未合并。直接取最新发布会把 alpha.2 排除在发布历史之外；覆盖共享包则会丢失 fork 在工作区文件、Typert 分析、桌面打包、文档与视频预览以及专利工具中的能力。合并后的客户端依赖图还暴露出 fork 客户端对 Host Cordis Context 声明的直接导入，需要改走共享的类型安全子路径。

## Decision

- **按顺序合并每一个被跳过的发布。** fork 在同步分支上以独立 merge commit 依次合并 `dsh-v0.4.0-alpha.2`、`dsh-v0.4.0-alpha.3` 与 `dsh-v0.4.0-rc.1`，不做 rebase、squash，也不推送 tag；合入 fork master 的最终 PR 必须使用 merge commit。
- **吸收上游接口并保留 fork 行为。** `workspace-files` 采纳 `WorkspaceLocation` 与 `WorkspaceFileScope`，同时保留 fork 的 `writeBytes`、按 host 限定授权以及仅在本地发送的 `fs/observed` 事件。Typert 采用上游 `compiler/analyzer.ts` 与 `source/*` 模块，删除 fork 重复的根分析器模块，并通过导出辅助函数保留 fork 调用身份校验。测试调用方从已删除的 `AgentLoop.create` 迁移到 `createTestAgent`；桌面 CUA 辅助脚本保留 fork 的发布版到开发版应用回退。
- **协调 alpha.3 与 rc.1 的客户端改动。** fork 的文档预览、视频工作台、ui-tool 文件 host 注入与对话布局保持完整，同时采纳上游的位置与引用类型。欢迎文案沿用 `DSH Patent` 品牌，并采用上游去掉版本号的措辞。63 个 fork 自有 manifest 与上游 manifest 全部对齐到 `0.4.0-rc.1`；目录、模块图与翻译配对记录重新生成。
- **让客户端导入经过客户端安全接口。** 客户端与一致性测试按需经 `/types`、`/src/brand.ts` 与 `/src/types.ts` 导入 `ToolCallId`、`LlmAttemptId` 及会话判定；`HarnessError` 来自 `@deepseek-ai/dsh-error`。`patent-case` 把索引快照类型移入客户端安全的 `/types` 模块；`video-mode` 把项目文法与存储文件名抽到 `grammar.ts`。必须保留的 fork 错误与 Markdown 节奏选择器在本地添加门禁例外说明。
- **只保留有语义变化的快照。** 刷新仅更新 ACP agent 版本、`subagent_fork` 工具 schema 描述与图片附件 `coordinateSpace`；27 份差异只含时间、耗时或创建时间噪音的文件已回退。

## Alternatives considered

- **只取最新发布或在其上 rebase。** 否决：跳过 alpha.2 会破坏发布祖先关系，让下一次同步面对断开的合并基线。
- **解决冲突时整体采用上游文件。** 否决：会移除 fork 的工作区写入、分析器身份校验、桌面辅助脚本、文档与视频预览以及专利行为。
- **刷新并提交全部生成快照。** 否决：纯计时快照杂讯不会改变行为，只会制造无关差异。

## Consequences

fork 已通过 `dsh-v0.4.0-rc.1` 与上游连通并保留自身能力。fork 自有与上游 manifest 使用同一发布版本，客户端代码不再把 Host Cordis Context 声明拉入客户端依赖图，重复出现的门禁例外在本地记录 fork 的有意行为。上游 `docs/upgrade-guide/v0.4.0-alpha.2/` 与 `docs/upgrade-guide/v0.4.0-alpha.3/` 指南覆盖已发布的破坏性变更。

## Testing

`pnpm run typecheck` 5 道门禁全过，`pnpm run lint` 零告警，`pnpm run build` 12 道门禁全过，`pnpm run hygiene` 40 道门禁全过，`pnpm run test:docs` 33 道门禁全过，`pnpm run duplication` 0 克隆，`pnpm run test:snapshot` 341 通过、3 跳过。聚焦受影响测试 969 通过；两条 5 秒超时用例单独复跑通过，一条 patent-writing 托管路径断言仅存在 macOS `/var` 到 `/private/var` 的规范化差异。ACP 快照在完整构建后回放通过。
