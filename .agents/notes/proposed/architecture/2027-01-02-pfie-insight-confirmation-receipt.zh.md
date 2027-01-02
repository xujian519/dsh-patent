# Agent Note: PFIE 发明认知的版本化确认凭证

Status: proposed

[English](2027-01-02-pfie-insight-confirmation-receipt.md) | 中文

## 问题

[发明认知槽位决策](../../implemented/architecture/2026-10-17-pfie-insight-slot-and-consistency-atom.zh.md)把发明认知记录为每个 PFIE 单元上的可选字符串。[PFIE 旁路决策](../../implemented/architecture/2026-12-22-pfie-sidecars-and-targeted-pairing.zh.md)让关系审查、核心摘要和探索候选保持只读并带版本，交底书 skill（技能）也要求每条发明认知标注待发明人确认。但没有任何状态或事件记录这项确认：`PFETriple.insight` 只是裸字符串，`PFE_CANDIDATE_STATUS` 是单值常量且没有后继状态，探索候选与 TRIZ 候选也没有进入事实层的晋升路径。跨会话时，agent（智能体）无法从数据判断哪条发明认知已获发明人确认；同时 `claim-strategy` 把整份 `pfe_triples`（含未确认的发明认知）注入提示词，并要求模型覆盖每个顶层条目技术问题与发明认知。skill 纪律只存在于文本里，而本域仅靠提示词的义务交付门禁成功率实测为零。

## 提案

把发明人确认做成带签名的旁路凭证，绑定到交底书版本以及当时展示的已确认发明认知内容。事实层保持不变：`PFETriple`、`parsePfeTriples` 与 `pfe-consistency` 都不改。一份凭证可以覆盖某个 PFIE 快照中的既有节点、被采纳的探索或 TRIZ 候选，或两者兼有；交底书摘要变化或某条确认内容不再匹配节点时失效。

### 凭证内容

在 `packages/patent/patent-core/src/figure/approval.ts` 的 `APPROVAL_SCOPE_NAMES` 加入 `'insight-confirmation'`，并在 `ApprovalScopeDigest` 增加一个成员：

```ts
export type ConfirmedInsightEntry = {
  readonly unitId: string
  readonly insight: string
}

export type InsightCandidateAcceptance = {
  readonly candidateId: string
  readonly sourceUnitId: string
  readonly candidateDigest: string
  readonly target:
    | { readonly kind: 'fill-insight'; readonly unitId: string }
    | { readonly kind: 'new-unit'; readonly parentId?: string; readonly resultUnitId: string }
  readonly insight: string
  readonly problem?: string
  readonly features?: readonly string[]
  readonly effects?: readonly string[]
}

export type InsightConfirmationPayload = {
  readonly scope: 'insight-confirmation'
  readonly pfeDigest: string
  readonly sourceDigest: string
  readonly confirmedUnits: readonly ConfirmedInsightEntry[]
  readonly acceptedCandidates: readonly InsightCandidateAcceptance[]
}
```

一份凭证对应一次人工决定。`pfeDigest`、`sourceDigest` 与各 `candidateDigest` 都由程序从 canonical 内容计算，绝不取自模型输入；`confirmedUnits` 的每一项记录发明人当时看到的发明认知文本，使凭证可以单独审计。`issuer`、`reviewer` 与时间戳由宿主组合点写入。签名、内容寻址存储与校验复用现有审批凭证通路：`receiptRef`、`putApprovalReceiptInStore`、`readApprovalReceiptFromStore` 及其按案件目录包装的版本都增加产物名参数，缺省 `figure_review`，现有调用方保持不变；`ArtifactName` 增加 `insight_confirmation`（`json`，64 位十六进制摘要），引用形如 `insight_confirmation@<64hex>`；`verifyApprovalReceipt` 的 `digestsMatch` 增加 `insight-confirmation` 分支。`validateApprovalReceipt` 参照 `filing-formal` 增加专门的 `insight-confirmation` 分支，因为 `assertDigest` 只接受 64 位十六进制字符串：`pfeDigest` 与 `sourceDigest` 必须是 64 位十六进制，`confirmedUnits` 的条目 `unitId` 与 `insight` 非空且 `unitId` 唯一，每个已采纳候选形状合法且 `candidateDigest` 为 64 位十六进制，并且两个数组至少一个非空；`new-unit` 候选还必须带有非空 `problem`，两个候选不得指向同一个 `fill-insight` 目标。`putApprovalReceiptInStore` 拒绝与 `approvalArtifactName(receipt.scope)` 不一致的产物名。

