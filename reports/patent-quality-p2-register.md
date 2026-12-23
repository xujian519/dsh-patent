# 专利域 P2 明细台账（W1–W7 补录）

- 状态：补录完成，2026-12-11
- 依据：`reports/patent-quality-plan.md`、`reports/patent-quality-review-2026-12-08.md`、`reports/patent-quality-debt-register.md`、`reports/patent-quality-w2-core.md`、`-w3-integrations.md`、`-w4-tools.md`、`-w5-tools.md`、`-w6-compliance.md`、`-figure-p2-audit.md`
- 目的：把台账中「P2 480 条、未具名未立项」变成可按包与主题排期的明细；只补登记，不改代码。
- 口径：P2 总数沿用 W7 报告与台账的 480 条；具名条目保留源记录的 ID 与 `file:line`，源记录只给计数的批次按 `G-*` 组登记，不虚构逐条 ID。

## 1. 总量对账

| 批次 | 来源 | P2 条数 | 具名（ID 级） | 主题组 | 已修/已闭合 |
|---|---|---:|---:|---:|---:|
| W1 校准 5 包 | `debt-register.md` W1 批次 | 31 | 31 | 0 | 0 |
| W2 源码轮 | `w2-core.md` P2 索引 | 54 | 54 | 0 | 50 |
| W2 测试轮 | `w2-core.md` 第二轮 | 41 | 0 | 41 | 0 |
| W3 源码轮 | `w3-integrations.md` §5 | 45 | 45 | 0 | 0 |
| W3 测试轮 | `w3-integrations.md` §6 | 25 | 0 | 25 | 0 |
| W4 源码轮 | `w4-tools.md` §4 | 36 | 0 | 36 | 0 |
| W4 测试轮 | `w4-tools.md` §6 | 41 | 0 | 41 | 0 |
| W5 源码轮 | `w5-tools.md` §4 | 75 | 0 | 75 | 0 |
| W5 测试轮 | `w5-tools.md` §8 | 48 | 0 | 48 | 0 |
| W6 合规/团队/资产 | `w6-compliance.md` §3 | 82 | 77 | 5 | 6 |
| W7 复核 | `debt-register.md` W7 批次 | 2 | 2 | 0 | 2 |
| **合计** | | **480** | **214** | **266** | **58** |

差异说明：

- W3/W4/W5 的源码轮与测试轮多数只有「横向模式」或计数，没有稳定 ID 与逐条 `file:line`；本文件为其补 `G-*` 组 ID，组可直接派单，但不能冒充逐条缺陷。
- W6 总览 S8 P2=11、S11 P2=2，表内分别只具名 10 与 1 条，差 2 条分别记入 `G-W6-GAP-S8` 与 `G-W6-GAP-S11`；S2 的合并行 `S2-03/06/…` 标为 P2/P3，总览与具名的 3 条差额记入 `G-W6-S2-MIX`。
- W4 源码轮「P2 横向模式（36 条）」模式内点名 38 处，去重后按 36 条计；W5 源码轮各槽点名合计 76 条，总览 75 条，差 1 为跨槽重复。

## 2. 按包汇总

| 包 | P2 条数 | 已修 | 主要主题 | 建议首批 |
|---|---:|---:|---|---|
| patent-tools | 200 | 0 | 附图交付件、PDF 通道、测试质量 | 第 24 批：附图交付件正确性 |
| patent-core | 95 | 50 | 图/证据/权项契约 | 第 25 批：core 契约 |
| scripts | 24 | 1 | OAS 门禁、评测证据、work-dir | 第 26 批：脚本门禁 |
| patent-document | 23 | 0 | 文书结构、模板、测试防线 | 第 28 批：文书 |
| patent-teams | 21 | 0 | 团队状态、审批门、测试防线 | 第 27 批：团队 |
| patent-workflow | 18 | 0 | 写侧身份、取消、审批门 | 第 27 批：工作流 |
| patent-filing | 16 | 0 | PDF/交付、真实 seam 车道 | 第 26 批：交付出件 |
| patent-knowledge | 14 | 0 | 检索、FTS 降级、映射 | 第 29 批：知识库 |
| patent-rule | 12 | 0 | 规则资产溯源、门禁 | 第 28 批：规则资产 |
| methodology | 11 | 0 | TRIZ 资产、模块缓存 | 第 31 批：小包 |
| docs/快照 | 11 | 1 | 文档漂移、快照落点 | 第 30 批：文档与快照 |
| tool-literature | 10 | 0 | 检索下载边界 | 第 31 批：小包 |
| preset/技能 | 8 | 5 | 技能参数枚举、门禁文案 | 第 30 批：技能 |
| patent-fees | 5 | 0 | 费用口径 | 第 31 批：小包 |
| writing-patterns | 4 | 0 | 模式存储 | 第 31 批：小包 |
| patent-deadline | 2 | 0 | 期限口径 | 第 28 批：期限 |
| patent-data | 2 | 0 | CNIPR/PatSnap 通道 | 第 29 批：数据通道 |
| 持久化记录 | 2 | 1 | 记录分叉 | 第 30 批：持久化 |
| patent-index-asset | 1 | 0 | 条目校验 | 第 31 批：小包 |
| patent-law | 1 | 0 | 法律引用 | 第 28 批：法律引用 |

> 包归属按源码轮主包计；跨包测试组的条数计在主包，组内点名项可能跨包，派单时按组明细拆。合计 480 条。

## 3. 按主题汇总

| 主题 | 约计 | 主要包 | 典型条目 |
|---|---:|---|---|
| 附图交付件正确性（PDIR/求解/渲染/标号） | 105 | patent-tools、patent-core | G-W5R1-S1/S2/S3/S5、W2-S4-003/004/005/009/010 |
| 测试质量（覆盖错觉/恒真/固化缺陷） | 175 | 全域 | G-W2R2-*、G-W3R2-*、G-W4R2-*、G-W5R2-* |
| 门禁与证据 fail-open | 45 | scripts、patent-tools、patent-workflow | G-W4R1-T1、G-W6-S2-MIX、S9-03 |
| 重复与权威（同形类型/双实现/资产镜像） | 35 | patent-core、patent-rule、patent-tools | W2-S1-010、W2-S3-001、G-W4R1-T7 |
| 路径、安全与输入边界 | 30 | patent-tools、patent-filing、tool-literature | G-W4R1-T2/T3、CAL-S5-003 |
| 生命周期、并发与资源 | 30 | patent-core、patent-tools、patent-teams | W2-S2-015、G-W5R2-U1、S7-03 |
| 文档漂移与配置一致性 | 25 | docs、preset/技能、methodology | S9-07、S10-*、W7-04 |
| 规则资产溯源与法律口径 | 20 | patent-rule、patent-law、patent-deadline | PR-06、PR-08、DL-02、LAW-01 |
| 其他（性能、命名、可维护性） | 15 | 全域 | 见各组明细 |

> 主题计数用于排期，不替代逐条明细；同一症状跨两个主题时只计一次。

## 4. 具名明细（209 条）

### 4.1 W1 校准 5 包（31 条）

| ID | 文件:行 | 主题 | 症状 | 状态 |
|---|---|---|---|---|
| CAL-S1-001 | `patent-index-asset/src/fields.ts:29` | 错误处理 | `error as Error` 断言且丢失原始错误链 | fixed（W4-8a：parseYamlMapping 不再强转并挂载原始 cause） |
| CAL-S2-001 | `methodology/src/data.ts:26-42` | 状态/契约 | 模块级缓存返回可变实例，消费者可污染全进程 | fixed（W4-8a：资产深度冻结，调用方无法污染缓存） |
| CAL-S2-002 | `methodology/src/data.ts:29,198-210` | 错误处理 | `JSON.parse as T` 完全信任磁盘；校验器未从入口导出 | fixed（W4-8a：加载即校验并导出 validateTrizAssets） |
| CAL-S2-003 | `methodology/src/data.ts:44-56` | 契约 | 非法参数返回 `[]`，与"矩阵空格"同值且未文档化 | fixed（W4-8a：非法参数抛 TrizDataError，不再与空格同值） |
| CAL-S2-008 | `methodology/src/tool/triz.ts:175-192` | 正确性(潜在) | 对角格有条目时 separations 被渲染隐藏 | fixed（W4-8a：对角格同时保留推荐原理与分离原理） |
| CAL-S2-009 | `methodology/src/tool/triz.ts:267-270` | 静默降级 | 解析不到的原理编号被丢弃，误报为矩阵缺口 | fixed（W4-8a：未知原理编号抛 triz_data_invalid） |
| CAL-S2-010 | `methodology/src/tool/triz.ts:228-237` | 输入契约 | schema 缺 `minimum`/`maximum`，只靠运行时校验 | fixed（#1227：工具 schema DSL 支持 number/integer 的 minimum/maximum；triz 参数声明 1-39 边界并由 defineTool 拒绝越界） |
| CAL-S2-013 | `methodology/src/prompt.ts:7-12` | 重复/成本 | 提示区段与工具描述重复且默认常驻 | fixed（W4-8a：提示压缩为一行，移除与工具描述重复） |
| CAL-S2-014 | `methodology/tsconfig.json:10-23` | 构建 | 缺 `util/error` 的 project reference | fixed（W4-8a：methodology tsconfig 补 util/error reference） |
| CAL-S2-015 | `methodology/package.json:43-52` | 依赖 | 测试 import 的 `session-projection`、`tool-registry-native` 未声明 | fixed（W4-8a：补 session-projection、tool-registry-native 测试依赖） |
| CAL-S2-016 | `methodology/README.zh.md:89-93` | 文档 | 中文 README 多出一段，双语不对等 | fixed（W4-8a：删除中文 README 多出段落） |
| CAL-S2-018 | `methodology/assets/README.md:73` | 文档可执行性 | 计数命令引用未定义变量 `i`，运行即 ReferenceError | fixed（W4-8a：修正 assets/README 计数命令未定义 i） |
| CAL-S3-001 | `writing-patterns/src/pattern-store.ts:75-122` | 契约 | 重复 id 时 `all` 保留两条而 `byId` 只留一条 | fixed（W4-8a：PatternStore 构造器拒绝重复 id） |
| CAL-S3-002 | `writing-patterns/package.json:46-56` | 依赖 | 测试依赖 `session-projection`、`tool-registry-native` 未声明 | fixed（W4-8a：补 session-projection、tool-registry-native 测试依赖） |
| CAL-S3-003 | `writing-patterns/src/prompt.ts:14-17` | 提示契约 | 空索引时仍称"The `<pattern_index>` block below" | fixed（W4-8a：空索引使用独立提示文本） |
| CAL-S3-004 | `writing-patterns/src/tool/query-writing-patterns.ts:147,175-186` | 信息完整性 | 截断后不报命中总数，模型不知还有多少条 | fixed（W4-8a：输出 totalMatches 并在截断时报告总命中数） |
| CAL-S4-001 | `patent-fees/src/compute.ts:7` | 文档 | 模块注释称所有金额未转录，实际 18/20 有金额 | fixed（W4-8a：更新模块注释与现行索引一致） |
| CAL-S4-003 | `patent-fees/src/tool/patent-fees.ts:129,138-149` | 重复/权威 | 枚举在 Schema 与常量表两处，无测试对齐 | fixed（W4-8a：schema enum 改用常量并补对齐测试） |
| CAL-S4-004 | `patent-fees/src/tool/patent-fees.ts:105` | 契约漂移 | 工具描述硬编码可配置索引的内容事实 | fixed（W4-8a：工具描述移除硬编码索引事实） |
| CAL-S4-005 | `patent-fees/src/compute.ts:243, src/money.ts:45` | 金额边界 | 乘积与求和无安全整数检查 | fixed（W4-8a：金额乘加做安全整数检查并抛 FeeArithmeticError） |
| CAL-S4-007 | `patent-fees/assets/fees/cn-fees.yaml` | 功能缺口 | `grant-registration` 无条目，授权环节永远无合计 | wontfix（W4-8a：索引无独立授权登记收费条目；授权当年年费需授权年度，README 已声明扣合计） |
| CAL-S5-002 | `tool-literature/src/network-fetch.ts:74-83,109-112` | 超时/生命周期 | 超时不覆盖 body 读取，可永久挂起 | fixed（W4-8a：networkFetch 超时覆盖响应体读取） |
| CAL-S5-004 | `tool-literature/src/tool/paper-download.ts:131` | 边界 | 响应体无上限，可 OOM | fixed（W4-8a：paper-download 响应体流式读取并设字节上限） |
| CAL-S5-005 | `tool-literature/src/runtime/connectors/semantic-scholar.ts:85-92` | 安全/URL | id 未编码即拼入路径，其他连接器都编码 | fixed（W4-8a：Semantic Scholar id 整段编码，移除费用过高的 references/citations 字段） |
| CAL-S5-006 | `tool-literature/src/runtime/connectors/semantic-scholar.ts:88` | 性能 | 每次请求都拉全部 references/citations 标题 | fixed（W4-8a：fetch 只请求基础字段，不再拉 references/citations） |
| CAL-S5-007 | `tool-literature/src/tool/paper-download.ts:117-145` | 重复/错误处理 | PDF 取回与三检两处实现，论文侧无重试与结构化错误 | fixed（W4-8a：paper-download 复用 networkFetch 重试并带结构化 errorCode） |
| CAL-S5-008 | `tool-literature/src/network-fetch.ts:1-271` | 职责边界 | 通用网络层住在文献包，专利工具反向依赖 | fixed（XP-002 已将 networkFetch 迁至 patent-core） |
| CAL-S5-009 | `tool-literature/tsconfig.json:6-8` | 类型安全 | 关闭三项严格选项（专利域唯一） | fixed（W4-8a：移除三项放宽，恢复继承严格配置） |
| CAL-S5-010 | `tool-literature/src/tool/paper-search.ts:107-121` | 契约完整性 | 强契约下数组无 `items`，校验形同虚设 | fixed（W4-8a：paper_search hits 数组声明 items schema） |
| CAL-S5-011 | `tool-literature/tests/paper-download.spec.ts:26 等` | 类型安全 | 多处 `as unknown as typeof fetch`，违反仓库规则 | fixed（W4-8a：测试改用真实 Response，移除 as unknown as typeof fetch） |
| CAL-S5-012 | `tool-literature/src/runtime/connectors/*.ts` | 边界/存储 | `extra` 携带整条原始记录并进入持久化日志 | fixed（W4-8a：连接器 extra 改为白名单字段，不再写入整条原始记录） |

