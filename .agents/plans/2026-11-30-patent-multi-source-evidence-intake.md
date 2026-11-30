# 专利域多源证据摄取方案（网络调研与产品信息优先）

- 日期：2026-11-30
- 状态：已立项，Phase 0 决策待评审
- 关联 issue：[#1048](https://github.com/xujian519/dsh-patent/issues/1048)
- 范围：`packages/bundle/web-app/skills/patent/` 的技能与质量门禁、`packages/patent/patent-tools/` 的 `patent_workflow_run` 既有入参约定、`packages/patent/patent-workflow/` 的 `priorArt` 与证据账本使用方式
- 非范围：新增账本来源类型、改写 PFIE 数据模型、把自动化法律判断引入工作流

## 1. 结论

1. 真实撰写中论文占比低，专利文献、网络调研与产品信息才是主要外部证据。论文通道保留为低频可选，不再作为主线。
2. 不新增 `sources` 字段。有公开时间依据的非专利文献（NPL）进入现有 `priorArt` 管线；无公开时间依据的材料只作为背景，不参与新颖性结论。
3. 先做 Phase 0 决策，再做 Phase A 技能与证据规范，Phase B 只做既有管线的小改动，Phase C 的清理项各自独立交付。
4. 本方案不触碰 `WorkflowEvidenceSource` 联合与已持久化运行记录的读取路径，避免格式兼容风险。

## 2. 事实基线

### 2.1 单材料入口与既有承载面

- `patent_workflow_run` 的材料入口仍是一个必填 `input`，[patent-workflow-run.ts](../../packages/patent/patent-tools/src/tool/patent-workflow-run.ts#L456)；上下文构建把它复制到 `input`/`text`/`source_text`/`extraction_input` 四个键，[workflow-helpers.ts](../../packages/patent/patent-tools/src/tool/internal/workflow-helpers.ts#L411)。
- 现有 `priorArt` 入参已支持 `title`、`sourceUri`、`publicationDate`、`snippet` 等字段，[patent-workflow-run.ts](../../packages/patent/patent-tools/src/tool/patent-workflow-run.ts#L477)；`prior-art-filter` 按 `publicationDate` 判断公开日，缺日期进入 undated/unverifiable，[prior-art-filter.ts](../../packages/patent/patent-core/src/atoms/handlers/builtin/prior-art-filter.ts#L45)。
- 证据账本会为 `priorArt` 条目生成收据，携带标题、URI、公开日与内容哈希，[ledger.ts](../../packages/patent/patent-core/src/evidence/ledger.ts#L324)、[ledger.ts](../../packages/patent/patent-core/src/evidence/ledger.ts#L341)。

### 2.2 网络能力与真实缺口

- `web_search` 与 `web_fetch` 在专利 preset 中已开启，[patent.patch.yml](../../packages/bundle/web-app/presets/patent.patch.yml#L687)；检索技能已要求用 `web_fetch` 打开原文而不是相信摘要，[patent-prior-art-search/SKILL.md](../../packages/bundle/web-app/skills/patent/patent-prior-art-search/SKILL.md#L42)。
- `web_fetch` 只把页面转换为文本返回，不落盘，[fetch.ts](../../packages/web/tool-web/src/fetch.ts#L237)；`web_search` 的每条摘要默认上限 800 字符，[index.ts](../../packages/web/tool-web/src/index.ts#L51)。页面改版或下线后，报告无法复现。
- `tool-fs` 已挂载，可用于把抓取内容写入案卷目录，[patent.patch.yml](../../packages/bundle/web-app/presets/patent.patch.yml#L118)。
- `web_fetch` 只接受公网 HTTP(S) 目标；登录门禁页面、产品内网资料与部分 PDF 需要人工导出或走既有下载通道。
- 产品资料常缺型号、版本、厂商与资料日期；抓取日期只能证明“抓取时可见”，不能证明申请日前已公开。

### 2.3 为什么本阶段不做 `sources`

- 账本来源是持久化运行记录的一部分，`workflow-store` 读回时严格校验来源枚举，[workflow-store.ts](../../packages/patent/patent-workflow/src/workflow-store.ts#L119)；新增成员属于持久化格式变更，需要单独评审，不适合与技能改造同批。
- PFIE 单元没有来源字段，[extract.ts](../../packages/patent/patent-core/src/atoms/handlers/builtin/extract.ts#L462)；claim-strategy 仍只对一个 `source_text` 做锚点校验，[claim-strategy.ts](../../packages/patent/patent-core/src/atoms/handlers/builtin/claim-strategy.ts#L574)。
- 多源拼接后，extract 只取前 8000 字符、groundedness 8000 字符、claim-strategy 12000 字符，[extract.ts](../../packages/patent/patent-core/src/atoms/handlers/builtin/extract.ts#L377)、[reason.ts](../../packages/patent/patent-core/src/atoms/handlers/builtin/reason.ts#L145)、[claim-strategy.ts](../../packages/patent/patent-core/src/atoms/handlers/builtin/claim-strategy.ts#L623)。没有来源边界与预算策略前，拼接会让后面的来源静默不可见。

### 2.4 论文通道的实际位置

- 文献命中类型只有 id/title/summary/url，没有公开日期字段，[types.ts](../../packages/patent/tool-literature/src/protocol/types.ts#L16)；arXiv 的 `published` 只被折进摘要文本，[arxiv.ts](../../packages/patent/tool-literature/src/runtime/connectors/arxiv.ts#L116)。
- 因此论文不是“接上 `paper_search` 就能进现有技术判断”的通道；它只是 NPL 的低频子类，按与网络资料相同的日期与快照规范处理即可。

### 2.5 已确认、不再重复实现的能力

- 引用提取器只认专利号与 `D<n>`/对比文件/证据，[citation-ids.ts](../../packages/patent/patent-core/src/citation-ids.ts#L19)。`S` 编号只作案件内来源登记，不作为正文引用号。
- `flexible_plan` 的阶段 `params` 会合并进 state，`confirmed_features` 已有生产通路，[executor.ts](../../packages/patent/patent-workflow/src/workflow/executor.ts#L90)、[patent-flexible-plan.ts](../../packages/patent/patent-tools/src/tool/patent-flexible-plan.ts#L160)。本方案不再为它补入口。
- `preprocess` 目前没有 `consumes` 消费者，[manifests.ts](../../packages/patent/patent-workflow/src/workflow/manifests.ts#L205)；清理它属于独立变更，不混入本方案主线。

## 3. 来源模型

来源清单从第一天分四类，`S` 编号仅在案卷内登记：

| 类别 | 必填字段 | 进入位置 | 法律约束 |
| --- | --- | --- | --- |
| P 专利文献 | 公开号、公开日、PDF/链接、通道 | 现有 `priorArt` 与 `02-对比文件/` | 公开日须早于申请日/优先权日 |
| W 网络公开资料 | URL、抓取日期、页面可见的公开日期、快照路径、SHA-256 | 有公开日 → `priorArt`；无 → 背景资料 | 只有 URL 或抓取日期不能证明现有技术 |
| D 产品信息 | 产品名、型号/版本、厂商、资料日期或发布日期、URL/文件、快照/哈希 | 有公开日 → `priorArt`；无 → 背景资料 | 产品销售/使用公开是另一类证据链，需人工确认 |
| A 学术论文 | DOI/arXiv id、发表日期、PDF | 低频，按 W 处理 | 同上 |

用途列必须明确写 `对比文件`、`背景` 或 `交底补充`：

- `对比文件`：必须给出 D 编号与公开日依据，进入 `priorArt`，可被新颖性/创造性结论引用。
- `背景`：只用于理解技术领域、撰写背景技术或解释技术问题，不得写成 D 文件，不得支撑新颖性结论。
- `交底补充`：作为交底书的一部分，只在技能层合并理解，不改写工作流材料入口。

## 4. 阶段计划

### Phase 0 — 决策记录

- [ ] 写一份决策记录，锁定四类来源的字段、日期依据、`D` 编号规则、快照格式与哈希算法。
- [ ] 明确 W/D 条目进入 `priorArt` 的门槛：公开日可证、早于基准日、有快照、有标题/型号。
- [ ] 明确无日期材料的分流：只能标 `背景`，质量门禁不得把它列入对比文件清单。
- [ ] 明确快照目录：对比文件放 `02-对比文件/NPL/` 或 `02-对比文件/产品资料/`，背景调研放 `01-检索/网页快照/`。
- [ ] 明确 `S` 编号不作引用号；正文引用继续使用 `D` 编号与专利号。

验收：决策记录中的每条规则都有正例与反例；不修改代码与工具 schema。

### Phase A — 技能与证据规范

- [ ] `patent-prior-art-search`：NPL 通道改为 `web_search` 初筛 → `web_fetch` 打开原文 → `tool-fs` 落快照；PDF 走既有下载/手工通道并记录通道与失败原因。
- [ ] 产品信息补充型号、版本、厂商、资料日期；无法证明公开日的页面标“当前公开状态，不能证明申请日前公开”。
- [ ] `patent-disclosure-understanding`：来源清单增加类别、公开日期依据、抓取日期、快照路径、SHA-256、用途六列。
- [ ] `patent-quality-gate`：新增“D 文件必须有公开日依据 + 快照 + 哈希”“无日期来源不得出现在对比文件清单”两项检查。
- [ ] `patent-workspace-layout`：补齐 NPL/产品资料快照的目录与命名规则。

验收：用 3 个真实案例走查（产品页、产品 PDF 手册、行业网络报告）；每个 D 文件有日期依据、快照与可复算哈希；删除源网页后，仅凭案卷快照仍能复核引用；所有无日期来源都被标为背景。

### Phase B — 既有管线的小改动

- [ ] 技能把有日期依据的 W/D 条目规范化为 `priorArt` 条目，字段与现有 `patent_workflow_run` 入参一致。
- [ ] 补测试：有日期的 NPL 生成 `D` 收据并进入公开日过滤；无日期条目进入 undated/unverifiable，不能支撑新颖性结论。
- [ ] 补测试：账本收据的标题、URI、公开日与内容哈希与案卷快照一致。
- [ ] 不在本阶段新增 `sources` 字段，不改 `WorkflowEvidenceSource`，不改工具 schema 快照。

验收：不提供 NPL 时运行结果与现状一致；提供有日期 NPL 时账本新增对应收据；无日期 NPL 被明确报告为不可验证；无需重录 `tool-schemas.expected.json`。

### Phase C — 独立清理项

- [ ] 论文通道：保留 `paper_search`/`paper_download` 为可选能力，不排期、不阻塞本方案；仅在有真实论文案例时按 W 流程接入。
- [ ] `preprocess` 清理：单独 PR；先列全影响面（DAG 断言、阶段顺序断言、升级指南、中断恢复记录、进度计数），再决定删除或改为确定性规范化。
- [ ] `screenableAtK`：没有人工筛选标签，删除或改名为“候选量报告”，不作为质量指标。
- [ ] `confirmed_features`：不新增入口；`flexible_plan` 已有生产通路。

验收：每项独立提交、独立验证，不与 Phase A/B 混在同一 PR。

## 5. 非目标

- 不新增 `sources` 字段，不改账本来源联合，不改已持久化运行记录的读取路径。
- 不把“公开可用性”的最终法律判断自动化；日期依据与对比文件资格由人确认。
- 不做登录门禁页面的抓取绕过；此类资料只能人工导出并记录获取方式。
- 不把背景调研或产品宣传材料送进 `priorArt` 冒充现有技术。
- 不把论文检索作为主线，也不为学术连接器扩展独立数据模型。

## 6. 风险与约束

- `web_fetch` 不落盘：Phase A 必须用 `tool-fs` 保存快照，哈希覆盖保存后的完整内容，不能只哈希摘要。
- 快照格式差异：HTML 转文本、原始 PDF、截图三种载体的哈希不可互比；同一来源只选一种主快照格式并在报告写明。
- 内容漂移：同一 URL 再次抓取可能变化；以首次留证快照为准，更新快照必须保留旧版本或记录变更原因。
- 提示词预算：Phase B 只把 NPL 放入 `priorArt`，不改 `text`/`source_text`；若未来要把背景资料注入工作流，必须先有来源预算与截断报告。
- 文档门禁：`.agents/plans/` 不在 md-wrap/md-links 的扫描集合内，本文件需人工检查链接与排版；涉及 `docs/` 的改动另行跑 `test:docs`。
- 分支与 PR：本方案从 `master` 拉独立分支；Phase 0/A/B/C 各自独立 PR，不混入附图或其他专利域变更。

## 7. 验收与测试

- 文档改动：`pnpm run test:docs`；涉及 `docs/` 或技能目录时按 `dsh-pre-push-checks` 选最小面。
- Phase B 代码改动：patent-tools 的 `patent-workflow-run` 用例、patent-workflow 的 `workflow`/`evidence-ledger` 用例、`prior-art-filter` 用例；不重录工具 schema 快照。
- 质量门禁：3 个真实案例的走查记录，逐条对应“日期依据、快照、哈希、用途”四列。
- 提交前：`git diff --check`，确认文件末尾只有一个换行；新文件先 `git add` 再跑需要索引的文档门禁。

## 8. 待决问题

1. 产品资料的“公开日期”证据优先级：厂商发布日期、手册版本日期、电商上架日期、网页存档日期，哪一类可作为主依据。
2. 快照主格式：HTML 转 Markdown、原始 HTML、PDF 还是截图；不同格式的哈希与可读性如何取舍。
3. NPL 的 `D` 编号：继续按 `priorArt` 顺序生成，还是要求检索报告显式指定 `D1..Dn`。
4. 背景资料是否需要进入 `draft_specification` 的 `background` 入参；默认不进入，确有需要时单独评审。

## 9. 跟踪方式

- Issue 逐项勾选 Phase 0/A/B/C；每个 Phase 完成后在 issue 记录验证命令与结果。
- 方案文档随决策更新；Phase 0 的决策记录单独落盘后，在本文件“关联 issue”下方补链接。
- 任何超出“既有 `priorArt` 管线”的改动，先在 issue 讨论并更新本文件，不直接改 schema。
