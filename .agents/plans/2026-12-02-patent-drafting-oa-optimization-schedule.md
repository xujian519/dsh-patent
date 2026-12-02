# 专利撰写/答复优化 — A–G 总排期与 PR 边界（评审用）

- 日期：2026-12-02（Asia/Shanghai）
- 状态：待评审（未开工）
- 上位方案：[方案](2026-12-02-patent-drafting-oa-optimization.md) ｜ [实现草案](2026-12-02-patent-drafting-oa-optimization-draft.md)
- 用途：一张图看全 7 块的依赖、顺序、PR 边界与验收门槛；评审可逐行批准或改判
- 前提：仓库当前**零源码改动**，只新增三份计划文档 + 一份评审记录
- 评审：[2026-12-02 评审](../audits/2026-12-02-patent-drafting-oa-plan-review.md)（有条件通过）；本排期已按 4 条阻断项修订：PR-3 拆为 3a/3b、PR-4a 加续跑补采、PR-4b 加续跑拒绝、PR-7 改为新建回归保护

## 1. 依赖图

```
                    ┌─────────────────────────────────────────────┐
                    │  R1 答复链对称性（快赢，OA 链 15→18）        │
                    └─────────────────────────────────────────────┘
块 A ──→ 块 B ──→ 块 C（3a 执行器注入 → 3b preset+guidance）
claim_lint  response_ledger  (0.5d)          (2d, 提示词变)
(3d)        (4d, 含 B-0)
  │             │                 │
  └─────────────┴─────────────────┴──→ OA 快照重录（各 PR 自带）

                    ┌─────────────────────────────────────────────┐
                    │  R2 制品与修订轮（主工程，阶段数不变）       │
                    └─────────────────────────────────────────────┘
块 D ──────────→ 块 E
制品+artifacts    diff+response-plan
(6d)              (5d)

                    ┌─────────────────────────────────────────────┐
                    │  R3 检索与图检（撰写链 29→30）              │
                    └─────────────────────────────────────────────┘
块 F（独立）      块 G（依赖决策 1：预算 32）
检索多轮/覆盖度    图检 + 预算
(6d)              (5d)
  └──── 共享 preset 的 patent-tools 行 → 必须串行，不能并行改 ────┘
```

**依赖的性质**（区分"代码依赖"与"排期顺序"）：

| 关系 | 类型 | 说明 |
|---|---|---|
| A → B | 代码依赖 | 账本折叠 `claim_lint_findings` |
| B → C | **排期顺序**（非代码依赖） | C 的 preset/guidance 改动本身不依赖 A/B，但与 A/B 同属答复链提示词面，排在其后便于一次说清变更 |
| D → E | 代码依赖 | `previous_claims` 只能来自制品 |
| F ∥ G | **资源冲突** | 两者都改 preset 的 patent-tools 行（`maxSearchRounds…` vs `workflowStageBudget…`），并行开发必冲突，串行 |
| A ∥ D | 可并行（不同文件） | A 改 `atoms/`，D 改 `workflow/types.ts` + executor；但都碰 `atoms/index.ts` 与 `types.ts`，建议仍按 PR 串行合，避免 rebase |

## 2. 三阶段里程碑

| 里程碑 | 内容 | 完成判据 |
|---|---|---|
| **M1 · 答复链对称性** | A + B + C | OA 链 18 阶段；修改后权项有形式检查；多源账本可读；答复正文有文风映射；修订轮缺件时显式降级。两个 OA 快照重录完成 |
| **M2 · 制品与修订轮** | D + E | 撰写 run 产出 6 类制品；答复 run 可引用上一轮制品；`response_diff` 可用；第二次答复不再写"删除权利要求 1" |
| **M3 · 检索与图检** | F + G | 披露链 30 阶段、预算 32；检索可多轮并报覆盖度；图标记双向核验入链 |

## 3. PR 边界（每 PR 必须自带文档与快照，不能攒）

> **对前文的一处修正**：草案里曾建议"快照在系列末尾一次性重录最省"。这是错的——每个改变阶段数/提示词/工具 schema 的 PR 必须自己重录，否则该 PR 的 CI 必红。重录成本按 PR 计（约 0.5 人日/次）。