### 4.2 patent-core（W2 源码轮，54 条）

| ID | 文件:行 | 主题 | 症状 | 状态 |
|---|---|---|---|---|
| W2-S1-003 | `atoms/handlers/builtin/time-baseline.ts:96-103` | core/atoms | 配置键读取、硬编码键写回，可覆盖/清空共享日期 | fixed（#1153） |
| W2-S1-004 | `atoms/handlers/builtin/dispute-framing.ts:391-402` | core/atoms | 合并后的 claims 被丢弃 | fixed（#1163：refine 写回结构化来源并入后的权项） |
| W2-S1-005 | `atoms/handlers/builtin/evidence-check.ts:796-807` | core/atoms | 未执行时 `passed: true`，下游靠报告子串判「未执行」 | fixed（#1124：改由 `evidence_check_pending` 判未评估） |
| W2-S1-006 | `atoms/handlers/builtin/adversary-review.ts:162-193` | core/atoms | 无草稿时仍报 strong/passed | fixed（#1150） |
| W2-S1-007 | `atoms/handlers/builtin/compare.ts:113` | core/atoms | 解析失败把字符串写进 `claim_chart` | wontfix（chart 是文本字段，原文兜底是刻意设计，与 novelty 一致） |
| W2-S1-008 | `atoms/handlers/builtin/extract.ts:426-430` | core/atoms | 全量模式失败无降级标记 | fixed（#1157） |
| W2-S1-009 | `atoms/handlers/builtin/conflicting-application.ts:291-402` | core/atoms | 输入键被输出覆盖，二次执行丢候选 | fixed（#1157） |
| W2-S1-010 | `四个原子（time-baseline/evidence-check/conflicting-application/prior-art-filter）` | core/atoms | 日期判定四处各写、策略不一 | fixed（#1170：分类器与严格读取统一到 `evidence/date.ts`） |
| W2-S1-011 | `atoms/handlers/builtin/claim-lint.ts:94-96` | core/atoms | 答复正文被整篇当权利要求审查 | fixed（#1157） |
| W2-S1-012 | `atoms 六个 >500 行文件` | core/atoms | 读取/判定/渲染/编排混居 | fixed（2026-12-23 #1228 闭合：2026-12-12 结构债另立 core 拆分批；2026-12-18 拆分推进：`amendment-basis.ts` 拆为 `amendment-basis-text.ts` 与 `amendment-basis-diff.ts`，`draft.ts` 拆为 `draft-strategy.ts` 与 `draft-specialist.ts`，`prior-art-filter.ts` 拆出 `prior-art-filter-a24.ts`，`extract.ts` 拆为 `extract-pairing.ts` 与 `extract-merge.ts`；2026-12-22 `claim-strategy.ts` 拆为 `claim-strategy-parse.ts`、`claim-strategy-build.ts` 与 `claim-strategy-report.ts`，`chart.ts` 拆为 `chart-targets.ts`、`chart-evidence.ts` 与 `chart-validate.ts`，`evidence-check.ts` 拆为 `evidence-check-fields.ts`、`evidence-check-time.ts` 与 `evidence-check-entry.ts`；2026-12-23 `draft/validate.ts` 拆为 `validate-shared.ts`、`validate-spec.ts` 与 `validate-template.ts`） |
| W2-S1-013 | `atoms 多处` | core/atoms | `inputSchema` 未声明实际读取的键 | fixed（#1163：search/extract/dispute-framing-refine 补齐声明） |
| W2-S2-002 | `graph/engine.ts:207-221` | core/evidence/graph/reasoning | 超步内所有节点共享同一快照（文档已如此写，但节点可污染兄弟） | fixed（#1164：每节点各自深拷贝快照） |
| W2-S2-003 | `graph/engine.ts:199,298` | core/evidence/graph/reasoning | 取消在边界抛 `GraphEngineError`，与文档 `StageCancelledError` 不符 | fixed（#1159：超步边界改抛 `StageCancelledError`） |
| W2-S2-004 | `graph/adapter.ts:221-236` | core/evidence/graph/reasoning | 纯函数签名的 router 直接改 state | fixed（#1159：写状态改走 `EdgeRoute.apply`） |
| W2-S2-005 | `reasoning/fact-blackboard.ts:238-324` | core/evidence/graph/reasoning | 引用入队/出队绕过 `lock()` | fixed（#1159：写入/读取深拷贝，getter 不再泄漏活引用） |
| W2-S2-006 | `reasoning/fact-blackboard.ts:359-403` | core/evidence/graph/reasoning | `fromJSON` 未逐项校验，损坏记录可静默关闭锁定 | fixed（#1152） |
| W2-S2-007 | `evidence/public-use.ts:101-131` | core/evidence/graph/reasoning | 使用公开的时间要件不与现有技术截止日比较 | fixed（#1164：时间要件比较截止日，月级日期按月末） |
| W2-S2-008 | `evidence/date.ts:286-299` | core/evidence/graph/reasoning | 标注日期不可解析时不回退 Wayback | fixed（#1164：不可解析时回退存档日期） |
| W2-S2-009 | `evidence/proof-standard.ts:43-56` | core/evidence/graph/reasoning | 举证倒置时 `burdenHolder` 仍为原告，与 `hasShifted` 矛盾 | fixed（#1150） |
| W2-S2-010 | `evidence/credibility.ts:177-183` | core/evidence/graph/reasoning | 可解析域名即推定 `public` | fixed（#1164：只有平台分类表内的域名判 public） |
| W2-S2-011 | `graph/domains/shared.ts:68-96 等` | core/evidence/graph/reasoning | `llmNode` 不校验结构化输出，extract 解析失败返回 `{}` | fixed（#1163：schema 节点校验 JSON，失败报 `llm_invalid_output`） |
| W2-S2-012 | `graph/domains/citation-check.ts:64-88` | core/evidence/graph/reasoning | `grounded: true` 同时表示通过和跳过 | fixed（#1159：新增 `citation_check_status`） |
| W2-S2-013 | `evidence/rule-set.ts:106-108` | core/evidence/graph/reasoning | 维度权重未校验有限性 | fixed（#1151） |
| W2-S2-014 | `graph/state.ts:15-21` | core/evidence/graph/reasoning | `structuredClone` 失败静默回退 JSON 往返 | fixed（#1159：不可克隆即点名报错） |
| W2-S2-015 | `graph/node-policy.ts:97-99` | core/evidence/graph/reasoning | 重试退避不响应取消 | fixed（#1151） |
| W2-S2-016 | `adversary/review.ts:182` | core/evidence/graph/reasoning | 创造性缺口只认英文 ground 键 | fixed（#1150） |
| W2-S3-001 | `claim-diff/index.ts:65-67` | core/claim/draft | 自行复制权项引用正则，已与 claim-lint 不等价 | fixed（#1154） |
| W2-S3-002 | `claim-chart/runtime/mapping-machine.ts:102,129` | core/claim/draft | 单一从属权项被标成「多项从属」 | fixed（#1151） |
| W2-S3-003 | `claim-chart/runtime/claim-refs.ts:151-183` | core/claim/draft | 路径展开无记忆化，可指数爆炸 | fixed（#1162：无环图按权项缓存子树） |
| W2-S3-004 | `claim-chart/runtime/element-validator.ts:23-47 等` | core/claim/draft | 行首编号子项被当新权项；重复编号静默覆盖 | fixed（#1162：`1.1` 子项归属原权项） |
| W2-S3-005 | `claim-draft/index.ts:249-258` | core/claim/draft | 形式校验不查多项从属引用基础与父项重复 | fixed（#1162：补两条校验规则） |
| W2-S3-006 | `claim-lint/checks.ts:215-223` | core/claim/draft | 多项从属择一检查只在含「和/及」时触发 | fixed（#1162：按择一措辞判定） |
| W2-S3-007 | `draft/assemble-disclosure.ts:252-329` | core/claim/draft | 说明书切分两套实现，口径不同 | fixed（#1173：`scanSectionBodies` 单源，层级与停止行参数化） |
| W2-S3-009 | `draft/assemble-disclosure.ts:73-77` | core/claim/draft | 终态必备键（applicant 等）无生产者，装配路径不可用 | fixed（2026-12-12 裁决：移除公开装配面——删除 `assembleDisclosureSpecDraft`、`DisclosureAssemblyError`、patent-workflow 包装与测试；`specPartOfHeading` 迁入 `draft/sections.ts` 保留） |
| W2-S3-010 | `draft/validate.ts（917 行）` | core/claim/draft | 两类草案校验与配额混居 | fixed（2026-12-23 #1228：拆为 `validate-shared.ts`（公共读取原语与 `DraftValidationError`，229 行）、`validate-spec.ts`（claims-spec 草案校验，301 行）与 `validate-template.ts`（模板草案校验，433 行），原路径保留再导出入口） |
| W2-S4-001 | `workflow/signal.ts:66` | core/figure/workflow/rule | 否定判定条件写反：有句界且无否定词时不回退 | wontfix（句界约定：回退会让「不一致的情况不存在」误触发） |
| W2-S4-002 | `rule/text-utils.ts:79` | core/figure/workflow/rule | 窗口内任一句界即放弃否定判定 | fixed（#1170：只丢弃最后一个句界之前的部分） |
| W2-S4-003 | `figure/status.ts:32-38` | core/figure/workflow/rule | `FigureAssessmentIssue.code` 是裸 string | fixed（附图 P2 批次） |
| W2-S4-004 | `figure/approval.ts:191-218` | core/figure/workflow/rule | 审批签名接受空密钥，凭证可伪造 | fixed（附图 P2 批次） |
| W2-S4-005 | `README.md / README.zh.md` | core/figure/workflow/rule | figure 证据链（2,370 行）无任何章节 | fixed（附图 P2 批次） |
| W2-S4-006 | `workflow/revision-log.ts:20-62` | core/figure/workflow/rule | 无 spec；校验时重建记录，未知字段静默丢失 | fixed（#1173：按字段表拒绝未知字段并列出可用项） |
| W2-S4-007 | `workflow/manifest.ts:81` | core/figure/workflow/rule | 策略校验绕过权威表 | fixed（#1173：改用 `isWorkflowStrategy`） |
| W2-S4-008 | `triz/model-call.ts:32-38` | core/figure/workflow/rule | catch 吞掉取消，与模型故障不可区分 | fixed（#1163：取消以 `StageCancelledError` 原样抛出） |
| W2-S4-009 | `figure/pdir.ts:70-77 ↔ figure/artifact.ts:23-30` | core/figure/workflow/rule | 媒体类型/渲染器两份定义 | fixed（附图 P2 批次） |
| W2-S4-010 | `figure/approval.ts:35-305` | core/figure/workflow/rule | scope 到摘要字段的映射四份 | fixed（附图 P2 批次） |
| W2-S5-003 | `novelty/numeric-range.ts:168-173 ↔ numeric-vocabulary.ts` | core/根层/小模块 | 汉字单位两套权威 | fixed（#1170：单位表统一到 `numeric-vocabulary.ts`） |
| W2-S5-004 | `checker/engine.ts:70-85` | core/根层/小模块 | 空关键词时 `indexOf('')` 死循环 | fixed（#1113） |
| W2-S5-005 | `checker/engine.ts:144-165` | core/根层/小模块 | 未知维度/步骤不足时静默通过 | fixed（#1156） |
| W2-S5-006 | `quality/slop-engine.ts:220-234 ↔ draft/validate.ts:584` | core/根层/小模块 | `visibleChars` 同名不同义 | fixed（#1170：槽位计数改名 `slotVisibleChars`） |
| W2-S5-007 | `quality/slop-engine.ts:413` | core/根层/小模块 | checklist 硬编码 `passed: true` | fixed（#1150） |
| W2-S5-008 | `infringement/all-elements.ts:170-182` | core/根层/小模块 | `construction-dependent` 落入缺项，判 not-covered | fixed（#1173：归入待解释要素，按最保守一类归集） |
| W2-S5-009 | `index.ts（62 个导出）` | core/根层/小模块 | 全部 `@public` 但无具名外部消费者 | fixed（#1229：逐个复核 62 个标记，删除 10 个无包外消费者且不补全已导入 API 的根导出，保留 52 个并按依赖契约或已发布指南补理由，预算 63→52；见 `docs/upgrade-guide/v0.3.0-rc.4/patent-core-export-adjudication/`） |
| W2-S5-010 | `notice/office-action.ts:482-492` | core/根层/小模块 | 审查员论点重复且只取首次 | fixed（#1150） |
| W2-S5-012 | `response/plan.ts:204-214` | core/根层/小模块 | 已判「未修改权项」仍保留「缺独立权项」缺口 | fixed（#1150） |

### 4.3 集成包（W3 源码轮，45 条）

