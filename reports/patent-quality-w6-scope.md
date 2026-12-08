# W6 范围与派单口径：合规门禁、工作流、团队、资产与文档

基线：W5 记录提交。分支 `audit/patent-quality`。
本文件是 W6 的执行清单，派单前先落盘；审阅结果另写 `reports/patent-quality-w6-compliance.md`。

## 1. 定位

W1–W5 已深审 `packages/patent/` 的 13 个包（含 `patent-tools` 全量）。W6 收口剩余面：

1. `scripts/*patent*.ts` 39 文件 / 13,893 行（门禁 12、评测 8、运行 2 的原始口径；实测按槽重算）。
2. `packages/patent/patent-workflow` 58 文件 / 15,869 行（src 23 / 6,519；tests 35 / 9,350）。
3. `packages/patent/patent-teams` 40 文件 / 12,595 行（src 20 / 5,881；tests 20 / 6,714）。
4. Preset 与技能：`packages/bundle/web-app/presets/patent{.md,.zh.md,.patch.yml}` 933 行；`packages/bundle/web-app/skills/patent/` 16 个技能 988 行；`packages/bundle/web-app/tests/patent-preset{,-mount}.spec.ts` 与夹具 1,107 行；`apps/web/tests/patent-teams-panel.e2e.ts` 93 行。
5. 文档：`docs/patent-*.md` 3 文件 / 1,093 行；`docs/adr/ADR-00{1,2}-*` 6 文件 / 260 行；`docs/persistence-changes/*patent*` 12 条记录 / 2,171 行。
6. 快照：`snapshots/session/patent-*` 11 目录 / 51 文件 / 9,247 行。

合计 **269 文件 / 58,249 行**。与计划文档的差：计划写「~45k」并称文档 7 个 md / 2,373 行；实测文档面扩到 `persistence-changes`（W2–W5 已多次引用这些记录作为持久化类型变更加认依据，必须一并核），故上修为 58k。

## 2. 源码轮（12 槽并行，单槽 ≤40 文件且 ≤8,000 行）

### S1 脚本核心：OAS 门禁与运行（5 文件 / 6,058 行）

| 文件 | 行 |
|---|---:|
| scripts/patent-oas-gate-core.ts | 2,239 |
| scripts/patent-oas-gate.spec.ts | 1,483 |
| scripts/patent-oas-run-core.ts | 1,162 |
| scripts/patent-oas-run.spec.ts | 1,070 |
| scripts/patent-oas-protocol.ts | 104 |

重点：门禁判据是否恒真或可被空输入绕过；`specRules()` 与 `validate_specification` 的口径矛盾（W3 已登记，本槽核 `patent-oas-*` 侧是否第三套口径）；评分/阈值是否写死在脚本而不可配置；`fail-closed` 与 `--require-zero` 的实际语义。

### S2 脚本门禁：`verify-patent-*`（22 文件 / 4,722 行，12 条门禁）

| 文件 | 行 | 文件 | 行 |
|---|---:|---|---:|
| verify-patent-rule-alignment.ts | 884 | verify-patent-rule-alignment.spec.ts | 104 |
| verify-patent-authority-eval.ts | 737 | verify-patent-authority-eval.spec.ts | 66 |
| verify-patent-oas-gold.ts | 297 | verify-patent-oas-gold.spec.ts | 52 |
| verify-patent-rule-citations.ts | 281 | verify-patent-rule-citations.spec.ts | 22 |
| verify-patent-core-exports.ts | 265 | verify-patent-core-exports.spec.ts | 98 |
| verify-patent-figure-renderers.ts | 252 | verify-patent-figure-renderers.spec.ts | 148 |
| verify-patent-team-stages.ts | 239 | verify-patent-team-stages.spec.ts | 150 |
| verify-patent-team-roster.ts | 214 | verify-patent-team-roster.spec.ts | 166 |
| verify-patent-authority-closeout.ts | 205 | verify-patent-authority-closeout.spec.ts | 94 |
| verify-patent-law-freshness.ts | 134 | verify-patent-document-output.ts | 89 |
| verify-patent-law-coverage.ts | 123 | verify-patent-document-output.spec.ts | 102 |

重点：这 12 条门禁「覆盖声称的全集」是否成立；失败信息是否可行动；是否可被删除文件/空集合/跳过分支绕过；`verify-patent-rule-alignment`（884 行）是否把对齐判据写成第二份权威；`verify-patent-core-exports` 的死导出判据是否与 W2 的 33 条疑似死导出口径一致。

### S3 脚本评测与运行（12 文件 / 3,113 行）

