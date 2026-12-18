# Agent Note: 上游 master (2026-12-18) 同步

Status: implemented

[English](2026-12-18-upstream-master-sync.md) | 中文

## Problem

fork 的 `master` 已同步 `dsh-v0.3.0-rc.4` 并承载专利改动，而 `upstream/master` 在此期间前进了 258 个提交：rc.4 发布同步、移除 workflow 与 Ralph 工具（#10511）、Host/Client 编译器拆分（#10674）、allowed-hosts 与远程工作区、插件管理器改版以及模块注释精简。合并 `upstream/master` 需要把上述变化与 fork 自有的包、预设和桌面壳改动合在一起。

## Decision

- **接受上游删除 workflow 与 Ralph 包。** `dsh-workflow`、`workflow-ptc`、`tool-workflow`、`tool-ralph`、`ui-workflow-run` 与 `ralph-bundle` 保持删除；预设、组合、清单、脚本与生成目录中的引用一并清理。专利 `patent_workflow_run` 管线是独立的专利能力，继续保留。
- **扁平化 fork 预设的 `delegation` 组并加入 `progress-updates`。** 专利、法律、文档与 patent-flow 预设改用独立的 `tool-subagent-control`、`tool-subagent`、`tool-subagent-fork` 行，与上游预设结构一致；预设差异与模式基线重新记录。
- **保留 `self-evolve-basic` 的可选 L3 workflow smoke 接入。** 用本地最小 `workflowEngine` 声明替代已删除的工作流包，并登记 Cordis 目录豁免；没有引擎挂载时 smoke 仍返回 null。
- **合并桌面壳改动。** 保留 fork 的菜单/托盘本地化、bridge 托盘初始化与纯函数托盘辅助，同时采用上游 Linux AppImage、托盘、caption 与关闭行为。
- **合并 `EmptyHero` 的状态与插槽。** 按 Session 轮换标题与冷启动仅显示标志的状态保留，并接入上游 standalone headline 插槽。
- **生成物按生成物处理。** 目录、基线、双语配对记录与快照全部重新生成或重录，不手工合并；双方都改过注释的文件保留上游精简后的模块注释。

## Alternatives considered

- **保留 fork 的通用 workflow 插件以免改预设。** 否决：保留上游已删除的包会与其退役 Session 事件、编译器拆分和刷新后的夹具冲突。
- **保留 fork 的 `delegation` 组。** 否决：上游已把委派拆为独立行，预设差异与模式基线门禁要求各预设使用同一种结构。

## Consequences

fork `master` 并入 `upstream/master`（PR #10732 的 release rc.4 同步），上游历史保持连通。所有发货组合不再包含通用 workflow 与 Ralph 工具；专利与文档预设保留 `patent_workflow_run` 并获得 progress-updates 提示。`verify-export-jsdoc` 与 `verify-package-paths` 仍因 fork 合并前已有的发现而失败，与本次合并无关。

## Testing

`pnpm run typecheck` 通过 5 项门禁；`pnpm run build` 通过 11 项；`pnpm run hygiene` 通过 38 项；`pnpm run lint` 与 `pnpm run duplication` 无发现；`pnpm run test:docs` 通过 31 项；`pnpm run constraints` 通过。会话快照刷新后回放通过 355 个测试、2 个跳过；受影响的 13 个 Web 快照测试文件在刷新模式下通过（55 通过、2 跳过）。桌面、预设、插件管理器、self-evolve 与脚本的定向套件通过。`pnpm run doc-sync` 通过 51 项、失败 2 项；两项失败与合并前 fork `master` 上已有的 `verify-export-jsdoc` 与 `verify-package-paths` 发现相同。
