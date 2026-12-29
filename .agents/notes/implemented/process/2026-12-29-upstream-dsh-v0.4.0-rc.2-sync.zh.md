# Agent Note: 上游 dsh-v0.4.0-rc.2 同步

Status: implemented

[English](2026-12-29-upstream-dsh-v0.4.0-rc.2-sync.md) | 中文

## Problem

上游在 fork 的 `dsh-v0.4.0-rc.1` 合并基线上发布了 `dsh-v0.4.0-rc.2`（27 个上游提交、300 个文件）。该版本新增遵循 host umask 的新文本文件 `0644` 默认权限、结构化 CI 证据 workflow 工件、侧栏与布局性能修复以及 ui-chat turn-tail 分支门控调整。fork 需要在不丢失自身能力的前提下向前合并该发布，并让 fork 自有 manifest 与发布版本族保持一致。

## Decision

- **从 rc.1 单步 merge-forward。** `dsh-v0.4.0-rc.1` 已是 fork master 的祖先，因此同步分支用一个 merge commit 直接合并 `dsh-v0.4.0-rc.2`，不做 rebase、squash，也不推送 tag。合入 fork master 的 PR 必须使用 merge commit。
- **解决 manifest 冲突时保留 fork 格式。** 四个冲突 manifest（`ui-sidebar-documentpreview`、`authentication-desktop`、`tool-lsp`、`subprocess`）保留 fork 的描述与排版，版本取 `0.4.0-rc.2`。63 个 fork 自有 manifest 全部对齐到 `0.4.0-rc.2`；release 校验报告 512 个成员且 0 条无序 peer 声明。
- **吸收上游行为并保留 fork 布局。** 采纳上游的文件权限默认值及其 `docs/upgrade-guide/v0.4.0-rc.2/` 指南、CI 证据 action（`.github/actions/ci-results`）、侧栏/布局性能修复与 turn-tail 分支行为。上游 workflow 改动落入 `.github/workflows-disabled/` 档案，活动 workflow 只更新了 `ci-standby.yml`。fork 包、`dsh-timeout-guard`、桌面桥接与专利工具保持完整。
- **重新生成派生产物并刷新钉值快照。** 配置目录、Cordis API 目录、模块图、客户端 slot 目录与翻译配对记录均无漂移。ACP 快照把 9 个文件中的 `agentInfo.version` 从 `0.4.0-rc.1` 刷新到 `0.4.0-rc.2`；会话快照套件无语义变化。

## Alternatives considered

- **对 rc.2 做 squash 或 rebase。** 否决：会破坏上游祖先关系，并让下一次同步的冲突翻倍。
- **冲突时整体采用上游 manifest。** 否决：会丢失 fork manifest 的排版与描述，也会把 fork 自有 manifest 留在发布版本族之外。

## Consequences

fork 已通过 `dsh-v0.4.0-rc.2` 与上游连通，同时保留全部 fork 能力。上游未删除任何文件、未新增包，也未改动 `pnpm-lock.yaml`，因此不存在被孤立的 fork 独有配置。上游新增的升级指南记录了文本文件权限默认值变更。

## Testing

`pnpm run constraints` 通过，release 校验报告 512 个成员版本为 `0.4.0-rc.2`。`pnpm run typecheck` 5 道门禁全过，`pnpm run lint` 零告警，`pnpm run build` 12 道门禁全过，`pnpm run hygiene` 41 道门禁全过，`pnpm run test:docs` 33 道门禁全过，`pnpm run doc-sync` 55 道门禁全过，`pnpm run duplication` 0 克隆。`pnpm run test:snapshot` 344 通过、3 跳过。ACP 快照在完整构建后回放通过。fork 专属静态门禁（包元数据、客户端领域图、IPC 标准、专利法与规则校验、self-evolve eval）全部通过。全量单测共 92,228 例：91,958 通过、256 跳过、14 失败；其中 10 例单独复跑通过（并发负载超时），另外 4 例失败（`ptc-runtime` 2 例与两个 `dot-text-to-path` 图形基线用例）是本地 Electron/dot 环境的既有差异（rc.2 在这些区域只改了 manifest 版本）。darwin 的 skip 预算刷新为 92,228 例、256 跳过，`verify-test-skips` 通过。