| 文件 | 行 |
|---|---:|
| scripts/patent-authority-metrics.ts | 740 |
| scripts/patent-authority-metrics.spec.ts | 259 |
| scripts/patent-authority-ranks.spec.ts | 105 |
| scripts/patent-oa-retro.ts | 436 |
| scripts/patent-oa-retro.spec.ts | 171 |
| scripts/patent-oas-concision.ts | 258 |
| scripts/patent-oas-concision.spec.ts | 224 |
| scripts/patent-oas-corpus.ts | 286 |
| scripts/patent-oas-corpus.spec.ts | 153 |
| scripts/patent-plan-shadow-report.ts | 214 |
| scripts/run-patent-oas.ts | 190 |
| scripts/rehearse-patent-amendment.ts | 77 |

重点：`patent-authority-metrics` 会改写受版本管理的 `reports/patent-authority-metrics.{json,md}`（已登记 REG-001），核它是否有确定性输出与幂等；评测脚本的基线 `packages/self-evolve/evaluation/patent-oas-*.json` 是否被真实消费；`patent-plan-shadow-report` 是否只是调试残留。

### S4 `patent-workflow` 源码（23 文件 / 6,519 行）

| 文件 | 行 | 文件 | 行 |
|---|---:|---|---:|
| src/workflow/manifests.ts | 1,025 | src/role-contracts.ts | 257 |
| src/workflow.ts | 728 | src/artifacts/review.ts | 256 |
| src/flexible-plan.ts | 592 | src/artifacts/collect.ts | 255 |
| src/worker-contract.ts | 588 | src/plantask.ts | 236 |
| src/artifacts/store.ts | 454 | src/docket-issue.ts | 225 |
| src/index.ts | 344 | src/types.ts | 223 |
| src/workflow-store.ts | 327 | src/workflow/executor.ts | 210 |
| src/artifacts/acceptance-reader.ts | 259 | src/flow-graph.ts | 176 |
| src/workflow-dag.ts | 93 | src/model-call-log.ts | 78 |
| src/flexible-plan-store.ts | 56 | src/plan/event.ts | 31 |
| src/artifacts/index.ts | 50 | src/workflow/assemble-disclosure.ts | 26 |
| src/workflow/signal.ts | 30 | | |

重点：`manifests.ts`(1,025) 的 8 个内置 manifest 与 preset 技能描述是否一一对应；W5 已发现的跨图恢复无 `graphId` 校验（S4-02）在 `workflow-store` / `workflow.ts` 侧的根因；取消语义（S4-03）与 `interrupted` 记录的 owner；`artifacts/` 的验收读取器与 `patent-tools` 的 acceptance 是否两套判定；`worker-contract.ts` 与 `role-contracts.ts` 的职责重叠。

### S5 `patent-workflow` 测试 A（9 文件 / 5,721 行）

`workflow-retry.spec.ts`(1,030)、`manifest-atoms.spec.ts`(934)、`artifacts-acceptance-reader.spec.ts`(741)、`workflow.spec.ts`(734)、`flexible-plan.spec.ts`(576)、`service.spec.ts`(532)、`workflow-recovery.spec.ts`(456)、`workflow-store.spec.ts`(373)、`artifacts-review.spec.ts`(345)。

### S6 `patent-workflow` 测试 B（26 文件 / 3,629 行）

`workflow-degradation`(312)、`artifacts-store`(300)、`artifacts-collect`(285)、`workflow/executor`(277)、`worker-contract`(264)、`model-call-log`(238)、`plantask`(189)、`docket-issue`(152)、`manifest-guidance`(149)、`revision-ledger-loop`(135)、`role-contracts`(128)、`flow-graph`(124)、`replay-consistency`(121)、`workflow-dag`(114)、`plan-signal`(101)、`loader-composition`(101)、`flexible-plan-store`(100)、`oa-response-doc-budget`(81)、`keywords-determinism`(76)、`flexible-plan-ipc`(73)、`disclosure-extract-cost`(66)、`workflow/signal`(58)、`plan-event`(58)、`assemble-disclosure`(58)、`flexible-plan-atomic`(54)、`scaffold`(15)。

### S7 `patent-teams` 源码（20 文件 / 5,881 行）

`task-ops`(778)、`service`(709)、`members`(625)、`tools`(602)、`state`(512)、`scheduler`(456)、`mailbox`(346)、`member-runtime`(295)、`team-access`(250)、`team-lock`(213)、`types`(207)、`status-view`(199)、`event-types`(167)、`index`(157)、`team-activity`(110)、`approval`(81)、`events`(65)、`ids`(60)、`task-view`(33)、`value`(16)。

重点：建队/收口的审批门是否真 fail-closed（preset 声称 `patent_teams_create` / `patent_teams_delete` 接审批服务）；`team-lock` 与 `state` 的并发/持锁生命周期；`scheduler` 的定时器 owner 与 dispose；`member-runtime` 的子会话泄漏；`mailbox` 的消息丢失路径。

### S8 `patent-teams` 测试（20 文件 / 6,714 行）