### 核心函数

新增纯函数模块 `packages/patent/patent-core/src/pfie/insight-confirmation.ts`：

```ts
export type InsightCandidateInput = {
  readonly candidateId: string
  readonly sourceUnitId: string
  readonly target:
    | { readonly kind: 'fill-insight'; readonly unitId: string }
    | { readonly kind: 'new-unit'; readonly parentId?: string }
  readonly insight: string
  readonly problem?: string
  readonly features?: readonly string[]
  readonly effects?: readonly string[]
}

export function buildInsightConfirmationPayload(input: {
  readonly triples: readonly PFETriple[]
  readonly sourceText: string
  readonly unitIds: readonly string[]
  readonly candidates?: readonly InsightCandidateInput[]
}): PfeParseResult<InsightConfirmationPayload>

export function insightCandidateDigest(
  candidate: Omit<InsightCandidateAcceptance, 'candidateDigest'>,
): string

export type ConfirmedInsightView = {
  readonly unitId: string
  readonly insight: string
  readonly receiptRef: string
  readonly reviewer: string
  readonly confirmedAt: string
}

export function resolveConfirmedInsights(
  receipts: readonly ApprovalReceipt[],
  triples: readonly PFETriple[],
  sourceText: string,
): {
  readonly confirmed: readonly ConfirmedInsightView[]
  readonly staleReceiptCount: number
  readonly ignoredEntryCount: number
}

export function applyConfirmedCandidates(
  triples: readonly PFETriple[],
  accepted: readonly InsightCandidateAcceptance[],
): PfeParseResult<readonly PFETriple[]>
```

### 匹配与失效规则

- 凭证只在 `sourceDigest` 等于当前 `pfeDigests(triples, sourceText).sourceDigest` 时生效；否则整份凭证失效并计入 `staleReceiptCount`。
- `confirmedUnits` 的直接确认条目在当前存在 id 与发明认知文本均相同的节点时生效。
- 已采纳的 `fill-insight` 候选在 `target.unitId` 所指的当前节点携带与凭证逐字相同的发明认知文本时生效；`new-unit` 候选在当前存在 id 为 `target.resultUnitId`、发明认知文本相同且 `parentId` 相符的节点时生效。消费方重算 `insightCandidateDigest`，摘要不符的条目被忽略。
- 没有匹配到当前节点、文本不同或摘要校验失败的条目不起作用，并计入 `ignoredEntryCount`；已计入 `staleReceiptCount` 的凭证不再逐条计入 `ignoredEntryCount`。
- 应用已采纳候选会改变 `pfeDigest`，但不影响上述匹配，因此同一份凭证可以同时确认既有节点并采纳候选。
- `pfeDigest` 记录发明人当时看到的快照，出现在审计与确认输出中；其差异不会让交底书与内容仍然匹配的条目失效。
- `buildInsightConfirmationPayload` 遇到重复的节点 id 或候选 id、`fill-insight` 目标缺失或已有发明认知、同一批中有两个候选指向同一个 `fill-insight` 目标、`new-unit` 缺少非空 `problem`、`new-unit` 的 `parentId` 不在输入中时失败；它按候选顺序，从输入中最大的数字 `T` 后缀加一（输入中没有 `T{n}` 时从 `T1` 起）为每个 `new-unit` 分配 `resultUnitId`。
- `applyConfirmedCandidates` 对 `insight` 已等于凭证文本的 `fill-insight` 目标按幂等重试的无操作成功处理，遇到不同的非空发明认知则失败；对 `resultUnitId` 已指向发明认知文本与 `parentId` 均相同节点的 `new-unit` 按无操作成功处理，对该 id 指向不同内容则失败；要求每个应用的 `new-unit` 候选带有非空 `problem`，且其 `parentId` 都存在于输入中；并返回新数组。

### 工具与审批路径