| ID | 包 | 文件:行 | 症状 | 状态 |
|---|---|---|---|---|
| PR-02 | patent-rule | `delivery-gate.ts:414-431,471-480,313-318` | 内容绑定（digest）只对 claims-spec 的 SpecDraft 生效，其余模板静默跳过；`rule_check` 无案卷入参 | fixed（W4-5a：模板草案 enforce 拒绝并点名 claims-spec，shadow 上报无法核对，`rule_check` 增可选 `caseId`；见 `reports/patent-quality-w4-5a-recheck.md`） |
| PR-03 | patent-rule | `index.ts:474-480；patent-compliance.ts:392-403` | `manifestPath` 分支不应用 `activation-overrides.yaml`，同一规则两条加载路径 action 不同 | fixed（W4-5a：manifestPath 分支应用 activation-overrides 并合并告警；见 `reports/patent-quality-w4-5a-recheck.md`） |
| PR-04 | patent-rule | `index.ts:367-381,501,525；rule-pack.ts:196-213` | `gateCheckTypes` 解析为空 / 规则包目录缺失时注册零规则门禁，只有一行 warning | fixed（W4-5a：base 缺失/零规则与未知/空门禁族均加载失败；见 `reports/patent-quality-w4-5a-recheck.md`） |
| PR-05 | patent-rule | `RuleLoader.ts:163-177,559-572；RuleEngine.ts:506-512` | 非法 `premise` 被丢弃后规则退化为全局规则，与补丁路径口径相反 | fixed（W4-5a：非法 premise 整条规则不加载；见 `reports/patent-quality-w4-5a-recheck.md`） |
| PR-06 | patent-rule | `citation-gate.ts:37,82-98,143-147；patent-law/verify.ts:56-66` | 引用门禁把 `unverified`/`not-indexed` 一律阻断，`patent-law` 默认是 warn；文案建议删引用 | fixed（W4-5a：仅 out-of-range/mismatch 阻断，unverified/not-indexed 放行并修正文案；见 `reports/patent-quality-w4-5a-recheck.md`） |
| PR-07 | patent-rule | `citation-gate.ts:53-58,64-73；index.ts:551-561` | civil 索引四文件在首次工具调用时 `readFileSync`，无存在性检查，失败以异常而非 deny 出现 | fixed（W4-5a：民事索引加载/校验失败转拒绝理由，索引异常不抛出；见 `reports/patent-quality-w4-5a-recheck.md`） |
| PR-08 | patent-rule | `RuleLoader.ts:620-640,657-663；patent-compliance.ts:384-391` | 规则文件解析出 0 条被视为加载成功；fatal 判定靠消息前缀 | fixed（W4-5a：文件级 `fatal` 标记驱动抛错，零规则/缺 rules 拒绝加载；见 `reports/patent-quality-w4-5a-recheck.md`） |
| PR-09 | patent-rule | `evidenceComplianceGuards.ts:25-29,41-46,103-110` | EVI-011 条件映射表外的条件名被静默丢弃，拒绝文案固定两字段 | fixed（W4-5a：未映射 EVI-011 条件显式报错，拒绝文案按缺失字段生成；见 `reports/patent-quality-w4-5a-recheck.md`） |
| PR-10 | patent-rule | `synonym-engine.ts:51-56,69-85,141-167；index.ts:522-525` | 全量规则中 `synonym_match` 为 0 条，199 行 + 资产零收益；空串同义词会恒命中 | fixed（W4-5a：回源更正 medical 域有 1 条 `synonym_match`；空白 keyword/同义词不再恒命中；见 `reports/patent-quality-w4-5a-recheck.md`） |
| DL-02 | patent-deadline | `deadline-entries.ts:132` | 优先权依据按专利类型在专利法 29 条 1/2 款间二选一，两款实际按外国/本国优先权分野 | fixed（W4-5a：优先权依据统一为专利法第29条第1款、第2款并补三类专利测试；见 `reports/patent-quality-w4-5a-recheck.md`） |
| LAW-01 | patent-law | `citator.ts:266；verify.ts:249-289；guideline-view.ts:27-34` | 声明了后继版本但未转录时，citator 只在 `versions` 为空才判 unverified；`law_verify` 无此判定，两处结论可相反 | fixed（W4-5a：后继版本未转录时 citator 与 law_verify 均 fail-closed 为 unverified；见 `reports/patent-quality-w4-5a-recheck.md`） |
| DL-03 | patent-deadline | `report.ts:144-159；deadline-entries.ts:727-744` | 「已超期月数」两包都未实现（XP-003）：期限报告只给窗口起止，年费计算要模型心算月数 | fixed（W4-5a：回源确认树上已由既有提交修复，本批不改代码；见 `reports/patent-quality-w4-5a-recheck.md`） |
| S3-003 | patent-document | `right-evaluation-report/template.html:24-33,123-127` | 表单 `.page` 可长过 297mm 产生额外打印页，无「模板页数 = 盖章页数」断言 | fixed（W4-5b：表单 `.page` 固定 297mm 高并隐藏溢出，渲染器比对模板页数与 PDF 页数并告警；见 `reports/patent-quality-w4-5b-recheck.md`） |
| S3-004 | patent-document | `draftSchema/generic.ts:131-137,139-150` | OA 篇幅配额与 patent-workflow 常量双写；一致性测试用同文件常量自比较 | fixed（W4-5b：回源确认 W4-5a 已统一 `OA_RESPONSE_DRAFT_BUDGET` 并冻结独立配额期望，本批不改代码；见 `reports/patent-quality-w4-5b-recheck.md`） |
| S3-005 | patent-document | `brandInjector.ts:100-110,45-47` | 内联 brand 未知键静默丢弃，回落默认所名与免责声明 | fixed（W4-5b：`documents.patent` 与 `buildBrandStyle` 未知键抛 `DocumentRenderError`；见 `reports/patent-quality-w4-5b-recheck.md`） |
| S3-006 | patent-document | `tool/verify-deliverable.ts:317-352,285-294,87-94` | `requirements[].satisfied` 只判证据文件存在；`passed` 不含文书合规；manifest 注释与实现不符 | fixed（W4-5b：新增 `compliance_scope` 与 HTML 文书合规违规，`requirements[].satisfied` 改 `evidence_complete`，manifest 注释与实现对齐；见 `reports/patent-quality-w4-5b-recheck.md`） |
| S3-007 | patent-document | `tsconfig.json:10-34` | 缺 `util/value`、`util/error`、`util/values` 三条 project reference | fixed（W4-5b：补齐三条 project references；见 `reports/patent-quality-w4-5b-recheck.md`） |
| S3-008 | patent-document | `templateDraft.ts:100-107` | 重复 choice 选项不被去重，报成「模板缺少选项槽」 | fixed（W4-5b：choice 选项 `new Set` 去重后再匹配模板；见 `reports/patent-quality-w4-5b-recheck.md`） |
| S3-009 | patent-document | `templateDraft.ts:88-96,128-131,162-166` | 表单 text 槽未命中静默 no-op，其余槽位缺槽抛错 | fixed（W4-5b：text 槽缺开标签抛 `DocumentRenderError`；见 `reports/patent-quality-w4-5b-recheck.md`） |
| S3-010 | patent-document | `paragraphNumbering.ts:167-194,50-54` | 声明了编号却零编号时静默；`numbered/scopes` 被管线丢弃 | fixed（W4-5b：返回 `declarations`，声明编号却零编号时渲染告警；见 `reports/patent-quality-w4-5b-recheck.md`） |
| S3-011 | patent-document | `templateResolver.ts:48-62` | 模块级 manifest 缓存以可变引用返回，调用方可污染白名单 | fixed（W4-5b：manifest 缓存对象与数组 `Object.freeze` 只读；见 `reports/patent-quality-w4-5b-recheck.md`） |
| S3-012 | patent-document | `types.ts:45-55；tool/render-patent-document.ts:36` | claims-spec 的 `figureFiles` 不嵌入渲染件，工具描述未说明 | fixed（W4-5b：JSDoc、工具描述、README 与工具目录说明 figureFiles 不嵌入渲染件；见 `reports/patent-quality-w4-5b-recheck.md`） |
| S4-007 | patent-filing | `docx-media.ts:48-57；verify-patent-filing.ts:81-85,115` | `unzipSync` 无条目数/单条/总解压上限；docx 路径不受 cwd 约束 | fixed（W4-6a：解压上限由 W4-5b T1-4 已加，本批在 verify_patent_filing 工具用 `resolveConfinedPath` 约束 docx 到工作目录；见 `reports/patent-quality-w4-6a-recheck.md`） |
| S4-008 | patent-filing | `patsnap-channel.ts:239-245` | 响应体无大小上限，直接 `response.json()` | fixed（W4-6a：`readResponseText` 按 Content-Length 与流式累计限制响应体为 `MAX_PATSNAP_RESPONSE_BYTES`（4 MiB），超限取消流并报 `invalid_response`；见 `reports/patent-quality-w4-6a-recheck.md`） |
| S4-009 | patent-filing | `figure-evidence.ts:170-174` | `warnings` 过滤掉全部 `not-assessed`，与门禁语义相反 | fixed（W4-6a：移除 not-assessed 过滤，error 门禁拒绝全部 issues，warning 记录含未评估项的全部问题；见 `reports/patent-quality-w4-6a-recheck.md`） |
| S4-010 | patent-filing | `search-provider.ts:20-22；wiring.ts:535-536` | 搜索缓存随每次 provider 构建重建，跨 run 永不命中 | fixed（W4-6a：默认搜索在模块级共享同一 LRU 缓存，跨 provider 实例复用；见 `reports/patent-quality-w4-6a-recheck.md`） |
| S4-011 | patent-filing | `engine.ts:278,795 vs :448-451` | 子进程 cwd 与输出/验收 cwd 两个来源，当前恰好相同 | fixed（W4-6a：`runEngine`、写盘后验收与 `verifyFigureDeliveries` 统一透传调用方 `cwd`；见 `reports/patent-quality-w4-6a-recheck.md`） |
| S4-012 | patent-data | `patent-data/src/index.ts:56-89` | 入口导出 25 个无生产消费者的 CNIPR 符号 | fixed（W4-6a：入口移除 27 个无消费者 CNIPR 导出并同步历史导出登记；见 `reports/patent-quality-w4-6a-recheck.md`） |
| S4-013 | patent-data | `mapper.ts:16-24,47-54` | 外部 JSON 数组直接断言为 `Citation[]`，不校验元素 | fixed（W4-6a：`parseCitations` 对引用数组元素做类型守卫，滤掉畸形项；见 `reports/patent-quality-w4-6a-recheck.md`） |
| S4-014 | patent-filing | `delivery-manifest.ts:112-114` | 交付记录非原子覆盖写；core 已有 `atomicWriteJson` 未复用 | fixed（W4-6a：回源确认 W4-5b T1-5 已改原子写并校验 generatedBy.tool，本批不改代码；见 `reports/patent-quality-w4-6a-recheck.md`） |
| S4-015 | patent-filing | `engine.ts:483-486；README:83` | 读回核对与交付记录只在给了 `acceptance_ref` 时执行，README 无条件描述 | fixed（W4-6a：patent-filing README 双语改为仅带 `acceptance_ref` 时走源图哈希与交付记录门禁；见 `reports/patent-quality-w4-6a-recheck.md`） |
| S4-016 | patent-filing | `cnipr-script.ts:69-78,296-298；index.ts:318-327` | budgets 经 overrides 透传时无校验，以 `${}` 插值进脚本体（同文件其余处用 `JSON.stringify`） | fixed（W4-6a：`validateCniprPageBudgets` 校验 8 个预算为正安全整数并以 `JSON.stringify` 嵌入脚本，构造器同样校验；见 `reports/patent-quality-w4-6a-recheck.md`） |
| S4-017 | patent-filing | `engine.ts:394,413-423` | `info.layout` 必需而 `info.template` 可选，同一报告字段严格度不一致 | fixed（W4-6a：verify 报告 `info.template` 必解析并必填，类型与输出 schema 同步；见 `reports/patent-quality-w4-6a-recheck.md`） |
| KN-01 | patent-knowledge | `db-version.ts:124-137；三处 readOnly: true` | 版本戳只在非只读时写入，真实语料恒走 `version===0` 宽容分支，README 的 fail-loud 不成立 | fixed（W4-6b：`openKnowledgeDb` 去 `kind`/`treatZeroAsStale`，非 0 旧版本一律抛错，`install.ts` 经 `openKnowledgeDb(tmpOutput, KNOWLEDGE_DB)` 校验、继承并打戳；见 `reports/patent-quality-w4-6b-recheck.md`） |
| KN-02 | patent-knowledge | `index.ts:200-202；corpus-info.ts:55-56；knowledge-fts.ts:38` | `corpusInfo()` 每次新开连接，引擎长期持旧 inode；重装后同一次响应可混两代数据 | fixed（W4-6b：按 `dev:ino:mtimeNs:size` 文件令牌在 9 个触库方法前检测换库并重开缓存引擎，缺库 fail-loud 并在出现后恢复；见 `reports/patent-quality-w4-6b-recheck.md`） |
| KN-03 | patent-knowledge | `case-law-search.ts:216-218,343-352` | FTS 正常执行但未命中时不再回退 LIKE，前提「标题已索引」无法自证；仅标题命中会静默 0 条 | fixed（W4-6b：删除 `likeOnFtsMiss = false` 覆盖，3 码点以上 FTS 未命中回退 LIKE 并补测试；见 `reports/patent-quality-w4-6b-recheck.md`） |
| KN-04 | patent-knowledge | `case-law-search.ts:107,343-352；消费方恒传 excludeSource:'wiki'` | 预编译语句永不命中，每次查询重新 prepare；注释称该路径低频 | fixed（W4-6b：过滤查询按完整 SQL 文本缓存预编译语句（`dynamicStatements`），三条动态路径均复用；见 `reports/patent-quality-w4-6b-recheck.md`） |
| KN-05 | patent-knowledge | `legal/row-mapper.ts:12-65；index.ts:65-66` | 整文件无生产消费者，且与引擎私有 `toRecord` 对 `expired`/`validity` 语义分叉 | fixed（W4-6b：删除无生产消费者的 `legal/row-mapper.ts`（`LawRow`、`toRecord`、`toSearchResult`）及其测试并移出入口导出；见 `reports/patent-quality-w4-6b-recheck.md`） |
| KN-06 | patent-knowledge | `index.ts:325,330,335,340；knowledge-fts.ts:20-24` | logger/stats 从不注入，FTS 降级与 LIKE 回退在生产完全不可观测；`KnowledgeRuntimeStats` 是死面 | fixed（W4-6b：删除 `KnowledgeRuntimeStats`，FTS 降级与 wiki 扫描告警经 service logger 转发到 Cordis logger 并补测试；见 `reports/patent-quality-w4-6b-recheck.md`） |
| KN-07 | patent-knowledge | `index.ts:44,86-108；schema-versions.ts:25-36` | `LAWS_DB`/`VECTORS_DB` 与派生库重建协议无生产消费者 | fixed（W4-6b：`schema-versions.ts` 只保留 `KNOWLEDGE_DB`，删除 `LAWS_DB`/`VECTORS_DB` 与 `kind`/`needsRebuild` 派生库协议并同步历史导出登记；见 `reports/patent-quality-w4-6b-recheck.md`） |
| KN-08 | patent-knowledge | `index.ts:35-109` | 入口 54 个 value export（已被 `plugin-entry-existing-exports.ts:209` 登记为债），5 个服务方法零消费者 | fixed（W4-6b：入口值导出收窄为 `PatentKnowledge`、`installKnowledgeDb`、`KnowledgeDbVersionError`、`resolveAsOf`、`resolveNodeTypes`，删除 5 个零消费者服务方法与 `patent-core` IPC 导入，同步历史导出登记、README、locale 与生成物；见 `reports/patent-quality-w4-6b-recheck.md`） |
| KN-10 | patent-knowledge | `patent-kg-adapter.ts:81-99；graph-traversal.ts:67-89` | 两套同名 `expandNeighbors` 语义不同 | fixed（W4-6b：私有 `expandNeighbors` 改名 `expandByRelations` 并写明单跳语义，测试对比 `GraphTraversal.expandNeighbors` 多跳 BFS；见 `reports/patent-quality-w4-6b-recheck.md`） |
| KN-11 | patent-knowledge | `graph-traversal.ts:38,54,67；kg-store.ts:333-357` | `limit`/`depth` 无上限；`LIMIT -1` 变无上限；`resolveResultLimit` 上限被写成 MAX_SAFE_INTEGER | fixed（W4-6b：图遍历限幅 1–200/深度 1–5、关键词与法规检索上限 100，替换 `MAX_SAFE_INTEGER` 并补边界测试；见 `reports/patent-quality-w4-6b-recheck.md`） |
| KN-12 | patent-knowledge | `install.ts:37-56 vs :132-134` | chunk 压缩无事务，14 万行逐条提交；同文件前缀列写入有事务并写明 fsync 理由 | fixed（W4-6b：`compressChunksTable` 用 `BEGIN`/`COMMIT` 单事务写入，测试断言事件序 `BEGIN→COMPRESS_UPDATE→COMMIT→DROP→VACUUM`；见 `reports/patent-quality-w4-6b-recheck.md`） |
| KN-15 | patent-knowledge | `wiki-card-loader.ts:152,400-440；README:2,86` | 只读 seam 首次检索写 `.wiki-meta.json`，与 README 的 read-only 承诺冲突 | fixed（W4-6b：`WikiCardLoader` 删除 `.wiki-meta.json` 缓存读写，只读扫描 wiki 目录并补测试；见 `reports/patent-quality-w4-6b-recheck.md`） |

