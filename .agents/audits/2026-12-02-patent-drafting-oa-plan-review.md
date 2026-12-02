# 评审：专利撰写/答复优化方案（方案 + 草案 + 总排期）

- 日期：2026-12-02（Asia/Shanghai）
- 评审对象：[方案](../plans/2026-12-02-patent-drafting-oa-optimization.md) ｜ [实现草案](../plans/2026-12-02-patent-drafting-oa-optimization-draft.md) ｜ [总排期](../plans/2026-12-02-patent-drafting-oa-optimization-schedule.md)
- 评审方式：对三份文档的每条技术断言回源核验（只读代码，未改任何文件）
- **结论：有条件通过（request changes）。** 4 条阻断项修完即可批准 PR-1 开工；不修则 C 块整体无效、G 块缺少回归保护

## 1. 阻断项（修完才能开工）

### BLK-1 · C-1 是死配置：链式阶段不注入写作模式

**证据**：`createChainStageExecutor`（`packages/patent/patent-tools/src/tool/internal/workflow-helpers.ts:524-557`）拼提示词时只拼 `stage.description`、`stage.guidance`、材料、`consumes` 投影与修订提示，**从不调用 `withStageWritingSkills`**。该函数（`patent-core/src/prompt-hygiene.ts:44-55`）只有 atom 阶段在用（`draft.ts:324`、`claim-breadth.ts:379`、`enablement-report.ts:396`）。

**后果**：OA 的 `draft` 是无 atom 的模型链式阶段。草案 C-1 给 `stagePatterns.draft` 加三条 `wp-oa-*` 后，**没有任何代码会读它**——配置声明成功、运行毫无变化，评审若只看测试全绿会误判为"已生效"。

**修法**（二选一）：
- **C-1a（推荐）**：`createChainStageExecutor` 末尾改为 `return await call(withStageWritingSkills(prompt, provider, stage.id), { temperature: 0.3 }, signal)`。provider 已在入参里，`writingSkillsForStage` 已由 `wiring.ts:489-503` 接好，改动 1 行 + 单测。
- C-1b：放弃 `stagePatterns.draft`，C 块只保留 guidance 改动（C-2）。

**验收**：单测断言"链式阶段在 provider 提供 `writingSkillsForStage` 时提示词末尾出现【本阶段写作模式】，未提供时提示词不变"。

### BLK-2 · 排期事实错误：披露链没有 session 快照

**证据**：`snapshots/session/` 下 11 个专利场景（oa-chain / oa-response / invalidation(-chain) / reexamination(-chain) / infringement(-chain) / claim-chart / deadline / writing-patterns），**没有任何场景录制 `patent_disclosure_v1`**；唯一提到它的文件是 `patent-oa-response/tool-schemas.expected.json`（工具 schema 里的默认值文本）。

**后果**：排期表 PR-7 写的"disclosure 快照重录"不存在；更严重的是——本方案要在披露链上加阶段、改检索输出，**却没有任何端到端回归保护**。这与仓库"model-visible 变更须有快照"的要求相悖。

**修法**：PR-7 必须附带其一：
- 新增 `snapshots/session/patent-disclosure/` 场景（需 key 录制，成本约 1 人日），或
- 至少新增一个不依赖模型的集成测试：跑 `patent_disclosure_v1` 的确定性段（`preprocess` 前不做，直接从 `merge` 起注入状态），断言 30 个阶段 id 与关键输出键集合。

**未修则**：撰写链的改动只有单测保护，回退与降级路径无人验证。

### BLK-3 · `artifacts` 入参与续跑（`resumeFrom`）的交互未定义

**证据**：`runWorkflow` 的 `resumeFrom` 会恢复已完成阶段输出，并明确"调用方上下文不覆盖已完成阶段输出"（`patent-workflow/README.md` 的 Service 节）。而草案 §11.4 的 `artifacts` 注入走的是**上下文材料键**（`claims`、`previous_response` 等）。

**后果**：带 `approveStageIds` 续跑时，`artifacts` 注入的键可能被忽略或半生效（取决于哪些键已被恢复），行为不可预测；两轮答复场景恰好最容易触发"审批门暂停 → 续跑"。

**修法**：在 `patent_workflow_run` 解析阶段拒绝组合——`artifacts` 非空且 `approveStageIds` 非空且存在恢复点 → 抛 `invalid_tool_input`，说明"制品注入与续跑不兼容，请去掉 artifacts 整次重跑"。并在 README 写明。

### BLK-4 · `onStageOutput` 在续跑时不覆盖已完成阶段

**证据**：同 BLK-3 的续跑语义；executor 恢复时跳过已完成阶段，回调自然不会为它们触发。

**后果**：用户删掉 `artifacts/` 后，带恢复点的续跑**无法补回**已跳过阶段的制品，`artifacts/` 会永久缺件，且没有提示。

**修法**：`collectAndPutArtifacts` 增加"从 run 记录补采"路径（`workflow-runs/<runId>.json` 的 `stages[].output` 可补主输出制品），或至少在 `persistNote` 里报"本轮续跑，已跳过 N 个阶段的制品采集"。前者优先。

## 2. 主要问题（开工前应给出结论）

