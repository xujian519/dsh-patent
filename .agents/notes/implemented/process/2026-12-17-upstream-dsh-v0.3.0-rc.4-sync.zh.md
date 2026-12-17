# Agent Note: 上游 dsh-v0.3.0-rc.4 同步

Status: implemented

[English](2026-12-17-upstream-dsh-v0.3.0-rc.4-sync.md) | 中文

## Problem

上游于 2026-12-17 发布 `dsh-v0.3.0-rc.4`，相对 fork 的 `dsh-v0.3.0-rc.3` 基线包含 4 个提交、462 个变更文件。除发布版本号外，该版本把 bash 工具的可选运行时描述回移到 0.3.0 线，并更新终端卡片模型，使其根据记录的 cwd 元数据识别一次性 bash 调用。

## Decision

- **从 rc.3 合并基线做一次前向合并。** 合并基线正好是 `dsh-v0.3.0-rc.3` 标签，一次合并即可保持上游祖先可达，无需 squash 或二次补救合并。
- **6 个冲突保留 fork 侧格式与描述，同时采用 rc.4 版本号。** 6 份包 manifest 保留 fork 描述与多行 `publishConfig`、仅把版本改为 `0.3.0-rc.4`。
- **恢复 `raw-tool-call.ts` 中 `ParsedToolCall` 的导出。** fork 早先的文件内导出清理移除了该导出，而上游终端卡片模型现在导入该类型；恢复导出即可解决客户端编译失败，行为不变。
- **把 52 份 fork 自有 manifest 升到 `0.3.0-rc.4`。** 工作区约束要求每份 manifest 与根版本一致；升版后锁文件不变。
- **重新生成测试基线，不手工改状态。** 9 份 ACP 握手快照刷新钉住的 `agentInfo.version`。
- **不在同步里处理 master 既有门禁失败。** `verify-export-jsdoc`、`verify-package-paths` 与 `verify-client-catalog` 在本次合并前的 fork master 上即失败，本次保持不变。

## Alternatives considered

- **把上游发布 squash 或 rebase 到 fork master。** 否决：squash 会破坏上游合并基线，使下一次发布被迫补做历史合并。
- **在终端卡片模型里重复声明解析后的工具调用结构。** 否决：恢复单一导出类型即可让所有卡片模型共享同一份声明。

## Consequences

fork 跟进到 `dsh-v0.3.0-rc.4`，上游历史保持连通。上游发布不影响任何专利运行时代码。

## Testing

`pnpm run constraints` 通过，531 个工作区项目版本对齐。`pnpm run typecheck` 5 道门禁全过。`pnpm run build` 11 道门禁全过。`pnpm run hygiene` 38 道门禁全过。`pnpm run lint` 零告警。`pnpm run duplication` 0 克隆。`pnpm run test:docs` 31 道门禁全过。刷新 9 份 ACP 握手快照后 `pnpm run test:snapshot` 回放 354 通过、2 跳过。bash 工具与终端卡片定向用例 206/206 通过。`pnpm run doc-sync` 54 道门禁过 51 道，3 个失败就是上文列出的既有失败。