### 4.4 W6 合规、团队、资产、文档（77 条）

| ID | 包 | 位置 | 症状 | 状态 |
|---|---|---|---|---|
| S7-02 | patent-teams | `src/members.ts:430-433` | `spawnMember` 用 `restrictableNames()` 过滤 deny，而 `deny` 本接受任意名；captain scope 自有工具可能被静默放过 | fixed（W4-3b：spawnMember 始终传完整 `MEMBER_DENIED_TOOLS`；见 `reports/patent-quality-w4-3b-recheck.md`） |
| S7-03 | patent-teams | `src/team-lock.ts:183-189` | `team.json` 开 `directWriteFallback`，Windows 上可退化为非原子直写，读到半截文件即整队不可用 | fixed（W4-3b：`atomicWriteText` 关闭 `directWriteFallback`，阻塞目标写入失败；见 `reports/patent-quality-w4-3b-recheck.md`） |
| S7-04 | patent-teams | `src/state.ts:256-271` | `scanTeams` 无逐条容错，一个坏 `team.json` 让 workspace 全部团队工具失败 | fixed（W4-3b：`scanTeams` 逐条容错跳过损坏 `team.json`；见 `reports/patent-quality-w4-3b-recheck.md`） |
| S7-05 | patent-teams | `presets/patent.patch.yml:375-379` | preset 硬开审批开关，与 base 的 `danger-full-access → approval: never` 冲突，该模式下建队/收口 100% 失败且未声明 | fixed（W4-3b：回源确认 preset 与 README 双语已声明 `never`/`danger-full-access` 拒绝建队与收口；见 `reports/patent-quality-w4-3b-recheck.md`） |
| S7-06 | patent-teams | `src/mailbox.ts:279-289,318-333` | 投递成功即 ack；turn 被中断时消息从邮箱消失；崩溃窗口重投无按 id 去重 | fixed（W4-3b：投递只记 `deliveredAt`，`readAt` 归 status 读取；回退与实时会话按消息 id 去重；见 `reports/patent-quality-w4-3b-recheck.md`） |
| S7-07 | patent-teams | `src/service.ts:472-511` | `delete` 的 retired 快照与归档分属两把锁，期间新增成员逃过 retired 名单 | fixed（W4-3b：`delete` 归档前循环收口并发新增成员并退休；见 `reports/patent-quality-w4-3b-recheck.md`） |
| S7-08 | patent-teams | `src/status-view.ts:61-63` | `patent_teams_status` 不是只读：captain 视角会 kick 调度并冷启动成员；该调用未包 `kickAfterPersist` | fixed（W4-3b：`status` 移除 captain kick，改为只读快照；见 `reports/patent-quality-w4-3b-recheck.md`） |
| S7-12 | patent-teams | `src/task-ops.ts:667；status-view.ts:87-109` | 任务 `output` 无长度上限，状态文件与 status 载荷无界增长，每次完成同步全量评估 | fixed（W4-3b：新增 `maxTaskOutputChars`（默认 100000）拒绝超长输出，status 载荷输出截断 300 字符；见 `reports/patent-quality-w4-3b-recheck.md`） |
| S7-14 | patent-teams | `src/member-runtime.ts:247-275` | 变更已落盘后 quiescence 失败仍返回失败，重试得到二次错误 | fixed（W4-3b：`removeMember` 落盘后 quiescence/退休索引失败改为告警仍返回成功；见 `reports/patent-quality-w4-3b-recheck.md`） |
| S7-16 | patent-teams | `src/tools.ts:245-256；src/service.ts:190,470` | 审批门在工具层，`ctx.patentTeams.create/delete` 仍是公共方法；未来第二消费者会静默绕过审批 | fixed（W4-3b：create/delete 审批门下沉到服务，工具转发 callId/signal；见 `reports/patent-quality-w4-3b-recheck.md`） |
| S1-03 | scripts | `scripts/patent-oas-protocol.ts:96-103` | rubric 正文进入评估提示词却不进 `evaluationDigest`，改 rubric 后 `--write` 即绿，基线含义已变而无记录 | fixed（W4-2） |
| S1-04 | scripts | `scripts/patent-oas-gate-core.ts:2184,2059` | workflow 面判定只覆盖 33 个节点中的 7 个，且无配置豁免时连「未参评」都不打印 | fixed（W4-2） |
| S1-05 | scripts | `scripts/patent-oas-run-core.ts:1067-1113` | CLI 静默忽略未知/写错形式的开关（`--case=x` 等），回落为全量采集（159 次调用、约 1 小时预算） | fixed（W4-2） |
| S1-06 | scripts | `scripts/patent-oas-gate-core.ts:683-689` | `loadGold` 不校验 `statement` 非空（轮次 statement 校验了），空任务仍被评分 | fixed（W4-2） |
| S1-08 | scripts | `scripts/patent-oas-gate-core.ts:1504,1226` | 终局维度不查重复 index（逐轮查了），重复即双计权重；两份维度校验已漂移 | fixed（W4-2） |
| S1-09 | scripts | `scripts/patent-oas-run-core.ts:262,999` | `caseIds: []` 在 `planRun` 与 JSDoc 中语义相反，调用点各自补偿 | fixed（W4-2） |
| S2-04 | scripts | `verify-patent-rule-alignment.ts:805-814` | 链接声明「第 X 款」而规则只引到「条」时单向放宽；实测 `EX-PRC-002`、`P-PRC-004` 两处共 3 例处于该状态 | fixed（W4-2） |
| S2-05 | scripts | `verify-patent-rule-alignment.ts:570-573` | 13 条 `kind: source` 链接只证明字符串存在；一条锚点本身是「不在本判定中」的免责声明 | fixed（W4-2） |
| S2-07 | scripts | `verify-patent-core-exports.ts:129-134,199-207` | `@public` 无理由/预算/期限，585 个导出中 162 个带标记、62 个包外零消费者、100 个冗余 | fixed（W4-2） |
| S2-08 | scripts | `verify-patent-authority-eval.ts:617-625` | 逐探针严格相等 + 35 个 required 全 valid，0.98 阈值不可达（恒为 1.0） | fixed（W4-2） |
| S2-09 | scripts | `verify-patent-figure-renderers.ts:36-45` | 8 个硬编码路径的封闭清单，新增渲染器/适配器永不受检（spec 还把长度钉成 8） | fixed（W4-2） |
| S2-10 | scripts | `verify-patent-authority-closeout.ts:168` | 用 `problem.includes('rules')` 中文子串推断规则引用结果，自身从不调用 `checkPackagedRuleCitations()` | fixed（W4-2） |
| S2-12 | scripts | `verify-patent-authority-{eval,closeout}.ts` | 两条报告型门禁未进 `run-gates`，默认不比对已提交报告，只靠 spec 兜底 | fixed（W4-2） |
| S3-04 | scripts | `metrics.ts:718、:405-427、metrics.spec.ts` | 两次 `writeFileSync` 非原子；`部门规章` 用「其余全部」兜底且 `extent.paths` 解析后未用；`run()`/`--check`/幂等零覆盖 | fixed（W4-2） |
| S3-05 | scripts | `metrics.ts:718、:405-427、metrics.spec.ts` | 两次 `writeFileSync` 非原子；`部门规章` 用「其余全部」兜底且 `extent.paths` 解析后未用；`run()`/`--check`/幂等零覆盖 | fixed（W4-2） |
| S3-06 | scripts | `metrics.ts:718、:405-427、metrics.spec.ts` | 两次 `writeFileSync` 非原子；`部门规章` 用「其余全部」兜底且 `extent.paths` 解析后未用；`run()`/`--check`/幂等零覆盖 | fixed（W4-2） |
| S3-08 | scripts | `patent-plan-shadow-report.ts:178-214` | 214 行零测试、无入口守卫、`--json` 空集输出非法 JSON、Windows glob 分隔符未归一、空 case 根 exit 0 | fixed（W4-2） |
| S3-09 | scripts | `patent-plan-shadow-report.ts:178-214` | 214 行零测试、无入口守卫、`--json` 空集输出非法 JSON、Windows glob 分隔符未归一、空 case 根 exit 0 | fixed（W4-2） |
| S3-10 | scripts | `patent-plan-shadow-report.ts:178-214` | 214 行零测试、无入口守卫、`--json` 空集输出非法 JSON、Windows glob 分隔符未归一、空 case 根 exit 0 | fixed（W4-2） |
| S3-11 | scripts | `patent-plan-shadow-report.ts:178-214` | 214 行零测试、无入口守卫、`--json` 空集输出非法 JSON、Windows glob 分隔符未归一、空 case 根 exit 0 | fixed（W4-2） |
| S4-04 | patent-workflow | `workflow.ts:98,302,400-406、index.ts:289-320、flexible-plan.ts:352-372、worker-contract.ts:341-349` | recap 审批门由 executor 代填且不可区分；`revisions.after` 跨阶段串味；轮次计数不清零 + plantask 双 owner；`flexible_plan` 生成的 manifest 不带 `consumes`；`allowedTools` 注释与运行时相反 | fixed（W4-3a：recap 移除 + approval-gate 强制 handler，回源确认；`pushStageResult` 按 `rewindTo` 补 `after`；获批进入 executing 清零轮次并说明服务/无状态工具分工；`flexible_plan` 透传 `consumes`；`allowedTools` 注释改为实际成员工具面授予；见 `reports/patent-quality-w4-3a-recheck.md`） |
| S4-08 | patent-workflow | `workflow.ts:98,302,400-406、index.ts:289-320、flexible-plan.ts:352-372、worker-contract.ts:341-349` | recap 审批门由 executor 代填且不可区分；`revisions.after` 跨阶段串味；轮次计数不清零 + plantask 双 owner；`flexible_plan` 生成的 manifest 不带 `consumes`；`allowedTools` 注释与运行时相反 | fixed（W4-3a：`pushStageResult` 按 `rewindTo` 匹配补 `after`；见 `reports/patent-quality-w4-3a-recheck.md`） |
| S4-09 | patent-workflow | `workflow.ts:98,302,400-406、index.ts:289-320、flexible-plan.ts:352-372、worker-contract.ts:341-349` | recap 审批门由 executor 代填且不可区分；`revisions.after` 跨阶段串味；轮次计数不清零 + plantask 双 owner；`flexible_plan` 生成的 manifest 不带 `consumes`；`allowedTools` 注释与运行时相反 | fixed（W4-3a：`applyDecision` 在进入 executing/封顶时清零轮次；plantask 双 owner 回源为服务内存挂起态与无状态 `patent_plan_task` 的分工；见 `reports/patent-quality-w4-3a-recheck.md`） |
| S4-10 | patent-workflow | `workflow.ts:98,302,400-406、index.ts:289-320、flexible-plan.ts:352-372、worker-contract.ts:341-349` | recap 审批门由 executor 代填且不可区分；`revisions.after` 跨阶段串味；轮次计数不清零 + plantask 双 owner；`flexible_plan` 生成的 manifest 不带 `consumes`；`allowedTools` 注释与运行时相反 | fixed（W4-3a：`FlexibleStage`/工具 schema/`toManifest`/`fromJSON` 透传 `consumes`；见 `reports/patent-quality-w4-3a-recheck.md`） |
| S4-11 | patent-workflow | `workflow.ts:98,302,400-406、index.ts:289-320、flexible-plan.ts:352-372、worker-contract.ts:341-349` | recap 审批门由 executor 代填且不可区分；`revisions.after` 跨阶段串味；轮次计数不清零 + plantask 双 owner；`flexible_plan` 生成的 manifest 不带 `consumes`；`allowedTools` 注释与运行时相反 | fixed（W4-3a：注释改为实际 `workerToolList`→`memberToolAllowList` 工具面授予；见 `reports/patent-quality-w4-3a-recheck.md`） |
| S9-03 | preset/技能 | `skills/patent/patent-quality-gate/SKILL.md:16` | 即使补 `completed`，也不证明 `spec_check`/`enablement_report`/`claim_breadth` 通过（它们只写 state 键、不置 degraded） | fixed（W4-7：技能明确 completed 不等于实体阶段通过） |
| S9-04 | preset/技能 | `patent-quality-gate/SKILL.md:19` | 「不传 `min_font_mm` 则不判字高」与本部署 `figureMinFontMm: 4.23` 兜底相反 | fixed |
| S9-05 | preset/技能 | `patent-document-polish/SKILL.md:50` | 附图索引被写成按案件隔离，实为工作区根一份且检索不按案件过滤（跨案取证风险） | fixed（2026-12-14：索引留在工作区根，条目记录所属案卷目录；`search_patent_figure` 只返回当前案卷条目，案卷外调用拒绝，旧条目与其他案卷条目排除并提示；技能与 README 已改为该口径） |
| S9-06 | preset/技能 | `三个期限技能` | `patent_deadlines`/`patent_fees` 的 `patentType` 是连字符，同提示词其他工具用下划线，技能不写枚举值 | fixed |
| S9-07 | preset/技能 | `presets/patent.zh.md:77` | 中文指南「15 个预设内技能」与 16 不符，且计数守卫正则漏掉该写法 | fixed |
| S9-08 | preset/技能 | `patent-fact-check/SKILL.md:21；persona` | `law_verify` 是 6 种判定，技能与 persona 都写「五种」 | fixed |
| S9-09 | preset/技能 | `presets/patent.patch.yml` | 技能反复引用的 6 个配置键（`approveStageGates`、字号两键、`qualityGate`、`coverageThreshold`、`structureFigureEnabled`）零测试断言 | fixed（W4-7：preset spec 断言六个配置键） |
| S9-10 | preset/技能 | `apps/web/tests/patent-teams-panel.e2e.ts` | CI 的 web 作业只跑 `test:web:built snapshot`（文件名过滤），该 e2e 永不在 CI 执行 | fixed（2026-12-18：`node-web-snapshots` 新增 `pnpm run test:web:built patent-teams-panel` 步骤，`DSH_SNAPSHOT=replay` 在 PR 上执行该 e2e 3 用例；`scripts/ci-workflow.spec.ts` 钉住步骤；见 `reports/patent-quality-w4-7-recheck.md`） |
| S5-03 | patent-workflow | `workflow-retry.spec.ts:610-688` | 回退耗尽（`outcome: exhausted`）被钉成 `completed=true` + `degradedSteps=[]`，下游会把 completed 读成「无未闭合缺口」 | fixed（W4-3a：树上既有修复有意保持 completed 并记 `revisions[].outcome='exhausted'` 与输出前缀；本次 README 双语补契约说明，明确未闭合缺口查 revisions；见 `reports/patent-quality-w4-3a-recheck.md`） |
| S5-04 | patent-workflow | `workflow.spec.ts:53-61` | recap 由 executor 填门 → `completed=true` 被钉住，测试不区分「已审批」与「已收口」 | fixed（W4-3a：回源确认，recap 已删除，测试现断言无 handler 的 approval-gate 拒绝） |
| S5-05 | patent-workflow | `patent-core/src/graph/checkpoint.ts:191-231` | 跨图恢复无 `graphId` 校验（与 S4-02 同源），本包无图入口，登记给 patent-core | fixed（W4-3a：回源确认，checkpoint 已比较 `resumeFrom.graphId` 并有跨图恢复拒绝用例） |
| S5-06 | patent-workflow | `manifest-atoms.spec.ts:122-136` | 把 11 个 stub 原子注册进全局注册表且无 disposer；`--sequence.shuffle` 6 次 3 红（`expected [] to deeply equal [...]`），顺序依赖可复现 | fixed（W4-3a：预算用例改用局部 `AtomRegistry`，不再写全局注册表；见 `reports/patent-quality-w4-3a-recheck.md`） |
| S5-07 | patent-workflow | `workflow.spec.ts:64-157、flexible-plan.spec.ts:64-576` | Proxy 读取次数钉死稀疏数组（类型上不可达的防御分支）、`toThrow(FlexiblePlanError)` 不验错因、并行组「洞」用例只断 `stages.length`、`||` 真值断言 | fixed（W4-3a：稀疏用例去掉读取次数依赖，改为确定性稀疏行为断言） |
| S5-08 | patent-workflow | `workflow.spec.ts:64-157、flexible-plan.spec.ts:64-576` | Proxy 读取次数钉死稀疏数组（类型上不可达的防御分支）、`toThrow(FlexiblePlanError)` 不验错因、并行组「洞」用例只断 `stages.length`、`||` 真值断言 | fixed（W4-3a：67 处 `toThrow(FlexiblePlanError)` 全部经 `expectPlanError` 断言具体错因） |
| S5-09 | patent-workflow | `workflow.spec.ts:64-157、flexible-plan.spec.ts:64-576` | Proxy 读取次数钉死稀疏数组（类型上不可达的防御分支）、`toThrow(FlexiblePlanError)` 不验错因、并行组「洞」用例只断 `stages.length`、`||` 真值断言 | fixed（W4-3a：并行洞用例补 `completed=false` 与 summary「1 个阶段未执行」） |
| S5-10 | patent-workflow | `workflow.spec.ts:64-157、flexible-plan.spec.ts:64-576` | Proxy 读取次数钉死稀疏数组（类型上不可达的防御分支）、`toThrow(FlexiblePlanError)` 不验错因、并行组「洞」用例只断 `stages.length`、`||` 真值断言 | fixed（W4-3a：`||` 真值断言改为 `features` 与 `merge_result` 具体内容断言） |
| S8-02 | patent-teams | `tools.spec.ts:494-561；approval.spec.ts:106-111` | 审批 fail-closed 只有 seam 单测；工具层缺 `unavailable`、组合层零用例（出厂 preset 两开关均开） | fixed（W4-3b：补服务/工具层 `unavailable` fail-closed 测试与 preset 两开关既有断言；见 `reports/patent-quality-w4-3b-recheck.md`） |
| S8-03 | patent-teams | `state.ts:256-271；team-lock.ts:183-189` | `scanTeams` 坏文件无用例（一个坏 `team.json` 使全部团队工具失效）；`directWriteFallback` 只外包给共享库，本包不钉调用选项 | fixed（W4-3b：补损坏 `team.json` 逐条容错查找与隔离行为测试；见 `reports/patent-quality-w4-3b-recheck.md`） |
| S8-04 | patent-teams | `state.ts:256-271；team-lock.ts:183-189` | `scanTeams` 坏文件无用例（一个坏 `team.json` 使全部团队工具失效）；`directWriteFallback` 只外包给共享库，本包不钉调用选项 | fixed（W4-3b：新增 `team-lock-atomic.spec.ts` 钉住原子写调用选项；见 `reports/patent-quality-w4-3b-recheck.md`） |
| S8-05 | patent-teams | `member-runtime.ts:247-275、state.ts:294-303、status-view.ts:61-197、scheduler.ts:397、events 发射点、tools.ts:433-560` | 提交后失败语义无用例；一队长多队歧义不可收口；`status` 读即 ack 被钉但未入文档、派发副作用零断言；`untrackMember` 无用例；9 类事件 7 类零断言；`tool-contract` 只覆盖 6/12 工具且无非法参数用例 | fixed（W4-3b：补 `removeMember`/`delete` 提交后失败告警与成功语义用例；见 `reports/patent-quality-w4-3b-recheck.md`） |
| S8-06 | patent-teams | `member-runtime.ts:247-275、state.ts:294-303、status-view.ts:61-197、scheduler.ts:397、events 发射点、tools.ts:433-560` | 提交后失败语义无用例；一队长多队歧义不可收口；`status` 读即 ack 被钉但未入文档、派发副作用零断言；`untrackMember` 无用例；9 类事件 7 类零断言；`tool-contract` 只覆盖 6/12 工具且无非法参数用例 | fixed（W4-3b：`delete`/工具新增可选 `team_id` 用于一队长多队收口并补测试；见 `reports/patent-quality-w4-3b-recheck.md`） |
| S8-07 | patent-teams | `member-runtime.ts:247-275、state.ts:294-303、status-view.ts:61-197、scheduler.ts:397、events 发射点、tools.ts:433-560` | 提交后失败语义无用例；一队长多队歧义不可收口；`status` 读即 ack 被钉但未入文档、派发副作用零断言；`untrackMember` 无用例；9 类事件 7 类零断言；`tool-contract` 只覆盖 6/12 工具且无非法参数用例 | fixed（W4-3b：status 读即 ack 与只读语义写入 README 双语并补行为测试；见 `reports/patent-quality-w4-3b-recheck.md`） |
| S8-08 | patent-teams | `member-runtime.ts:247-275、state.ts:294-303、status-view.ts:61-197、scheduler.ts:397、events 发射点、tools.ts:433-560` | 提交后失败语义无用例；一队长多队歧义不可收口；`status` 读即 ack 被钉但未入文档、派发副作用零断言；`untrackMember` 无用例；9 类事件 7 类零断言；`tool-contract` 只覆盖 6/12 工具且无非法参数用例 | fixed（W4-3b：补 `untrackMember` 重新扫描用例与 status 零派发副作用断言；见 `reports/patent-quality-w4-3b-recheck.md`） |
| S8-09 | patent-teams | `member-runtime.ts:247-275、state.ts:294-303、status-view.ts:61-197、scheduler.ts:397、events 发射点、tools.ts:433-560` | 提交后失败语义无用例；一队长多队歧义不可收口；`status` 读即 ack 被钉但未入文档、派发副作用零断言；`untrackMember` 无用例；9 类事件 7 类零断言；`tool-contract` 只覆盖 6/12 工具且无非法参数用例 | fixed（W4-3b：补 9 类 `patent-teams/*` 事件发射点与载荷断言；见 `reports/patent-quality-w4-3b-recheck.md`） |
| S8-10 | patent-teams | `member-runtime.ts:247-275、state.ts:294-303、status-view.ts:61-197、scheduler.ts:397、events 发射点、tools.ts:433-560` | 提交后失败语义无用例；一队长多队歧义不可收口；`status` 读即 ack 被钉但未入文档、派发副作用零断言；`untrackMember` 无用例；9 类事件 7 类零断言；`tool-contract` 只覆盖 6/12 工具且无非法参数用例 | fixed（W4-3b：`tool-contract.spec.ts` 覆盖全部 12 工具真实运行；见 `reports/patent-quality-w4-3b-recheck.md`） |
| S8-11 | patent-teams | `member-runtime.ts:247-275、state.ts:294-303、status-view.ts:61-197、scheduler.ts:397、events 发射点、tools.ts:433-560` | 提交后失败语义无用例；一队长多队歧义不可收口；`status` 读即 ack 被钉但未入文档、派发副作用零断言；`untrackMember` 无用例；9 类事件 7 类零断言；`tool-contract` 只覆盖 6/12 工具且无非法参数用例 | fixed（W4-3b：`tool-contract.spec.ts` 参数化 12 工具非法参数拒绝用例；见 `reports/patent-quality-w4-3b-recheck.md`） |
| S11-02 | 持久化记录 | `docs/persistence-schema.json:831 等 4 文件` | 生成物因 alpha.4 合并后未重生成而 stale（实测仅 1 行源码行号差异，patent 根 digest 零变化） | fixed |
| S10-006 | docs/快照 | `同文 :10；docs/patent-workbench-plan.md:85；docs/patent-workbench-tasks.md:184` | 传播 `fetch: false`、13 技能、9 模板三项过期事实 | fixed（W4-7：两份工作台文档更新 fetch/技能/模板事实） |
| S10-003 | docs/快照 | `snapshots/session/patent-{infringement,invalidation,reexamination}/snapshot.yml` | 3 组 recap 快照输入只给 manifest 阶段子集（6/8、9/14、9/14），把 `完成状态: incomplete` 与降级阶段钉成期望；prompt 还要求审批门写「已人工确认」，与「recap 不执行阶段」相反 | fixed（W4-7 回源：v4 已按取消 recap 后重录，不再钉旧提示） |
| S10-004 | docs/快照 | `snapshots/session/patent-*-chain/snapshot.yml` | 3 组 chain 钉的是 `approveStageGates` 关闭时的审批契约（教模型传 `approveStageIds`），而 shipped preset 直接拒绝该参数；第二次运行实为整链重跑 | fixed（#1224：四组 chain 快照改用 `patent-oa-approval` 组合（`approveStageGates: true`）重录；首调在审批门按拒绝暂停，二次传 `approveStageIds` 被部署拒绝） |
| S10-005 | docs/快照 | `snapshots/session/patent-writing-patterns/cordis.yml` | 快照组合未带 `sectionCategories`，pin 下 8 类 24 条，而 preset 只注入 5 类 | fixed（W4-7：snapshot 组合补齐 sectionCategories 并刷新 system prompt） |
| S10-007 | docs/快照 | `docs/patent-mode-design.md:252,396,451,468；ADR-002:19,30` | 知识基线仍写成用户级文件；ADR-002 的装配器决定未接线且 Consequences 自相矛盾 | fixed（W4-7：设计稿知识基线改为随包 patent-law 索引） |
| S10-008 | docs/快照 | `docs/patent-mode-design.md:252,396,451,468；ADR-002:19,30` | 知识基线仍写成用户级文件；ADR-002 的装配器决定未接线且 Consequences 自相矛盾 | fixed（W4-7：ADR-002 记录装配器条款已被取代并更新遗留风险） |
| S6-01 | patent-workflow | `tests/workflow/executor.spec.ts:251-256` | 空输出/缺 handler 路径把 `retries` 记成「尝试数」（maxRetries=2 时报 3）并钉死；成功路径同一字段表示「重试数」。**W7 必须先由 S4 定语义再改测试**，否则修一处红一处 | fixed（W4-3a：回源确认，executor 已统一为已重试次数，maxRetries=2 耗尽返回 2 且测试断言） |
| S6-03 | patent-workflow | `tests/artifacts-store.spec.ts:267-299` | 索引损坏只测读侧；损坏后下一次 `putArtifact` 会把索引整体覆盖为 1 条，旧条目永久消失且无告警 | fixed（W4-3a：`putArtifact` 遇损坏/畸形索引抛 `index-unreadable` 且保留旧索引字节；见 `reports/patent-quality-w4-3a-recheck.md`） |
| S6-04 | patent-workflow | `src/worker-contract.ts:6,21-31` | 模块头声称输入契约被校验，实际 `contentSchema`/`qualityGate`/`optional` 零读取零测试 | fixed（W4-3a：删除零读取字段并修正模块头与 JSDoc；Agent Note 双语同步） |
| S6-05 | patent-workflow | `tests/worker-contract.spec.ts:171-203` | 检索完备性门禁是整篇子串匹配，「命名族清单：本轮未做」即可通过；无对抗用例 | fixed（W4-3a：`validateWorkerOutput` 改为字段声明解析，拒绝占位/否定/空标题并补对抗测试） |
| S6-06 | patent-workflow | `tests/workflow/signal.spec.ts:16-19` | 回退信号句界不认换行、不处理后置否定，且与 `rule/text-utils.ts:45` 的边界集合不一致；无用例 | fixed（W4-3a：signal 复用共享句界集合并处理后置否定，补句界/否定用例） |
| S12-05 | docs/快照 | `patent-deadline/cordis.yml、patent-claim-chart、patent-oa-response、patent-oa-chain` | `patent_deadlines` 全语料零调用（工具结果面零覆盖，排除理由成立）；`claim_chart_build` 只钉 not-covered/high 一种分支且不传 `case_id`；`caseId` 落点只钉住「未配置工作根」形态；`response_check`/`legal_gaps` 只钉失败分支 | 登记 |
| S12-07 | docs/快照 | `patent-deadline/cordis.yml、patent-claim-chart、patent-oa-response、patent-oa-chain` | `patent_deadlines` 全语料零调用（工具结果面零覆盖，排除理由成立）；`claim_chart_build` 只钉 not-covered/high 一种分支且不传 `case_id`；`caseId` 落点只钉住「未配置工作根」形态；`response_check`/`legal_gaps` 只钉失败分支 | 登记 |
| S12-08 | docs/快照 | `patent-deadline/cordis.yml、patent-claim-chart、patent-oa-response、patent-oa-chain` | `patent_deadlines` 全语料零调用（工具结果面零覆盖，排除理由成立）；`claim_chart_build` 只钉 not-covered/high 一种分支且不传 `case_id`；`caseId` 落点只钉住「未配置工作根」形态；`response_check`/`legal_gaps` 只钉失败分支 | 登记 |
| S12-11 | docs/快照 | `patent-deadline/cordis.yml、patent-claim-chart、patent-oa-response、patent-oa-chain` | `patent_deadlines` 全语料零调用（工具结果面零覆盖，排除理由成立）；`claim_chart_build` 只钉 not-covered/high 一种分支且不传 `case_id`；`caseId` 落点只钉住「未配置工作根」形态；`response_check`/`legal_gaps` 只钉失败分支 | 登记 |