`service.spec`(2,021)、`state.spec`(947)、`members.spec`(755)、`scheduler.spec`(633)、`tools.spec`(562)、`composition-dispose`(216)、`tool-contract`(205)、`member-tool-scope`(190)、`loader-composition`(162)、`service-coverage-tasks`(133)、`service-coverage-members`(130)、`index.spec`(130)、`approval`(117)、`state-fs-failure`(113)、`member-tools`(112)、`team-activity`(92)、`support/service-harness`(88)、`events`(59)、`ids`(40)、`types`(9)。

### S9 技能、preset 与 preset 测试（23 文件 / 3,121 行）

- `packages/bundle/web-app/skills/patent/*/SKILL.md` 16 文件 / 988 行（`patent-team-composition` 255 行为最大）。
- `packages/bundle/web-app/presets/patent.md`(88)、`patent.zh.md`(88)、`patent.patch.yml`(757)。
- `packages/bundle/web-app/tests/patent-preset.spec.ts`(910)、`patent-preset-mount.spec.ts`(116)、`fixtures/patent-mount.patch.yml`(81)。
- `apps/web/tests/patent-teams-panel.e2e.ts`(93)。

重点：技能里的工具名是否真实存在（W4/W5 已发现若干工具被改名或删除）；`patent.patch.yml` 挂载的工具/服务是否与 `wiring.ts` 一致；preset 声称的门禁（交付前置门禁、团队审批）是否被 preset 测试真正断言；`patent-teams-panel.e2e.ts` 是否在活跃车道（`test:e2e` 全线疑无车道）。

### S10 文档与轻量快照（40 文件 / 3,105 行）

- `docs/patent-mode-design.md`(474)、`docs/patent-workbench-plan.md`(185)、`docs/patent-workbench-tasks.md`(434)。
- `docs/adr/ADR-001-matter-folder-index{.md,.zh.md,.i18n.yaml}`、`ADR-002-filing-artifact-contract{.md,.zh.md,.i18n.yaml}`（260 行）。
- 快照：`patent-infringement`、`patent-infringement-chain`、`patent-invalidation`、`patent-invalidation-chain`、`patent-reexamination`、`patent-reexamination-chain`、`patent-writing-patterns`（31 文件 / 1,752 行）。

重点：`docs/patent-mode-design.md` 的 §4–§9 是 preset 的权威设计稿，核它与 preset/skills 的漂移；ADR 的决策是否仍与实现一致；这 7 组快照覆盖哪些模型可见行为、是否覆盖 W1–W5 的改动面。

### S11 持久化变更记录（48 文件 / 2,171 行，超 40 文件上限 8 个，全部为同构小文件）

`docs/persistence-changes/` 下 12 条 `*patent*` 记录（`md` + `zh.md` + `schema.json` + `i18n.yaml`）。

重点：每条记录声明的变更是否与当前 `SESSION_FORMAT_VERSION` 及实际事件字段一致；`schema.json` 是否与 md 描述同源；双语是否对齐；是否有「声明了但代码没做」或「代码做了但没记录」的条目（AGENTS.md 要求外部可感知的持久化变更必须立即登记）。

### S12 快照 A：OA 响应与期限（20 文件 / 7,495 行）

`patent-oa-response`(8 / 6,446)、`patent-deadline`(6 / 876)、`patent-oa-chain`(3 / 99)、`patent-claim-chart`(3 / 74)。

重点：`patent-oa-response` 的 6,446 行期望输出是否为单条巨型会话；是否钉住已修复缺陷的旧行为（W2–W5 的 11 条 P0 修复是否重录）；快照输入是否覆盖 OA 答复链的审批门与 `workflow_run` 收口。

## 3. 主 agent 自查项（不派单）

1. **10 条专利门禁的 CI 间接路径**：`ci-fork.yml` 显式 5 条；`hygiene` 2 条（`patent-core-exports`、`patent-figure-renderers`）；`test:docs`/`doc-quick` 3 条（`patent-team-roster`、`patent-team-stages`、`patent-document-output`）是否因 `quick` 过滤或聚合短路失效。
2. `scripts/run-gates.ts` 的 10 条专利门禁定义与根 `package.json` 的 16 条专利脚本是否一一可达。
3. e2e 车道：`vitest.e2e.config.ts` 的 include 与实际存在的 e2e 文件是否匹配（`apps/web/tests/patent-teams-panel.e2e.ts` 是否被收集）。
4. 全量验证：`pnpm run typecheck`、`pnpm exec vitest run packages/patent`、专利域分片覆盖率、`pnpm run duplication`、`git diff --check`。

## 4. 退出标准

- 269 文件 100% 覆盖：每文件至少一句结论或明确「与相邻文件同构，抽样核验」的判定。
- P0 当天修复并验证；P1–P3 登记台账。
- 快照与文档漂移清单落盘，能在 W7 转为 Wave 1 任务。