新增工具 `record_insight_confirmation`，位于 `packages/patent/patent-tools/src/tool/record-insight-confirmation.ts`，按 `record_figure_review` 的结构实现，由宿主注入审批服务查找、签发方、签名密钥与时钟。输入为 `case_id`、`text`、`pfe_triples`、`unit_ids`，可选的 `candidates`（含 id、来源节点、目标、发明认知、问题、特征与效果），以及可选的 `reviewer` 与 `note`。执行序为：先对 `text` 去掉首尾空白，为空则失败，使交底书摘要与消费方读取的 `source_text` 一致；解析并校验三元组与候选；构造凭证内容；用 `applyConfirmedCandidates` 计算派生晋升快照，使非法晋升在提问前失败；把签发方与签名密钥按必需的成对配置解析；向部署审批服务提问，问题文案首行写明案件 id、`pfeDigest` 与 `sourceDigest`，并完整列出每个确认节点（id、问题、发明认知）与每个采纳候选（id、目标、发明认知、问题、特征、效果）；整份清单超出问题长度上限时在提问前失败，不截断。只有 `allowed-once` 才构造并写入凭证；拒绝、取消与服务缺失都失败且不写凭证。输出返回 `confirmation_ref`、两个摘要、已确认节点 id、已采纳候选 id，以及派生的 `promoted_pfe_triples` 快照。部署配置键 `pfieInsightConfirmationEnabled`（缺省 `false`）经 `config.ts`、`wiring/workflow-tools.ts` 与 `managed-declarations.ts` 注册工具，签发方与签名密钥来自 `pfieInsightConfirmationIssuer` 与 `pfieInsightConfirmationKey`；随包 `patent` 预设为受控试点开启它并设置签发方，密钥须由部署环境注入。幂等重试规则只属于 `applyConfirmedCandidates`：对已晋升快照再次调用该工具时，已填写的 `fill-insight` 候选目标会在构造凭证内容阶段失败，因为再次确认需要新的人工决定与新凭证。

### 消费方隔离

`claim-strategy`、`enablement-report` 与 `claim-breadth` 在 `inputSchema` 增加 `insight_confirmations`，并共用 `packages/patent/patent-core/src/pfie/prompt-reference.ts` 的 `buildPfeReference`。该辅助先解析 `pfe_triples`，只保留通过完整 `assertApprovalReceipt` 形状校验且 scope 为 `insight-confirmation`、decision 为 `approved` 的凭证，再针对状态里的 `pfe_triples` 与 `source_text` 调用 `resolveConfirmedInsights`，对每个未被当前凭证覆盖的节点剔除 `insight` 字段，保留问题、特征与效果。`claim-strategy` 提示词明确：只有已确认的发明认知可以视为发明人陈述，未确认的发明认知不能作为独立权利要求的依据。没有凭证时，所有发明认知都按未确认处理。`pfe_triples` 未通过 `parsePfeTriples` 时，参考块回退到 `features` 或 `merge_result`，不原样输出条目，因为原始条目可能带有未确认的发明认知。这与 skill 中「未确认的发明认知不得进入权利要求论证或说明书推理」的规则一致；代价是首次直跑 `patent_disclosure_v1` 时，这些阶段在该事实版本拿到确认凭证之前看不到任何发明认知。其他内部读取 `pfe_triples` 的路径继续使用原始 `insight` 文本：`search` 把它写入检索提示词，`draft-review` 可以读取三元组；它们是内部辅助而非权利要求或说明书论证，只有这三个阶段消费已确认集合。

### 工作流载体

确认只对某一个事实版本生效，因此设计不依赖状态跨调用存活，而是增加显式载体。

- `flexible_plan` 的 `run` 增加两个可选入参：`pfeTriples`，经 `parsePfeTriples` 校验后写入状态键 `pfe_triples`；以及 `insightConfirmations`，其凭证引用在工具边界校验（案件、scope、签发方信任、签名）后写入状态键 `insight_confirmations`。`insightConfirmations` 非空时，必须同时配置 `pfieInsightConfirmationIssuer` 与 `pfieInsightConfirmationKey` 并通过 `resolveApprovalSignerSettings` 解析，否则运行以 `setup_required` 失败。阶段 `params` 在创建或添加阶段以及加载持久化计划时去掉保留键 `insight_confirmations`，执行器不会收到它；静默忽略这个无效果值保持对已发布版本曾接受计划的兼容（G.9），同时模型提供的参数不能在已校验的 `insightConfirmations` 路径之外注入或覆盖凭证。配合现有的 `inputText`（映射到 `input` 与 `source_text`），一个首阶段就是 `claim_strategy` 的计划可以在发明人看到的那份快照上运行；每次 `run` 都会重建工作流上下文，所以这个种子就是载体。本设计只承诺首阶段为 `claim_strategy` 的计划；后续撰写阶段依赖同一次计划运行内产生的键，`title`、`tech_domain` 与 `prior_art` 保持可选的计划入参。包含 `extract` 或 `merge` 阶段的计划会在 `merge` 运行时覆盖种下的 `pfe_triples`。
- `patent_workflow_run` 不接收 `insightConfirmations` 参数，`patent_disclosure_v1` 也不加中途确认门：唯一带 `claim_strategy` 阶段的内置 manifest 在该阶段之后才有唯一审批门，因此全新运行会重新抽取 `pfe_triples` 让先前凭证失效，而恢复的暂停续跑不会再次执行 `claim_strategy`。manifest 校验也拒绝任何跨过审批门的回退，而 `legal_gaps` 会回退到 `extract_problem`。
- 晋升使用同一个载体：调用方把 `promoted_pfe_triples` 作为 `pfeTriples`，连同同一个 `confirmation_ref` 传入。