| PR | 块 | 包含 | 明确不包含 | 阶段数 | 依赖 | 人日 |
|---|---|---|---|---|---|---|
| **PR-1** | A | `claim-lint` atom + 注册 + 单测；OA 链插阶段；`legal_gaps('oa-response')` 项；阶段数断言；`docs/subsystems/patent.md` 阶段序；团队技能与 `verify-patent-team-stages`；升级指南首节；OA 快照重录 | 不做账本；不动 preset | OA 15→17 | — | 3 |
| **PR-2** | B | `response-check` 结构化 findings（B-0）；`response-ledger` 纯函数 + atom；OA 链插阶段；`legal_gaps` 项；报告渲染；单测；文档与阶段数；快照重录 | 不做跨轮销账（依赖 D 的制品）；不改 `revision-ledger` | OA 17→18 | PR-1 | 4 |
| **PR-3a** | C 前置 | `createChainStageExecutor` 补 `withStageWritingSkills` 注入（评审 BLK-1）；单测：提供 skills 时提示词出现【本阶段写作模式】、未提供时逐字节不变 | 不加 `stagePatterns`；不改 guidance | 不变 | PR-2（排期） | 0.5 |
| **PR-3b** | C | preset `stagePatterns.draft` 三条（依赖 PR-3a 才生效）；`draft.guidance` 修订轮降级；`patent-preset.spec.ts` 断言；提示词长度对比（评审 MAJ-5）；快照重录 | 不动阶段序；不加新阶段 | 不变 | PR-3a | 2 |
| **PR-4a** | D | `onStageOutput` 只读回调（executor + 类型 + service 转发）；制品 store（put/get/list）；采集器；**续跑补采路径（评审 BLK-4：从 run 记录的 `stages[].output` 补主输出制品）**；单测 | 不加 run 入参；不接 `artifacts` | 不变 | — | 5 |
| **PR-4b** | D | `patent_workflow_run` 的 `artifacts` 入参 + 解析 + 注入映射 + `artifactsResolved`；**`artifacts` × 恢复点续跑的拒绝规则（评审 BLK-3）**；tool schema 快照重录；README/升级指南 | 不做 diff | 不变 | PR-4a | 2 |
| **PR-5** | E | `claim-diff` 纯函数；`response_diff` 工具；`response-plan` 消费上一轮权项；答复链写回 `oa_previous*`；单测；tool schema 快照重录 | 不改 `draft` guidance（已在 PR-3） | 不变 | PR-4b | 5 |
| **PR-6** | F | 覆盖度纯函数；`search` 多轮；Config 三字段 + state 注入；`legal_gaps` 项 + `retry.routes`；preset 配置（三字段）；单测 | 不动预算；不动图检 | 不变 | —（与 G 串行） | 6 |
| **PR-7** | G | `figure-consistency` atom；披露链插阶段；`legal_gaps` 两项（disclosure/patentability）；preset `workflowStageBudget: 32` + 开关；`manifest-atoms.spec` 的 29→30 与**断言改法（评审 MAJ-4：默认预算+预留两档，不直接放宽）**；文档四处；**披露链回归保护（评审 BLK-2：新建快照或确定性集成测试——现无 disclosure 场景可重录）**；回退成本估算（MAJ-3） | 不改图面规则（归 2026-11-30 计划） | 撰写 29→30 | PR-6（preset 串行） | 6 |

合计 **~33 人日**（评审后：执行器注入 +0.5、续跑补采 +1、披露链回归 +1；原 31 含 4 次快照重录约 2 人日）。**估算上调说明**：早前按功能点估 20–22 人日；细到 PR 后发现跨包成本（执行器回调 + service 转发、B-0 前置、四处文档同步、每 PR 独立重录）比预估高，故两次上调。

## 4. 两份跨 PR 的共享改动（必须约定归属，否则每个 PR 都改一遍冲突）