### 4.5 W7 复核（2 条）

| ID | 文件:行 | 主题 | 症状 | 状态 |
|---|---|---|---|---|
| W7-04 | `docs/patent-mode-design.md:68` | 文档漂移（W6-S10-001 残留） | §2.2 复用清单仍把 officecli 描述为权利要求书/说明书/答复意见的「成品格式」 | fixed（W7） |
| W7-05 | `scripts/patent-authority-metrics.ts:695-707` | 回归防线缺口 | 哈希第三态（W6-S3-03）无测试，只有一次性 CLI 实跑 | fixed（W7） |

## 5. 主题组明细（271 条）

源记录只给计数或横向模式的批次，按组登记。每组可直接作为一个派单单元；组内条目沿用源记录的点名清单。

| 组 ID | 包 | 主题 | 条数 | 内容 | 来源 |
|---|---|---|---:|---|---|
| G-W2R2-S1 | patent-core | 测试质量 · atoms | 4 | R2 测试轮 S1 槽；2026-12-14 回源：1 fixed（atoms.spec 注册顺序依赖）；2026-12-18 W4-4b 回源：4/4 fixed（余 3 条映射到 prior_art 格式化、模型调用前降级、特征派生提示词，见 `reports/patent-quality-w4-4-recheck.md`、`reports/patent-quality-w4-4b-recheck.md`） | W2 R2 |
| G-W2R2-S2 | patent-core | 测试质量 · evidence/graph/reasoning | 10 | S2 槽；与 R1 生产问题交叉 10 组，已在 w2-core.md「跨两轮重复」点名；2026-12-14 回源：3 fixed（adapter 降级标记、evidence 类型守卫、adversary 弱断言）；2026-12-18 W4-4b 回源：10/10 fixed（余 7 条映射到检查点、fastFail 计数、跨重试超时、冲突正路径、旧键摘要、综合评分与结果截断，见 `reports/patent-quality-w4-4b-recheck.md`） | W2 R2 |
| G-W2R2-S3 | patent-core | 测试质量 · claim/draft | 6 | S3 槽；2026-12-14 回源：4 fixed（账本元素校验、两处截断断言、质量账本折叠测试）；2026-12-18 闭合：S3-05 重复权项号已由 #1234 修复（claim-breadth/enablement-report 走 `validateClaimTextStructure`），W4-4b 补齐余 1 条（S3-01 参考输入提示词），6/6 fixed（见 `reports/patent-quality-w4-4b-recheck.md`） | W2 R2 |
| G-W2R2-S4 | patent-core | 测试质量 · figure/ipc/workflow | 8 | S4 槽；figure/artifact legacy v1 与 graph 快照隔离已点名；2026-12-14 回源：4 fixed（legacy v1 测试、验收链、figure-marks 偏移、approval caseId）；2026-12-18 W4-4b 回源：8/8 fixed（余 4 条映射到 TRIZ 非对象条目、附图摘要稳定性、IPC 创造性重点、重复理由首条，见 `reports/patent-quality-w4-4b-recheck.md`） | W2 R2 |
| G-W2R2-S5 | patent-core | 测试质量 · 根层/小模块 | 13 | S5 槽；2026-12-14 回源：4 fixed（来源覆盖度断言、共享 tmpdir 竞态、写作模式提供者、默认 fetch 路径）；2026-12-18 W4-4b 回源：13/13 fixed（余 9 条映射到 fetch 中止/重试时序/retry-after、PFIE 回退、assistant 消息字段、finish code、黑板序列化与锁定引用、skipKey，见 `reports/patent-quality-w4-4b-recheck.md`） | W2 R2 |
| G-W3R2-T1 | patent-document | 测试质量 · 已知缺陷零防线 | 7 | 空续页、表单双页码恒真 marker、citator supersededBy fail-open、docx-media 解压上限、generatedBy.tool 与非原子写、patent-cache 共享 in-flight、KgStore 无 FTS 降级；2026-12-15 回源：7/7 fixed（空续页与 in-flight 取消树上已修，citator supersededBy 由 W4-5a 修复；docx-media 上限、generatedBy.tool 与原子写、KgStore FTS 降级本次修复，见 `reports/patent-quality-w4-5b-recheck.md`） | W3 R2 |
| G-W3R2-T2 | patent-rule | 测试质量 · 恒真/自指断言 | 3 | 配额表自比较、rule-parity 比较不相交词汇域、缓存复用三处只断「结果相同」；2026-12-15 回源：3/3 fixed（配额表改独立冻结字面量、rule-parity 改结构性不变量、KgStore/CaseLawSearch/WikiCardLoader 改外部改写、prepare spy 与 FIFO 淘汰验证，见 `reports/patent-quality-w4-5a-recheck.md`） | W3 R2 |
| G-W3R2-T3 | patent-filing | 测试质量 · 替身不检查入参 | 2 | delivery-verification 审批替身、figure-evidence figureNumber 转发断言；2026-12-15 回源：2/2 fixed（审批替身校验 case/receipt/expectation，figureNumber 转发改为捕获 read 请求与多图摘要，见 `reports/patent-quality-w4-6a-recheck.md`） | W3 R2 |
| G-W3R2-T4 | patent-document | 测试质量 · 弱判据固化 | 4 | verify-deliverable「文件存在即满足」、output-gate/rule-pack 零规则放行、patent-cache maxEntries:0；2026-12-15 回源：4/4 fixed（verify-deliverable 改 `evidence_complete`、output-gate 空规则构造拒绝、patent-cache 非法容量构造拒绝；rule-pack 零规则已由 W4-5a 修复，见 `reports/patent-quality-w4-5b-recheck.md`） | W3 R2 |
| G-W3R2-T5 | patent-document | 测试质量 · 并发/资源 | 2 | template-resolver 资产改名窗口、figureless-filing 顶层 mkdtemp 与 skipIf 清理；2026-12-15 回源：2/2 fixed（移除资产改名窗口用例并改隔离文件系统用例覆盖；figureless-filing 临时目录移入 beforeAll，见 `reports/patent-quality-w4-5b-recheck.md`） | W3 R2 |
| G-W3R2-T6 | patent-filing | 测试质量 · 真实 seam 无车道 | 5 | filing-engine、figureless-filing-real-engine、cnipr-live、patsnap-live 只在 disabled/非阻塞车道；2026-12-15 回源：filing-engine 与 figureless-filing-real-engine 新增阻塞 fork 车道 `node-patent-engine` 并拒绝 skip，`SubprocessEgoSpawnRunner × LocalSubprocessRuntime` 补真实子进程测试，cnipr-live 与 patsnap-live 保持 opt-in 并在 `docs/testing` 声明理由；见 `reports/patent-quality-w4-6a-recheck.md` | W3 R2 |
| G-W3R2-T7 | patent-knowledge | 测试质量 · 死亡代码由测试维持 | 2 | legal-row-mapper 唯一消费者、kg-search.perf 不被收集；2026-12-15 回源：2/2 fixed（`legal-row-mapper` 与其唯一消费者测试随 KN-05 删除，`kg-search.perf.ts` 删除，见 `reports/patent-quality-w4-6b-recheck.md`） | W3 R2 |
| G-W4R1-T1 | patent-tools | 门禁与未评估 | 3 | filing-form-audit 缺 patent_type、evidence-check 零对象、legal_gaps_passed 语义；2026-12-16 回源/修复：3/3 fixed（evidence-check 零对象按 2026-12-10 产品裁决保持 `not_applicable` 并补双侧门禁测试，见 `reports/patent-quality-w4-8b-recheck.md`） | W4 src |
| G-W4R1-T2 | patent-tools | 路径与生命周期 | 4 | wiring 可选服务加载序冻结、空路径回落工作区根、裸案号两棵树、registerPackageAtoms 进程全局表；2026-12-16 回源/修复：4/4 fixed（见 `reports/patent-quality-w4-8b-recheck.md`） | W4 src |
| G-W4R1-T3 | patent-tools | 模型输入边界 | 3 | figure_analysis schema 拒绝自家输出、MARK_COMPONENT snake/camel、附图索引嵌套元素；2026-12-16 回源：3/3 fixed（既有修复，见 `reports/patent-quality-w4-8b-recheck.md`） | W4 src |
| G-W4R1-T4 | patent-tools | PDF 通道 | 6 | 兜底原因编造、MANIFEST sha1、body 无期限、record 无证据、截图对象错误、ego 探针泄漏；2026-12-16 回源/修复：6/6 fixed（截图改在专利页抓取，见 `reports/patent-quality-w4-8b-recheck.md`） | W4 src |
| G-W4R1-T5 | patent-tools | figure 契约 | 4 | 复用键漏 rotate_deg/figure_count、style.types 图型 id、svg-viewport 正则、v1 摘要双写；2026-12-16 回源/修复：4/4 fixed（v1 摘要改为复用 core 重算，见 `reports/patent-quality-w4-8b-recheck.md`） | W4 src |
| G-W4R1-T6 | patent-tools | figure 检查与渲染 | 5 | 标号首命中、布局无规模分档、FreeCAD 固定临时名、净距判据不同源、括号剥离；2026-12-16 回源：5/5 fixed（既有修复，见 `reports/patent-quality-w4-8b-recheck.md`） | W4 src |
| G-W4R1-T7 | patent-tools | 规则资产 | 7 | 判例来源不可定位、依据错配、X-REF-003、override 理由、citation-exemptions 无审批、侵权时效、图号标号两套权威；2026-12-16 回源：7/7 fixed（既有修复，见 `reports/patent-quality-w4-8b-recheck.md`） | W4 src |
| G-W4R1-T8 | patent-tools | atoms 与 review | 4 | response_ledger、中文子串 gate、tighten 载体、review 附图映射、决定日/送达日、发明名称截断（点名 5 处，去重后 4）；2026-12-16 回源：4/4 fixed（既有修复，见 `reports/patent-quality-w4-8b-recheck.md`） | W4 src |
| G-W4R2-T1 | patent-tools | 测试质量 · 已知缺陷零防线 | 12 | PDF 四条 P2 无测试；兜底原因被 transfer.spec 精确断言成期望；2026-12-16 回源：12/12 fixed（PDF 四条防线与截图顺序已补齐，见 `reports/patent-quality-w4-8c-recheck.md`） | W4 R2 |
| G-W4R2-T2 | patent-tools | 测试质量 · fail-open 被钉成契约 | 8 | legal_gaps_passed 三处、tighten、figure-description、claim-figure-coverage 空集、evidence-check 零对象；2026-12-16 回源/修复：8/8 fixed（claim-figure-coverage 空集改 covered=false，其余既有防线回源确认，见 `reports/patent-quality-w4-8c-recheck.md`） | W4 R2 |
| G-W4R2-T3 | patent-tools | 测试质量 · 覆盖错觉 | 9 | figure-hierarchy 顺序号、wiring-composition 40/44、index.spec 恒真路由、figure-verification 默认值；2026-12-16 回源/修复：9/9 fixed（index.spec 路由/化学改行为断言、hierarchy 补直接候选断言、wiring-composition/registration 改 43 常驻与 44 含知识锚点的精确集合断言，净距默认值既有防线回源确认，见 `reports/patent-quality-w4-8c-recheck.md`） | W4 R2 |
| G-W4R2-T4 | patent-tools | 测试质量 · 资源泄漏 | 12 | 约 76 个 Context 不 dispose、figure-delivery 无 afterAll、FreeCAD 临时目录、skipIf suite 建目录；2026-12-16 修复：12/12 fixed（37 文件统一 afterEach 释放 Context、figure-delivery afterAll、FreeCAD 临时目录跟踪、skipIf 套件目录移入 beforeAll，见 `reports/patent-quality-w4-8c-recheck.md`） | W4 R2 |
| G-W5R1-S1 | patent-tools | PDIR 与 figure 外围 | 10 | ready 不预言可交付、证据不更新 sources、视图 id 不去重、别名不接受、库边界未限根、环静默丢弃、advisory 无执行者、验收缺交付结论、回退冒充命中、checkedSvgSha256 未实跑；2026-12-14 回源：10/10 fixed | W5 src |
| G-W5R1-S2 | patent-tools | solver 与 annotation | 11 | 锚点恒 visible、annotationIds kind 反推、leader 字高/字宽两套比例、移动标注不重跑、Graphviz 失败统一、6mm 最近标号误选、spec-link 覆盖/只比首次、validate 不校验画布；2026-12-14 回源：11/11 fixed，含残余修复（见 `reports/patent-quality-w4-1b-recheck.md`） | W5 src |
| G-W5R1-S3 | patent-tools | 图种/提交页/render-check | 8 | strict 放行 not_assessed、剖面线分组按参数、hatch 输入集不同、geometryOf 静默丢弃、O(n²) 无上限、plot 越界、单幅过小无警告、paperGap 无调用方；2026-12-15 回源：8/8 fixed，本批补显式 part_group 分组透传、中心线角色排除、path 缺 d 记账与移除 gate 未接线 pageScale 分支（见 `reports/patent-quality-w4-1c-recheck.md`） | W5 src |
| G-W5R1-S4 | patent-tools | 工作流与图交付 | 11 | approveStageGates 防护不成立、flexible-plan 不传 workRoot、无放行入口、路径限制宽于共享实现、交付审批 12 位摘要、后台唯一性只查 owner、caseRoot 恒真、否定词、可写工作区外、family 计数、子串非最长；2026-12-16 回源/修复：11/11 fixed（graph live 审批门与 approveCheckpointId 拒绝、flexible-plan approveStageIds、共享路径限制、完整摘要、跨 owner 后台唯一性、工作台根限制与否定词、标注工作区限制与计数，见 `reports/patent-quality-w4-8d-recheck.md`） | W5 src |
| G-W5R1-S5 | patent-tools | figure 生成与结构图 | 14 | 未命中组件占号、显式图型多余输入、figure_family 裸 TypeError、panels 校验顺序、build-pdir 绝对路径、sha256 无读取方、panels 不进 PDIR、四视图只返回最后一个、批量 centerlines、空 JSON、image_path 无限根、件号无词法、帧说明相反、schema 窄化；2026-12-15 回源：14/14 fixed（均为既有修复，见 `reports/patent-quality-w4-1d-recheck.md`） | W5 src |
| G-W5R1-S6 | patent-tools | 说明书与权项 | 11 | 实施例计数、knownFigureNumbers、mentionedAsToken、三个 state 键无生产者、化学百分比、NFKC、实施例编号、发明名称重复、覆盖矩阵、占位符 deny-list、not_assessed（点名 12 处，总览去重后 11）；2026-12-16 回源/修复：11/11 fixed（实施方式计数与实施例标题锚定、化学破折号范围、附图说明 NFKC、最大权项号、占位符扩表、enablement/claim-breadth 未评估，其余既有防线确认，见 `reports/patent-quality-w4-8d-recheck.md`） | W5 src |
| G-W5R1-S7 | patent-tools | 法律/数据/知识工具 | 10 | evaluate_evidence.language 死参、total 语义、court+case 零命中、level 透传、setup_required 塌缩、家族去重晚于截断、patents:[] 伪造失败、号码不归一、重查丢元数据、domain_check 忽略 manual；2026-12-16 回源/修复：10/10 fixed（language 三态、total 改返回条数、court+case 拒绝、level 仅 law、检索异常改 tool_execution_failed、号码归一与 CNIPR 合并、domain_check manual 判 false，家族去重与空批既有防线确认，见 `reports/patent-quality-w4-8d-recheck.md`） | W5 src |
| G-W5R2-U1 | patent-tools | 测试质量 · pdir | 4 | reader/schema 边界零覆盖、临时目录与固定 /tmp 不清理、expectation 只断格式、digest 无冻结值；2026-12-14：4/4 fixed（回源确认 1 条已修，其余 3 条测试质量已闭合；另见 `reports/patent-quality-w4-1a-recheck.md` §4） | W5 R2 |
| G-W5R2-U2 | patent-tools | 测试质量 · solver/annotation | 7 | positionHint 无端到端几何断言、参照点两套语义、隐式遮挡无用例、view-target+anchorId 分裂、provider 锚点零断言、只测往返、同 id 冲突；2026-12-14 回源：7/7 fixed（见 `reports/patent-quality-w4-1b-recheck.md`） | W5 R2 |
| G-W5R2-U3 | patent-tools | 测试质量 · 图种/render-check | 7 | 剖面线同参数被钉成材料分组、四态优先级、plot 越界、单页缩放过小、spacing 下界、整模块 mock、baseline 静默 skip；2026-12-15 回源：7/7 fixed（见 `reports/patent-quality-w4-1c-recheck.md`） | W5 R2 |
| G-W5R2-U4 | patent-tools | 测试质量 · 工作流/图交付 | 5 | 200 元素只测 199/201、ENOENT 裸码、审批 fake 未调用、Windows `/` 断言、错误码口径分裂；2026-12-16 修复：5/5 fixed（补 200/201 边界、读回失败包装并测 ENOENT、v2 审批确认断言、isAbsolute、精确错误码断言，见 `reports/patent-quality-w4-8e-recheck.md`） | W5 R2 |
| G-W5R2-U5 | patent-tools | 测试质量 · 生成工具 | 11 | 审批门无 signal、硬编码 checkpoint、autoConfirm 恒真、唯一「跑完」不断言 completed、searchCoverage 只断 ok、畸形字典、固定 tmpdir、rule_gate 零覆盖、store 不读回、路由不记命中；2026-12-16 回源/修复：11/11 fixed（signal 透传、动态 checkpoint、精确 autoConfirm、完成状态夹具、搜索轮次/规则门/路由行为断言、畸形字典纠正、tmpdir 清理、store 读回与工作根对照，见 `reports/patent-quality-w4-8e-recheck.md`） | W5 R2 |
| G-W5R2-U6 | patent-tools | 测试质量 · 说明书/权项 | 9 | 治疗方法无误杀反例、并列图号、背景范围、实施方式正例、claim_units/coverage 测成生效、错误码只断 isError、setup_required、limit 钳制、revisionTarget 分支；2026-12-16 修复：9/9 fixed（补治疗方法/并列图号/背景范围/实施方式反例正例、真实派生权项集成、精确错误码与 setup_required、limit 观测、revisionTarget:false 分支，见 `reports/patent-quality-w4-8e-recheck.md`） | W5 R2 |
| G-W5R2-U7 | patent-tools | 测试质量 · 法律/数据/知识 | 5 | dispose 8/11 atom、law-search 塌缩、level 只断回显、domain-check 忽略 manual 被固化、court+case/total 零断言；2026-12-16 回源/修复：5/5 fixed（dispose 补齐 11 atom、law-search 精确错误码与 level 作用域、domain-check manual 与渲染断言、court+case 拒绝与截断 total 断言，见 `reports/patent-quality-w4-8e-recheck.md`） | W5 R2 |
| G-W6-S2-MIX | scripts | 门禁脚本 P2/P3 混合行 | 3 | 已按门禁 fail-open 判据归级（源表未逐条分级）：`S2-03`、`S2-06`、`S2-17` 已于 W4-2 修复（`corrections` 下限、规则语料下限、`--write` 先校验后盖章，见 `reports/patent-quality-w4-2-recheck.md`）；其余 `S2-11/13/14/15/16/18` 保留 P3；状态 fixed（W4-2） | W6 |
| G-W6-GAP-S8 | patent-teams | 总览与明细差 | 1 | 回填自 S8-12…18：`src/service.ts:322` 的 `claimTask` 是公共方法，captain 可经 service 把 pending 写成 claimed，绕过工具层审批；`tests/service-coverage-members.spec.ts:27` 把该路径钉为契约；状态 fixed（W4-3b：回源确认 captain 代认领为工具公开能力，服务审批路径在 S7-16 已收口；见 `reports/patent-quality-w4-3b-recheck.md`） | W6 |
| G-W6-GAP-S11 | 持久化记录 | 总览与明细差 | 1 | 回填自 S11-05…10「验证证据未覆盖写入方」：`docs/persistence-changes/2026-10-22-patent-workflow-revisions.md` 的 Verification 只列读取方（`workflow-retry`、`flexible-plan`），未覆盖 `revision-log` 写入方 | fixed（W4-7：持久化记录 Verification 补齐 revision-log 写入方） |

