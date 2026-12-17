# Agent Note: 上游 dsh-v0.3.0-rc.3 同步

Status: implemented

[English](2026-12-17-upstream-dsh-v0.3.0-rc.3-sync.md) | 中文

## Problem

上游于 2026-12-16 发布 `dsh-v0.3.0-rc.3`，相对 fork 的 `dsh-v0.3.0-rc.2` 基线包含 98 个提交、713 个变更文件。该版本默认启用 Computer Use 插件，新增虚拟指针预览与 app-cast 叠层 seam，并修复聊天模式工具选择与 Windows/macOS 的 CUA 截图行为。

fork 上还有开放中的 PR #1215（正式摘要附图字号门禁），它与本次发布共用 `docs/config-catalog.md`。等待该 PR 会把同步卡在其人工打印样张评审上，而它与上游改动的交集只落在一个生成文件上，该文件的冲突在 fork master 与上游标签之间本来就存在。

## Decision

- **从 rc.2 合并基线做一次前向合并。** 合并基线正好是 `dsh-v0.3.0-rc.2` 标签，一次合并即可保持上游祖先可达，无需 squash 或二次补救合并。
- **15 个冲突保留 fork 侧格式与描述，同时采用 rc.3 版本号。** 7 份包 manifest 保留 fork 描述与多行 `publishConfig`、仅把版本改为 `0.3.0-rc.3`；`sdk-preset` 同时保留 `dsh-working-directory-context` 与 `dsh-writing-patterns`；`tsconfig.base.json` 保留 fork 别名并加入 `dsh-cua-animations/client`；`app-cast/src/client/display.ts` 合并上游 `FrameRx` 导入与 fork 的 `errorMessage` 导入；`api-catalog.ts` 合并两侧生成条目；`docs/config-catalog.md` 及中文配对删除已带配置的 `tool-registry-native` 旧表格行；`pnpm-lock.yaml` 保留两条新增工作区链接。
- **把 52 份 fork 自有 manifest 升到 `0.3.0-rc.3`。** 工作区约束要求每份 manifest 与根版本一致；升版后锁文件不变。
- **重新生成产物与测试基线，不手工改状态。** `docs/capability-seams.md` 与 `packages/bundle/web-app/README.md` 的翻译配对按合并后的段落重录；ACP 握手快照刷新钉住的 `agentInfo.version`；技术债台账记录 `structure.long-functions` 由 242 增至 243，对应上游 `packages/computer-use/cua/src/application-access.ts` 新增的匿名回调。
- **不在同步里处理 master 既有门禁失败。** `verify-export-jsdoc`（修复在 #1215 中待合入）、`verify-package-paths`（历史持久化 note 的过期链接）与 `verify-client-catalog`（富文本编辑器插槽变更后过期）在本次合并前的 fork master 上即失败，本次保持不变。

## Alternatives considered

- **等 #1215 合并后再同步。** 否决：#1215 在等人工打印样张清单，且不触碰 rc.3 改动的专利包，等待只会延后进度，不会减少 15 个文件的冲突面。
- **把上游发布 squash 或 rebase 到 fork master。** 否决：squash 会破坏上游合并基线，使下一次发布被迫补做历史合并。

## Consequences

fork 跟进到 `dsh-v0.3.0-rc.3`，上游历史保持连通。开放中的 PR #1215 需要相对新 master 更新一次分支并重新生成 `docs/config-catalog.md` 解决冲突；上游发布不影响任何专利运行时代码。台账的长函数计数因上游代码增加 1，并已记入结构债裁定段落。

## Testing

`pnpm run constraints` 通过，531 个工作区项目版本对齐。`pnpm run typecheck` 5 道门禁全过。`pnpm run build` 11 道门禁全过。`pnpm run hygiene` 38 道门禁全过。`pnpm run lint` 零告警。`pnpm run duplication` 0 克隆。`pnpm run test:docs` 31 道门禁全过。刷新 9 份 ACP 握手快照后 `pnpm run test:snapshot` 回放 354 通过、2 跳过。全量单测 86,660 例中 86,412 通过；并发负载下有 5 例失败，单独运行均通过（`scripts/report-structure.spec.ts`、`scripts/doc-typecheck.spec.ts`、`scripts/verify-suppression-reasons.spec.ts`，以及去掉 `NoDefaultCurrentDirectoryInExePath` 后的 `packages/subprocess/subprocess-local/tests/spawn-runner.spec.ts`）；`pnpm run verify-test-skips --report /tmp/vitest-report.json` 显示 243 跳过，在 darwin 预算内。`pnpm run doc-sync` 54 道门禁过 51 道，3 个失败就是上文列出的既有失败。Web 快照通过 `video-preset.snapshot.ts` 及 `chat-preset.snapshot.ts` 的两个非浏览器用例；其浏览器用例与既有的 `legal-preset.e2e.ts` 组合 golden 因本机缺少 Playwright Chromium 与已知 golden 漂移未能本地运行。