| 共享物 | 谁改 | 约定 |
|---|---|---|
| `packages/bundle/web-app/presets/patent.patch.yml` 的 patent-tools 行 | PR-6 先加检索三字段；PR-7 后加预算与图检开关 | 同一行分两次改，PR-6 先合、PR-7 基于其分支 rebase |
| `docs/subsystems/patent.md:7` + `patent.zh.md` | PR-1（OA 17）、PR-2（OA 18）、PR-7（披露 30） | 每个 PR 只改自己那一段；中英配对同 PR 改 |
| `manifest-atoms.spec.ts` | PR-1、PR-2、PR-7 | 三条独立断言，各自 PR 改自己那条 |
| 升级指南 | PR-1 建文件，PR-2/3/5/6/7 各加一节 | 一份 guide 多节，避免七份碎片文档 |

## 5. 评审需要一次点头的 4 件事

| # | 事项 | 建议 | 不点头的后果 |
|---|---|---|---|
| 1 | **总排期按 R1→R2→R3 三段推进**，A/B/C 先合 | 同意 | 先做 D/E 会让答复链的结构性缺陷多留两个里程碑 |
| 2 | **接受 `onStageOutput` 只读回调**（触及执行器） | 接受 | 只能走 D2，`claim_strategy`/`feature_table` 存不进制品，E 的 `previous_claim_strategy` 直接缺失 |
| 3 | **预算 32 只落在 preset**，仓库默认 29 不动 | 同意 | 若改默认常量，会影响所有部署的成本哨兵 |
| 4 | **检索门槛首期 2**（F-0 核验后可升 3） | 同意 | 取 3 会把多数案件打成 warn，等于没判定 |

## 6. 每 PR 的验收命令（统一口径）

```sh
pnpm typecheck
pnpm vitest run <该 PR 触及的包>/tests
pnpm run verify-cordis-config          # 改 preset 时
pnpm run verify-patent-team-stages     # 改团队阶段时
pnpm run test:snapshot -t <场景名>      # 阶段数/提示词/工具 schema 变时，先重录再回放
pnpm run doc-sync                      # 改 docs 或新增升级指南时
```

## 7. 开工前两件小事（已完成，2026-12-02）

| 事项 | 结论 | 产出 |
|---|---|---|
| **F-0 命中字段核验** | nuo 的 `PatentSearchHit` 有 `assignee`，**没有分类号**（`vendor/nuo-patent/dist/index.d.ts:415-425`）。可算维度 4 类：关键词族 / 来源多样性 / 时间跨度 / 申请人；分类号与引证**放弃**。`search-provider.ts:26-30` 当前未映射 `assignee`，补 1 行即可用 | 草案 §13.2 已写入核验结果；门槛维持 **2**，补 `assignee` 后可升 3 |
| **条款号核验** | `claim-lint`：细则**第二十二条第二款**（阿拉伯数字顺序编号）、**第二十三条第三款**（从属权利要求以附加技术特征进一步限定）、《专利审查指南》**第二部分第二章 3.3.2**（多项从属择一引用、不得作另一项多项从属的引用基础，`cn-examination-guidelines.yaml:4007-4017`）；`figure-consistency`：细则**第二十一条第二款**（附图标记双向一致）与**第一款**（图号顺序编号） | 草案 §1.2/§8.3 与 §14.1 的 `provision` 已去掉「待核」，写定条款号 |

两件小事均已落地，开工前无剩余前置事项。

## 8. 评审修订记录（2026-12-02）

| 评审项 | 原排期 | 修订后 |
|---|---|---|
| BLK-1 | PR-3 直接加 `stagePatterns` | 拆出 **PR-3a**：先给链式执行器补 `withStageWritingSkills`；否则 PR-3b 的映射是死配置 |
| BLK-2 | PR-7 "disclosure 快照重录" | 该场景不存在。改为"新建回归保护"（快照或确定性集成测试），+1 人日 |
| BLK-3 | PR-4b 未提续跑 | 加 `artifacts` × 恢复点的拒绝规则 |
| BLK-4 | PR-4a 假设制品自动重采 | 加续跑补采路径，+1 人日 |
| MAJ-4 | PR-7 把 `≤29` 改 `≤32` | 改为"默认预算 + 预留"两档断言 |
| MAJ-5 | PR-3 无提示词体积检查 | PR-3b 加注入前后长度对比，增幅 >15% 只留 1–2 条 |
| 合计 | ~31 人日 | ~33 人日 |