### 所有权与流程

| 状态 | 所有者 |
|---|---|
| PFIE 事实 | 抽取与 merge 产出的 `pfe_triples` |
| 人的决定 | 部署审批服务审计记录加签名内容寻址凭证 |
| 当前已确认的发明认知 | 纯函数 `resolveConfirmedInsights`，读取时现算，从不落权威副本 |
| 晋升后的事实 | 纯函数 `applyConfirmedCandidates`，由调用方显式带入下一版 |
| 消费方视图 | 状态键 `insight_confirmations` 下已校验的凭证；`claim_strategy` 只读取派生集合 |

- 跑抽取得到 `pfe_triples`，例如一个阶段止于 `consistency` 的 flexible plan，或披露运行里 `merge` 阶段的输出，并向发明人展示 PFIE 表。
- 携带三元组、已确认节点 id 与采纳候选调用 `record_insight_confirmation`，拿到 `confirmation_ref` 与可选的 `promoted_pfe_triples`。
- 运行一次后续的 `flexible_plan` `run`，包含 `claim_strategy` 与后续撰写阶段，传入 `inputText`、设为已确认或晋升后快照的 `pfeTriples`，以及 `insightConfirmations: [ref]`；`claim_strategy` 在该种子上解析凭证，只保留已确认的发明认知。
- 直接跑 `patent_workflow_run` manifest 时会剔除未确认的发明认知，也不接收确认入参；带种子的 flexible plan 是已确认发明认知进入 `claim_strategy` 的唯一路径。

### 实现清单

- `packages/patent/patent-core/src/figure/approval.ts` 与 `digest.ts`：新 scope、校验分支、产物名参数。
- `packages/patent/patent-core/src/pfie/insight-confirmation.ts` 与 `index.ts`：纯函数与导出。
- `packages/patent/patent-core/src/pfie/prompt-reference.ts`：共享的已确认发明认知提示词过滤。
- `packages/patent/patent-workflow/src/artifacts/store.ts` 与 `review.ts`：写入与读取的产物名、scope 与产物名匹配检查、摘要分支。
- `packages/patent/patent-tools/src/tool/record-insight-confirmation.ts`、`config.ts`、`wiring/workflow-tools.ts`、`managed-declarations.ts`：工具与注册。
- `packages/patent/patent-tools/src/tool/patent-flexible-plan.ts`：`pfeTriples` 与 `insightConfirmations` 入参、保留阶段参数拒绝、凭证校验与状态写入。
- `packages/patent/patent-core/src/atoms/handlers/builtin/claim-strategy.ts`、`quote-stage.ts`、`claim-breadth.ts`、`enablement-report.ts`：输入键与提示词过滤。
- `packages/patent/patent-case-tools/src/artifact-records.ts`：`insight_confirmation` 的 JSON 媒体类型。
- 随包预设、披露 skill、设计文档、生成的工具目录与测试。

## 备选方案

**把确认状态存在事实层。** 给 `PFETriple` 增加 `insightStatus`，或使用 `insight_status` 状态键。这会污染事实摘要，使确认一次后所有旁路结果过期，把状态限制在单次运行或单个会话内，还允许模型传入的输入自证人工决定。实时审批门已经记录：模型提供的白名单不是人工决定；`record_figure_review` 也确立只有宿主审批服务能签发凭证。

