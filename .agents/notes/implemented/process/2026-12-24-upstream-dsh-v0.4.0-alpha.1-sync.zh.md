# Agent Note: 上游 dsh-v0.4.0-alpha.1 同步

Status: implemented

[English](2026-12-24-upstream-dsh-v0.4.0-alpha.1-sync.md) | 中文

## Problem

上游于 2026-12-24 发布 `dsh-v0.4.0-alpha.1`。该版本把 Cordis associate 键改为冒号连接的新形式，移除 workflow 与 Ralph 工具，改变子代理 descriptor 接口，升级 pi-ai 到 1.11，并新增 PDF、代码查看器、auxiliary-model、session-environment 与 worktree 等包。fork 在同一批包中维护自己的文档预览、系统提示、llm 准入与子代理能力，直接覆盖会丢失 fork 功能。

## Decision

- **从 fork master 做一次前向合并。** fork master 即合并基线；合并提交保持 `dsh-v0.4.0-alpha.1` 发布祖先可达，不做 squash。
- **解决 152 个冲突时保留 fork 能力并采纳上游接口。** `ui-sidebar-documentpreview` 保留 fork 的 Rich Markdown 编辑器与视频预览，采用上游 PDF.js viewer 与 `ui-code-viewer` 的 CodeMirror 代码预览。`system-prompt` 保留 fork 稳定前缀缓存与 persona，接入上游 `includeHarnessIdentity`、`includeRuntimeContext` 与 `toolOrder`。`llm` 保留 fork 请求准入与 `diagnostic` 路径，同时合并上游 `traceId` 与 `fitOutputCap`。`subagent` 保留 fork 的 `toolFilter` 与 `persona`，移除上游已删除的 `outputSchema` 与 `structured` 字段。
- **适配 fork 自有包以应对上游破坏性变更。** fork 客户端插件改用 `remote:patentWriting` 这类冒号连接服务键；self-evolve 监听器从 `agent/request-error` 迁移到 `agent/request-finish`；CI 保留 fork 的 `workflows-disabled` 布局并适配 workflow 测试。Desktop 保留 fork 品牌、图标、LibreOffice 旁置与打包补丁，同时接入上游 Windows ARM64 目标支持。
- **对齐版本并重新生成派生文件。** fork 自有工作区 manifest 升到 `0.4.0-alpha.1`；目录、持久化 schema、工具与配置目录、i18n 配对记录及快照均重新生成。仅含时间或 `durationMs` 噪声的 26 份快照文件已回退，只保留语义变化。

## Alternatives considered

- **把上游发布 squash 或 rebase 到 fork master。** 否决：这会破坏上游合并基线，并让下一次发布被迫补做历史合并。
- **在重叠包上整体照搬上游实现。** 否决：会移除 fork 用户依赖的 Rich Markdown 编辑器、视频预览、提示前缀缓存、请求准入与子代理过滤能力。

## Consequences

fork 跟进到 `dsh-v0.4.0-alpha.1`，上游历史保持连通。fork 能力通过共享包继续可用，fork 自有包改用新的冒号连接 Cordis 服务键。上游的 `docs/upgrade-guide/v0.4.0-alpha.1` 指南覆盖本次发布的破坏性变更。

## Testing

`pnpm run typecheck` 5 道门禁全过，`pnpm run build` 11 道门禁全过，`pnpm run hygiene` 39 道门禁全过，`pnpm run test:docs` 31 道门禁全过，`pnpm run lint` 零告警，`pnpm run duplication` 0 克隆，`pnpm run constraints` 通过，`pnpm install --frozen-lockfile` 成功，`pnpm run test:snapshot` 363 通过、3 跳过。最后一轮全量 `pnpm run test` 报 43 个失败，全部来自本机 Spotlight 高 CPU 负载下的 FreeCAD 真实渲染子进程与 5 秒超时用例；受影响用例单独复跑可通过。Web 快照回放在本地通过（11 个文件、32 个用例），Patent teams panel 场景通过（3 个用例）；浏览器 e2e 入口 `document-preview.e2e.ts` 与 WebKit 车道留待后续验证。