## 6. 第 24 批起的排期建议

Wave 4 已在 #1127–#1143 完成 23 批具名条目。以下按「同源判据、同包、可独立验证」聚合，每批一个 PR，建议每批 10–20 条。

> **2026-12-14 规划**：执行顺序、拆分与每批执行卡见 `reports/patent-quality-wave4-plan.md`。第 24 批前置的体例单一源（#1168）与附图证据门（#1182）已合并，可拆成 W4-1a–1d；第 25 批具名 54 条已闭合，只剩 41 条测试组；第 31 批拆成 W4-8a–8e。本节表格保留原批号对应关系。

> **第 24 批合并说明（2026-12-12）**：附图交付件正确性（本表 61 条）与 2026-12-12 立项的附图加固（ADR-009 体例单一源、ADR-010 证据门不变量）改同一批文件（`figure/*-diagram.ts`、`style.ts`、`wiring.ts`、`config.ts`、拼版与成文证据门），应合并为一个执行序列，按交接包的 A → B1 → B2 → B3 → C1–C4 推进；分开做会在 `wiring.ts` / `config.ts` 反复冲突。两个待合并分支：`docs/patent-figure-adr-009-010`（PR-0 计划）与 `refactor/figure-evidence-evaluator`（B1–B3 实现）。

| 批次 | 主题 | 组/条目 | 条数 | 验证重点 |
|---|---|---|---:|---|
| 24 | 附图交付件正确性（**与 ADR-009/010 A/B 批合并执行**） | G-W5R1-S1/S2/S3/S5、G-W5R2-U1/U2/U3 | 61 | PDIR 证据账本、锚点/画布、strict not_assessed；体例单一源与拼版证据门同改 `figure/*` 与 `wiring.ts`，分两次改会重复冲突。2026-12-14：W4-1a 的 14 条全部闭合（回源 11 条 + 3 条测试质量本次补齐）；W4-1b 18 条已全部 fixed（见 `reports/patent-quality-w4-1b-recheck.md`）；2026-12-15：W4-1c 15 条全部闭合（见 `reports/patent-quality-w4-1c-recheck.md`）；W4-1d 14 条回源全部 fixed（见 `reports/patent-quality-w4-1d-recheck.md`） |
| 25 | patent-core 契约 | W2-S1-*、W2-S2-*、W2-S3-*、G-W2R2-* | 95 | **具名 54 条已闭合**（48 fixed + 2 wontfix + 4 deferred）；G-W2R2 测试组 2026-12-14 回源：16 fixed、1 open（claim-breadth 重复权项号）；2026-12-18 闭合：W4-4b 补齐剩余 24 条（S3-05 已由 #1234 修复），G-W2R2 41 条 41/41 fixed、0 open（见 `reports/patent-quality-w4-4b-recheck.md`） |
| 26 | 脚本门禁与评测 | W6 S1–S3、W7-05 | 24 | 2026-12-15 W4-2：24 条全部回源确认 fixed（23 条 W6 S1–S3 为本次/树上修复，W7-05 已在 W7 闭合），见 `reports/patent-quality-w4-2-recheck.md` |
| 27 | 工作流与团队 | W6 S4–S8、G-W6-GAP-S8 | 39 | 写侧身份、审批门、成员状态目录。2026-12-15 W4-3a：patent-workflow 18 条全部闭合（见 `reports/patent-quality-w4-3a-recheck.md`）；W4-3b：patent-teams 21 条全部闭合（见 `reports/patent-quality-w4-3b-recheck.md`） |
| 28 | 文书与规则资产 | W3 PR/DL/LAW/S3、G-W3R2 T1/T2/T4/T5 | 38 | 模板页数、规则来源、期限顺延。2026-12-15 W4-5a：W3 源码轮 12 条与 `G-W3R2-T2` 3 条全部闭合（DL-03 树上已修），见 `reports/patent-quality-w4-5a-recheck.md`；2026-12-15 W4-5b：S3 系列 10 条与 `G-W3R2-T1/T4/T5` 13 条共 23 条全部闭合（6 子项树上已有修复回源确认），见 `reports/patent-quality-w4-5b-recheck.md` |
| 29 | 数据与知识 | W3 S4/KN、G-W3R2 T3/T6/T7 | 32 | PDF 通道、FTS 降级、检索映射。2026-12-15 W4-6a：S4 系列 11 条与 `G-W3R2-T3` 2 条、`G-W3R2-T6` 5 条共 18 条全部闭合（S4-007 解压上限部分与 S4-014 为树上已有修复回源确认），见 `reports/patent-quality-w4-6a-recheck.md`；2026-12-15 W4-6b：KN-01..08、KN-10、KN-11、KN-12、KN-15 共 12 条与 `G-W3R2-T7` 2 子项共 14 条全部闭合，见 `reports/patent-quality-w4-6b-recheck.md` |
| 30 | 技能、文档、快照、持久化 | W6 S9–S12、G-W6-GAP-S11、W7-04 | 21 | 参数枚举、文档漂移、快照落点 |
| 31 | W1 小包与 patent-tools 非附图尾量 | W1 31、G-W4R1-*、G-W4R2-*、G-W5R1-S4/S6/S7、G-W5R2-U4–U7 | 170 | 先做 fail-open/路径类，再补测试防线 |

