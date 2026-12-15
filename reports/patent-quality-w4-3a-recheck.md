# W4-3a 回源与修复记录：patent-workflow 工作流

- 日期：2026-12-15
- 分支：`fix/patent-w4-3a-workflow`（基线 `origin/master`）
- 范围：`reports/patent-quality-wave4-plan.md` 顺序 6 的 W4-3 前半：`reports/patent-quality-w6-compliance.md` W6 S4（`S4-04/08/09/10/11`）、S5（`S5-03..10`）、S6（`S6-01/03/04/05/06`），名义 18 条。
- 口径：18 条全部回源并闭合（其中 `S4-04`、`S5-04`、`S5-05`、`S6-01` 为树上已有修复，本次回源确认；`S5-03` 为树上已有有意语义，本次补清契约文档与测试语义；其余 13 条本次修复/补测试）。W4-3b（`patent-teams`，S7–S8 与 `G-W6-GAP-S8`，21 条）另分支。

## 1. W6 S4：patent-workflow 源码（5 条，全部 fixed）

| ID | 现状与证据 |
|---|---|
| S4-04 | fixed（回源确认，树上已有）：recap 工具已删除，`workflow.ts` 的 `assertKnownAtoms` 强制 `approval-gate` 必须注册 handler，除非调用方显式传 `atomStagesMayUseExecutor`；`workflow.spec.ts` 的「rejects an approval gate with no handler unless the caller opts into executor fill」断言无 handler 直接拒绝。不再存在 executor 代填审批门的路径。 |
| S4-08 | fixed：`workflow.ts` 的 `pushStageResult` 只给 `record.rewindTo === stage.id` 的 pending 留痕补 `after`，其余留痕保留到各自的回退目标阶段落地；不再把最早重跑起点的产出写给所有目标。`workflow-retry.spec.ts` 多目标路由用例断言每条 `applied` 记录的 `after` 分别等于自身目标阶段（claims/spec/figures）的第二轮产出摘要。 |
| S4-09 | fixed：`index.ts` 的 `applyDecision` 在 `allowed-once` 进入 `executing` 时删除该 `caseId` 的轮次登记（封顶进入 `finished` 时原本已删除），同一案卷的新计划从 0 轮开始；同步 `Config.maxRounds` JSDoc、README 双语与 `config-catalog`。测试：`service.spec.ts`「获批进入 executing 后轮次登记清零：同一案卷的新计划重新计满 maxRounds」。双 owner 回源结论：`PatentWorkflow` 服务持有进程内挂起计划与轮次登记，`patent_plan_task` 是无状态记录变换工具，二者并不共享可变状态；README 与工具说明已分别声明该分工，非并列所有者。 |
| S4-10 | fixed：`FlexibleStage`、`FlexiblePlanStageInput`、`LoosePlanState` 与 `fromJSON` 增加 `consumes?: string[]`，`toManifest` 透传（复制数组），`fromJSON` 拒绝非字符串数组或空白条目；`flexible_plan` 工具 schema 的 `stages`/`stage` 增加 `consumes` 并透传。测试：`flexible-plan.spec.ts` 的 toManifest 透传、往返与非法形状用例；`patent-flexible-plan.spec.ts` 的创建/读取/运行透传用例。`docs/tool-catalog.md` 重生成、中文目录同步、`snapshots/session/patent-oa-response/tool-schemas.expected.json` 更新。 |
| S4-11 | fixed：`worker-contract.ts` 的 `patent-oa-writer` 注释改为实际运行时：`allowedTools` 经 `role-contracts.workerToolList` 进入 `patent-teams` 的 `memberToolAllowList` 工具面授予，只筛工具名，不表达阶段归属限制；同时修正 `WorkerContract.allowedTools` JSDoc 的「空 = 不限制」错误表述。 |

## 2. W6 S5：patent-workflow 测试 A（8 条，全部 fixed）

