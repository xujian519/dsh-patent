# Agent Note: 上游 dsh-v0.3.0-rc.5 同步

Status: implemented

[English](2026-12-23-upstream-dsh-v0.3.0-rc.5-sync.md) | 中文

## Problem

上游于 2026-12-23 发布 `dsh-v0.3.0-rc.5`，相对 fork 的 `dsh-v0.3.0-rc.4` 基线包含 7 个提交、472 个变更文件。除发布版本号外，该版本让 pwsh 工具在执行时接受省略的展示用 `description`，同时保持模型 schema 严格；把 Web 终端卡片的一次性调用识别扩展到带记录 cwd 的 pwsh 结果；并让超时后继续作为后台任务运行的前台 shell 结果在终端卡片中保持通用展示。

## Decision

- **从 rc.4 合并基线做一次前向合并。** 合并基线正好是 `dsh-v0.3.0-rc.4` 标签，一次合并即可保持上游祖先可达，无需 squash 或二次补救合并。
- **17 个冲突通过保留 fork 侧 manifest 并重新生成翻译哈希解决。** 15 份包 manifest 保留 fork 名称、描述与格式，仅把版本改为 `0.3.0-rc.5`；两份 README 记录（`ui-tool`、`webworker-runtime`）在 README 正文自动合并后用 `verify-translation-pairing --write` 重新配对。
- **把剩余 55 份 `0.3.0-rc.4` manifest 升到 `0.3.0-rc.5`。** 工作区约束要求每份工作区 manifest 与根版本一致；升版后锁文件不变。这 55 份包含 15 份冲突 manifest。
- **刷新 9 份 ACP 握手快照。** 其钉住的 `agentInfo.version` 升到 `0.3.0-rc.5`。
- **让新增的 `pwsh-omitted-description` fixture 适配已退役的 workflow 工具。** fork master 已在上游 PR #10511 中移除 workflow 工具，因此去掉 rc.5 发布 fixture 中的 `tool:workflow` 系统段，并保持后续段索引连续。
- **不在同步里处理 master 既有门禁失败。** `verify-tool-catalog`、`verify-plugin-packages` 与 `verify-repository-references` 在本次合并前的 fork master 上即失败，本次保持不变。

## Alternatives considered

- **把上游发布 squash 或 rebase 到 fork master。** 否决：squash 会破坏上游合并基线，使下一次发布被迫补做历史合并。
- **手工修改两份 README `.i18n.yaml` 记录。** 否决：合并后的 README 正文已同时包含上游与 fork 的改动，配对哈希必须按合并后的内容重新计算。

## Consequences

fork 跟进到 `dsh-v0.3.0-rc.5`，上游历史保持连通。上游发布不影响任何专利运行时代码；pwsh 接受省略参数的修复与无状态 shell 卡片行为通过共享包进入 fork。

## Testing

`pnpm run constraints` 通过，所有工作区项目版本对齐。`pnpm run typecheck` 5 道门禁全过。`pnpm run build` 11 道门禁全过。`pnpm run hygiene` 38 道门禁全过。`pnpm run lint` 零告警。`pnpm run duplication` 0 克隆。`pnpm run test:snapshot` 回放 360 通过、3 跳过；`pwsh` 平台场景在本机缺少 PowerShell 时跳过，修复 fixture 后 `pwsh-omitted-description` 在临时 `pwsh` 探针 shim 下通过 lib 模式回放。pwsh、bash、terminal-card 与 webworker fixture 定向用例 1045/1053 通过（8 跳过）。`pnpm run test:docs` 31 道门禁过 30 道；`pnpm run doc-sync` 53 道门禁过 50 道。失败项即上文列出的三个 master 既有问题；`verify-repository-references` 仅因工作区既有的未跟踪 `deliverables/` 与 `review-inputs/` 文件而失败。
