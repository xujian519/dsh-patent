# Agent Note: hygiene 门禁债务与自由化插件冲突

Status: proposed

[English](2026-08-26-hygiene-gate-debt-and-conflict.md) | 中文

## 问题

`feat/onboarding-rebrand-dsh-patent` 分支上的 pending 改动全部属于自演化家族(`packages/self-evolve/self-evolve-benchmark/` 以及为 `ctx.selfEvolveBenchmark` 重生成的目录/文档产物)。另一窗口报告了本次改动上两组门禁失败,并询问这些是既有债务还是本次引入:`hygiene` 门禁(knip + constraints)与全量 `test:coverage`。

这些失败在修复前必须先分类,因为归属不同。若某项属于另一窗口正在进行的自由化插件工作(dsh-im bundle 设计、external plugin integration、preset 切换),在此修复会撞车;若是无关债务,则可独立修理。

## 提案

本 note 记录根因分析与修复清单,待自由化插件窗口结束后,以一次协同变更统一实施。

### `hygiene` 失败的根因

**constraints — 一条错误,无关债务。** `packages/self-evolve/evaluation` 报 `expected a package here (no package.json found)`。该目录只含 `RUNBOOK.md`/`RUNBOOK.zh.md` — P1-10 离线评估的数据/文档目录,已由 `pnpm-workspace.yaml`(`- '!packages/self-evolve/evaluation'`)刻意排除。但 `scripts/check-workspace-constraints.ts` 的 `checkHierarchyShape()` 遍历 `packages/*/*` 时只跳过 `localArtifactDirs`(`node_modules`),从不读取 `pnpm-workspace.yaml` 里的 `!` 排除 glob,于是把被排除的目录误判为缺 manifest 的包。这是脚本与 workspace 排除规则不同步的债务,与 self-evolve-benchmark 改动无关。

**knip — 两项,归属不同。**

- `@deepseek-ai/dsh-fs`(`packages/memory/openviking` 的 unused devDependency):`src/` 与 `tests/` 均未 import,且 `package.json` 在 `dependencies` 与 `devDependencies` 里都声明了。确属冗余,无关债务;修复是删掉声明。
- `@xmanrui/dsh-im`(`packages/bundle/im` 的 unused dependency)与该包的 knip.json 配置 hints:`packages/bundle/im` 由 HEAD 的 `feat(bundle): integrate @xmanrui/dsh-im` 引入,属自由化插件工作。其 `src/index.ts` 是 `export {}` — 纯 patch 载体的静态包、无运行时 API;`@xmanrui/dsh-im` 只出现在 `cordis.patch.yml`(YAML)、README 与注释里,knip 的静态 TS 分析看不到 YAML 里的 `name:` 引用,于是报 dependency unused。该 bundle 也没有自己的 `knip.json`,落入根 knip.json 的 `packages/*/*` 默认规则,其 `tests/` entry/project pattern 在这个无测试包里匹配不到,同时触发 "Refine entry pattern (no matches)" 与 "Refine project pattern (no matches)" 两条 hints。`self-evolve-app`、`base`、`desktop-app`、`web-app` 等 bundle 已带 `ignoreDependencies: ["@deepseek-ai/.+"]`;`@xmanrui/dsh-im` 是外部包,需要单独的豁免。

### `test:coverage` 失败的根因

覆盖率门禁在 `vitest.config.ts` 用了 `coverage.perFile: true` + `statements/branches/functions/lines: 100`,要求每个 `src` 文件 100% 覆盖。失败包(`web/synapse`、`patent-*`、`self-evolve-basic`、`self-evolve-eval`、`client/ui-agent-preset`、`host/apiproxy`)的 src 树未被完全覆盖,且没进 vitest exclude 清单,于是走 per-file 100% 门禁。代表例:`packages/web/synapse` 有 6 个 `src` 文件对 5 个 spec;`packages/patent/patent-core` 有 75 个 `src` 文件对 10 个 spec。这些源码多为 GUI(`web/synapse`、`ui-agent-preset`、`apiproxy`)或专利资产,与已排除的 client-UI GUI 债务同类,只是还没登记进 `exclude`。这些包在 `master` 已存在,当前工作区未触碰它们,故为 pre-existing。这些包此后已登记进 `vitest.config.ts` 的 `coverage.exclude`;登记买到了什么、没买到什么、专利族仍欠什么,见下方第 3 条。

### 与自由化插件窗口的冲突

两条线共享一窄带文件并在此碰撞:`scripts/gen-cordis-catalog.ts`、`scripts/gen-doc-graphs.ts`、`packages/extensions/cordis-host-runner/src/api-catalog.ts`(生成产物,此处已改过),以及重生成的 `docs/config-catalog.*`、`docs/capability-seams.*`、`docs/subsystems/*`。生成器带字节级复现门禁(`--check`);自由化工作只要新增任何 `ctx.*` 服务或移动服务所属包名,就必须重跑这两个生成器并重写目录文档,落到与本 self-evolve 改动相同的文件上。运行时业务代码则不相交(`app-boot`、`plugin-market`、`agent-presets`、`self-evolve-benchmark` 不重叠)。

## 修复清单