**另立一套发明认知确认凭证类型。** 只共享签名原语会为同一个问题（谁在何时批准了什么）留下两套凭证类型和两条校验路径。扩展现有审批 scope 保持单一证明机制，代价是 `figure/` 模块里出现非附图 scope。

**根据关系审查缺口触发工作流回退。** 依[旁路决策](../../implemented/architecture/2026-12-22-pfie-sidecars-and-targeted-pairing.zh.md)，模型语义判断保持提醒性且不阻断；本提案也不让它变成确认或返工触发器。

**在 `patent_disclosure_v1` 的 `claim_strategy` 之前加确认门。** manifest 校验拒绝任何跨过审批门的回退（`packages/patent/patent-core/src/workflow/manifest.ts`），而 `legal_gaps` 会回退到 `extract_problem`；部署审批服务也只返回 `allowed-once`，单个门无法记录发明人挑选了哪些节点。flexible plan 载体保持随包 manifest 与它的回退图不变。

**在 `patent_workflow_run` 上接收确认。** 唯一带 `claim_strategy` 阶段的内置 manifest 在该阶段之后才有唯一审批门，全新运行会重新抽取让先前凭证失效，而恢复的暂停续跑不会再次执行 `claim_strategy`；这个参数将没有可达消费者。

## 验收标准

- 只有部署审批服务返回 `allowed-once` 后才签发凭证；拒绝、取消与服务不可用都不写入任何内容。
- `flexible_plan` 边界用签名、签发方信任、案件 id、scope 与凭证形状校验拒绝伪造、不受信任、形状非法或跨案件的凭证并报工具错误；通过边界校验但交底书摘要或确认内容不再匹配的凭证由 `resolveConfirmedInsights` 降级为未确认，不使运行失败。
- 交底书摘要变化即判定确认过期；节点或发明认知文本不匹配时该条目保持未确认；不做模糊匹配。
- 已采纳候选只晋升到其声明的目标类别，且从不覆盖既有发明认知。
- 把已采纳的 `fill-insight` 重放到已携带相同发明认知的快照时无操作成功；快照里已有不同的发明认知时失败。
- 把已采纳的 `new-unit` 重放到 `resultUnitId` 已携带相同发明认知文本与 `parentId` 的快照时无操作成功；该 id 处节点的发明认知文本或 `parentId` 不同时失败。
- `claim-strategy`、`enablement-report` 与 `claim-breadth` 从提示词剔除未确认的发明认知并保留问题、特征与效果；没有凭证的运行没有任何已确认发明认知；含发明认知的非法 `pfe_triples` 回退到 `features` 或 `merge_result`，不泄露原始条目。
- `flexible_plan` 在 `create`、`add` 与加载计划时从阶段 `params` 去掉保留键 `insight_confirmations` 且不报错，只有已校验的 `insightConfirmations` 引用能进入该状态键。
- `flexible_plan` `run` 在执行任何阶段前拒绝非法 `pfeTriples` 与伪造或不受信任的凭证引用；首阶段是 `claim_strategy` 的计划只在种子快照上解析已确认发明认知。
- 待确认节点或候选清单超出问题长度上限的审批请求在询问审批服务前失败。
- 同一份凭证既确认既有节点又采纳候选时，经 `applyConfirmedCandidates` 产出晋升后快照后，被确认的既有节点仍然有效。
- 测试覆盖凭证 scope 校验与签名、交底书摘要过期、晋升后既有确认保持有效、两类目标的晋升重试幂等、两类候选目标、忽略条目诊断、工具拒绝路径、工作流入参校验与 claim-strategy 提示词断言。

## 风险

- 确认按交底书摘要与各条目的 id 及发明认知文本匹配；重新抽取只要改变其中之一就停止匹配，交互流程依赖调用方显式传入同一份快照，不一致时降级为未确认而不是让运行失败。
- 批量确认清单可能超出可读的审批问题长度；工具在超限时拒绝整批，而不是截断。
- 严格缺省会移除首轮 claim strategy 提示词中的发明认知，claim strategy 的录制快照与提示词长度断言需要更新。
- `ApprovalReceipt` 增加数组字段会扩大与附图审批共用的校验与验签代码面，该处缺陷会同时影响两个功能。
- 工具依赖 agent 传入发明人当时看到的那份 `pfe_triples`；不一致时按未确认而非已确认处理，结果安全，但对用户看起来像确认失败。