## 7. 使用约束

1. 本文件只补登记，不改任何源记录的状态；`open` 条目仍需回源确认是否已随 #1117–#1143 或当前附图分支修复。
2. 组条目不等于逐条缺陷：派单前先读源记录的对应段落，按组内点名项建子任务，禁止直接把组名当验收标准。
3. 与 P1 同源的条目（如 W2-S4-003/004/005/009/010 已修）不重复排期；与 W7 Wave 表冲突时以本文件的 `file:line` 回源结果为准。
4. W6 的 5 条差额（`G-W6-GAP-S8`、`G-W6-GAP-S11`、`G-W6-S2-MIX`）已于 2026-12-12 回填具名，P2 具名条目达到 214；W2/W3/W4/W5 测试轮的源记录只有槽级计数或横向模式，没有逐条 `file:line`，`G-*` 组即最细可派单粒度，不再虚构逐条索引。
5. P3（644 条）已由 #1232 三批清理（PR #1263、#1264、#1265）逐条回源，状态分布为 fixed 52、fixed-by-wave 6、obsolete 3、accepted 583、deferred 0，明细见 `reports/patent-quality-p3-register.md`；P3 不再作为长期跟踪项。

## 8. 统计校验

| 项 | 数值 |
|---|---:|
| 计划 P2 总量 | 480 |
| 具名条目 | 214（W6 差额 5 条已于 2026-12-12 回填） |
| 主题组覆盖 | 266 |
| 已修/已闭合 | 471 |
| 仍 open（估算） | 9 |
| 仍需补具名 | 0（W2/W3/W4/W5 测试轮源记录只给槽级计数或横向模式，无逐条 ID；`G-*` 组即最细可派单粒度，不再虚构逐条索引） |