| ID | 现状与证据 |
|---|---|
| S5-03 | fixed（回源确认，树上已有修复）：结构化缺口耗尽有意保持 `completed: true` 且 `degradedSteps: []`，由 `revisions[].outcome = 'exhausted'` 与阶段产出的 `[WORKFLOW_REVISION_EXHAUSTED]` 前缀承载，避免把「检出缺口」读成「流程未完成」。本次在 README 双语补写「`completed` 表示执行结束，未闭合缺口查 `revisions`」的契约，避免下游误读；`workflow-retry.spec.ts` 已断言 exhausted 记录与输出前缀。 |
| S5-04 | fixed（回源确认，树上已有）：recap 已删除，`workflow.spec.ts:53-61` 的同类断言现为「无 handler 的 approval-gate 必须拒绝」，不再钉住 executor 代填门。 |
| S5-05 | fixed（回源确认，树上已有）：`packages/patent/patent-core/src/graph/checkpoint.ts` 已比较 `resumeFrom.graphId` 与 `opts.graphId`，不符抛 `GraphEngineError`；`packages/patent/patent-core/tests/graph/checkpoint.spec.ts` 已有跨图恢复拒绝用例。 |
| S5-06 | fixed：`manifest-atoms.spec.ts` 的预算用例改用局部 `AtomRegistry`（`budgetAtoms` 复制核心内置原子后注册 stub），不再把 11 个 patent-tools stub 写入全局 `globalAtomRegistry`；消除 shuffle 顺序依赖与全局污染。 |
| S5-07 | fixed：`workflow.spec.ts` 的稀疏阶段防御用例去掉 Proxy 读取次数计数，改为确定性的稀疏数组迭代器/索引行为；断言 A、B 均执行、`completed=false`、`summary` 含「1 个阶段未执行」。 |
| S5-08 | fixed：`flexible-plan.spec.ts` 引入 `expectPlanError`，把全部 67 处宽泛 `toThrow(FlexiblePlanError)` 改为同时断言具体错因正则（含 fromJSON 各字段、consumes 新字段、状态机与黑板书分录）；不再让任意 `FlexiblePlanError` 冒充目标原因。 |
| S5-09 | fixed：并行组「洞」两个用例在 `stages` 长度/首阶段外，补 `completed=false` 与 `summary` 含「1 个阶段未执行」，断言提前收尾没有被读成完成。 |
| S5-10 | fixed：`flexible-plan.spec.ts` 的 `pfe_triples \|\| merge_result` 真值断言改为具体断言 `state.features` 等于 `['特征A','特征B']` 且 `merge_result` 含 `2 个特征`。 |

## 3. W6 S6：patent-workflow 测试 B（5 条，全部 fixed）

| ID | 现状与证据 |
|---|---|
| S6-01 | fixed（回源确认，树上已有）：`workflow/executor.ts` 把 `retries` 统一为「已重试次数」（成功、中断、耗尽路径都返回 `attempt`）；`tests/workflow/executor.spec.ts`「no handler and no executor produce an empty output without a degradation reason」断言 `maxRetries=2` 耗尽返回 2。 |
| S6-03 | fixed：`artifacts/store.ts` 区分索引只读容错与写入：新增 `readIndexState`/`readWritableIndex`，`putArtifact` 在 `index.json` 损坏或形状不符时抛 `ArtifactError('index-unreadable')` 且不改写旧索引（先校验索引再写内容文件），旧条目可保留修复；`listArtifacts`/`getArtifact` 仍按空索引读内容。测试：`artifacts-store.spec.ts` 覆盖损坏 JSON 与多种畸形形状下写拒绝、索引字节不变，以及修复后旧条目仍在。README 双语同步。 |
| S6-04 | fixed：`worker-contract.ts` 模块头改为实际契约（输入仅声明路径与说明；输出 `requiredFields` 由 `validateWorkerOutput` 校验），删除零读取的 `WorkerInputContract.contentSchema`/`qualityGate`/`optional` 字段及其误导 JSDoc；`WorkerOutputContract.requiredFields` 注释同步。Agent Note 双语更新。 |
| S6-05 | fixed：`validateWorkerOutput` 改为字段声明解析：拒绝占位值（如「命名族清单：本轮未做」「待补」「无」「不适用」「TODO」）、空标题/空冒号值、标题后紧接另一标题或占位行、否定前缀（「无/缺少/未提供命名族清单」）；保留句内提及与真实声明，多个出现位置中有一处实质声明即通过。`worker-contract.spec.ts` 补 6 组占位对抗用例、混合声明和空行跳过用例，原正/负用例保持通过；Agent Note 双语更新。 |
| S6-06 | fixed：`rule/text-utils.ts` 导出共享 `SENTENCE_BOUNDARIES`，`workflow/signal.ts` 复用它（含换行、省略号、破折号、叹号/问号等），并新增后置否定识别（命中后 12 字符同一句内的「不存在/未发现/不成立/已排除」等），句界之后的否定不归本句。`workflow/signal.spec.ts` 补换行/省略号/破折号/叹号句界、后置否定、句界后否定正反例。 |

## 4. 验证

- `pnpm run typecheck`：通过（5 gates，0 failed）。
- 受影响测试：`packages/patent/patent-workflow` 全包、`packages/patent/patent-teams/tests`、`packages/patent/patent-core/tests/{pfe-consistency,misc-workflow-manifest,text-utils}.spec.ts`、`packages/patent/patent-tools/tests/{patent-flexible-plan,patent-worker-validate,patent-plan-task}.spec.ts` 全部通过；改动源码文件（`patent-workflow/src/**`、`signal.ts`、`patent-flexible-plan.ts`）覆盖率 100%（statements/branches/functions/lines）。
- 快照：`pnpm vitest run --config vitest.snapshot.config.ts -t 'replays patent-oa-response'` 通过（`tool-schemas.expected.json` 已同步 `consumes`）；`patent-disclosure-quality` 刷新 `revisions[].after` 快照（每条留痕取自身回退目标摘要）并回退 `durationMs` 噪声，回放通过。
- 门禁：`pnpm run lint`（含 contracts-ready）、`pnpm run duplication`（0 clones）、`pnpm run test:docs`（31/31）、`pnpm run verify-tool-catalog`、`pnpm run verify-config-catalog` 通过；`verify-translation-pairing --write` 已重录 `patent-workflow/README` 与 Agent Note 配对。