| # | 问题 | 证据 | 要求 |
|---|---|---|---|
| MAJ-1 | B 块的 B-0 被低估：`response-check` 的结构化数据已存在（`response-check.ts:249` 渲染的是 `violation.ruleId/severity/action/message/basis`），B-0 应表述为"暴露已有 violations 数组"，不是"数据搬运" | `response-check.ts:132-136`、`:249` | B-0 的验收加一条：`response_check_findings.length` 等于报告里 `- [` 行数；通道划分与 `channelOf` 一致 |
| MAJ-2 | `search_summary` 是 `outputSchema[0]`（主输出键），多轮后的合并格式未定义 | `search.ts:104-108`、`outputSchema` 首键 | 草案必须给出合并格式：总命中数、每轮 query、覆盖度摘要各一行；并保证"检索到 N 篇"与 `prior_art.length` 一致 |
| MAJ-3 | 披露链回退成本被低估：`legal_gaps` 新增两项 `revisionTarget: true` 后，一次回退到 `draft_specification` 会重跑 7 个阶段（含 `draft_review` 自身最多 3 轮） | `manifests.ts` disclosure 的 `draft_review.retry.maxRetries=3`、`legal_gaps.retry` | PR-7 给出最坏情况阶段执行数估算；确认 `legal_gaps` 的 `RetrySignal` 路由能区分新两项（`legal-gaps.ts:632` 已发信号，需核 `gapId` 命名） |
| MAJ-4 | `manifest-atoms.spec.ts:114` 的 `≤29` 是预算哨兵，直接改 `≤32` 削弱它 | `manifest-atoms.spec.ts:113-115` | 改为读 `DEFAULT_WORKFLOW_STAGE_BUDGET` 与 preset 声明值两档断言，或在测试注释写明 32 的来源与"默认仍 29" |
| MAJ-5 | C 块注入写作模式后可能与 `draft.guidance` 的篇幅/结构要求重复 | `manifests.ts` 的 `draft.guidance`（约 60 行） | C 块给出注入前后提示词长度对比；若增幅 >15%，只保留 1–2 条模式 |
| MAJ-6 | F 的"三维度"里 `time-spread` 需要 `publicationDate`，而 `prior_art_filter` 会按公开日过滤，两者口径需对齐 | `search.ts` 与 `prior-art-filter` | 明确"覆盖度判定在过滤前还是过滤后"；建议在过滤前判覆盖度、用过滤后集合判新颖性 |

## 3. 次要问题

| # | 问题 | 建议 |
|---|---|---|
| MIN-1 | `claim-lint` 回退读 `claims` 时可能检查到审查员引用的权项 | 报告首行强制标注来源（草案已有），再加一条：该情形下 `legal_gaps` 记 `not-assessed` 而非 `failed` |
| MIN-2 | `figure-consistency` 的 `loadNumerals(filePath, scope)` 的 scope 未定 | 定为 `caseId ?? 首权主题名`，报告打印所用 scope |
| MIN-3 | 升级指南"一份多节"未定版本目录 | 开工前定下下一个未发布版本的目录名，PR-1 建文件 |
| MIN-4 | 排期合计：7 个 PR 求和 31 人日，未含 F-0 与条款核验的 1 人日 | 改为 32 人日，或把两件小事列进 PR-6/PR-1 的估时 |

## 4. 对四个审批项的独立意见

| # | 审批项 | 意见 |
|---|---|---|
| 1 | 按 R1→R2→R3 推进，A/B/C 先合 | **同意**，但 PR-3 开工前必须先落 BLK-1 的修法，否则 C 块空转 |
| 2 | 接受 `onStageOutput` 只读回调 | **有条件接受**：service 路径确认透传 options（`patent-workflow/src/index.ts:170-180` ✅），但必须先解决 BLK-3/BLK-4 的续跑语义 |
| 3 | 预算 32 只落 preset，默认 29 不动 | **同意**。补充：`workflowLlmStageBudget=14` 与披露链 14 个模型阶段**正好相等**，任何后续块不得引入模型阶段（草案已写，评审确认要写进 PR 检查清单） |
| 4 | 检索门槛首期 2 | **同意**，但要求把"为什么是 3 个可算维度"写进 `coverage.ts` 的函数注释，避免后人以为漏了分类号维度 |

## 5. 核验通过的正面事实（方案成立的部分）

| 断言 | 核验结果 |
|---|---|
| `claim_lint` 可复用 patent-core 纯函数、不需改 patent-tools 注册表 | ✅ `claim-lint/checks.ts:426` 导出 `lintClaimText`；`atoms/index.ts:95-190` 同时注册 atom 与 handler |
| `response_ledger` 不能直接复用 `revision-ledger` | ✅ 后者读 `REVISION_LEDGER_ROUNDS_KEY`，输入是轮次 |
| `detectIndependentClaims` 已存在，E 块不需重写计划器 | ✅ `response/plan.ts:195` 已导出 |
| `response_diff` 可复用权项解析 | ✅ `claim-lint/parse.ts:86` 导出 `parseClaimDocument` |
| atom 优先于 strategy，F 的"原子内多轮"可行 | ✅ `executor.ts:82` 先按 `stage.atom` 查 handler |
| `legal_gaps` 会发结构化回退信号 | ✅ `legal-gaps.ts:632` 写 `_revision_signals` |
| F/G 的 `retry.routes` 能被区分 | ✅ 前提是 `gapId` 用 `search-coverage` / `figure-consistency` |
| `patent-writing-patterns` 快照不受 C 块影响 | ✅ 它用独立 composition，不读 patent preset |

## 6. 放行条件

修完以下 4 条即批准 PR-1 开工：

1. BLK-1：`createChainStageExecutor` 补 `withStageWritingSkills`（或 C-1b 改口径）。
2. BLK-2：给出披露链的回归方案（新快照或确定性集成测试）。
3. BLK-3：`artifacts` × 续跑的拒绝规则。
4. BLK-4：续跑时制品补采或显式告警。

MAJ-1～MAJ-6 在对应 PR 的实现说明里逐条回应即可，不阻塞 PR-1。
