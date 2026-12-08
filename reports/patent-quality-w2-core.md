# W2 · patent-core 全量审阅记录

- 范围：`packages/patent/patent-core`（196 src 文件 / 39,740 行；131 测试文件 / 29,148 行）
- 第一轮：5 路 src 深审（全部返回，197/196 文件覆盖，39,740 行）
- 第二轮：测试质量审阅（待开始，按覆盖率分片定向）

## 覆盖率分片

- 测试：120 个文件 / 2,162 个用例，全部通过
- 平均：语句 96.6%、分支 95.7%、函数 96.4%、行 96.7%（195 个文件）
- 低于 90% 的 13 个文件：`draft/sections.ts`(0)、`quality/patent-eval.ts`(4.95)、`workflow/plan-coverage.ts`(42.9)、`workflow/plan-signal.ts`(0)、`workflow/revision-log.ts`(0)、`workflow/types.ts`(75)、`workflow/signal.ts`(50)、`checker/engine.ts`(75.6)、`figure/artifact.ts`(71.9)、`problem/atomicChecker.ts`(86.4)、`claim-draft/index.ts`(76.5)、`figure/acceptance.ts`(84.6)、`persist-utils.ts`(97.4)

## 结果汇总

| 槽 | 单元 | 行数 | 发现 | 抽样复核 |
|---|---|---:|---:|---|
| S1 | atoms | 11,019 | 22（P0 1 / P1 1 / P2 11 / P3 9） | 3 项成立 |
| S2 | evidence/graph/reasoning/problem/adversary | 8,031 | 34（P1 1 / P2 15 / P3 18） | 3 项成立 |
| S3 | claim 系/draft/draft-review | 6,080 | 28（P1 1 / P2 9 / P3 18） | 待抽 |
| S4 | figure/ipc/workflow/triz/rule/search | 6,874 | 27（P2 10 / P3 17） | 待抽 |
| S5 | 根层/小模块 + 死导出 | 7,736 | 24（P0 1 / P1 1 / P2 9 / P3 13） | 待抽 |
| **合计** | | **39,740** | **135（P0 2→3 / P1 4 / P2 54 / P3 75）** | |

## P0（已修复）

| ID | 文件 | 问题 | 修复提交 | 验证 |
|---|---|---|---|---|
| W2-S1-001 | `atoms/handlers/builtin/adversary-model.ts`、`notice.ts` | `response_plan` 是 Markdown，消费方按 JSON 数组读 → 对抗审查确定性空跑 | `8d82a89` | `adversary-model`/`adversary-branches`/`atoms-notice` 84 用例通过；生产者输出由 `atoms-notice` 钉住 |
| W2-S5-001 | `scripts/verify-patent-core-exports.ts:130` | 任一消费者 `export *` 即让名字维度恒真，门禁失效 | `b27f4540` | 门禁 spec 7 用例；门禁本体通过 |
| W2-S5-002 | `novelty/numeric-range.ts`（`normalizeWrittenUnit`） | `5G`/`3D`/`3M` 被折成 `g`/`d`/`m`，可与真实区间重叠并翻转结论 | `bba2fc5c` | 新颖性数值 spec 51 用例通过，新增 5G vs 5-10g 回归 |

## P1（登记，W7 排期）

| ID | 文件 | 问题 | 影响×可能性 |
|---|---|---|---|
| W2-S1-002 | `atoms/handlers/builtin/search.ts:199,296`、`prior-art-filter.ts:101-109` | 检索原子把调用方传入的 `prior_art` 声明为输出；回退清理会删除它，重跑后对比文件永久丢失 | 4×3=12 |
| W2-S2-001 | `graph/checkpoint.ts:208` + `patent-workflow-run.ts:1388` | 检查点 id 用固定 `graphId-step`，同一案卷第二次运行覆盖上次检查点；旧 id resume 会载入另一次运行的状态 | 4×3=12 |
| W2-S3-008 | `draft/assemble-disclosure.ts:108,232-245` | 读 camelCase 键，生产方写 snake_case：摘要附图号丢失、`patentType` 丢失使实用新型位图附图的拒绝退化为警告 | 3×4=12 |
| W2-S5-002 | `novelty/numeric-range.ts` | 已按 P0 处理并修复（见上表） | 4×3=12 |