> 2026-12-14 W4-4 回源口径：`G-W2R2-*` 41 条槽级名义计数中，按本次核实的具体缺陷计 16 条 fixed、1 条 open（W4-4-S3-05）、24 条未能独立映射仍留在 open 估算池；§8 在 master 已闭合 90/390 的基础上累计扣减 W4-4 确认 fixed 的 16 条（106/374），明细见 `reports/patent-quality-w4-4-recheck.md`。

> 2026-12-15 W4-2 回源口径：W6 S1–S3 的 23 条 P2 与 W7-05 逐条核对；W7-05 已在 W7 闭合，不计入本次扣减；W6 23 条（含树上已修但仍标登记的 S2-09/S2-10/S2-12 3 条）全部 fixed，§8 在 master 106/374 基础上累计扣减 23 条（129/351），明细见 `reports/patent-quality-w4-2-recheck.md`。

> 2026-12-15 W4-1c 回源口径：`G-W5R1-S3` 8 条与 `G-W5R2-U3` 7 条共 15 条全部 fixed（含 3 条测试质量本次补齐），§8 在 129/351 基础上再扣减 15 条（144/336），明细见 `reports/patent-quality-w4-1c-recheck.md`。

> 2026-12-15 W4-1d 回源口径：`G-W5R1-S5` 14 条全部为当前树既有修复，§8 在 144/336 基础上再扣减 14 条（158/322），明细见 `reports/patent-quality-w4-1d-recheck.md`。

> 2026-12-15 W4-3a 回源口径：W6 S4 5 条、S5 8 条、S6 5 条共 18 条全部 fixed（4 条树上已修回源确认，1 条已有语义补文档，13 条本次修复/补测试），§8 在 158/322 基础上扣减 18 条（176/304），明细见 `reports/patent-quality-w4-3a-recheck.md`。
> 2026-12-15 W4-3b 回源口径：W6 S7 10 条、S8 10 条与 `G-W6-GAP-S8` 1 条共 21 条全部闭合（1 条既有文档声明回源确认，1 条公开能力路径回源确认，其余本次修复/补测试），§8 在 W4-1d 后 158/322 基础上与本批 21 条一并扣减，合并 W4-3a 后累计 197/283，明细见 `reports/patent-quality-w4-3b-recheck.md`。

> 2026-12-15 W4-5a 回源口径：W3 源码轮 12 条（`PR-02`..`PR-10`、`DL-02`、`LAW-01`、`DL-03`）与 `G-W3R2-T2` 3 条共 15 条全部闭合（DL-03 树上已修不改代码，其余本次修复/补测试），§8 在 W4-3b 后 197/283 基础上扣减 15 条（212/268），明细见 `reports/patent-quality-w4-5a-recheck.md`。

> 2026-12-15 W4-5b 回源口径：W3 `S3-003`..`S3-012` 10 条与 `G-W3R2-T1/T4/T5` 13 条（7+4+2）共 23 条全部闭合（`S3-004`、`T1-1`、`T1-2`、`T1-3`、`T1-6` 与 `T4-3` rule-pack 共 6 子项为当前树既有修复回源确认，其余 17 条本次修复/补测试），§8 在 W4-5a 后 212/268 基础上扣减 23 条（235/245），明细见 `reports/patent-quality-w4-5b-recheck.md`。
> 2026-12-15 W4-6a 回源口径：`S4-007`..`S4-017` 11 条与 `G-W3R2-T3/T6` 7 条（2+5）共 18 条全部闭合（`S4-007` 的解压上限部分与 `S4-014` 为当前树既有修复回源确认；`G-W3R2-T6` 的 cnipr-live 与 patsnap-live 保持 opt-in 并在 `docs/testing` 声明理由），§8 在 W4-5b 后 235/245 基础上扣减 18 条（253/227），明细见 `reports/patent-quality-w4-6a-recheck.md`。
> 2026-12-15 W4-6b 回源口径：`KN-01`..`KN-08`、`KN-10`、`KN-11`、`KN-12`、`KN-15` 12 条与 `G-W3R2-T7` 2 子项共 14 条全部闭合（均为本次修复源码与测试），§8 在 W4-6a 后 253/227 基础上扣减 14 条（267/213），明细见 `reports/patent-quality-w4-6b-recheck.md`。

> 2026-12-16 W4-8a 回源口径：W1 小包 31 条中 28 条本次修复、1 条既有修复（CAL-S5-008）、1 条 deferred（CAL-S2-010 受 schema DSL 限制）、1 条 wontfix（CAL-S4-007 已文档化限制），共扣减 29 条（267→296/184，按 W4-7 前口径）。

> 2026-12-16 W4-7 回源口径：技能/文档/快照配置/持久化 8 条闭合（S9-03、S9-09、S10-003、S10-005/006/007/008、G-W6-GAP-S11），§8 在 296/184 基础上再扣减 8 条，最终 304/176；S9-10、S10-004、S12-05/07/08/11 仍需 CI/快照重录跟进。

> 2026-12-16 W4-8b 回源口径：G-W4R1-T1..T8 共 36 条全部闭合（既有修复 30 条、本次修复 6 条：wiring 可选服务晚绑定、evidence-check 零对象改 not_assessed、PDF 截图改抓专利页、v1 摘要组合复用 core 重算、截图/证据测试防线），§8 在 304/176 基础上扣减 36 条，最终 340/140；明细见 `reports/patent-quality-w4-8b-recheck.md`。

> 2026-12-16 W4-8c 回源口径：G-W4R2-T1..T4 共 41 条全部闭合（T1/T2/T3 既有防线回源确认，本次修复 claim-figure-coverage 空绑定 fail-closed、index.spec 路由/化学改行为断言、hierarchy 顺序号直接断言；T4 统一释放测试 Context 并补齐临时目录清理），§8 在 340/140 基础上扣减 41 条，最终 381/99；明细见 `reports/patent-quality-w4-8c-recheck.md`。

> 2026-12-16 W4-8d 回源口径：G-W5R1-S4/S6/S7 共 32 条全部闭合（既有防线回源确认 10 条，其余本次修复并补测试：graph live 审批门与 approveCheckpointId 拒绝、flexible-plan approveStageIds、共享路径限制、完整审批摘要、跨 owner 后台唯一性、工作台根限制与否定词、附图标注工作区限制与计数；实施方式计数与实施例标题锚定、化学破折号范围、附图说明 NFKC、最大权项号、占位符扩表、enablement/claim-breadth 未评估；evaluate_evidence.language 三态、total 语义、court+case 拒绝、level 仅 law、检索异常错误码、号码归一与 CNIPR 合并、domain_check manual 判 false），§8 在 381/99 基础上扣减 32 条，至 413/67；明细见 `reports/patent-quality-w4-8d-recheck.md`。

> 2026-12-16 W4-8e 回源口径：G-W5R2-U4–U7 共 30 条全部闭合（逐条补齐边界、错误码、行为断言与夹具清理：200/201 边界、ENOENT 错误码、v2 审批确认、isAbsolute、精确错误码、审批 signal、动态 checkpoint、精确 autoConfirm、完成状态断言、搜索轮次/规则门/路由行为、畸形字典、tmpdir 清理、store 读回、治疗方法与并列图号等反例、真实派生的 claim_units/coverage_entries、limit 观测、revisionTarget:false、11 atom dispose、law-search 错误码与 level 作用域、domain-check manual 渲染、court+case 与 total 断言），§8 在 413/67 基础上扣减 30 条，最终 443/37；明细见 `reports/patent-quality-w4-8e-recheck.md`。

> 2026-12-18 闭合口径：S9-10（#1235）`node-web-snapshots` 在 `snapshot` 驱动后新增 `patent-teams-panel` 步骤（`DSH_SNAPSHOT=replay`），CI 在 PR 上真实执行 `apps/web/tests/patent-teams-panel.e2e.ts` 3 用例，明细见 `reports/patent-quality-w4-7-recheck.md`；S10-004（#1224）四组 `patent-*-chain` 快照已按 shipped preset 审批门语义重录（`approveStageGates: true` 下首调在审批门按拒绝暂停、二次传 `approveStageIds` 被拒）；§8 在 443/37 基础上共扣减 2 条，最终 445/35。

> 2026-12-18 W4-4b 回源口径：G-W2R2 槽级名义计数剩余 24 条（S1 3、S2 7、S3 1、S4 4、S5 9）全部映射到独立缺陷并修复，24/24 fixed；此前 §8 的 37 open 与逐项统计差 1 条由 S3-05 闭合对齐（#1234）。§8 在 445/35 基础上扣减 24 条至 469/11；剩余 11 = deferred 4（CAL-S2-010、W2-S1-012、W2-S3-010、W2-S5-009）+ wontfix 3（CAL-S4-007、W2-S1-007、W2-S4-001）+ 登记 4（S12-05/07/08/11），逐项可对账；明细见 `reports/patent-quality-w4-4b-recheck.md`。

> 2026-12-23 #1228 收口口径：W2-S1-012 与 W2-S3-010 的最后一个文件 `draft/validate.ts` 已拆为 `validate-shared.ts`、`validate-spec.ts` 与 `validate-template.ts`，两行转 fixed；§8 在 469/11 基础上闭合 2 条至 471/9；剩余 9 = deferred 2（CAL-S2-010、W2-S5-009）+ wontfix 3（CAL-S4-007、W2-S1-007、W2-S4-001）+ 登记 4（S12-05/07/08/11），逐项可对账。