第 1、2 项已于 2026-08-26 随自由化插件窗口闭环落地,第 3 项已于 2026-09-24 落地;`bundle/im` 项仍待办。原始按依赖顺序的清单:

1. `scripts/check-workspace-constraints.ts` — **已实施(2026-08-26)。** `checkHierarchyShape()` 现读取 `pnpm-workspace.yaml` 的 `!` 排除 glob(用 `yaml.load`,同 `scripts/gen-third-party-notices.ts`),跳过被排除的 `packages/self-evolve/evaluation` 树,不再把它误判为缺 manifest 的包。
2. `packages/memory/openviking/package.json` — **已实施(2026-08-26)。** 从 `devDependencies`(knip 标记的那一节)删除冗余的 `@deepseek-ai/dsh-fs`,仅保留 `peerDependencies` 声明。
3. `test:coverage` 失败确认为 pre-existing,本就超出原修复范围:2026-08 走的是「先登记、后评估」路线,而那个被推后的专利族评估已于 2026-09-24 落地,把该族改为逐包登记。**2026-09-24 已实现。**

   登记买到了什么、没买到什么。2026-08 的登记(`vitest.config.ts:222-230`)把家族级 glob `'packages/patent/*/src/**/*.{ts,tsx}'` 加进了 `coverage.exclude`,而**不是** `coverage.thresholds.exclude`。两者差别是实质性的:前者把文件从覆盖率报告中移除,后者只让文件免于 per-file 门禁但仍可见。2026-09-21 对该族的一次插桩运行(`pnpm vitest run --coverage --coverage.reporter=json-summary packages/patent`)产出的 `coverage-summary.json` 共 1627 个条目,来自 `packages/patent/*/src` 者 **0 个**,即该族没有任何覆盖率数字。家族级 glob 还意味着今天新增的 patent 子包无需任何配置改动就落在门禁之外。

   登记时写的理由已过期:上方根因节里的 `patent-core` 75 `src` / 10 spec 现在是全族 286 个 `src` 文件与 214 个 spec,故「GUI and patent-asset code without per-branch specs」已不再描述它。

   仍欠的后续是把家族级 glob 换成按包条目,并逐包判定:补覆盖后删除条目,或保留一条带自身理由与到期条件的显式豁免。2026-09-24 的改动已完成这件事,此后新增的包默认进入测量,除非被显式豁免。6 个包已满足 per-file 100% 门禁并处于测量中:`methodology`(15 个 `src` 文件)、`patent-data`(6)、`patent-document`(9)、`patent-knowledge`(24)、`patent-rule`(9)、`tool-literature`(16)。另 6 个在 2026-09-24 连同实测状态保留豁免:`patent-core`(100 个文件,语句 99.8%)、`patent-tools`(66 个,97.5%)、`patent-workflow`(20 个,99.9%)、`patent-teams`(10 个,99.5%)、`patent-deadline`(9 个,96.7%)、`writing-patterns`(7 个,97.3%)。每条例外在该包达标后即行删除;逐包工作顺序见[2026-09-21 专利域审阅](../../../audits/2026-09-21-patent-domain-review.md)(§PDR-01;tracker #208)。这 6 条豁免现已全部删除:`vitest.config.ts` 记录 `patent-tools`、`patent-workflow`、`patent-teams` 与 `writing-patterns` 条目于 2026-10-18 退役,其覆盖率 exclude 清单不再豁免任何专利包,随附的每个专利包都按 per-file 门禁测量。

`@xmanrui/dsh-im` / `bundle/im` 的 knip 项归属自由化插件窗口:为 `packages/bundle/im` 补 knip 配置(自己的 `knip.json` 或根 `knip.json` 条目),豁免 `@xmanrui/dsh-im` 并修正 entry/project pattern,使其不再报 hints。此处不修,以免撞车。**待办 — 归属窗口。**

## 备选方案

- **本次一并修复包括 `bundle/im`。** 否决:`bundle/im` 是另一窗口的活动区,此处编辑会撞车;`@xmanrui/dsh-im` 两项也非既有债务,而是另一窗口尚未落地的 bundle 设计的后果。
- **把所有 `hygiene` 失败当作 pre-existing 而忽略。** 否决:其中两项(constraints 的 evaluation、openviking 的 `dsh-fs`)是无关、确定、廉价的修复,不应继续腐化。
- **现在就修 `test:coverage` 失败。** 否决:它们横跨大量 GUI/patent 源文件(补覆盖或登记排除)且已确认为 pre-existing;作为独立债务变更保持本次修复聚焦。

## 验收标准

- 上述分析已记录,后续无需重新调查即可实施修复。
- 修复将 `@xmanrui/dsh-im` / `bundle/im` 的归属留给自由化插件窗口;本次不改这些文件。
- 第 1、2 项已于 2026-08-26 落地,第 3 项于 2026-09-24 落地(`bundle/im` 项留待其窗口变更);修复保持各项聚焦,并把未完事项记录在案。

## 风险

- 两项修复(`check-workspace-constraints.ts`、`openviking` manifest)位于共享目录;窄文本冲突是安排到自由化窗口结束后的动因,已于 2026-08-26 无冲突落地。
- 若在下一阶段自由化窗口改变了 `bundle/im` 的边界,记录的 `@xmanrui/dsh-im` 细节可能过期;届时修复应先重新核对。