## P2（54 条，一行索引）

| ID | 文件 | 症状 |
|---|---|---|
| W2-S1-003 | atoms/handlers/builtin/time-baseline.ts:96-103 | 配置键读取、硬编码键写回，可覆盖/清空共享日期 |
| W2-S1-004 | atoms/handlers/builtin/dispute-framing.ts:391-402 | 合并后的 claims 被丢弃 |
| W2-S1-005 | atoms/handlers/builtin/evidence-check.ts:796-807 | 未执行时 `passed: true`，下游靠报告子串判「未执行」 |
| W2-S1-006 | atoms/handlers/builtin/adversary-review.ts:162-193 | 无草稿时仍报 strong/passed |
| W2-S1-007 | atoms/handlers/builtin/compare.ts:113 | 解析失败把字符串写进 `claim_chart` |
| W2-S1-008 | atoms/handlers/builtin/extract.ts:426-430 | 全量模式失败无降级标记 |
| W2-S1-009 | atoms/handlers/builtin/conflicting-application.ts:291-402 | 输入键被输出覆盖，二次执行丢候选 |
| W2-S1-010 | 四个原子（time-baseline/evidence-check/conflicting-application/prior-art-filter） | 日期判定四处各写、策略不一 |
| W2-S1-011 | atoms/handlers/builtin/claim-lint.ts:94-96 | 答复正文被整篇当权利要求审查 |
| W2-S1-012 | atoms 六个 >500 行文件 | 读取/判定/渲染/编排混居 |
| W2-S1-013 | atoms 多处 | `inputSchema` 未声明实际读取的键 |
| W2-S2-002 | graph/engine.ts:207-221 | 超步内所有节点共享同一快照（文档已如此写，但节点可污染兄弟） |
| W2-S2-003 | graph/engine.ts:199,298 | 取消在边界抛 `GraphEngineError`，与文档 `StageCancelledError` 不符 |
| W2-S2-004 | graph/adapter.ts:221-236 | 纯函数签名的 router 直接改 state |
| W2-S2-005 | reasoning/fact-blackboard.ts:238-324 | 引用入队/出队绕过 `lock()` |
| W2-S2-006 | reasoning/fact-blackboard.ts:359-403 | `fromJSON` 未逐项校验，损坏记录可静默关闭锁定 |
| W2-S2-007 | evidence/public-use.ts:101-131 | 使用公开的时间要件不与现有技术截止日比较 |
| W2-S2-008 | evidence/date.ts:286-299 | 标注日期不可解析时不回退 Wayback |
| W2-S2-009 | evidence/proof-standard.ts:43-56 | 举证倒置时 `burdenHolder` 仍为原告，与 `hasShifted` 矛盾 |
| W2-S2-010 | evidence/credibility.ts:177-183 | 可解析域名即推定 `public` |
| W2-S2-011 | graph/domains/shared.ts:68-96 等 | `llmNode` 不校验结构化输出，extract 解析失败返回 `{}` |
| W2-S2-012 | graph/domains/citation-check.ts:64-88 | `grounded: true` 同时表示通过和跳过 |
| W2-S2-013 | evidence/rule-set.ts:106-108 | 维度权重未校验有限性 |
| W2-S2-014 | graph/state.ts:15-21 | `structuredClone` 失败静默回退 JSON 往返 |
| W2-S2-015 | graph/node-policy.ts:97-99 | 重试退避不响应取消 |
| W2-S2-016 | adversary/review.ts:182 | 创造性缺口只认英文 ground 键 |
| W2-S3-001 | claim-diff/index.ts:65-67 | 自行复制权项引用正则，已与 claim-lint 不等价 |
| W2-S3-002 | claim-chart/runtime/mapping-machine.ts:102,129 | 单一从属权项被标成「多项从属」 |
| W2-S3-003 | claim-chart/runtime/claim-refs.ts:151-183 | 路径展开无记忆化，可指数爆炸 |
| W2-S3-004 | claim-chart/runtime/element-validator.ts:23-47 等 | 行首编号子项被当新权项；重复编号静默覆盖 |
| W2-S3-005 | claim-draft/index.ts:249-258 | 形式校验不查多项从属引用基础与父项重复 |
| W2-S3-006 | claim-lint/checks.ts:215-223 | 多项从属择一检查只在含「和/及」时触发 |
| W2-S3-007 | draft/assemble-disclosure.ts:252-329 | 说明书切分两套实现，口径不同 |
| W2-S3-009 | draft/assemble-disclosure.ts:73-77 | 终态必备键（applicant 等）无生产者，装配路径不可用 |
| W2-S3-010 | draft/validate.ts（834 行） | 两类草案校验与配额混居 |
| W2-S4-001 | workflow/signal.ts:66 | 否定判定条件写反：有句界且无否定词时不回退 |
| W2-S4-002 | rule/text-utils.ts:79 | 窗口内任一句界即放弃否定判定 |
| W2-S4-003 | figure/status.ts:32-38 | `FigureAssessmentIssue.code` 是裸 string |
| W2-S4-004 | figure/approval.ts:191-218 | 审批签名接受空密钥，凭证可伪造 |
| W2-S4-005 | README.md / README.zh.md | figure 证据链（2,370 行）无任何章节 |
| W2-S4-006 | workflow/revision-log.ts:20-62 | 无 spec；校验时重建记录，未知字段静默丢失 |
| W2-S4-007 | workflow/manifest.ts:81 | 策略校验绕过权威表 |
| W2-S4-008 | triz/model-call.ts:32-38 | catch 吞掉取消，与模型故障不可区分 |
| W2-S4-009 | figure/pdir.ts:70-77 ↔ figure/artifact.ts:23-30 | 媒体类型/渲染器两份定义 |
| W2-S4-010 | figure/approval.ts:35-305 | scope 到摘要字段的映射四份 |
| W2-S5-003 | novelty/numeric-range.ts:168-173 ↔ numeric-vocabulary.ts | 汉字单位两套权威 |
| W2-S5-004 | checker/engine.ts:70-85 | 空关键词时 `indexOf('')` 死循环 |
| W2-S5-005 | checker/engine.ts:144-165 | 未知维度/步骤不足时静默通过 |
| W2-S5-006 | quality/slop-engine.ts:220-234 ↔ draft/validate.ts:584 | `visibleChars` 同名不同义 |
| W2-S5-007 | quality/slop-engine.ts:413 | checklist 硬编码 `passed: true` |
| W2-S5-008 | infringement/all-elements.ts:170-182 | `construction-dependent` 落入缺项，判 not-covered |
| W2-S5-009 | index.ts（62 个导出） | 全部 `@public` 但无具名外部消费者 |
| W2-S5-010 | notice/office-action.ts:482-492 | 审查员论点重复且只取首次 |
| W2-S5-012 | response/plan.ts:204-214 | 已判「未修改权项」仍保留「缺独立权项」缺口 |

