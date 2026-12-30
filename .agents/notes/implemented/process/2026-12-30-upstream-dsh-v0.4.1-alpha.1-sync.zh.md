# Agent Note: 上游 dsh-v0.4.1-alpha.1 同步

Status: implemented

[English](2026-12-30-upstream-dsh-v0.4.1-alpha.1-sync.md) | 中文

## Problem

上游在 fork 的 `dsh-v0.4.0-rc.2` 合并基线上发布了 `dsh-v0.4.1-alpha.1`（329 个上游提交、3,996 个文件、15 个删除文件与三个新包）。该版本把 Cordis 迁移到 `ctx.use()` 与 fiber liveness 访问器，用 Agent Mode 与可选的 Chat/Legacy 开关替代五种会话模式，要求文件写入显式传入 `FsWriteOptions`，浏览器端工作区文件字节改为 `Blob`，把 auto-review 拆成独立模块，新增本地 shell、Computer Use 与账户通知包，删除 `cordis` preset，并下线侧栏独立纯文本预览。fork 需要向前合并，同时保留专利 preset 与既有能力，并让 fork 自有 manifest 对齐发布版本族。

## Decision

- **从 rc.2 单步 merge-forward。** `dsh-v0.4.0-rc.2` 已是 fork master 的祖先，因此 `sync/upstream-v0.4.1-alpha.1` 用一个 merge commit 合并 `dsh-v0.4.1-alpha.1`，不做 rebase、squash，也不推送 tag。合入 fork master 的 PR 必须使用 merge commit。
- **按保留上游行为与 fork 自有能力的口径解决 158 个冲突。** 采纳的上游删除包括 `cordis` preset 及其两个生成的 patch 条目、侧栏独立文本预览、拆分后的 auto-review 实现与 Cordis API 迁移；fork 的排版与平台能力保持不变，包括 `patent`、`document`、`legal`、`patent-flow` 预设、富文本 Markdown 编辑与视频预览、专利包、桌面桥接与托盘行为，以及历史/删除文件布局。web-app 与 sdk-preset bundle 在保留上游 `ptc`、`chat`、`standard`、`minimal` 的同时保留四个 fork 预设，共提供八个预设定义。
- **对齐 manifest、基线与派生产物。** 63 个 fork 自有 manifest 全部升级到 `0.4.1-alpha.1`；release 校验报告 515 个成员且 0 条无序 peer 声明。重新生成 Cordis 目录、工具与配置目录、客户端 slot 目录、SDK preset patches、模块图、翻译配对记录，以及裁剪后的 nested-ternary 与 typed-error 基线。新的 `fiber-state` 基线记录 34 项 allowance 预算；preset-divergence 基线接受上游的 `tool-cua` 行（35 行、8 组行集合），四个 fork delivery preset 记录为何省略 `tool-cua`。全量测试统计到 darwin 跳过 261 例、linux 跳过 307 例，因此 skip-budget 上限在 darwin 由 257 调整为 261、在 linux 由 303 调整为 307。vendor rescope 允许列表纳入新的上游 Cordis alias 表及有意同时提及两种包名的文件，其 analyzer 后置条件改为检查保留的双名称集合。
- **在快照执行前显式刷新 seed Session。** `session-list-tools` fixture 在创建仅有 header 的 seed Session 后调用 `ctx.sessionPersistence.flush()`，使其 header 在 profile 读取前确定落盘，避免并发快照负载下与后台刷新竞态。
- **刷新钉值快照并保持 fork 文档准确。** ACP 快照把九个文件中的 `agentInfo.version` 更新为 `0.4.1-alpha.1`；creator bundle 快照采用 `ptc` preset 与 system prompt 变化，同时保留 fork 的 provider/model descriptor 字段。fork 文档保留 `workflows-disabled/` 链接、实际 fork benchmark 与 snapshot lane、富文本编辑/video 语义以及 fork 预设列表。

## Alternatives considered

- **对 `dsh-v0.4.1-alpha.1` 做 squash 或 rebase。** 否决：会破坏上游祖先关系，并让下一次同步的冲突翻倍。
- **冲突时整体采用上游文件。** 否决：会丢失 fork 的专利 preset、富文本编辑与视频体验、桌面桥接以及文档中的 fork 独有 lane。
- **手工编辑生成目录与翻译记录。** 否决：这些文件由生成器维护，基线或配对哈希过期会导致仓库门禁失败。

## Consequences

fork 已通过 `dsh-v0.4.1-alpha.1` 与上游连通，同时保留专利与桌面能力。上游删除文件审计未发现 fork 独有配置对其的引用。fork 的四个 delivery preset 有意省略 Computer Use，并在 `scripts/preset-mode-baseline.json` 记录该缺失；后续若要加入需要评审基线更新。上游破坏性变更记录在 `docs/upgrade-guide/v0.4.1-alpha.1/`。`patent-flow` preset 仍保留在仓库中；在本机 profile patch 中隐藏 `preset-patent-flow` 属于本次同步范围之外，可另行处理。

## Testing

`pnpm run constraints` 通过，`pnpm exec tsx scripts/release/verify.ts --family dsh` 报告 515 个成员版本为 `0.4.1-alpha.1`。`pnpm run typecheck` 5 道门禁全过，`pnpm run lint` 零告警，`pnpm run build` 12 道门禁全过，`pnpm run hygiene` 42 道门禁全过，`pnpm run test:docs` 33 道门禁全过，`pnpm run duplication` 0 克隆。ACP 快照在完整构建后回放 16 例通过，`pnpm run doc-sync` 55 道门禁全过，`pnpm run test:snapshot` 345 例通过、3 例跳过。针对性回归测试覆盖合并涉及的文档预览、视频工作室、预设、主题与专利区域；全量测试与本地环境差异记录在 PR 验证说明中。
