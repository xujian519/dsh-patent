# 专利撰写与审查意见答复 — P0–P2 实现草案（供评审）

- 日期：2026-12-02（Asia/Shanghai）
- 状态：草案（未实现）
- 上位方案：[2026-12-02-patent-drafting-oa-optimization.md](2026-12-02-patent-drafting-oa-optimization.md)
- 执行跟踪：GitHub [#1078](https://github.com/xujian519/dsh-patent/issues/1078)（9 个 PR 子 issue；块 A–G 分别对应 #1069–#1077）
- 用途：把方案的任务清单展开到**接口、类型、阶段位置、测试用例**一级，供评审判断可实现性与风险
- 说明：文中代码为骨架示意，签名与常量以核验过的现有代码为准；条款号已于 2026-12-02 用随包法条索引核验（细则第二十一/二十二/二十三条、《专利审查指南》第二部分第二章 3.3.2）

## 0. 三条不变量与一份预算账

不变量（任何一条被破坏，草案即不成立）：

1. **不新增角色、不新增包、不新增 seam。** 改动落在 `patent-core`（纯函数与 atom）、`patent-tools`（工具与 handler）、`patent-workflow`（manifest）、`preset`（配置与门禁）四处。
2. **不传新参数时行为不变。** `artifacts` 未传、覆盖度门槛未配置时，两条链的阶段序、输出键、run 结果与改前逐条一致（用快照回归证明）。
3. **每个新增判定必须是确定性的**（不调模型），失败带可复查证据；模型阶段不新增。

### 0.1 阶段预算（本草案最硬的约束）

`patent-tools/src/config.ts` 的默认值是 **`workflowStageBudget = 29`**、`workflowLlmStageBudget = 14`；插件加载时逐 manifest 校验，超限即加载失败。

| 链 | 现状 | P0 | P2 | 结论 |
|---|---|---|---|---|
| `patent_oa_response_v1` | 15 | +2（`claim_lint`、`response_ledger`） | — | 17 ≤ 29 ✅ 不需改预算 |
| `patent_disclosure_v1` | **29（已顶满）** | — | +1（`figure_consistency`） | 30 > 29 ❌ **必须上调预算** |

处置建议：**不改仓库默认常量**，在 patent preset 里配 `workflowStageBudget: 32`（只对专利部署松绑，仓库默认仍是成本哨兵）。检索改造**不新增阶段**（见 §3.1），因此只多 1 个阶段，32 留有余量。

## 1. P0 — 答复链对称性

### 1.1 P0-1 `claim_lint` 阶段

**为什么**：撰写链由 `draft_claims` 内部用 `claim_lint` 否决（编号连续、引用方向、多项从属引用基础），答复链改完权项后无任何同源检查；`amendment_basis` 只判 A33 新增特征。

**实现落点**：`packages/patent/patent-core/src/atoms/handlers/builtin/claim-lint.ts`（新文件），包装同包的 `lintClaimText`（`src/claim-lint/checks.ts:426`），由 `registerBuiltinAtoms()` 同时注册 atom 与 handler（`atoms/index.ts:95-190`）——**不需要**改 `wiring.ts` 的 `registerPackageAtoms`。

```ts
// atoms/claim-lint.ts（示意）
export const claimLintAtom: Atom = {
  name: 'claim-lint',
  description: '权利要求书形式自检（确定性）：编号连续、引用方向、多项从属引用基础；答复链改后权项的必查项',
  category: 'gate',
  inputSchema: ['claims_draft', 'claims'],
  outputSchema: ['claim_lint_report', 'claim_lint_passed', 'claim_lint_findings'],
}

export class ClaimLintHandler implements StageHandler {
  readonly name = 'claim-lint'
  readonly category = 'gate' as const
  async execute(input: StageExecuteInput): Promise<PipelineState> {
    const claims = firstStateString(input.state, ['claims_draft', 'claims'])
    if (claims.trim().length === 0) {
      return degraded('claim-lint', '没有可检查的权利要求文本（答复未修改权项时属正常）')
    }
    const report = lintClaims(claims)
    return {
      claim_lint_report: renderClaimLintReport(report),
      claim_lint_passed: report.passed,
      claim_lint_findings: report.findings,
    }
  }
}
```

**manifest 插入位置**：`amendment_basis` 之后、`legal_gaps` 之前（答复链 16、17 位）。

**注意**：未修改权项的答复（纯争辩）没有 `claims_draft`，此时读 `claims`；两者都空则**降级但不算通过**（`legal_gaps` 记 `not-assessed`，不记 `passed`）——与既有 `legal_gaps` 的未评估语义一致。

### 1.2 P0-2 `legal_gaps('oa-response')` 增项

```ts
// atoms/legal-gaps.ts — 追加到 'oa-response' 数组
const CLAIM_LINT_CHECK: LegalGapCheckpoint = {
  id: 'claim-lint',
  provision: '专利法实施细则第二十二条第二款（编号）、第二十三条第三款（从属限定）、《专利审查指南》第二部分第二章 3.3.2（多项从属择一引用与引用基础）', // 已核验 2026-12-02
  label: '权利要求书形式审查（编号连续、引用方向、多项从属引用基础）',
  severity: 'warn',            // 首期 warn；一个发布周期后升 block
  assessKeys: ['claim_lint_report'],
  failureKey: 'claim_lint_passed',
  revisionTarget: false,       // 形式缺陷靠改权项解决，不靠补提事实
}
```

首期 `warn` 的理由：存量案件里 PR-OA 只判正文，突然加 block 会让历史案卷重跑被拦；升 `block` 的时点由 §5 的迁移计划决定。

### 1.3 P0-3 `response_ledger` 阶段

**为什么不能直接复用 `revision-ledger`**：后者读 `REVISION_LEDGER_ROUNDS_KEY`（draft-review 的多轮争议点）并调 `reconcileDraftReviewLedger(rounds)`；答复链的输入是**四个不同来源的单次判定**，不是轮次。可复用的是「按稳定 finding id 折叠 + 三态渲染」的模式与渲染风格，不是函数。

**实现落点**：`packages/patent/patent-tools/src/atoms/response-ledger.ts`（新文件），纯函数放同文件顶部；`wiring.ts` 注册。

```ts
// 纯函数（示意）
export type ResponseLedgerSource = 'response-check' | 'adversary-review' | 'amendment-basis' | 'claim-lint'

export type ResponseLedgerFinding = {
  findingId: string        // 稳定 id：`${source}:${ruleId}` 或 `${source}:${locator}`
  source: ResponseLedgerSource
  provision?: string
  locator?: string         // 权项号 / 节号
  detail: string
  severity: 'block' | 'warn'
}

export type ResponseLedgerSummary = {
  roundCount: number       // 有上一轮制品时为 2，否则 1
  entries: Array<{
    findingId: string
    source: ResponseLedgerSource
    provision?: string
    locator?: string
    firstRound: number
    lastSeenRound: number
    persisting: boolean
    severity: 'block' | 'warn'
  }>
  resolved: number
  persisting: number
  introduced: number
  blockingOpen: number     // 仍存在的 block 级条数：交付前必须为 0
}
```

Atom 契约：

```ts
export const responseLedgerAtom: Atom = {
  name: 'response-ledger',
  description: '答复合规账本：把答复规范检查、换位审查、修改依据检查与权项形式检查的 finding 按稳定 id 折叠成销账矩阵（纯函数）',
  category: 'gate',
  inputSchema: ['response_check_report', 'adversary_review_report', 'amendment_basis_report',
                'claim_lint_report', 'draft_tightened', 'draft', '__artifacts'],
  outputSchema: ['response_ledger_summary', 'response_ledger_report', 'response_ledger_matrix'],
}
```

**矩阵三态**：`已销账`（首轮标记、末轮不再出现）/ `仍存在` / `本轮新增`。单轮 run 时全部为 `本轮新增`，`roundCount=1`——这不是缺陷：账本的价值是**多源汇总 + 交付前的 blockingOpen 计数**，跨轮销账在传入上一轮制品后才有意义。

**manifest 位置**：`legal_gaps` 之后、`approval` 之前（避免回退跨过审批门）。

**legal_gaps 增项**（warn）：`id: 'response-ledger'`，`assessKeys: ['response_ledger_report']`，`failureKey: 'response_ledger_blocking_open_zero'`。

### 1.4 P0-4 文风映射 + 修订轮降级说明

**先修一个前提（评审 BLK-1）**：`createChainStageExecutor`（`packages/patent/patent-tools/src/tool/internal/workflow-helpers.ts:524-557`）拼提示词时从不调用 `withStageWritingSkills`，而 `draft` 是无 atom 的链式阶段——**只加 `stagePatterns` 不会有任何作用**。必须先补注入：

```ts
// workflow-helpers.ts，createChainStageExecutor 末尾
return await call(withStageWritingSkills(prompt, provider, stage.id), { temperature: 0.3 }, signal)
```

`provider.writingSkillsForStage` 已由 `wiring.ts:489-503` 接好；`withStageWritingSkills` 在 `patent-core/src/prompt-hygiene.ts:44-55`。改动 1 行 + 单测（provider 提供 skills 时提示词末尾出现【本阶段写作模式】，未提供时逐字节不变）。

**preset 改动**（`packages/bundle/web-app/presets/patent.patch.yml`）：

```yaml
stagePatterns:
  draft:                          # 新增：答复正文的文风（原先只有 response-plan）
    - wp-oa-novelty-separate
    - wp-oa-inventiveness-3step
    - wp-oa-clarity-support
  # 其余既有映射不变
```

**`draft.guidance` 改动**：把现有三段「修订轮据实二选一」替换为：

```
修订轮的权威输入：本阶段的上一轮权项与答复正文只能来自 artifacts（oa_previous_claims / oa_previous）。
- 提供了 artifacts：按 response-plan 的 diff 结果陈述修改事实，逐处给出修改前文本、修改后文本与原文依据。
- 未提供 artifacts：按「本次未修改权利要求」陈述，并在输出末尾一行写明「缺少上一轮交付物，修改事实未核对」；
  不得写「删除前次答复中的进一步限定（如有）」这类附条件表述，也不得据 claims 参数的行首编号推断修改。
```

**状态标记**：未提供制品时，run 结果增 `artifactsMissing: ['oa_previous_claims', 'oa_previous']`（与 §2.2 的 `artifactsResolved` 同一字段族），供团队与人工复核识别"这轮没核对修改事实"。

## 2. P1 — 制品存储与修订轮

### 2.1 P1-1 制品存储

**目录与索引**（复用 `resolveWorkflowRunsDir` 的 `caseDir` 解析，制品目录与 `workflow-runs/` 平级）：

```
<caseDir>/
  workflow-runs/          既有：run 记录、Mermaid、checkpoint、flexible-plans
  artifacts/
    claims_draft@3f2a9c1b7e04.md
    specification@a71c0d5e9b22.md
    index.json
```

`index.json`（示意）：

```json
{
  "version": 1,
  "caseId": "CN2026-0904-01",
  "artifacts": [
    {
      "name": "claims_draft",
      "ref": "claims_draft@3f2a9c1b7e04",
      "digest": "3f2a9c1b7e04",
      "bytes": 4213,
      "stageId": "draft_claims",
      "manifestId": "patent_disclosure_v1",
      "runId": "CN2026-0904-01__patent_disclosure_v1",
      "manifestRevision": "2026-12-02.1",
      "createdAt": "2026-12-02T14:31:08+08:00"
    }
  ]
}
```

**API**（`packages/patent/patent-workflow/src/artifacts/store.ts`，新模块）：

```ts
export type ArtifactWrite = {
  name: string
  text: string
  stageId: string
  manifestId: string
  runId: string
  manifestRevision: string
}

export function putArtifact(caseDir: string, write: ArtifactWrite): { ref: string; digest: string }
export function getArtifact(caseDir: string, ref: string): { text: string; meta: ArtifactMeta }
export function listArtifacts(caseDir: string): ArtifactMeta[]
```

实现要点：
- digest 取 `sha256(text)` 前 12 位；文件名含 digest，**内容写后只读**，改内容即新文件。
- 写用临时文件 + `rename` 原子替换；`index.json` 读改写加进程内顺序化（与 `patent-teams` 的 per-team lock 同风格）。
- 落盘失败**不影响 run 结果**：结果带 `persistWarning`，沿用既有持久化失败的处置方式。

**采集表**（run 结束时从 state 取键写制品）：

| 制品名 | 取 state 键 | 产生阶段 |
|---|---|---|
| `claims_draft` | `claims_draft` | `draft_claims` / 答复链 `draft` |
| `specification` | `specification` | `draft_specification` |
| `claim_strategy` | `claim_strategy` / `claim_strategy_report` | `claim_strategy` |
| `feature_table` | 特征表投影 | `claim_strategy` |
| `oa_previous_claims` | `claims_draft`（答复链） | 答复链 `draft` |
| `oa_previous` | `draft_tightened` ?? `draft` | 答复链 `tighten` |

**修正（相对方案）**：`figure_marks` **不再作为制品**——附图标记表已有唯一权威源 `Config.figureNumeralsFile`（默认 `.sati/figure-numerals.json`），再存一份会产生第二事实源。§3.2 的图检直接读该文件。

### 2.2 P1-2 `patent_workflow_run` 增 `artifacts`

**参数**（`src/tool/patent-workflow-run.ts`）：

```ts
artifacts: {
  type: 'object',
  additionalProperties: { type: 'string' },
  description: 'Named artifact references (`name@digest`) from a previous run in the same case. Requires caseId. Resolved into stage state before the run; unresolved refs fail before any stage executes.',
},
```

**解析流程**（`buildWorkflowRunContext` 之前）：

```ts
function resolveArtifacts(input: PatentWorkflowRunInput, caseDir: string | undefined) {
  if (input.artifacts === undefined) return undefined
  if (caseDir === undefined) throw new PatentToolError(
    'invalid_tool_input',
    'patent_workflow_run: artifacts 引用需要 caseId（制品按案件目录存储）',
  )
  const resolved: ResolvedArtifact[] = []
  for (const [name, ref] of Object.entries(input.artifacts)) {
    const { text, meta } = getArtifact(caseDir, ref)   // ref 不存在/摘要不符即抛错
    resolved.push({ name, ref, digest: meta.digest, text, stageId: meta.stageId })
  }
  return resolved
}
```

**注入 state 的映射**（只映射消费侧真正需要的键，不做通用透传）：

| 制品名 | state 键 | 消费者 |
|---|---|---|
| `claims_draft` / `oa_previous_claims` | `claims`（仅当调用方未显式传 claims） | 全链 |
| `oa_previous` | `previous_response`（新键） | `response-plan`、`draft` |
| `specification` | `previous_specification`（新键） | `draft`（事实引用） |
| `claim_strategy` | `previous_claim_strategy`（新键） | `response-plan` |
| `feature_table` | `previous_feature_table`（新键） | `claim-chart` |

**可追溯**：run 结果增 `artifactsResolved: Array<{ name, digest, stageId }>`，写入 `patent/workflow-run` 事件；state 内放 `__artifacts` 供账本与日志引用。未传时不出现该字段（兼容）。

**注入顺序**：显式入参 > 制品（同名键时以显式入参为准，并在结果里记 `artifactsOverridden: [name]`，避免"以为复用了制品其实用的是新传的文本"）。

**与续跑不兼容（评审 BLK-3）**：`artifacts` 注入的是上下文材料键，而续跑（`approveStageIds` + 恢复点）不覆盖已完成阶段输出，两者叠加行为不可预测。运行前校验：`artifacts` 非空且存在恢复点 → 抛 `invalid_tool_input`，提示"制品注入与续跑不兼容，去掉 artifacts 整次重跑"。

### 2.3 P1-3 `response_diff`

**分层**（关键，防止实现在 atom 里调工具）：

- 纯函数在 `patent-core`：`diffClaims(prev, next): ClaimDiff[]`、`diffResponseText(prev, next): TextDiff[]`；
- 模型可见工具在 `patent-tools`：`response_diff`（包纯函数 + `output.render`）；
- `response-plan` atom 直接 import 纯函数（不调工具）。

```ts
export type ClaimDiff = {
  claimNo: number
  kind: 'added' | 'removed' | 'amended' | 'unchanged'
  before?: string
  after?: string
  /** 改动词到 A33 依据的候选定位：'claims' | 'specification' | 'unresolved' */
  basisHint: 'claims' | 'specification' | 'unresolved'
}

export function diffClaims(previous: string, next: string): ClaimDiff[]
```

判定口径：按权项号对齐；文本规范化后（去行首编号、压缩空白）逐项比对；`removed` 与 `amended` 必须带 `before`；无法判定依据的记 `unresolved`，由 `amendment_basis` 继续追。

### 2.4 P1-4 `response-plan` 消费修订事实

`response-plan` 的现有机器默认（`claims` 无行首编号即把权 1 当从属、写「修改超范围→修改」）改为：

```
1. 有 previous_claims 且 diff 存在：
   - claims_changed = diff.some(d => d.kind !== 'unchanged')
   - 逐项输出 modifiedClaims（before/after/basisHint）
2. 有 previous_claims 但无变更：输出「本次未修改权利要求」，不写任何删除/限定条目
3. 无 previous_claims：保留现有默认，但输出键带 artifacts_missing: ['oa_previous_claims']
```

输出键增：`response_diff_report`、`claims_changed`、`amendment_basis_targets`。

### 2.5 P1-5 收口写回

答复链 run 结束时（§2.1 的采集表）自动写 `oa_previous` / `oa_previous_claims`；无需新阶段、无需模型参与。

## 3. P2 — 检索覆盖度与附图一致性

### 3.1 P2-1/P2-2 检索覆盖度（**不新增阶段**）

**为什么不做成新阶段**：`workflowStageBudget = 29` 已被撰写链顶满；把 `search_plan`/`search_coverage` 各做一阶段无法落地。改为在 `search` 原子内部做多轮 + 覆盖度判定。

**实现落点**：`packages/patent/patent-core/src/atoms/handlers/builtin/search.ts`（改造现有 handler）+ `search-coverage.ts`（新纯函数文件）。

```ts
// 只列**可算**维度。nuo 的 hit 有 patent/title/assignee/publication_date/priority_date/abstract/url
// （vendor/nuo-patent/dist/index.d.ts:415-425）；分类号与引证不可得（评审 MAJ-6 + F-0 核验）。
export type SearchDimension = 'keyword-family' | 'source-diversity' | 'time-spread' | 'assignee'

export type SearchCoverageReport = {
  dimensions: Record<SearchDimension, { covered: boolean; hits: number; queries: string[] }>
  coveredCount: number
  threshold: number
  passed: boolean
  rounds: Array<{ round: number; query: string; hits: number; dimension: SearchDimension }>
}
```

Handler 改造（示意）：

```
for round in 1..maxSearchRounds:
  query = round===1 ? baseQuery : nextQuery(baseQuery, uncoveredDimensions)
  hits = provider.search(query, { maxResults })
  merge into prior_art（沿用既有去重）
  coverage = assessSearchCoverage(prior_art, baseQuery)   // 纯函数
  if coverage.passed: break
return { search_summary, prior_art, search_coverage_report, search_coverage_passed, search_rounds }
```

**`search_summary` 的合并格式（评审 MAJ-2）**：它是 `outputSchema[0]`（主输出键），下游提示词按它读。多轮后固定三行：

```
检索到 N 篇（M 轮）：第 1 轮「<query1>」k1 篇；第 2 轮「<query2>」k2 篇……
覆盖度：keyword-family ✓ / source-diversity ✗ / time-spread 未评估（门槛 2）
末条非空命中：<第一条标题>
```

N 必须等于 `prior_art.length`（去重后），否则下游看到的"检索到 N 篇"与引用核对会错位。

**配置**（`Config`，不写死）：

```ts
/** 检索最大轮次（含首轮）；1 等于回到单次检索。 */
maxSearchRounds?: number          // 默认 3
/** 覆盖度门槛：正交维度至少覆盖几类（keyword-family/classification/citation/assignee）。 */
minOrthogonalDimensions?: number  // 已定 2（preset 配；默认 0 表示不判定）
/** 覆盖度未达门槛时的处置：'warn' 放行并记录，'block' 由 legal_gaps 翻转。 */
searchCoverageGate?: 'warn' | 'block'  // 默认 'warn'
```

**为什么不复用 manifest 的 `retry`**：阶段级 retry 会重跑整个 `search`（含 `generate_keywords` 之前的状态），且 `rewindTo` 语义是"回退到某阶段"；这里需要的是"同一阶段内追加轮次"，用 manifest retry 会放大成本且丢中间结果。

**legal_gaps**：`disclosure` profile 增 `search-coverage` 项，`severity` 跟随 `searchCoverageGate`（warn → 不翻转，block → 翻转）。

### 3.2 P2-3 `figure_consistency` 阶段

**为什么需要**：`figure_analysis` 读的是图（产 `figure_analysis`），`draft_specification` 写的是正文；两者之间的**标记表 ↔ 正文**双向一致没有任何执行点（`validate_specification` 只查形式项）。

**落点**：`packages/patent/patent-tools/src/atoms/figure-consistency.ts`（新文件），manifest 插在 `spec_check` 之后、`enablement_report` 之前（正文已生成，图已分析）。

```ts
export const figureConsistencyAtom: Atom = {
  name: 'figure-consistency',
  description: '附图标记双向一致性（确定性）：正文引用的标号须存在于附图标记表；标记表中的每项须在正文出现；图号引用须在附图说明范围内',
  category: 'gate',   // AtomCategory 只有 search/extract/compare/reason/gate，没有 'check'
  inputSchema: ['specification', 'figure_analysis', 'drawing_descriptions', 'drawing_count'],
  outputSchema: ['figure_consistency_report', 'figure_consistency_passed'],
}
```

判定三条：
1. 正文中形如「附图标记 N」或数字前缀的结构标号 ∉ `figureNumeralsFile` 的标号集合 → `error`（细则 21.2 双向一致）。
2. 标记表中的标号在正文中从未出现 → `warning`（可能被漏引）。
3. 正文引用的「图 N」超出 `drawing_count` / 附图说明条目 → `error`。

**预算**：+1 阶段，需 preset 配 `workflowStageBudget: 32`。

**legal_gaps**：`disclosure` profile 增 `figure-consistency` 项，首期 `warn`。

### 3.3 P2-4 开关与回滚

```yaml
# patent.patch.yml — patent-tools 行
workflowStageBudget: 32
maxSearchRounds: 3
minOrthogonalDimensions: 3
searchCoverageGate: warn
```

- 检索回到单轮：`maxSearchRounds: 1`。
- 关闭图检：`figureConsistencyEnabled: false`（新 Config），阶段仍在但立即降级为空报告，`legal_gaps` 记 `not-assessed`。
- 彻底回滚：撤 PR；preset 配置同步回退。

## 4. 测试与验收矩阵

| ID | 单元测试 | 集成夹具 | 快照/门禁断言 |
|---|---|---|---|
| P0-1 | `claim-lint` atom：编号缺口 / 多项从属无引用基础 / 空文本降级 3 例 | 答复链改权项夹具 | manifest 阶段序测试（15→17）；`claim_lint_passed=false` 时 `legal_gaps` 该项 `failed` |
| P0-3 | `reconcileResponseLedger`：单轮全新增 / 双轮销账 / 双轮仍存在 / 本轮新增 4 例 | 同一案件连跑两次的夹具 | `blockingOpen=0` 才通过；矩阵三态渲染 |
| P0-4 | guidance 文本断言（含「缺少上一轮交付物」） | 无 artifacts 的答复 run | 结果含 `artifactsMissing`；正文不出现"（如有）"表述 |
| P1-1 | `put/get/listArtifact`：同名不同内容产生两文件；digest 稳定；只读 | 撰写 run 落盘 | `index.json` 7→6 类条目正确 |
| P1-2 | ref 不存在 / digest 不符 / 无 caseId 三例均 fail-loud | 答复 run 传 artifacts | 不传时全量快照与改前逐字节一致 |
| P1-3 | `diffClaims`：未改 / 新增从权 / 并入独权 / 删除 4 例 | 两版权项文本 | `basisHint` 分布正确 |
| P1-4 | 无 previous 时保留默认 + `artifacts_missing` | 第二次答复夹具 | 不再出现「删除权利要求 1」 |
| P2-1 | `assessSearchCoverage`：4 类维度全覆盖 / 缺 1 类 / 缺 2 类 | 固定 prior_art 集合 | `maxSearchRounds:1` 时与改前逐字节一致 |
| P2-3 | 正文标号不在表 / 表标号不在正文 / 图号超范围 3 例 | 一篇含附图的撰写案 | `workflowStageBudget` 未上调时插件加载失败（负控制） |

## 5. 迁移与兼容

1. `manifestRevision`：`WorkflowManifest` 增可选 `manifestRevision?: string`，run 结果与 `patent/workflow-run` 事件带该字段；旧记录无此字段即旧定义。不与 `guidelineRevision`（指南版本）混用。
2. `legal_gaps` 新项首期 `warn`，一个发布周期后升 `block`；升 `block` 前先跑存量案件回归，把命中清单作为升级指南的一项。
3. `artifacts` 是可选入参，不传时零行为变化；`index.json` 损坏时 `listArtifacts` 返回空并报 `persistWarning`，不阻断 run。
4. 阶段预算上调只发生在 preset，仓库默认 `29` 不变；其他部署不受影响。
5. `manifest-atoms.spec.ts` 的 `≤29` 断言改为"默认预算 + 预留"两档写法（评审 MAJ-4），不直接放宽到 32，避免哨兵失效。
6. 披露链新增回归保护（评审 BLK-2）：`snapshots/session/` 目前无 disclosure 场景，PR-7 必须补。

## 6. 需要评审拍板的 5 个点

| # | 问题 | 建议 | 备选与代价 |
|---|---|---|---|
| 1 | 是否接受 preset 上调 `workflowStageBudget` 到 32 | **已定：接受**（preset 层配 32，仓库默认 29 不动） | 不接受则 `figure_consistency` 须并入 `spec_check` 的第二种 mode，职责变混、可观测性下降 |
| 2 | `minOrthogonalDimensions` 取 3 还是 2 | **已定：2（首期）**。F-0 核验后：命中带 `assignee`、不带分类号，可算维度 **4 类**；`assignee` 当前未映射，补 1 行后可升 3 | 取 2 门槛偏低，须靠"维度定义可算且互不重叠"补偿；取 3 在首期会在 `assignee` 未映射时只剩 3 维可用、且必须全中 |
| 3 | `artifacts` 是否强制要求 `caseId` | 强制 | 放开则制品无处存放，只能退化成内联文本参数（与决策一相反） |
| 4 | `response_ledger` 的 `blockingOpen>0` 是否拦交付 | 首期不拦（warn），账本先只报告 | 首期就拦会让存量答复全部重跑 |
| 5 | `figure_consistency` 首期 warn 还是 block | warn | block 需先完成 §5 第 2 条的存量回归 |

## 7. 建议的执行切分（便于评审按块批准）

- **块 A（P0-1/P0-2）**：`claim_lint` 阶段 + legal_gaps 项 — 最小可合并单元，不含账本。
- **块 B（P0-3）**：`response_ledger` + legal_gaps 项 — 依赖块 A 的输出键。
- **块 C（P0-4）**：preset 文风与 guidance — 纯配置，可独立合并。
- **块 D（P1-1/P1-2）**：制品存储 + run 入参 — 两者必须同批，否则入参无消费者。
- **块 E（P1-3/P1-4/P1-5）**：diff 纯函数 + 工具 + `response-plan` + 写回 — 依赖块 D。
- **块 F（P2-1/P2-2）**：检索多轮 + 覆盖度 — 独立，不依赖 A–E。
- **块 G（P2-3/P2-4）**：图检 + 预算配置 — 独立，依赖块 D 的采集表（可选）。

## 8. 块 A 施工单（补丁级，可开工）

块 A = P0-1 + P0-2：`claim_lint` 阶段 + `legal_gaps('oa-response')` 项。它是本方案里唯一"不依赖其它块、可独立合并、可独立回滚"的最小单元。

### 8.1 代码改动（4 个文件）

| 文件 | 动作 | 改动 |
|---|---|---|
| `packages/patent/patent-core/src/atoms/handlers/builtin/claim-lint.ts` | 新增 | Atom + Handler，复用同包 `lintClaimText`（`src/claim-lint/checks.ts:426`） |
| `packages/patent/patent-core/src/atoms/handlers/builtin/index.ts` | 改 | 导出 `claimLintAtom`、`ClaimLintHandler` |
| `packages/patent/patent-core/src/atoms/index.ts` | 改 | `registerBuiltinAtoms()` 加一行注册；builtin 转发补一行 |
| `packages/patent/patent-workflow/src/workflow/manifests.ts` | 改 | OA 链在 `amendment_basis` 之后插 `claim_lint` |
| `packages/patent/patent-tools/src/atoms/legal-gaps.ts` | 改 | `'oa-response'` 数组追加 `CLAIM_LINT_CHECK`（warn） |

**为什么 atom 放 patent-core 而不是 patent-tools**：`lintClaimText` 是 patent-core 的纯函数，handler 不依赖 patent-tools 的任何服务，放进 `registerBuiltinAtoms()` 即可全局可用；放 patent-tools 反而要加进 `registerPackageAtoms` 的 9 项列表，扩大插件加载面。

### 8.2 同批必须同步的 6 处（不同步会红或会撒谎）

| # | 位置 | 内容 | 为什么同批 |
|---|---|---|---|
| 1 | `packages/patent/patent-workflow/tests/manifest-atoms.spec.ts:107` | `patent_oa_response_v1: 15` → `17` | 精确阶段数断言，不同步直接失败 |
| 2 | `scripts/verify-patent-team-stages.ts:65-77` | `requiredStages` 增 `claim-lint` | 团队技能必须点名新阶段，否则团队 DAG 与 manifest 漂移（2026-11-04 计划已指出这类漂移） |
| 3 | `packages/bundle/web-app/skills/patent/patent-team-composition/SKILL.md` 场景三 | 任务表增一行：修改后权项形式核验 | 同上；脚本校验技能文本含该阶段 |
| 4 | `docs/subsystems/patent.md:7` + `patent.zh.md` | "15 stages, five of them model-backed" → "17 stages, five of them model-backed"，阶段序补 `claim_lint` | 文档与代码同批（AGENTS.md）；中英配对同步 |
| 5 | `packages/self-evolve/self-evolve-benchmark/examples/patent-oas/README.md:49` | 成本核算处的 "15 stages" → 17 | 该处是成本说明，不改会让读者按 15 估预算 |
| 6 | `docs/upgrade-guide/v<next>/patent-oa-claim-lint/guide.md` | 新增升级指南 | 阶段数、run 记录、快照与成本都变，属外部可感知变更（AGENTS.md 强制） |

**不要改**：`docs/upgrade-guide/v0.2.2-alpha.2/**` 与 `docs/TECH_DEBT.md:389` 的历史数字——它们记录已发布版本的事实，改了等于改历史。`docs/TECH_DEBT.md` 可选择追加一行说明本次新增（非必需）。

### 8.3 精确代码骨架

Atom 与 Handler（`claim-lint.ts`，示意）：

```ts
import { getStateString } from '../../handler.ts'
import type { Atom, PipelineState, StageExecuteInput, StageHandler } from '../../handler.ts'
import { degraded } from './llm.ts'
import { lintClaimText } from '../../../claim-lint/checks.ts'

export const claimLintAtom: Atom = {
  name: 'claim-lint',
  description: '修改后权利要求形式审查（确定性）：编号连续、引用方向、多项从属引用基础；不改权项的答复按未修改处理并标注检查对象',
  category: 'gate',
  inputSchema: ['claims_draft', 'claims'],
  outputSchema: ['claim_lint_report', 'claim_lint_passed', 'claim_lint_findings'],
}

export class ClaimLintHandler implements StageHandler {
  readonly name = 'claim-lint'
  readonly category = 'gate' as const

  async execute(input: StageExecuteInput): Promise<PipelineState> {
    const drafted = getStateString(input.state, 'claims_draft').trim()
    const supplied = getStateString(input.state, 'claims').trim()
    // 检查对象优先级：本次改后权项 > 调用方传入的权项。
    const source = drafted.length > 0 ? 'claims_draft' : supplied.length > 0 ? 'claims' : ''
    if (source === '') return degraded('claim-lint', '没有可检查的权利要求文本（答复未修改权项时属正常）')
    const report = lintClaimText(source === 'claims_draft' ? drafted : supplied)
    const origin = source === 'claims_draft' ? '本次修改后的权利要求' : 'claims 入参（可能是审查员引用的权利要求，非申请人文本）'
    return {
      claim_lint_report: `${report.passed ? '通过' : '未通过'}（检查对象：${origin}）\n${renderReport(report)}`,
      claim_lint_passed: report.passed,
      claim_lint_findings: report.findings,
    }
  }
}
```

manifest 阶段（`manifests.ts`，OA 链 `amendment_basis` 之后）：

```ts
{
  id: 'claim_lint',
  strategy: 'chain',
  description: '修改后权利要求形式审查（确定性）：编号连续、引用方向、多项从属引用基础；不改权项的答复记检查对象来源',
  atom: 'claim-lint',
},
```

legal_gaps 项（`legal-gaps.ts`，追加到 `'oa-response'` 数组末尾）：

```ts
const CLAIM_LINT_CHECK: LegalGapCheckpoint = {
  id: 'claim-lint',
  provision: '专利法实施细则第二十二条第二款（编号）、第二十三条第三款（从属限定）、《专利审查指南》第二部分第二章 3.3.2（多项从属择一引用与引用基础）', // 已核验 2026-12-02
  label: '权利要求书形式审查（编号连续、引用方向、多项从属引用基础）',
  severity: 'warn',
  assessKeys: ['claim_lint_report'],
  failureKey: 'claim_lint_passed',
  revisionTarget: false,
}
```

### 8.4 测试

| 类型 | 文件 | 用例 |
|---|---|---|
| 新增单测 | `packages/patent/patent-core/tests/claim-lint-atom.spec.ts` | ①编号缺口 → `passed=false`；②多项从属缺引用基础 → 命中对应 rule；③文本为空 → 降级且不写 `claim_lint_passed` |
| 新增单测 | 同上 | ④只有 `claims` 无 `claims_draft` → 报告首行标注"claims 入参（可能是审查员引用文本）" |
| 改动 | `packages/patent/patent-workflow/tests/manifest-atoms.spec.ts:107` | 15 → 17；`:114` 的 ≤29 与 `:138` 的模型阶段 5 **保持不变**（新阶段确定性，不计模型预算） |
| 新增单测 | `packages/patent/patent-tools/tests/legal-gaps.spec.ts`（若已有则追加） | `claim_lint_passed=false` → 该项 `failed`，且 `legal_gaps_passed` **不翻转**（warn 期） |
| 快照 | `snapshots/session/patent-oa-response/`、`snapshots/session/patent-oa-chain/` | 需重录：`workspace.expected/.../CN2024-0001__patent_oa_response_v1.json` 会多一个阶段条目 |

### 8.5 验收命令

```sh
pnpm vitest run packages/patent/patent-core/tests packages/patent/patent-workflow/tests/manifest-atoms.spec.ts
pnpm vitest run packages/patent/patent-tools/tests/legal-gaps.spec.ts
pnpm typecheck
pnpm run verify-patent-team-stages
pnpm run test:snapshot -t patent-oa          # 重录后跑回放
pnpm run doc-sync                            # 改了 docs/subsystems 与新增升级指南
```

### 8.6 提交切分（3 个 commit，各自可回滚）

1. `feat(patent-core): claim-lint 原子` — atom + handler + 注册 + 单测。
2. `feat(patent-workflow): 答复链加 claim_lint 阶段` — manifest + 阶段数断言 + 团队技能/脚本 + 文档三处 + 升级指南。
3. `feat(patent-tools): legal_gaps 收录 claim-lint` — 检查项 + 单测。

顺序不能颠倒：commit 2 依赖 commit 1 的 atom 已注册（`validateWorkflowManifest` 的未知 atom 检查在无处理器时先失败）。

### 8.7 风险与待定

| 风险 | 处置 |
|---|---|
| **误检**：`claims` 入参可能是审查员引用的权项，不是申请人文本 | 优先 `claims_draft`；只有回退时才用 `claims`，且报告首行标注来源；不回退时判 `not-assessed` |
| 纯争辩答复（未改权项）没有 `claims_draft` | 走 `claims` 回退；两者都空则降级，`legal_gaps` 记 `not-assessed` 而非 `passed` |
| 模型阶段预算（14）已被披露链顶满 | 本块新增的两个阶段都是确定性，`manifest-atoms.spec.ts:138` 的 5 不变；任何后续块不得引入模型阶段 |
| 快照重录需要 `DEEPSEEK_API_KEY` | 本地带 key 重录，不手改 expected；CI 无 key 时该场景自跳过，不能用改期望值"过"测试 |

**条款号已核验（2026-12-02）**：细则第二十二条第二款要求"有几项权利要求的，应当用阿拉伯数字顺序编号"；第二十三条第三款要求"从属权利要求应当用附加的技术特征，对引用的权利要求作进一步限定"；多项从属的择一引用与"不得作为另一项多项从属权利要求的引用基础"见《专利审查指南》第二部分第二章 3.3.2（`cn-examination-guidelines.yaml:4007-4017`），初审侧同规则见第一部分第二章 7.4（`:1948-1970`）。

## 9. 块 B 施工单（response_ledger）

块 B = P0-3。**依赖块 A**（账本折叠 `claim_lint_findings`）。

### 9.1 两处对草案的修正（先说清楚，避免照着错的位置实现）

| # | 草案原写法 | 修正 | 为什么 |
|---|---|---|---|
| 1 | 账本放 `legal_gaps` 之后、`approval` 之前 | **放 `legal_gaps` 之前** | `legal_gaps` 要收录 `response-ledger` 项并读它的报告键；放后面则 legal_gaps 永远读不到 |
| 2 | 直接复用 `revision-ledger` 的折叠 | 复用**模式与渲染风格**，不复用函数 | 后者读 `REVISION_LEDGER_ROUNDS_KEY`（draft-review 轮次），输入来源不同 |

修正后的 OA 链权威序（块 A + 块 B 后 **18 阶段**）：

```
dispute-framing → parse → dispute-framing-refine → claim-chart → response-plan
→ adversary-model → generate_keywords → draft → tighten → slop_gate
→ adversary-review → response_check → amendment_basis → claim_lint
→ response_ledger → legal_gaps → approval
```

### 9.2 B-0 前置：让 `response_check` 输出结构化 findings

现状：`response-check.ts` 只写 `response_check_report`（中文文本）、`response_check_passed`、`response_concision_report`；命中明细只在渲染后的文本里。账本若靠正则解析中文报告，规则改名或措辞调整就会静默少算。

改动（`packages/patent/patent-tools/src/atoms/response-check.ts`）：

```ts
// 新增输出键（不改判定逻辑）
outputSchema: [..., 'response_check_findings', 'response_concision_findings']
```

元素结构：

```ts
export type ResponseCheckFinding = {
  ruleId: string              // PR-OA-005 … 011
  channel: 'compliance' | 'concision'
  severity: 'error' | 'warning'
  message: string
}
```

**修正（评审 MAJ-1）**：结构化数据本来就在——`response-check.ts:249` 渲染的正是 `violation.ruleId / severity / action / ruleName / message / basis`。B-0 不是"从文本解析"，而是把已有的 violations 数组与通道划分（`channelOf`，`response-check.ts:132-136`）**暴露成两个新输出键**。验收应断言：`response_check_findings.length` 等于报告里 `- [` 开头的行数，且通道划分与 `channelOf` 一致。

### 9.3 B-1 纯函数与适配器

`packages/patent/patent-tools/src/atoms/response-ledger.ts`（新文件）。

```ts
export type ResponseLedgerSource = 'response-check' | 'adversary-review' | 'amendment-basis' | 'claim-lint'

export type ResponseLedgerFinding = {
  findingId: string        // 稳定 id：见下表口径
  source: ResponseLedgerSource
  provision?: string
  locator?: string
  detail: string
  severity: 'block' | 'warn'
}

export type ResponseLedgerSummary = {
  roundCount: number       // 有上一轮制品时 2，否则 1
  entries: Array<ResponseLedgerFinding & { firstRound: number; lastSeenRound: number; persisting: boolean }>
  resolved: number
  persisting: number
  introduced: number
  blockingOpen: number     // 仍存在的 block 级条数
  passed: boolean          // blockingOpen === 0
}
```

**findingId 口径**（稳定性的来源，写死在这里而不是靠措辞）：

| 源 | findingId | severity |
|---|---|---|
| `response-check` | `oa:<ruleId>`（如 `oa:PR-OA-007`） | compliance 通道 → block；concision 通道 → warn |
| `adversary-review` | `adv:<ruleId 或 dispute 的稳定键>` | warn（既有语义就是 warn） |
| `amendment-basis` | `amend:<violation 的权项号或序号>` | block（既有 `amendment-basis` 项就是 block） |
| `claim-lint` | `lint:<rule>@<claim 或 document>` | warn（块 A 首期） |

**适配器**（每个源一个，读不到就返回空数组，不抛）：

```ts
function toFinding(source: ResponseLedgerSource, raw: unknown): ResponseLedgerFinding | undefined
```

四个源都已是结构化（块 A 的 `claim_lint_findings`、`adversary_review_disputes`、`amendment_basis_violations`、B-0 的 `response_check_findings`），适配器只做字段映射与 id 生成，**不做文本解析**。

### 9.4 B-2 Atom 与 Handler

```ts
export const responseLedgerAtom: Atom = {
  name: 'response-ledger',
  description: '答复合规账本（确定性）：把答复规范检查、换位审查、修改依据检查与权项形式检查的 finding 按稳定 id 折叠成销账矩阵，并给出仍存在的 block 级条数',
  category: 'gate',
  inputSchema: [
    'response_check_findings', 'adversary_review_disputes',
    'amendment_basis_violations', 'claim_lint_findings',
    '__artifacts',
  ],
  outputSchema: ['response_ledger_report', 'response_ledger_passed', 'response_ledger_matrix'],
}
```

Handler：读四个数组 → 适配 → 若有 `__artifacts.previous_ledger`（P1 才提供）则做跨轮折叠，否则 `roundCount=1`；输出报告 + 矩阵 + `passed`。

`__artifacts` 键在块 D 之前不存在，读不到即按单轮处理（**块 B 不依赖块 D**）。

### 9.5 B-3/B-4 manifest 与 legal_gaps

manifest 插入（`claim_lint` 之后）：

```ts
{
  id: 'response_ledger',
  strategy: 'chain',
  description: '答复合规账本（确定性）：多源 finding 折叠成销账矩阵，block 级仍存在条数作为交付前检查',
  atom: 'response-ledger',
},
```

legal_gaps 项（`'oa-response'` 数组末尾，块 A 的 claim-lint 项之后）：

```ts
const RESPONSE_LEDGER_CHECK: LegalGapCheckpoint = {
  id: 'response-ledger',
  provision: '答复撰写规范：多源检查的销账与残余阻断项',
  label: '答复账本：block 级 finding 是否仍有未销账项',
  severity: 'warn',          // 首期 warn（决策 4）；一个周期后视存量回归再升 block
  assessKeys: ['response_ledger_report'],
  failureKey: 'response_ledger_passed',
  revisionTarget: false,
}
```

### 9.6 块 B 的同批同步清单

| # | 位置 | 改动 |
|---|---|---|
| 1 | `manifest-atoms.spec.ts:107` | `17` → `18` |
| 2 | `docs/subsystems/patent.md:7` + `patent.zh.md` | "17 stages" → "18 stages"，阶段序补 `response_ledger` |
| 3 | `scripts/verify-patent-team-stages.ts` | `requiredStages` 增 `response_ledger` |
| 4 | `patent-team-composition/SKILL.md` 场景三 | 答复包增"账本复核"任务（capain 收口前看 `blockingOpen`） |
| 5 | `self-evolve` 的 `patent-oas/README.md:49` | 阶段数与成本说明 |
| 6 | 升级指南 | 与块 A 合并成一份，或独立一节 |

### 9.7 块 B 测试

| 类型 | 用例 |
|---|---|
| 单测（纯函数） | ①单轮：四个源各 1 条 → `introduced=4`、`blockingOpen` 等于 block 数；②`claim_lint_findings` 为空数组 → 不产生条目也不报错；③`adversary_review_disputes` 非数组（旧 run/降级）→ 该源按空处理 |
| 单测（handler） | ④四个键全缺 → 降级且不写 `response_ledger_passed`；⑤`blockingOpen>0` → `passed=false` 但 legal_gaps 该项在 warn 期不翻转 |
| 集成 | ⑥一次完整答复 run 的报告里出现逐条矩阵；⑦快照重录后 `workflow-runs/*.json` 多一条 `response_ledger` 阶段 |
| 负控制 | ⑧把 `response_check_findings` 改成文本 → 账本记该源为"未提供结构化结果"，不静默漏算 |

### 9.8 块 B 提交切分

1. `feat(patent-tools): response-check 输出结构化 findings`（B-0，无行为变化）
2. `feat(patent-tools): response-ledger 原子与折叠`（B-1/B-2 + 单测）
3. `feat(patent-workflow): 答复链加 response_ledger 阶段`（B-3 + 阶段数断言 + 同步 6 处）

## 10. 块 C 施工单（preset 文风与修订轮指引）

块 C = P0-4。它跨**两处**：preset 配置（`stagePatterns`）与源码常量（`draft.guidance`）。草案原称"纯配置"不准确，此处更正。

### 10.1 C-1 preset：给 `draft` 加写作模式

`packages/bundle/web-app/presets/patent.patch.yml` 的 `writing-patterns` 行，`stagePatterns` 增：

```yaml
                  stagePatterns:
                    # …既有 claim_strategy / draft_claims / draft_specification /
                    #   spec_check / enablement_report / claim_breadth / response-plan 不动…
                    draft:
                      - wp-oa-novelty-separate
                      - wp-oa-inventiveness-3step
                      - wp-oa-clarity-support
```

三条硬约束（已在源码核验）：

1. **每条 id 必须存在于随包语料**（`resolveStagePatterns` 对不存在的 id 抛 `WritingPatternError`）；上面三条已核验存在。
2. **每个阶段必须 3–5 条**（少于 3 或多于 5 都抛错）。所以不能只加 1–2 条。
3. **必须改 preset 源文件本身**。用 profile 的 `cordis.patch.yml` 写 `- id: writing-patterns` 覆盖是**无效的**——patch 层只按 loader entry 的 id 匹配、不进入 preset 的 `config.plugins` 数组；要改 preset 内的插件配置只能改 preset 源文件（或改 preset 生成入口）。

### 10.2 C-2 源码：修订轮指引改为"缺制品即显式降级"

`packages/patent/patent-workflow/src/workflow/manifests.ts` 的 `draft.guidance`：删除现有三段（"修订轮（第二次及以后答复）的修改认定"及其两条 `-` 分支），替换为：

```
修订轮的权威输入：上一轮权项与答复正文只能来自 artifacts（oa_previous_claims / oa_previous）。
- 提供了 artifacts：按 response-plan 的 diff 结果陈述修改事实，逐处给出修改前文本、修改后文本与原文依据。
- 未提供 artifacts：按「本次未修改权利要求」陈述，并在正文末尾单列一行「缺少上一轮交付物，修改事实未核对」；
  不得写「删除前次答复中的进一步限定（如有）」这类附条件表述，也不得据 claims 参数的行首编号推断修改。
```

同时把"四选一答复方向"段落里与修订轮耦合的措辞保留（它不依赖上一轮），只删"修订轮"那三段。

**为什么放在块 C**：这段文字直接影响模型如何认定修改事实，与 `stagePatterns` 同属"提示词面"，同批重录快照更经济。

### 10.3 C-3 同批同步与验证

| # | 位置 | 动作 |
|---|---|---|
| 1 | `packages/bundle/web-app/tests/patent-preset.spec.ts` | 加断言：`writingPatterns` 服务的 `stageIds()` 含 `draft`；`compiledForStage('draft')` 非空 |
| 2 | `snapshots/session/patent-oa-response/`、`patent-oa-chain/` | 提示词变了 → **必须带 key 重录**，不能改期望值 |
| 3 | `docs/subsystems/patent.md` | 不需改（阶段序未变） |
| 4 | upgrade guide | 与块 A/B 合并一份 `patent-oa-response-stages`，说明阶段数、账本、文风与修订轮降级四项 |

### 10.4 块 C 提交切分

1. `feat(preset): 答复正文使用 oa_* 写作模式`（preset + 组合测试）
2. `feat(patent-workflow): 修订轮指引改为缺制品显式降级`（manifests + 快照重录）

**顺序**：两个 commit 都在块 A/B 之后合，避免快照重录两次（阶段序变一次、提示词变一次，合并为一次重录最省）。

### 10.5 块 B/C 的共同风险

| 风险 | 处置 |
|---|---|
| 账本误把"表达质量 warn"算进 `blockingOpen` | severity 映射写死在上表；concision 通道一律 warn |
| `adversary_review_disputes` 在旧 run 里字段缺失 | 适配器返回空数组 + 报告注明"该源未提供结构化结果"，不当作"无问题" |
| 快照重录依赖本地 key | 无 key 的环境只跑旧场景回放；重录结果随 PR 提交，不允许手改 expected |
| preset 配置写错导致插件加载失败 | `resolveStagePatterns` 是 fail-loud；CI 的 `patent-preset.spec.ts` 会先红 |

## 11. 块 D 施工单（制品存储 + run 入参）

块 D = P1-1 + P1-2。两块**必须同批**：制品存储没有消费者等于写完没人读，`artifacts` 入参没有存储等于读到空。

### 11.1 先说一个技术障碍（决定本块形态）

`WorkflowRunResult` 只带每个阶段的 `output`（该阶段主输出键的**文本**），不带执行态 `state`（`patent-core/src/workflow/types.ts:307-338`、`:247-260`）。而制品需要的是 `claims_draft`、`specification`、`claim_strategy` 这些**具体状态键**，其中 `claim_strategy` 主输出是策略摘要，结构化表在另一个键上。

三个可选形态：

| 方案 | 做法 | 代价 | 结论 |
|---|---|---|---|
| **D1（推荐）** | `WorkflowRunOptions` 增可选只读回调 `onStageOutput?(stageId: string, state: PipelineState): void`，执行器在每阶段写入 state 后调用；`runWorkflowWithPersist` 接到制品采集器 | 触及 `executor.ts` 一处 + 类型 + service 转发；与既有 `onStage` 同族 | ✅ 制品拿到权威 state，未来其它制品无需再改执行器 |
| D2 | 只从 `result.stages[].output` 取 | 零执行器改动 | ❌ `claim_strategy` / `feature_table` 存不进去，答复链的 `previous_claim_strategy` 直接缺失 |
| D3 | manifest 末尾加"制品导出"阶段 | +1 阶段 | ❌ 撰写链 29 已顶满预算，且每加一次制品就多一个阶段 |

**本施工单按 D1 写。** 方案文档里"不改执行器"的表述需随之修正为"只加一个只读回调，不改执行序与回退语义"。

### 11.2 D-1 制品存储模块

新文件 `packages/patent/patent-workflow/src/artifacts/store.ts`，从包入口导出（`patent-workflow/src/index.ts`）。

```ts
export type ArtifactName =
  | 'claims_draft' | 'specification' | 'claim_strategy'
  | 'feature_table' | 'oa_previous' | 'oa_previous_claims'

export type ArtifactMeta = {
  name: ArtifactName
  ref: string                 // `${name}@${digest}`
  digest: string              // sha256(text) 前 12 位
  bytes: number
  stageId: string
  manifestId: string
  runId: string
  manifestRevision?: string
  createdAt: string           // ISO 8601 带时区
}

export function putArtifact(caseDir: string, write: { name: ArtifactName; text: string; stageId: string; manifestId: string; runId: string; manifestRevision?: string }): ArtifactMeta
export function getArtifact(caseDir: string, ref: string): { text: string; meta: ArtifactMeta }
export function listArtifacts(caseDir: string): ArtifactMeta[]
```

落盘：
- 目录 `<caseDir>/artifacts/`（与 `workflow-runs/` 平级，`caseDir` 复用 `resolveWorkflowRunsDir` 的解析规则取父目录）。
- 文件名 `<name>@<digest>.md`；**内容写后只读**，同内容重复写为幂等（同文件不重写）。
- `index.json`（`{ version: 1, caseId, artifacts: ArtifactMeta[] }`）读改写顺序化；写入用 `writeFileAtomic`（`workflow-helpers.ts` 已有）。
- `getArtifact` 的 `ref` 校验：格式错 / 文件不存在 / 内容 digest 与 ref 不符 → 抛 `ArtifactError`（fail-loud，不返回空文本）。

### 11.3 D-2 采集与写回

**回调**（`patent-core/src/workflow/types.ts` 的 `WorkflowRunOptions`）：

```ts
/**
 * 每阶段写入 state 后的只读回调；用于把具名状态键导出为案件制品。
 * 不接受返回值、不允许改 state；抛错按该阶段降级处理（见采集器的 try/catch）。
 */
onStageOutput?: (stageId: string, state: PipelineState) => void
```

`executor.ts` 在阶段输出合并进 state 之后调用一次（与 `onStage` 的调用点相邻）。

**采集表**（`packages/patent/patent-workflow/src/artifacts/collect.ts`）：

| 制品名 | 取 state 键 | 采集阶段 |
|---|---|---|
| `claims_draft` | `claims_draft` | `draft_claims`（撰写）/ `draft`（答复，由 `oa_previous_claims` 覆盖） |
| `specification` | `specification` | `draft_specification` |
| `claim_strategy` | `claim_strategy_report` ?? `claim_strategy`（序列化） | `claim_strategy` |
| `feature_table` | 特征表投影键（`claim_strategy` 内） | `claim_strategy` |
| `oa_previous_claims` | `claims_draft` | 答复链 `draft` |
| `oa_previous` | `draft_tightened` ?? `draft` | 答复链 `tighten`/`slop_gate` 之后 |

空文本不写制品（不产生空文件），在 `index.json` 里也不出现。

**写回时机**：`runManifest` 里 `writeRunArtifacts(...)` 之后调用 `collectAndPutArtifacts(caseDir, manifest, collected)`；失败只进 `persistWarning`，不影响 run 结果。

**续跑补采（评审 BLK-4）**：续跑会跳过已完成阶段，`onStageOutput` 不会为它们触发，制品目录一旦被删就无法补回。补采路径：读取 `workflow-runs/<runId>.json` 的 `stages[]`，用 `stageId` 反查采集表，把**主输出键**的 `output` 写入制品（结构化键如 `claim_strategy` 无法补采，报告中标注 `recovered-from-run: partial`）。

### 11.4 D-3 run 入参 `artifacts`

参数（`patent-workflow-run.ts`，与既有参数并列）：

```ts
artifacts: {
  type: 'object',
  additionalProperties: { type: 'string' },
  description: 'Named artifact references (`name@digest`) produced by an earlier run in the same case; requires caseId. Resolved into stage state before the run. An unresolved or mismatched reference fails before any stage executes.',
},
```

解析与注入（`buildWorkflowRunContext` 之前的 `resolveArtifacts()`）：

| 制品名 | state 键 | 备注 |
|---|---|---|
| `claims_draft` / `oa_previous_claims` | `claims` | 仅当调用方未显式传 `claims`；覆盖时记 `artifactsOverridden: ['claims']` |
| `oa_previous` | `previous_response` | 新键，`response-plan`/`draft` 读 |
| `specification` | `previous_specification` | 新键 |
| `claim_strategy` | `previous_claim_strategy` | 新键 |
| `feature_table` | `previous_feature_table` | 新键 |

- 无 `caseId` 传 `artifacts` → 运行前抛 `invalid_tool_input`（决策 3）。
- ref 校验失败 → 运行前抛错（fail-loud，不降级），理由：带着错版本跑完一轮比直接失败更贵。
- 成功后 run 结果增 `artifactsResolved: Array<{ name, digest, stageId }>`，并写入 `patent/workflow-run` 事件；未传时不出现该字段。

### 11.5 D-4 兼容与失败策略

| 场景 | 行为 |
|---|---|
| 不传 `artifacts` | 阶段序、输出键、结果字段与改前逐条一致（快照回归证明） |
| `index.json` 损坏 | `listArtifacts` 返回空并报 `persistWarning`；`getArtifact` 按 ref 直接读文件，不依赖索引 |
| 制品目录不可写 | run 正常完成，`persistNote` 追加制品失败原因 |
| 同内容重复采集 | 幂等（同 digest 同文件） |
| 旧案件无 `artifacts/` | 首次采集时创建；无目录不影响读取（`getArtifact` 只在被显式引用时读） |

### 11.6 D-5 同批同步

| # | 位置 | 改动 |
|---|---|---|
| 1 | `snapshots/session/patent-oa-response/tool-schemas.expected.json` | `patent_workflow_run` 多一个 `artifacts` 参数 → 该快照需重录（全部 76 个里只有这 1 个含该工具） |
| 2 | `packages/patent/patent-workflow/README.md` | 增 `artifacts` 模块与 `onStageOutput` 说明 |
| 3 | `docs/subsystems/patent.md` | 若在 page 里描述 run 持久化，补制品目录一句 |
| 4 | 升级指南 | 与块 A/B/C 合并一份，增"制品目录新增、`artifacts` 参数新增"两条 |

### 11.7 D-6 测试

| 类型 | 用例 |
|---|---|
| 单测（store） | ①put→get 往返；②同内容幂等；③改内容生成新文件；④ref digest 不符抛错；⑤index 损坏时 list 返回空 + 警告 |
| 单测（采集） | ⑥空文本不写制品；⑦`claim_strategy` 从结构化键序列化；⑧采集器抛错不影响 run 结果 |
| 单测（入参） | ⑨无 caseId 传 artifacts → 抛错；⑩ref 不存在 → 抛错；⑪显式 `claims` 与制品同名时以显式为准并记 `artifactsOverridden` |
| 集成 | ⑫撰写 run 后 `artifacts/` 出现 5 类；⑬答复 run 传 `oa_previous_claims` 能读到；⑭不传时全量快照逐字节一致（回归） |

### 11.8 D-7 提交切分

1. `feat(patent-core): onStageOutput 只读回调`（执行器 + 类型 + service 转发）
2. `feat(patent-workflow): 案件制品存储与采集`
3. `feat(patent-tools): patent_workflow_run 支持 artifacts 引用`

## 12. 块 E 施工单（response_diff 与 response-plan）

块 E = P1-3 + P1-4 + P1-5。**依赖块 D**（`previous_claims` 只能来自制品）。

### 12.1 可复用件（先说清楚，避免重写）

| 能力 | 现成件 | 用途 |
|---|---|---|
| 权项解析 | `patent-core/src/claim-lint/parse.ts` 的 `parseClaimDocument(source)`（已导出） | 按权项号切分、取编号与引用关系 |
| 独立权项检测 | `patent-core/src/response/plan.ts` 注释点名的 `detectIndependentClaims` | 修"把权 1 当从属"的根因 |
| 答复计划骨架 | `patent-core/src/response/plan.ts` 的 `buildResponsePlan(notice, options)` | 扩展点就是 `ResponsePlanOptions` |

**根因修正**：`ResponsePlanOptions.independentClaims` 由调用方给；未给时全部按从属处理并报 `independent-claim-absent`（`plan.ts:47-56`、`:153-157`）。所以「claims 没有行首编号 → 权 1 被当从属」不是缺逻辑，是**入参没供给**。块 E 的修法是"从上一轮权项检测后传入"，不是重写计划器。

### 12.2 E-1 纯函数 `diffClaims`

新文件 `packages/patent/patent-core/src/claim-diff/index.ts`，从包入口导出。

```ts
export type ClaimDiffKind = 'added' | 'removed' | 'amended' | 'unchanged'

export type ClaimDiff = {
  claimNo: number
  kind: ClaimDiffKind
  before?: string
  after?: string
  /** 改动词的可能依据位置；'unresolved' 交给 amendment_basis 继续追 */
  basisHint: 'claims' | 'specification' | 'unresolved'
}

export type ClaimDiffReport = {
  changed: boolean
  diffs: ClaimDiff[]
  added: number
  removed: number
  amended: number
}

export function diffClaims(previous: string, next: string): ClaimDiffReport
```

口径：
- 两侧都先 `parseClaimDocument`，按权项号对齐（不按文本顺序猜）。
- 文本规范化：去行首编号、压缩空白、统一全/半角标点；规范化后相等即 `unchanged`。
- `removed` 必须带 `before`；`added` 必须带 `after`。
- `basisHint` 只做启发式：`amended` 且新文本特征词能在 `previous` 中找到 → `claims`；否则 `unresolved`（由 A33 检查继续追，diff 不下法律结论）。

### 12.3 E-2 工具 `response_diff`

`packages/patent/patent-tools/src/tool/response-diff.ts`，包纯函数 + `output.render`：

```ts
response_diff({ previous_claims: string, current_claims: string }) → ClaimDiffReport
```

渲染：逐项 `权项 N：未改 / 修改（前→后）/ 新增 / 删除`，末行给计数；`unresolved` 条目提示"依据待 A33 检查"。

**工具不影响块 A–D 的阶段序**，但会让 `tool-schemas.expected.json` 与工具计数（若有）变化，同批重录。

### 12.4 E-3 `response-plan` 改造

`patent-core/src/atoms/handlers/builtin/notice.ts`：

```ts
// responsePlanAtom
inputSchema: ['office_action', 'claims', 'previous_claims'],
outputSchema: ['response_plan', 'response_plan_summary', 'response_diff_report', 'claims_changed'],
```

Handler 内：

```
independent = detectIndependentClaims(claims)          // 既有函数
if (previous_claims 非空):
  diff = diffClaims(previous_claims, claims)
  claims_changed = diff.changed
  response_diff_report = renderClaimDiffReport(diff)
  若 !claims_changed：修改对照表产出"本次未修改"行，不生成删除/限定动作
else:
  claims_changed = undefined
  response_diff_report = '未提供上一轮权利要求，修改事实未核对'
```

`buildResponsePlan` 的 `options` 增 `previousClaims?: string`，内部据此调整 `independentClaims` 与 `amendmentRows`。

### 12.5 E-4 兜底与降级

| 情形 | 行为 |
|---|---|
| 无 `previous_claims` | 保留现有默认，输出 `artifacts_missing: ['oa_previous_claims']`；`draft` 的 guidance 据此走"未修改"陈述（块 C 已改） |
| 有 `previous_claims` 且 `changed=false` | 计划表只出"未修改"分支，禁止删除/限定动作 |
| `previous_claims` 解析失败 | 降级：按无 previous 处理，报告写明"上一轮权项无法解析" |

### 12.6 E-5 同批同步

| # | 位置 | 改动 |
|---|---|---|
| 1 | `snapshots/session/patent-oa-response/tool-schemas.expected.json` | 新增 `response_diff` 工具 → 重录 |
| 2 | `packages/patent/patent-workflow/README.md` | OA 链阶段说明里 `response-plan` 的输入变化 |
| 3 | `docs/subsystems/patent.md:7` | 若阶段序不变则不改；`draft` 的 guidance 变化属块 C |
| 4 | 升级指南 | 增"新增 response_diff 工具、response-plan 读写上一轮权项" |
| 5 | `patent-team-composition/SKILL.md` 场景三 t1 | 任务输入增"上一轮交付物（制品引用）" |

### 12.7 E-6 测试

| 类型 | 用例 |
|---|---|
| 单测（diff） | ①未改 → `changed=false` 且全 `unchanged`；②新增从权；③并入独权（删除从权 + 独权 amend）；④权项号重排 → 按号对齐不误判；⑤单侧解析失败 → 抛 `ArtifactError`/降级 |
| 单测（plan） | ⑥有 previous 且未改 → 不出现"删除权利要求 1"；⑦无 previous → 保留默认并带 `artifacts_missing` |
| 单测（tool） | ⑧`response_diff` 渲染逐项与计数正确 |
| 集成 | ⑨同一案件连跑两次：第二次无 `--previous` 时结果标缺，传制品时结论正确 |

### 12.8 E-7 提交切分

1. `feat(patent-core): claim-diff 纯函数`
2. `feat(patent-tools): response_diff 工具`
3. `feat(patent-core): response-plan 消费上一轮权项`
4. `feat(patent-workflow): 答复链写回 oa_previous* 制品`（块 D 的采集表接入）

### 12.9 块 D/E 的共同风险

| 风险 | 处置 |
|---|---|
| `onStageOutput` 回调被误用来改 state | 类型上只给 `PipelineState` 只读视图；回调返回值忽略；文档写明"只读导出" |
| 制品成为第二个事实源 | 制品只存"跨程序输入"，run 记录仍是权威；`index.json` 只记元数据 |
| `basisHint` 被当成法律结论 | 渲染与文档都写"依据候选，待 A33 检查"；不写"修改不超范围" |
| 旧案件没有上一轮制品 | 一律走"未修改 + 缺件标记"，不猜 |

## 13. 块 F 施工单（检索覆盖度，不新增阶段）

块 F = P2-1 + P2-2。

### 13.1 两个已定决策（含一处对前文的修正）

| 决策 | 结论 | 依据 |
|---|---|---|
| 预算 | **接受** preset 配 `workflowStageBudget: 32`（29 + 图检 1 + 余量 2），仓库默认 29 不动 | 图检是需要独立回滚边界的判定；塞进 `spec_check` 会混淆职责 |
| 检索门槛 | **`minOrthogonalDimensions = 2`（首期）**，补 `assignee` 映射后可升 3 | `StageSearchHit` 只有 `title`/`snippet`/`url`/`publicationDate`（`patent-core/src/types.ts:78-88`），`search-provider.ts:26-30` 也只映射这四个；但 nuo 的源头 hit **有 `assignee`**（`vendor/nuo-patent/dist/index.d.ts:415-425`），补映射后成第 4 维。分类号确认不可得（`extractClassifications` 只在详情页路径）。在只映射 4 字段时可用维度仅 3 类，取 3 等于"必须全中" |

**修正说明**：§6 原建议"取 3"，核验数据面后改为 2。取 3 的前提是 F0 能把 `classifications`/`assignee` 映射进命中，而 nuo 的 search hit 是否带这两项尚未核实。

### 13.2 F-0 前置：维度可得性核验（半天，先做）

**核验结果（2026-12-02，静态读取 `vendor/nuo-patent/dist/index.d.ts:415-425`）**：

```ts
interface PatentSearchHit {
  patent: string; title: string; assignee: string
  publication_date: string; priority_date: string
  abstract: string; url: string
}
```

| 维度 | 可得性 | 处置 |
|---|---|---|
| 关键词族 | ✅（title/abstract） | 首期启用 |
| 来源多样性 | ✅（url） | 首期启用 |
| 时间跨度 | ✅（publication_date） | 首期启用 |
| **申请人** | ✅ **hit 有 `assignee`，但 `search-provider.ts:26-30` 当前没映射** | 补 1 行映射后可启用；作为第 4 维 |
| 分类号 | ❌ 检索命中无 classification（`extractClassifications` 只在详情页/`scrapePatent` 路径，不能用于检索） | **不做该维度**；不要为它改 provider 接口 |
| 引证 | ❌ | 不做 |

**结论**：可算维度上限是 **4 类**（关键词族/来源多样性/时间跨度/申请人），不是草案早前写的 3 类；门槛维持 **2**，补上 `assignee` 映射后可升 3。分类号维度确认不可得，方案里不再保留该设想。

`StageSearchHit` 扩字段是**纯增量**：可选字段、旧 provider 不返回即 undefined，下游判定按"该维度不可用"处理。

### 13.3 F-1 覆盖度纯函数

新文件 `packages/patent/patent-core/src/search/coverage.ts`。

```ts
export type SearchDimension = 'keyword-family' | 'source-diversity' | 'time-spread' | 'assignee'

export type DimensionCoverage = {
  dimension: SearchDimension
  covered: boolean
  /** 判定依据，给报告与人工复核看 */
  evidence: string
}

export type SearchCoverageReport = {
  dimensions: DimensionCoverage[]
  coveredCount: number
  threshold: number
  passed: boolean
  rounds: Array<{ round: number; query: string; hits: number }>
}

export function assessSearchCoverage(input: {
  queryTerms: readonly string[]      // generate_keywords 的命名族词
  hits: readonly StageSearchHit[]
  targetDate?: string                // 时间基准阶段的目标日
  threshold: number
  rounds: ReadonlyArray<{ round: number; query: string; hits: number }>
}): SearchCoverageReport
```

三个维度的**可算口径**（写死在函数注释里，避免实现时自由发挥）：

| 维度 | covered 条件 |
|---|---|
| `keyword-family` | `queryTerms` 中至少 2/3 出现在命中 `title` 或 `snippet`（大小写不敏感，中文按子串） |
| `source-diversity` | 命中去重后来自 ≥ 2 个不同 URL 主机；无 URL 的条目按 `url:undefined` 单独计一档 |
| `time-spread` | 命中 `publicationDate` 覆盖目标日前 ≥ 3 个不同年份；目标日缺失时该维度记 `not-assessed`（不计入 coveredCount） |
| `assignee` | 命中 `assignee` 去重后 ≥ 2 个不同申请人；全缺时记 `not-assessed`。需先给 `search-provider.ts:26-30` 补 `assignee` 映射 |
| `assignee` | 命中 `assignee` 覆盖 ≥ 2 个不同申请人（去重后）；`assignee` 全缺时记 `not-assessed`。需先给 `search-provider.ts` 补 `assignee` 映射（1 行） |

`assessSearchCoverage` 不读网络、不调模型；同输入同输出。

### 13.4 F-2 search 原子改为可重入轮次

`packages/patent/patent-core/src/atoms/handlers/builtin/search.ts`：

```ts
outputSchema: ['search_summary', 'prior_art', 'search_coverage_report', 'search_coverage_passed', 'search_rounds']
```

Handler 改造（保留现有降级路径与去重）：

```
rounds = readRounds(state)            // 缺省 1 → 行为与改前一致
threshold = readThreshold(state)     // 缺省 0 → 不判定（等价关闭）
for round in 1..rounds:
  query = round === 1 ? baseQuery : appendUncoveredTerms(baseQuery, coverage)
  hits = provider.search(query, { maxResults })
  mergePriorArt(...)
  coverage = assessSearchCoverage(...)
  if coverage.passed || round === rounds: break
return { search_summary, prior_art, search_coverage_report, search_coverage_passed, search_rounds }
```

- `baseQuery` 沿用现有口径（显式 `query` > `keywords` join）。
- 第 2 轮起的 query 只**追加**未覆盖的命名族词，不重写 baseQuery（可复算、可日志）。
- 任一中间轮失败：保留已有命中，`search_rounds` 记失败轮，`search_summary` 追加一行说明（不整体降级）。

### 13.5 F-3 配置注入（跨包的关键设计）

`search` 原子在 patent-core（无 `Config`），配置在 patent-tools。**不把默认值写进 patent-core**（AGENTS.md：部署可变项不得是插件内常量），改由 `buildWorkflowRunContext` 写 state 键——与既有 `max_results` 完全同一条通路：

```ts
// patent-tools/src/tool/internal/workflow-helpers.ts
search_max_rounds: String(opts.maxSearchRounds ?? 1),
search_min_dimensions: String(opts.minOrthogonalDimensions ?? 0),
```

```ts
// patent-tools/src/config.ts
/** 检索最大轮次（含首轮）；1 等于单次检索。 */
maxSearchRounds?: number          // 默认 1（新部署按 preset 配 3）
/** 覆盖度门槛：可算维度至少覆盖几类；0 表示不判定。 */
minOrthogonalDimensions?: number  // 默认 0（preset 配 2）
/** 覆盖度未达门槛时的处置。 */
searchCoverageGate?: 'warn' | 'block'  // 默认 'warn'
```

**默认值取 1 / 0 = 关闭**，保证未配置的部署行为与改前逐字节一致；专利 preset 显式配 3 / 2。

### 13.6 F-4 legal_gaps 与报告

`legal_gaps('disclosure')` 增项（**并同时加到 `patentability`**，两者都走检索）：

```ts
const SEARCH_COVERAGE_CHECK: LegalGapCheckpoint = {
  id: 'search-coverage',
  provision: '检索充分性（实施方式层面的检索质量，不单独构成法条依据）',
  label: '现有技术检索覆盖度',
  severity: 'warn',            // 与 searchCoverageGate 一致；block 时改为 block
  assessKeys: ['search_coverage_report'],
  failureKey: 'search_coverage_passed',
  revisionTarget: true,        // 未覆盖可回补检索
}
```

`revisionTarget: true` 但**回退目标是 `search` 自身**：现有 `legal_gaps` 的 retry 是 `rewindTo: 'extract_problem'`，对检索缺口不正确；需在 manifest 的 `legal_gaps.retry.routes` 增 `'search-coverage': 'search'`（结构化信号路由），其余缺口仍走 `extract_problem`。

### 13.7 F-5 同批同步

| # | 位置 | 改动 |
|---|---|---|
| 1 | `manifest-atoms.spec.ts` | 披露链阶段数不变（29），但 `search` 的输出键变了 → 键集合断言若有则更新 |
| 2 | `docs/subsystems/patent.md` | 无需改阶段序；在检索/披露段落补"覆盖度"一句（可选） |
| 3 | `preset` patent-tools 行 | `maxSearchRounds: 3`、`minOrthogonalDimensions: 2`、`searchCoverageGate: warn` |
| 4 | upgrade guide | 增"检索可多轮、覆盖度告警"一条 |
| 5 | 快照 | `patent_disclosure_v1` 相关场景若录制了 search 输出 → 重录；未配置时行为不变，可先不动 |

### 13.8 F-6 测试

| 类型 | 用例 |
|---|---|
| 单测（coverage） | ①四维度全中；②关键词族只中 1/3 → 不 covered；③无 URL 条目按一档计；④无目标日 → time-spread 记 not-assessed；⑤`assignee` 全缺 → 记 not-assessed 且不计入 coveredCount |
| 单测（handler） | ⑤`search_max_rounds=1` 时输出与改前逐字节一致（快照/深比较）；⑥第 2 轮 query 只追加未覆盖词；⑦中间轮失败保留已有命中 |
| 单测（gate） | ⑧warn 期 `legal_gaps_passed` 不翻转；⑨block 期翻转；⑩`search-coverage` 信号路由到 `search` 而非 `extract_problem` |
| 集成 | ⑪preset 配 3/2 后一次披露 run 的 `search_rounds` 至少 2 轮；⑫recorder 场景未配置时不产生第二轮回放 |

### 13.9 F-7 提交切分

1. `feat(patent-core): 检索覆盖度纯函数`
2. `feat(patent-core): search 原子可重入轮次`
3. `feat(patent-tools): 检索配置注入与 legal_gaps 项`
4. `feat(preset): 启用三轮检索与覆盖度告警`

### 13.10 风险

| 风险 | 处置 |
|---|---|
| 多轮检索放大时延与成本 | 默认关闭（1/0）；preset 开 3 轮，另设 `search_budget`（每轮 `maxResults` 上限沿用现有 5） |
| `keyword-family` 用子串匹配中文产生假命中 | 以"至少 2/3 词命中"降噪；命中词同时记进报告，人工可核 |
| 覆盖度变成"凑数"（模型改 query 刷维度） | 维度定义只认命中内容，不认 query 写法；`search_rounds` 全程留痕，可复查 |

## 14. 块 G 施工单（附图一致性 + 预算）

块 G = P2-3 + P2-4。**依赖已定决策 1（preset 预算 32）**。

### 14.1 G-1 Atom 与判定

新文件 `packages/patent/patent-tools/src/atoms/figure-consistency.ts`（需 `Config.figureNumeralsFile`，故必须在 patent-tools）。

```ts
export const figureConsistencyAtom: Atom = {
  name: 'figure-consistency',
  description: '附图标记双向一致性（确定性）：正文引用的标号须在附图标记表中；标记表条目须在正文出现；图号引用须在附图说明范围内',
  category: 'gate',
  inputSchema: ['specification', 'figure_analysis', 'drawing_descriptions', 'drawing_count'],
  outputSchema: ['figure_consistency_report', 'figure_consistency_passed', 'figure_consistency_findings'],
}
```

**scope 取值（评审 MIN-2）**：`loadNumerals(filePath, scope)` 的 `scope` 定为 `caseId ?? 首权主题名`，并在报告首行打印所用 scope，避免跨案误比。

三条判定（每条都写进报告，含证据行）：

| 判定 | 条件 | 级别 |
|---|---|---|
| 正文标号 → 标记表 | 正文中形如 `附图标记 12` 或 `标号 12` 的数字 ∉ `loadNumerals(filePath, scope)` 的 `numeral` 集合 | error |
| 标记表 → 正文 | 标记表条目的 `numeral` 在正文中一次都没出现 | warning（可能漏引，未必是错） |
| 图号 → 附图说明 | 正文「图 N」的 N > `drawing_count`，或附图说明条目数 ≠ `drawing_count` | error |

**标号提取口径**：复用 `spec-blocks` 已有的标记识别（`validate_specification` 的 `figure_mark_parentheses` 检查已有这套解析），不新写正则。

**scope 参数**：`loadNumerals(filePath, scope)` 需要 scope（作用域），取 caseId 或标题；报告里写明所用 scope，避免跨案误比。

### 14.2 G-2 manifest 阶段与预算

`manifests.ts` 披露链，`spec_check` 之后插入：

```ts
{
  id: 'figure_consistency',
  strategy: 'chain',
  description: '附图标记双向一致性（确定性）：正文标号须在标记表、标记表须在正文出现、图号须在附图说明范围',
  atom: 'figure-consistency',
},
```

阶段数 29 → 30；`workflowStageBudget` 需 ≥30，preset 配 **32**（余量 2）。**仓库默认常量不改**。

### 14.3 G-3 legal_gaps 项

`legal_gaps('disclosure')` 与 `('patentability')` 各增一项：

```ts
const FIGURE_CONSISTENCY_CHECK: LegalGapCheckpoint = {
  id: 'figure-consistency',
  provision: '专利法实施细则第二十一条第二款（说明书与附图的附图标记双向一致）、第一款（图号顺序编号）', // 已核验 2026-12-02
  label: '附图标记与说明书正文的双向一致',
  severity: 'warn',            // 首期 warn（决策 5）
  assessKeys: ['figure_consistency_report'],
  failureKey: 'figure_consistency_passed',
  revisionTarget: true,        // 可回补：重跑 draft_specification
}
```

`revisionTarget: true` 时回退目标应是 `draft_specification`；manifest 的 `legal_gaps.retry.routes` 增 `'figure-consistency': 'draft_specification'`。

### 14.4 G-4 开关与降级

```yaml
# preset patent-tools 行
workflowStageBudget: 32
figureConsistencyEnabled: true   # 新 Config，默认 true；false 时阶段立即返回空报告
```

`figureConsistencyEnabled: false` 时输出 `not-assessed` 而非 `passed`（避免"关掉等于通过"）。

无附图（`has_drawings=false` 且无 `figure_analysis`）→ 降级为空报告，`legal_gaps` 记 `not-applicable`（用 `notApplicable` 判定，与既有 `amendment_basis_scope` 同款）。

### 14.5 G-5 同批同步

| # | 位置 | 改动 |
|---|---|---|
| 1 | `manifest-atoms.spec.ts:104` | `patent_disclosure_v1: 29` → `30`；`:114` 的 `≤29` 是**预算哨兵**，不能直接改 `≤32`（评审 MAJ-4）——改为两档：`expect(length).toBeLessThanOrEqual(DEFAULT_WORKFLOW_STAGE_BUDGET + 3)` 并在注释写明"3 = preset 为图检预留的上限，默认仍 29" |
| 2 | `docs/subsystems/patent.md:7` | "29 stages, 14 model-backed" 的描述（若 page 里写）→ 30；`self-evolve` 的 `patent-oas/README.md:49` 同 |
| 3 | `scripts/verify-patent-team-stages.ts` | 撰写包 `requiredStages` 增 `figure_consistency` |
| 4 | `patent-team-composition/SKILL.md` 场景二 | 制图员任务增"图检复核" |
| 5 | 升级指南 | 与块 A/B 合并，说明阶段数 29→30 与预算上调 |
| 6 | 回归保护（评审 BLK-2） | **`snapshots/session/` 下没有 `patent_disclosure_v1` 场景**，不存在"重录"。PR-7 必须新建其一：①新增 disclosure 场景快照（需 key 录制，约 1 人日）；②或加一个不依赖模型的集成测试，断言 30 个阶段 id 与关键输出键集合 |

### 14.5b 回退成本（评审 MAJ-3）

加 `figure_consistency` 后，`legal_gaps` 的一次回退（`revisionTarget: true`）会重跑 `draft_specification → spec_check → figure_consistency → enablement_report → claim_breadth → slop_clean → draft_review`（后者自身最多 3 轮）。最坏情况阶段执行数：

| 情形 | 额外阶段数 |
|---|---|
| `draft_review` 用满 3 轮 | +3（每轮都过 `figure_consistency`） |
| `legal_gaps` 回退 1 次 | +7 |
| 合计最坏 | 约 30 + 10 = 40 次阶段执行（其中模型阶段不增加） |

确定性阶段便宜，但**模型阶段在回退里会重复计费**（`draft_specification` 是确定性，`draft_review` 是模型）→ 最坏情况多 4 次模型调用。PR-7 的实现说明里要写这个数。

### 14.6 G-6 测试

| 类型 | 用例 |
|---|---|
| 单测 | ①正文标号不在表 → error；②表标号不在正文 → warning；③图号超 `drawing_count` → error；④无附图 → not-applicable；⑤`figureConsistencyEnabled=false` → not-assessed |
| 单测（预算） | ⑥`workflowStageBudget=29` 时插件加载失败（负控制，证明预算真的生效）；⑦=32 时加载通过 |
| 集成 | ⑧一篇含附图撰写案跑完，报告逐条可核；⑨修图后重跑结果变化 |

### 14.7 G-7 提交切分

1. `feat(patent-tools): figure-consistency 原子`
2. `feat(patent-workflow): 披露链加图检阶段`
3. `feat(preset): 预算 32 与图检开关`
4. `docs: 阶段数与团队技能同步`

### 14.8 风险

| 风险 | 处置 |
|---|---|
| 标号提取误报（正文里的数值被当标号） | 只认"附图标记/标号/标记"限定词后的数字；复用既有解析 |
| 预算 32 成为新的默认上限，后续再加阶段就得改 | 在 preset 注释写明"32 是为图检预留的上限，再加阶段须先合并或删除旧阶段" |
| 图检与 `validate_specification` 重叠 | 明确分工：`validate_specification` 判形式项（括号、图号空格），图检判**双向内容一致**；报告里各自说明，不互相替代 |