## P3（75 条）

| 槽 | 条数 | 主题 |
|---|---:|---|
| S1 | 9 | 文档计数不一致、registry 重复实现、重复计算、类型谓词不完整、路径白名单放行无扩展名文件、显式空数组与未传不可区分、测试专用导出 |
| S2 | 18 | 过期模块注释、JSDoc 与实现不符、merge 冲突语义、报告硬编码、运行时冗余校验、死字段、命令判定启发式、检查点 list 性能、contentHash 判空不一致、断言枚举、Object.assign 覆盖、批准集合被覆盖、未验证标记重叠 |
| S3 | 18 | store 浅校验与吞错、账本轮次断言、gap 分类、`ChartRow.state` 冗余、覆盖计数重复、术语引入与码点、交叉引用区间、isElementCovered 文档、md 渲染缺项与转义、自引用双词汇、截断提示、报告/判定双算、隔离 hasOwn 与输出扫描、主题名称缺失、两次写非原子、修改依据启发式、JSDoc 同行、checks.ts 533 行 |
| S4 | 17 | 验收文件交叉校验、错误类型 JSDoc、canonicalJson 非 JSON 值、legacy v1 字段、排序比较器、摘要覆盖说明、consumes 静默裁剪、未注册 atom 静默跳过、assertNever、死导出、摘要拼接歧义、triz barrel、分离方向丢失、IPC 缓存单例与兜底、关键词重复小写、缺 @module、reviewedAt 宽松解析 |
| S5 | 13 | 死导出、未知 mode 的 `undefined` 文案、PDF 魔数偏移、mkdir 先于 id 校验、正则捕获断言、魔法常量 43、同义表键混用、范围去重丢单位、首权项即独立权项假设、测试专用导出、README 34/35 与归属、Windows 保留名、模块 barrel `export *` |

