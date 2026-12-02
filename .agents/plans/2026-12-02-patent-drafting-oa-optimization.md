# 专利撰写与审查意见答复 — 业务架构优化方案

- 日期：2026-12-02（Asia/Shanghai）
- 状态：方案（**已按 2026-12-02 评审修订**，待批准后执行）
- 评审记录：[2026-12-02 评审](../audits/2026-12-02-patent-drafting-oa-plan-review.md)（有条件通过，4 条阻断项已并入本文）
- 实现草案：[2026-12-02-patent-drafting-oa-optimization-draft.md](2026-12-02-patent-drafting-oa-optimization-draft.md)（P0–P2 的接口、类型、阶段位置与测试矩阵）
- 执行跟踪：GitHub [#1078 [撰写/答复] 专利撰写与 OA 答复架构优化（跟踪）](https://github.com/xujian519/dsh-patent/issues/1078)（9 个 PR 子 issue，里程碑 M1/M2/M3；本文只定方案，施工口径以 issue 为准）
- 范围：`patent_disclosure_v1`、`patent_oa_response_v1` 两个 manifest 的阶段编排；`patent-tools` 的 atom 与工具面；`patent-workflow` 的 run 入参与制品存储；preset 的文风映射与门禁绑定
- 不在范围：`patent-teams` 调度内核、角色目录（14 角色）、团队场景 DAG（见 [2026-11-04 方案](2026-11-04-patent-teams-sync-with-disclosure-oa.md)）、附图图面几何规则（见 [2026-11-30 方案](2026-11-30-patent-figure-optimization.md)）

## 0. 结论

两条链都不需要新增专用智能体；需要补的是**执行点**。本方案给出三档共 13 个任务，全部落在既有包的内部扩展点，不新增包、不新增 seam、不新增角色。

| 链 | 现状判断 | 本方案的补法 |
|---|---|---|
| 撰写 | 方向正确（模型只做判断、渲染交给确定性代码），缺检索迭代、附图回写、制品落盘 | P2 检索覆盖度门槛 + 附图一致性执行点；P1 制品落盘 |
| 答复 | 15 阶段闭环较完整，有一处结构性缺陷（修订轮无权威输入）与三处不对称 | P0 对称性（claim_lint / response_ledger / 文风映射 / 降级说明）；P1 修订轮制品 |

## 1. 三个决策（本方案的建议选择）

### 决策一：修订轮输入要不要做成 manifest 契约？

**选择：做，但做成"具名制品引用"，不做"新增自由文本参数"。**

- 形态：`patent_workflow_run` 增可选 `artifacts?: Record<string, string>`（制品名 → `name@digest` 引用），不增 `previousResponse: string`。
- 理由：自由文本会把上一轮全文塞进每个阶段上下文且无法校验；制品引用只传指针，阶段按需读，且 digest 可证明"读的是哪一版"。这与仓库既有的 `matchesDraftTexts`（按 digest 绑定证据）同一思路。
- 兼容：不传 `artifacts` 时行为逐条不变；`draft` 的三段"修订轮二选一"guidance 改写为"未提供上一轮制品时按未修改陈述，并在结果里报告 `artifacts_missing`"——把静默猜测变成显式降级。
- 分期：P1 先支持引用；P1b 再补 `response_diff` 让 `response-plan` 吃 diff 而不是自由文本。
- 不选"暂不做"的理由：这是全链唯一用提示词补结构缺失的位置，错判会写出不存在的修改——属于对外文书的事实错误，风险高于时延成本。
- **与续跑的交互（评审新增）**：`artifacts` 注入的是上下文材料键，而续跑（`approveStageIds` + 恢复点）不覆盖已完成阶段输出。两者同时出现时行为不可预测，故运行前拒绝该组合：带 `artifacts` 的 run 不得续跑，需整次重跑。

### 决策二：案件制品存储的边界在哪？

**选择：只存 6 类跨程序制品 + digest，不存全量 stage 输出。**

| 制品名 | 来源阶段 | 消费方 |
|---|---|---|
| `claims_draft` | `draft_claims` | 答复链 `claims`、`claims-spec` 渲染 |
| `specification` | `draft_specification` | 答复链事实引用、补正替换页 |
| `claim_strategy` | `claim_strategy` | 答复链修改方案、团队策略复核 |
| `feature_table` | `claim_strategy`（特征归属） | 要素级比对、附图特征指认 |
| `oa_previous_claims` | 答复链 `draft`（修改后权项） | 下一轮 `response_diff` |
| `oa_previous` | 答复链 `draft_tightened` | 下一轮修订比对 |

附图标记表**不做制品**：`Config.figureNumeralsFile`（默认 `.sati/figure-numerals.json`）已是唯一权威源，再存一份会产生第二事实源（评审确认）。

- 存储：`<caseDir>/artifacts/<name>@<sha256 前 12 位>.md` + `index.json`（name、digest、stageId、runId、createdAt、patentCaseId）；写入后只读，改内容即新文件名。
- 不存全量：`<caseDir>/workflow-runs/` 已存 run 记录、Mermaid 与 checkpoint；再存一份 stage 全量会双写漂移。
- 为什么是这 6 类：从消费侧反推——撰写→答复要前 4 类，多轮答复要后 2 类。其余制品没有跨程序消费者。

### 决策三：检索迭代的收敛上限谁定？

**选择：不拍"轮次"，拍"覆盖度门槛 + 硬上限"，首期 warn-only。**

- 配置（进 `Config`，不写死常量）：`max_search_rounds = 3`、`min_orthogonal_dimensions = 2`（**已定 2**，见 §6 与草案 §13.1）、`search_coverage_gate = 'warn'`。
- 维度已核验（2026-12-02）：nuo 命中带 `assignee`、**不带分类号**，可算维度 4 类（关键词族 / 来源多样性 / 时间跨度 / 申请人）；分类号与引证维度**放弃**，不再保留。
- 触发：`search_coverage` 判定未达门槛时带 `RetrySignal` 回 `search`（不是回 `extract_problem`），最多 `max_search_rounds` 轮；穷尽后仍不足则放行并记 warn。
- 理由：轮次是手段不是目标，覆盖度才是撰写质量的上限；首期 warn 避免存量案件被集体打回，一个版本后升 block。
- 门槛已定 **2**（可算维度 4 类中至少 2 类）。补上 `assignee` 映射后可升 3；升的门槛是"四维中至少三维有数据支撑"，不是时间。

## 2. 事实基线（执行前认这些，实现时不再重新调研）

### 2.1 两条链的阶段权威序

`patent_disclosure_v1`（29 阶段，含后加的 `revision_ledger`、`draft_quality`）：

```
preprocess → eligibility → extract_problem → extract_features → extract_effects
→ merge → groundedness → consistency → generate_keywords → time_baseline
→ search → prior_art_filter → novelty → citation_check → report
→ claim_strategy → draft_claims → figure_analysis → figure_analysis_parse
→ draft_specification → spec_check → enablement_report → claim_breadth
→ slop_clean → draft_review → revision_ledger → legal_gaps → draft_quality → review_gate
```

`patent_oa_response_v1`（15 阶段）：

```
dispute-framing → parse → dispute-framing-refine → claim-chart → response-plan
→ adversary-model → generate_keywords → draft → tighten → slop_gate
→ adversary-review → response_check → amendment_basis → legal_gaps → approval
```

### 2.2 现有可复用件（不新造）

- `claim_lint`：纯函数 `lintClaimText` 在 `patent-core/src/claim-lint/checks.ts:426`（工具 `patent-tools/src/tool/claim-lint.ts` 只是它的包装），`draft_claims` 内部用作否决条件；答复链未调用。
- `revision-ledger`：`packages/patent/patent-core/src/atoms/handlers/builtin/revision-ledger.ts`，纯函数折叠 finding；可复用为答复账本。
- `patent_workflow_run` 现有入参已含 `input`/`claims`/`title`/`abstract`/`background`/`priorArt`/`evidence`/`caseId` 等，**无 artifacts、无上一轮答复**。
- `search` 原子：单次 `provider.search(query, {maxResults})`，默认 5 条，无覆盖度判定。
- 门禁：`render_patent_document` 的 `oa-response` 模板要求 `patent_oa_response_v1` 的 ok run；`claims-spec` 要求 `patent_disclosure_v1`；`structuralGate` 在 oa-response 渲染前判 PR-OA-007（strict）。
- 文风映射：`stagePatterns` 覆盖 `claim_strategy`/`draft_claims`/`draft_specification`/`spec_check`/`enablement_report`/`claim_breadth`/`response-plan`；**`draft`（答复正文）未映射**。
- 执行器：`runWorkflow` 顺序执行阶段，未提供 manifest 级并行波次；**因此本方案不含"三路提取并行"**。

### 2.3 与在执行的计划的关系

| 计划 | 边界 | 本方案如何避让 |
|---|---|---|
| 2026-11-04 团队对齐 | 只改技能/契约，不改 manifest 原子 | 本方案只改 manifest/工具，二者互补 |
| 2026-10-30 答复精简 | 已落 PR-OA-005/006/010/011 与篇幅预算 | 本方案不改这些规则，只加账本把它们折叠 |
| 2026-11-30 附图模块 | 图面几何、标号词法、规格/测试 | 本方案只补"图标记表↔正文"的链内执行点，不碰图面规则 |

## 3. 任务清单

### P0 — 答复链对称性（约 4 人日，4 个任务，可独立合并）

| ID | 任务 | 触点 | 验收 |
|---|---|---|---|
| P0-1 | 新增 `claim-lint` atom 并插入答复链：`amendment_basis` 之后、`legal_gaps` 之前；输出 `claim_lint_report`/`claim_lint_passed` | **`patent-core/src/atoms/handlers/builtin/claim-lint.ts`**（包装同包 `lintClaimText`，`claim-lint/checks.ts:426`），由 `registerBuiltinAtoms()` 同时注册 atom 与 handler；`manifests.ts` OA 链 | 单测：编号缺口/多项从属引用基础缺失各一例 → `claim_lint_passed=false`；manifest 阶段序测试更新 |
| P0-2 | `legal_gaps('oa-response')` 增 `claim-lint` 项，首期 `warn` | `patent-tools/src/atoms/legal-gaps.ts` | 缺权项形式缺陷时报告该条 `failed`，`legal_gaps_passed` 不翻转（warn 期） |
| P0-3 | 新增 `response-ledger` 阶段（`claim_lint` 之后、`legal_gaps` **之前**，否则 legal_gaps 读不到账本）：折叠 `response-check` + `adversary-review` + `amendment-basis` + `claim-lint` 的 finding | 复用 `revision-ledger` 的**折叠模式与渲染风格，不复用函数**（后者读 `REVISION_LEDGER_ROUNDS_KEY`）；`manifests.ts`；`legal_gaps` 增 warn 项 | 单轮夹具：四源各 1 条 → `introduced=4`、`blockingOpen` 等于 block 数；双轮夹具（有上一轮制品）才考「已销账/仍存在/新增」三态 |
| P0-4 | 答复正文文风：**先在链式执行器补 `withStageWritingSkills` 注入**（当前 `createChainStageExecutor` 不注入写作模式，只加 `stagePatterns` 是死配置），再补 `draft` 的三条 `oa_*` 映射；同时把三段"修订轮二选一"改为"缺失上一轮制品时显式降级" | `patent-tools/src/tool/internal/workflow-helpers.ts`（1 行注入）、`preset` 的 `stagePatterns`、`manifests.ts` 的 `draft.guidance` | 单测：provider 提供 skills 时链式提示词末尾出现【本阶段写作模式】、未提供时不变；preset 组合测试通过；无制品时带 `artifacts_missing` 且不虚构修改 |

### P1 — 制品存储与修订轮（约 8–10 人日，5 个任务）

| ID | 任务 | 触点 | 验收 |
|---|---|---|---|
| P1-1 | 制品存储：`<caseDir>/artifacts/` + `index.json`，写入 6 类具名制品，内容寻址、写后只读；**续跑时从 run 记录补采被跳过阶段的主输出制品** | `patent-workflow` 新增 `artifacts` 模块（含 `onStageOutput` 只读回调）；`patent_workflow_run` 在 run 结束时按 `caseId` 落盘 | 同一 run 两次落盘 digest 一致；内容改动产生新文件名；删除 `artifacts/` 后续跑能补回 `claims_draft` / `specification` |
| P1-2 | `patent_workflow_run` 增 `artifacts?: Record<string,string>`（`name@digest` 引用），按名注入状态键；**带 `artifacts` 且有恢复点的续跑运行前拒绝** | `patent-tools/src/tool/patent-workflow-run.ts`；`patent-core` 的 `WorkflowManifest` 类型 | 不传 `artifacts` 时快照与改前一致（回归）；传了则状态含制品正文与 digest；`artifacts` + 恢复点报错 |
| P1-3 | `response_diff` 工具：两版权项/两版正文逐项 diff（新增/删除/限定/未变），输出 A33 依据候选 | `patent-tools/src/tool/response-diff.ts` | 三个夹具（未改/新增从权/并入独权）结论正确；无独立权利要求时显式报缺而非猜 |
| P1-4 | `response-plan` 消费 `artifacts.oa_previous_claims` + `response_diff` 结果，替换"claims 行首编号缺失即默认"的机器默认 | `patent-core` `response-plan` atom | 第二次答复夹具：未修改时输出"未修改"而非"删除权利要求 1" |
| P1-5 | 答复链收口写 `oa_previous`/`oa_previous_claims` 两类制品 | OA manifest 末段 | 第二轮 run 能按名取到第一轮制品 |

### P2 — 检索覆盖度与附图一致性（约 8 人日，4 个任务）

| ID | 任务 | 触点 | 验收 |
|---|---|---|---|
| P2-1 | 覆盖度为新增纯函数 `assessSearchCoverage`，`search` 原子改为**内部可重入轮次**（**不新增阶段**：披露链 29 已顶满预算） | `patent-core` 的 `search/coverage.ts` 与 `search.ts`；`manifests.ts` 的 `search` 阶段不变 | 同一输入稳定可复算；覆盖度报告逐维度给"已覆盖/缺/未评估"；`max_search_rounds=1` 时输出与改前一致 |
| P2-2 | 覆盖度未达门槛带 `RetrySignal` 回 `search`，上限 `max_search_rounds`；配置进 `Config` | `manifests.ts` retry.routes；`preset` 配置 | 少于门槛时回退检索（而非回提取）；达上限后放行并记 warn |
| P2-3 | 新增 `figure_consistency` 阶段（`spec_check` **之后**，正文已生成）：附图标记表 ↔ 说明书正文双向核验 | `patent-tools` 复用 `spec-blocks` 与 `analyze_patent_figure` 输出 | 正文引用了标记表没有的标号 → 报 finding；反向缺失同样报 |
| P2-4 | 阶段级时延与 token 预算：检索多轮仅在 disclosure/patentability 启用，带 `search_budget` | `Config` | 单案检索调用数 ≤ 上限；超预算降级为"已完成轮次 + warn" |

## 4. 明确不做

1. **不新增角色/智能体**：两条链立场集合已闭合，加角色会让 `roleWorkers` 把重叠契约合并进同一 persona。
2. **不做三路提取并行**：`runWorkflow` 顺序执行，改造执行器超出本方案；收益是时延不是质量，优先级低于检索覆盖度。
3. **不把 `draft_specification` 改成模型自由撰写**：确定性渲染 + 原文锚点复核是当前质量保证的来源。
4. **不改附图图面规则**：归 2026-11-30 计划。
5. **不动 `revision-ledger`/`draft_quality` 的既有语义**：答复账本复用其折叠逻辑，不改其行为。
6. **不为两条链各建 agent 竖井**：默认流程是单会话意图驱动，竖井会让能力在默认路径不可用。

## 5. 风险与回滚

| 风险 | 处置 | 回滚 |
|---|---|---|
| 新增阶段改变 run 记录的阶段集合，历史记录无法区分"同一 id 两种定义" | 结果里增 `manifestRevision`（独立于 `guidelineRevision`）；旧记录无该字段即旧定义 | 撤 PR；旧记录仍可读 |
| `legal_gaps` 新增 block 项导致存量案件被拦 | 首期 `warn`，一个版本后升 `block`（与 `claim_lint` 同批） | 改回 warn 是一行配置 |
| 制品双写与 run 记录不一致 | `index.json` 以 digest 为键，内容写后只读；不一致时以 `workflow-runs/` 为事实源 | 删除 `artifacts/` 目录即可，不影响 run |
| 检索多轮显著增加时延与 token | `max_search_rounds` + `search_budget` 双上限；只在两条链启用 | 配置置 1 即回到单轮 |
| 答复文风映射改变产出风格 | 先用一条历史答复做对照，差异可接受再合并 | 删 `stagePatterns` 条目 |

## 6. 执行顺序与估算

```
P0-1 → P0-2 → P0-3 → P0-4        （4 人日，可并行 2 人）
  ↓
P1-1 → P1-2 → P1-3 → P1-4 → P1-5 （8–10 人日，串行为主）
  ↓
P2-1 → P2-2 → P2-3 → P2-4        （8 人日，P2-1/P2-3 可并行）
```

- 合计约 **33 人日**（评审后上调；**以排期文档的 PR 估算为准**：执行器注入 +0.5、续跑补采 +1、披露链回归 +1；本节分档数字是功能点初估，未随 PR 细分重算）。
- 建议顺序理由：P0 让答复链先具备与撰写链对称的确定性判定与账本（短期见效、零兼容风险）；P1 解决唯一结构性缺陷且改动面最大；P2 的检索改造需要先用一周数据标定门槛。

## 7. 待确认

1. `min_orthogonal_dimensions` 取 3 还是 2（业务方签一个数）。
2. `claim_lint` 从 warn 升 block 的时点（建议一个发布周期后）。
3. 制品是否需要随案卷交付给客户（涉及对外披露边界），默认不交付、只作内部证据。

## 8. 评审修订记录（2026-12-02）

[评审](../audits/2026-12-02-patent-drafting-oa-plan-review.md) 结论为"有条件通过"。本文已并入以下修订：

| 评审项 | 原方案写法 | 修订后 |
|---|---|---|
| BLK-1 | P0-4 只加 `stagePatterns` | 先给 `createChainStageExecutor` 补 `withStageWritingSkills`。核验事实：链式执行器（`workflow-helpers.ts:524-557`）从不调用该函数，只加映射不会生效 |
| BLK-2 | 默认披露链有快照保护 | 删除该假设。`snapshots/session/` 无 `patent_disclosure_v1` 场景，P2 必须新增回归保护（新快照或确定性集成测试） |
| BLK-3 | `artifacts` 与续跑未定义 | 决策一增"与续跑的交互"：带 `artifacts` 不得续跑 |
| BLK-4 | 续跑假设制品自动重采 | P1-1 增"从 run 记录补采被跳过阶段" |
| MAJ-1 | B-0 写作"数据搬运" | 草案改为"暴露已有 violations 数组"（`response-check.ts:249` 已结构化） |
| MAJ-3 | 未评估回退成本 | 草案 §14 补最坏情况阶段执行数 |
| MAJ-4 | 未提预算哨兵断言 | 草案 §14.5 给出 `≤29` 断言的改法 |
| 决策二 | 7 类制品 | 6 类（`figure_marks` 取消，`figureNumeralsFile` 已是唯一权威源） |
| P2-3 位置 | `spec_check` 之前 | `spec_check` 之后（正文已生成才能做双向核验） |
| 估算 | 20–22 人日 | 33 人日（见排期 PR 估算） |