## 9. Issue 跟踪（2026-12-02 建立）

跟踪入口：[#1078 [撰写/答复] 专利撰写与 OA 答复架构优化（跟踪）](https://github.com/xujian519/dsh-patent/issues/1078)，9 个 PR issue 均为其**子 issue**；依赖用 GitHub 原生 `blocked by` 表达。

| 块 | Issue | 里程碑 | 人日 | 阻塞 |
|---|---|---|---|---|
| A | [#1069](https://github.com/xujian519/dsh-patent/issues/1069) | [M1](https://github.com/xujian519/dsh-patent/milestone/8) | 3 | — |
| B | [#1070](https://github.com/xujian519/dsh-patent/issues/1070) | [M1](https://github.com/xujian519/dsh-patent/milestone/8) | 4 | #1069 |
| C-前置 | [#1071](https://github.com/xujian519/dsh-patent/issues/1071) | [M1](https://github.com/xujian519/dsh-patent/milestone/8) | 0.5 | #1070（排期顺序，非代码依赖） |
| C | [#1072](https://github.com/xujian519/dsh-patent/issues/1072) | [M1](https://github.com/xujian519/dsh-patent/milestone/8) | 2 | #1071 |
| D-1 | [#1073](https://github.com/xujian519/dsh-patent/issues/1073) | [M2](https://github.com/xujian519/dsh-patent/milestone/9) | 5 | — |
| D-2 | [#1074](https://github.com/xujian519/dsh-patent/issues/1074) | [M2](https://github.com/xujian519/dsh-patent/milestone/9) | 2 | #1073 |
| E | [#1075](https://github.com/xujian519/dsh-patent/issues/1075) | [M2](https://github.com/xujian519/dsh-patent/milestone/9) | 5 | #1074 |
| F | [#1076](https://github.com/xujian519/dsh-patent/issues/1076) | [M3](https://github.com/xujian519/dsh-patent/milestone/10) | 6 | —（与 G 串行） |
| G | [#1077](https://github.com/xujian519/dsh-patent/issues/1077) | [M3](https://github.com/xujian519/dsh-patent/milestone/10) | 6 | #1076 |

**可并行开工的三条**（当前 `blocked by` 为空）：#1069（块 A）、#1073（块 D-1）、#1076（块 F）。其中 #1069 与 #1073 会碰 `atoms/index.ts`，仍建议串行合以避免 rebase。

issue 正文是**施工口径的权威**：每个 issue 带 `Deliverables / Tasks / Verification / Dependencies / Files / Risks` 六段，`Verification` 里的命令即该 PR 的验收线。本排期文档只负责依赖与顺序，不重复细则。

## 10. 与 #1065 计划编译的关系（rebase 后核实，2026-12-02）

追平远端 6 个提交后确认 #1065 已落地（`patent-core/src/workflow/plan-compiler.ts`、`plan-types.ts`、`plan-digest.ts`）。对本系列三点影响：

| 项 | 结论 |
|---|---|
| 阶段数断言 | **不受影响**。`manifest-atoms.spec.ts:104,107` 断的仍是**基础 manifest** 的 29/15；计划编译器"不调用模型，不修改基础 manifest，也不生成新的阶段 id"（`plan-compiler.ts:4-6`） |
| 新增阶段的 `selection` | 缺省 `mandatory`（`types.ts` 的 `StageSelection`）——**不标就不被裁剪**。本系列新增的 `claim_lint`／`response_ledger`／`figure_consistency` 全部保持缺省，不参与按案由裁剪 |
| 全局预算哨兵 | `manifest-atoms.spec.ts:147` 的 `validateWorkflowBudget(manifest, { maxStages: 29, maxLlmStages: 14 })` 是**跨 manifest** 的预算哨兵，PR-7 的 29→30 必然撞它——这就是评审 MAJ-4 要求"默认预算 + 预留两档断言"的代码依据 |

**一处措辞修正**：本文与各 issue 里的"OA 链 15→18""披露链 29→30"都指**基础 manifest**；运行时按案由裁剪后阶段数 ≤ 该值。里程碑判据按基础 manifest 记。