## 死导出确认（S5）

585 个根导出：523 个有包外具名导入；62 个无具名外部消费者但全部带 `@public`；**全仓无引用者为 0**。
重要保留：`patent-tools/src/figure/pdir.ts:21` 的 `export type *` 会把全部类型再导出，因此「无具名导入」不等于「可删除」。

## 跨模块线索

1. `export type *` 同时影响死导出判定与 `declare module` 增强，任何类型清理先动它。
2. 检查点命名空间：修复点可在 `graph/checkpoint.ts`（加 runId）或调用方（graphId 拼 runId），需选定权威。
3. 取消错误类型跨越 graph → patent-tools；上层未分流。
4. `FactBlackboard` 锁定绕过被 `patent-workflow/flexible-plan.ts:311-322` 消费��
5. 权项编号前缀语法有 5 份副本（element-validator、claim-refs、claim-lint/parse、assemble-disclosure、validate）。
6. 同一法律事实三套问题词汇（claim-lint / claim-chart / draft-review）。
7. `visibleChars` 两份口径（slop-engine 与 draft/validate）。

## 第二轮（测试质量，131 个测试文件 / 29,168 行）

| 槽 | 行数 | 文件 | 发现 | 抽样复核 |
|---|---:|---:|---|---|
| S1 | 5,837 | 27 | 24（P1 1 / P2 4 / P3 19） | 待抽 |
| S2 | 5,831 | 26 | 25（P2 10 / P3 15） | 待抽 |
| S3 | 5,833 | 26 | 15（P1 2 / P2 6 / P3 7） | 4/4 成立 |
| S4 | 5,833 | 26 | 23（P1 1 / P2 8 / P3 14） | 1/1 成立 |
| S5 | 5,834 | 26 | 32（P1 3 / P2 13 / P3 16） | 2/2 成立 |
| **合计** | **29,168** | **131** | **119（P0 0 / P1 7 / P2 41 / P3 71）** | 7/7 成立 |

第二轮无 P0。7 条 P1 已登记，W7 统一排期。

## 跨两轮重复出现的生产问题（优先合并处理）

以下问题在两轮中分别被独立发现，说明不是单点噪音：

1. **`checker/engine.ts`**：空关键词导致 `indexOf('')` 死循环；未知维度与不足 3 个步骤时静默通过（R1 P2 + R2 P1）。
2. **`atoms/handlers/builtin/reason.ts:172-182`**：缺 `feature` 的低分项被过滤，反馈误报「全部特征均有充分原文依据」（R2 P1，测试已固化）。
3. **`draft-review/findings.ts:54-56`**：`readLedgerRounds` 无元素校验，坏数组会在折叠时抛 TypeError（R1 P2 + R2 P2）。
4. **`figure/approval.ts`**：空字符串签名密钥被当作已配置，HMAC 可伪造（R1 P2 + R2 P2，测试无空密钥用例）。
5. **`claim-chart/runtime/claim-refs.ts`**：重复权项号被 `Map.set` 静默覆盖（R1 P2 + R2 P3）。
6. **`graph/domains/shared.ts` `llmNode`**：模型输出不按 schema 校验，extract 解析失败返回 `{}`（R1 P2 + R2 覆盖缺口）。
7. **`graph/checkpoint.ts` 命名空间**：跨运行覆盖，旧 id resume 载入他次运行（R1 P1）。
8. **`figure/artifact.ts` legacy v1 路径**：两处 `v8 ignore` 且归属包内零测试（R1 覆盖率 71.9% + R2 P2）。
9. **`graph/adapter.ts` `__degraded` 布尔标记** 与 `__degradation` 对象标记并存，后者才进入 `degraded` 摘要（R2 P2 + 线索）。
10. **`graph/engine.ts` 快照隔离**：文档承诺每节点快照，测试未证明隔离，节点可污染兄弟节点（R1 P2 + R2 P2）。
