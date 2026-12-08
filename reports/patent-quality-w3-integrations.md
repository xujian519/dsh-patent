# W3 集成包审阅记录（patent-rule / law / deadline / document / filing / data / knowledge）

- 日期：2026-12-08
- 分支：`audit/patent-quality`
- 范围：7 包，源码 134 文件 / 26,374 行；测试 143 文件 / 35,080 行
- 方法：第 1 轮 5 槽并行读源码，第 2 轮 5 槽并行读测试，两轮槽位与包错开，形成独立交叉验证

## 1. 口径修订

1. **单单元上限按实测放宽**。计划第 5 节写「≤25 文件或 ≤3,000 行」，W1/W2 实测单槽 6k 行、26 文件时抽样 21/21 成立；W3 按 5.3k–8.1k 行/槽分两轮执行，未出现截断。该偏差在此备案，建议 W7 把计划第 5 节改成「≤40 文件 / ≤8,000 行」。
2. **严重度统一为影响 1–4 × 可能性 1–4**。计划第 3 节仍写 1–5 制；W1/W2 台账与本次派单均为 1–4 制。跨批次分数按 1–4 制比较。
3. **槽位自报计数以明细表为准**。本轮 S3/S4/S5 的摘要数字少于各自明细表的条目数（P3 分别少 3、P2 少 2、P3 少 8），本记录按明细逐条计数。

## 2. 槽位与结果

| 槽 | 范围 | 文件 | 行数 | P0 | P1 | P2 | P3 | 合计 |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| S1 | `patent-rule/src` | 24 | 6,126 | 0 | 1 | 9 | 5 | 15 |
| S2 | `patent-law/src` + `patent-deadline/src` | 27 | 5,839 | 1 | 0 | 3 | 14 | 18 |
| S3 | `patent-document/src` | 24 | 4,012 | 0 | 2 | 10 | 16 | 28 |
| S4 | `patent-filing/src` + `patent-data/src` | 30 | 6,312 | 2 | 4 | 11 | 7 | 24 |
| S5 | `patent-knowledge/src` | 29 | 4,085 | 0 | 0 | 12 | 22 | 34 |
| **合计** | | **134** | **26,374** | **3** | **7** | **45** | **64** | **119** |

第 2 轮测试结果另见本文件第 6 节（完成后追加）。

## 3. P0 与修复记录

本轮共 3 条 P0 + 1 条由 P1 上调，全部当天修复并带回归测试，提交主题 `fix(patent): close three W3 gates that could pass silently`。

| ID | 文件:行 | 症状 | 硬条件 | 定级依据 | 修复 |
|---|---|---|---|---|---|
| W3R1-S2-DL-01 | `patent-deadline/src/deadline-entries.ts:330-334,548-555,655-659,713-715` | 专利权期限届满日走通用顺延：申请日 + 20/10/15 年落在周末或法定假日时，报告给出顺延后的工作日 | ① | 随包《审查指南》第五部分第九章 4.1 两处明写「专利权期满终止日为……（遇节假日不顺延）」；`report.ts:72` 的 `omit` 文案自己也把该口径指向专利权期限届满日，与默认行为矛盾 | `periodEntry` 增加 per-entry 顺延覆盖，`patentTermItems` 强制 `'omit'`；报告口径行补指南依据；`boundaries/statutes/report` 四处期望同步 |
| W3R1-S4-001 | `patent-filing/src/filing/case-dir.ts:32-33` | 配置工作根时，`resolveCaseDir` 把模型给的 `case_id` 直接拼到工作根后，`../` 或绝对路径可越出案卷根；成文侧写入内容寻址交付引用，验收侧读取案卷外的验收文件 | ③ | 同仓 `patent-core/src/paths.ts:149-168` 对同一字段先 `assertDeliverableName`；`patent-filing/tests/engine.spec.ts:144` 已为该不变量建有测试，仅 `resolveCaseDir` 漏掉 | 工作根分支加 `assertDeliverableName`（`invalid_tool_input`）；新增 `tests/case-dir.spec.ts` 覆盖五条分支 |
| W3R1-S4-002 | `patent-filing/src/filing/delivery-verification.ts:136-161` | 最终交付核验在 `figureEvidenceGate: error` 下把 `not-assessed` 排除出阻断、完全不读 `verified.issues`、从不检查 `manualReview`，可返回 `verified` 并渲染 ✅ | ④ | `figure-evidence.ts:112,161-162` 的成文侧对同一门禁做了三件事（并 issue、聚合未评估、error 全量阻断）；README:74 明文承诺 error 拒绝「an unassessed check, pending manual review」 | 展开 `verified.issues`、补聚合未评估、补人工复核与审批信封校验、阻断条件按门禁分档；新增 5 条用例 |
| W3R1-S1-PR-01（上调） | `patent-rule/src/index.ts:601-605`；`patent-document/src/tool/render-patent-document.ts:56-63,149` | 输出门禁判的是工具结果文本；`render_patent_document` 的结果只有路径与页数，关键词 block 规则（编造专利号 / 案号）永远看不到渲染正文 | ④ | 部署 `patent.patch.yml:389-396` 明确把该工具列入 `gateToolNames`，其注释假定被纳管工具「有实质文本」；实际结果无正文，门禁对该工具内容面恒不命中 | 门禁判据改为「结果文本 + `draft` 参数序列化」（`gateText`）；新增两条用例（命中/干净） |

**法律裁决备案**：DL-01 按「具体规定优先于一般规定」采用指南口径（细则第 5 条是通用期限规则，指南对专利权期满终止日单列不顺延）。若领域评审认为应按细则通用规则顺延，需要回滚该项并改报告文案；两种口径都应在报告中并列说明。

## 4. P1 登记（6 条未修 + 1 条已修）

| ID | 文件:行 | 类别 | 症状 | 工作量 | 状态 |
|---|---|---|---|---|---|
| W3R1-S1-PR-01 | `patent-rule/src/index.ts:601-605` | 门禁失效 | 输出门禁看不到渲染正文 | S | **fixed（上调 P0）** |
| W3R1-S3-001 | `renderPatentDocument.ts:198`；`draftSchema/index.ts:175`；`right-evaluation-report/assets/template.html:337` | 文书结构 | 固定页表单不参与空节折叠，`opinionContinued` 可选而「续页 II」整页常驻，交付件恒多一页空白 | M | open |
| W3R1-S3-002 | `right-evaluation-report/template.html:195`；`search-report-form/template.html:227`；`pdfPageNumbers.ts:47,52-58`；`renderPatentDocument.ts:303` | 载体不一致 | 同一表单并存永久空白的 `第 __ 页 共 __ 页` 与渲染器盖章的 `N/M` | S | open |
| W3R1-S4-003 | `patsnap-receipt.ts:106-135` | 静默错误 | `status:true` 但 `data` 缺失/非数组时，整批号被报成「未返回该号」（`not_found`），与真实不存在同形 | S | open |
| W3R1-S4-004 | `cnipr-receipt.ts:388-425`；消费方 `patent-tools/src/tool/patent-legal-status.ts:208` | 静默错误 | 法律状态页面文本未取到时产出「零记录」成功条目；消费方只判 `records.length === 0`，不读 `item.error` | S | open |
| W3R1-S4-005 | `patent-cache.ts:43-70` | 并发契约 | in-flight 合并把第一个调用方的 signal/超时强加给所有并发调用方 | M | open |
| W3R1-S4-006 | `engine.ts:63-64,300-303` | 结果边界 | 引擎失败消息内联最多 4 MB stdout/stderr，进入模型上下文 | S | open |

## 5. P2 索引（45 条）

### S1 patent-rule（9）

| ID | 文件:行 | 症状 |
|---|---|---|
| PR-02 | `delivery-gate.ts:414-431,471-480,313-318` | 内容绑定（digest）只对 claims-spec 的 SpecDraft 生效，其余模板静默跳过；`rule_check` 无案卷入参 |
| PR-03 | `index.ts:474-480`；`patent-compliance.ts:392-403` | `manifestPath` 分支不应用 `activation-overrides.yaml`，同一规则两条加载路径 action 不同 |
| PR-04 | `index.ts:367-381,501,525`；`rule-pack.ts:196-213` | `gateCheckTypes` 解析为空 / 规则包目录缺失时注册零规则门禁，只有一行 warning |
| PR-05 | `RuleLoader.ts:163-177,559-572`；`RuleEngine.ts:506-512` | 非法 `premise` 被丢弃后规则退化为全局规则，与补丁路径口径相反 |
| PR-06 | `citation-gate.ts:37,82-98,143-147`；`patent-law/verify.ts:56-66` | 引用门禁把 `unverified`/`not-indexed` 一律阻断，`patent-law` 默认是 warn；文案建议删引用 |
| PR-07 | `citation-gate.ts:53-58,64-73`；`index.ts:551-561` | civil 索引四文件在首次工具调用时 `readFileSync`，无存在性检查，失败以异常而非 deny 出现 |
| PR-08 | `RuleLoader.ts:620-640,657-663`；`patent-compliance.ts:384-391` | 规则文件解析出 0 条被视为加载成功；fatal 判定靠消息前缀 |
| PR-09 | `evidenceComplianceGuards.ts:25-29,41-46,103-110` | EVI-011 条件映射表外的条件名被静默丢弃，拒绝文案固定两字段 |
| PR-10 | `synonym-engine.ts:51-56,69-85,141-167`；`index.ts:522-525` | 全量规则中 `synonym_match` 为 0 条，199 行 + 资产零收益；空串同义词会恒命中 |

### S2 patent-law / patent-deadline（3）

| ID | 文件:行 | 症状 |
|---|---|---|
| DL-02 | `deadline-entries.ts:132` | 优先权依据按专利类型在专利法 29 条 1/2 款间二选一，两款实际按外国/本国优先权分野 |
| LAW-01 | `citator.ts:266`；`verify.ts:249-289`；`guideline-view.ts:27-34` | 声明了后继版本但未转录时，citator 只在 `versions` 为空才判 unverified；`law_verify` 无此判定，两处结论可相反 |
| DL-03 | `report.ts:144-159`；`deadline-entries.ts:727-744` | 「已超期月数」两包都未实现（XP-003）：期限报告只给窗口起止，年费计算要模型心算月数 |

### S3 patent-document（10）

| ID | 文件:行 | 症状 |
|---|---|---|
| S3-003 | `right-evaluation-report/template.html:24-33,123-127` | 表单 `.page` 可长过 297mm 产生额外打印页，无「模板页数 = 盖章页数」断言 |
| S3-004 | `draftSchema/generic.ts:131-137,139-150` | OA 篇幅配额与 patent-workflow 常量双写；一致性测试用同文件常量自比较 |
| S3-005 | `brandInjector.ts:100-110,45-47` | 内联 brand 未知键静默丢弃，回落默认所名与免责声明 |
| S3-006 | `tool/verify-deliverable.ts:317-352,285-294,87-94` | `requirements[].satisfied` 只判证据文件存在；`passed` 不含文书合规；manifest 注释与实现不符 |
| S3-007 | `tsconfig.json:10-34` | 缺 `util/value`、`util/error`、`util/values` 三条 project reference |
| S3-008 | `templateDraft.ts:100-107` | 重复 choice 选项不被去重，报成「模板缺少选项槽」 |
| S3-009 | `templateDraft.ts:88-96,128-131,162-166` | 表单 text 槽未命中静默 no-op，其余槽位缺槽抛错 |
| S3-010 | `paragraphNumbering.ts:167-194,50-54` | 声明了编号却零编号时静默；`numbered/scopes` 被管线丢弃 |
| S3-011 | `templateResolver.ts:48-62` | 模块级 manifest 缓存以可变引用返回，调用方可污染白名单 |
| S3-012 | `types.ts:45-55`；`tool/render-patent-document.ts:36` | claims-spec 的 `figureFiles` 不嵌入渲染件，工具描述未说明 |

### S4 patent-filing / patent-data（11）

| ID | 文件:行 | 症状 |
|---|---|---|
| S4-007 | `docx-media.ts:48-57`；`verify-patent-filing.ts:81-85,115` | `unzipSync` 无条目数/单条/总解压上限；docx 路径不受 cwd 约束 |
| S4-008 | `patsnap-channel.ts:239-245` | 响应体无大小上限，直接 `response.json()` |
| S4-009 | `figure-evidence.ts:170-174` | `warnings` 过滤掉全部 `not-assessed`，与门禁语义相反 |
| S4-010 | `search-provider.ts:20-22`；`wiring.ts:535-536` | 搜索缓存随每次 provider 构建重建，跨 run 永不命中 |
| S4-011 | `engine.ts:278,795` vs `:448-451` | 子进程 cwd 与输出/验收 cwd 两个来源，当前恰好相同 |
| S4-012 | `patent-data/src/index.ts:56-89` | 入口导出 25 个无生产消费者的 CNIPR 符号 |
| S4-013 | `mapper.ts:16-24,47-54` | 外部 JSON 数组直接断言为 `Citation[]`，不校验元素 |
| S4-014 | `delivery-manifest.ts:112-114` | 交付记录非原子覆盖写；core 已有 `atomicWriteJson` 未复用 |
| S4-015 | `engine.ts:483-486`；README:83 | 读回核对与交付记录只在给了 `acceptance_ref` 时执行，README 无条件描述 |
| S4-016 | `cnipr-script.ts:69-78,296-298`；`index.ts:318-327` | budgets 经 overrides 透传时无校验，以 `${}` 插值进脚本体（同文件其余处用 `JSON.stringify`） |
| S4-017 | `engine.ts:394,413-423` | `info.layout` 必需而 `info.template` 可选，同一报告字段严格度不一致 |

### S5 patent-knowledge（12）

| ID | 文件:行 | 症状 |
|---|---|---|
| KN-01 | `db-version.ts:124-137`；三处 `readOnly: true` | 版本戳只在非只读时写入，真实语料恒走 `version===0` 宽容分支，README 的 fail-loud 不成立 |
| KN-02 | `index.ts:200-202`；`corpus-info.ts:55-56`；`knowledge-fts.ts:38` | `corpusInfo()` 每次新开连接，引擎长期持旧 inode；重装后同一次响应可混两代数据 |
| KN-03 | `case-law-search.ts:216-218,343-352` | FTS 正常执行但未命中时不再回退 LIKE，前提「标题已索引」无法自证；仅标题命中会静默 0 条 |
| KN-04 | `case-law-search.ts:107,343-352`；消费方恒传 `excludeSource:'wiki'` | 预编译语句永不命中，每次查询重新 prepare；注释称该路径低频 |
| KN-05 | `legal/row-mapper.ts:12-65`；`index.ts:65-66` | 整文件无生产消费者，且与引擎私有 `toRecord` 对 `expired`/`validity` 语义分叉 |
| KN-06 | `index.ts:325,330,335,340`；`knowledge-fts.ts:20-24` | logger/stats 从不注入，FTS 降级与 LIKE 回退在生产完全不可观测；`KnowledgeRuntimeStats` 是死面 |
| KN-07 | `index.ts:44,86-108`；`schema-versions.ts:25-36` | `LAWS_DB`/`VECTORS_DB` 与派生库重建协议无生产消费者 |
| KN-08 | `index.ts:35-109` | 入口 54 个 value export（已被 `plugin-entry-existing-exports.ts:209` 登记为债），5 个服务方法零消费者 |
| KN-10 | `patent-kg-adapter.ts:81-99`；`graph-traversal.ts:67-89` | 两套同名 `expandNeighbors` 语义不同 |
| KN-11 | `graph-traversal.ts:38,54,67`；`kg-store.ts:333-357` | `limit`/`depth` 无上限；`LIMIT -1` 变无上限；`resolveResultLimit` 上限被写成 MAX_SAFE_INTEGER |
| KN-12 | `install.ts:37-56` vs `:132-134` | chunk 压缩无事务，14 万行逐条提交；同文件前缀列写入有事务并写明 fsync 理由 |
| KN-15 | `wiki-card-loader.ts:152,400-440`；README:2,86 | 只读 seam 首次检索写 `.wiki-meta.json`，与 README 的 read-only 承诺冲突 |

## 6. 第 2 轮：测试质量（143 文件 / 35,080 行）

| 槽 | 范围 | 文件 | 行数 | P0 | P1 | P2 | P3 | 合计 |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| S1 | `patent-document/tests` | 27 | 5,972 | 0 | 1 | 7 | 7 | 15 |
| S2 | `patent-rule/tests` | 31 | 8,133 | 0 | 1 | 5 | 9 | 15 |
| S3 | `patent-law/tests` + `patent-deadline/tests` | 28 | 7,032 | 0 | 0 | 3 | 8 | 11 |
| S4 | `patent-knowledge/tests` + `patent-data/tests` | 38 | 7,781 | 0 | 1 | 8 | 5 | 14 |
| S5 | `patent-filing/tests` | 19 | 6,162 | 0 | 0 | 2 | 13 | 15 |
| **合计** | | **143** | **35,080** | **0** | **3** | **25** | **42** | **70** |

测试轮无 P0。3 条 P1：

| ID | 文件:行 | 症状 |
|---|---|---|
| W3R2-S1-01 | `patent-document/tests/invalidation-grounds-render.spec.ts:92`；`grounds-section.spec.ts:27-31` | 把畸形法律标题「不具备不清楚」「不具备修改超范围」写成精确期望，修复渲染器会先撞红测试 |
| W3R2-S2-01 | `patent-rule/tests/warn-context.e2e.ts:30-82` | 本包唯一真组合测试（Loader + 生产 profile）不在任何活跃 CI 车道执行 |
| W3R2-S4-01 | `patent-knowledge/tests/case-law-search.spec.ts:143,149` | LIKE 与 prefix 两条路径的「排除法条行」只断言一个从未插入的 `d5`，实际该被排除的 `d6` 无人断言 |

**P2 横向模式（25 条，按模式归并）**：

1. **已知生产缺陷在测试侧零防线**：空续页（`draft-skeleton.spec.ts`）、表单双页码（`draft-schema-conformance.spec.ts` 只有 `'第 '` 恒真 marker）、`citator` 的 `supersededBy ∉ versions` fail-open（只测 `versions === []`）、`docx-media` 解压上限（只有正常/非 ZIP/缺失三例）、`generatedBy.tool` 与非原子写（`delivery-manifest.spec.ts`）、`patent-cache` 共享 in-flight 取消（`patent-cache.spec.ts`）、`KgStore` 无运行期 FTS 降级（`kg-store.spec.ts`）。
2. **恒真/自指断言**：配额表自比较（`draft-schema-conformance.spec.ts:147-157`）；`rule-parity.spec.ts:129-133` 比较两个结构不相交的词汇域；缓存复用只断言"结果相同"（`kg-store/case-law/wiki-card-loader` 三处）。
3. **替身不检查入参**：`delivery-verification.spec.ts` 的审批替身永远批准且丢弃 request；`figure-evidence.spec.ts:207-218` 的 `figureNumber` 转发断言读的是 artifact 自带值。
4. **弱判据被固化为契约**：`verify-deliverable.spec.ts:325-348`（证据文件存在即「满足」）；`output-gate.spec.ts:64-69` 与 `rule-pack.spec.ts:361-368`（零规则集 → 静默放行）；`patent-cache.spec.ts:194-198`（`maxEntries:0` 仍缓存 1 条）。
5. **并发/资源**：`template-resolver.spec.ts:49-58` 把受版本管理的资产改名再改回，窗口内并发读者会 ENOENT，中断后留下 `.bak`；`figureless-filing-real-engine.e2e.ts` 在模块顶层 `mkdtempSync`、清理在 `describe.skipIf` 内。
6. **真实引擎/真实 seam 无车道**：`filing-engine.e2e.ts`、`figureless-filing-real-engine.e2e.ts`、`cnipr-live.e2e.ts`、`patsnap-live.e2e.ts` 都只在 `.github/workflows-disabled/e2e.yml` 或非阻塞的 built-artifact 车道；`patent-data` 的生产默认 `SubprocessEgoSpawnRunner × LocalSubprocessRuntime` 从未被真正 spawn。
7. **死亡代码由测试维持**：`legal-row-mapper.spec.ts` 是 `legal/row-mapper.ts` 的唯一消费者；`kg-search.perf.ts` 无断言且不被任何 vitest 配置收集。

**已补强的一处**：S3 指出我刚修的 P0 在补偿期限分支只断言 `rawDueDate`；已补 `dueDate`/`rolledForward`/`calendarCaveat` 三行，并把日历覆盖收到 2044，使 `2045-01-15`（周日、未覆盖年）能真正区分 `omit` 与 `apply`。用变异验证：把 `'omit'` 改回 `'apply'` 后该用例失败，恢复后全绿。

## 7. P3 索引（64 条，按槽分组）

- **S1 patent-rule（5）**：PR-11 覆盖补丁对 base 规则不生效（`patent-compliance.ts:392-403`）；PR-12 三处模块级可变缓存无上限无失效（`RuleEngine.ts:36-49,411-428`、`citation-gate.ts:39-45`）；PR-13 入口 110 导出中 86 个无导入者、`process().text` 无消费者（`index.ts:107-222`）；PR-14 四个文件超 500 行/10 导出（`index.ts` 664/95、`RuleLoader.ts` 840/15）；PR-15 电学规则集拼接无去重、不应用覆盖（`patent-compliance.ts:135-147`）。
- **S2 patent-law / patent-deadline（14）**：DL-04 字面量条目 id（`report.ts:185-186`）；DL-05 OA 月数依据引到起算节（`statutes-data.ts:124,142`）；DL-06 `PeriodError` 非 HarnessError、无 `@throws`（`period.ts:21-29`）；DL-07 PCT 30 个月算两次（`deadline-entries.ts:180-185,407-411`）；DL-08 送达模式默认电子、邮寄会早 15 天（`delivery.ts:70-72`）；DL-10 期限包 10 个导出仅测试消费（`index.ts:20-85`）；DL-11 caveat 单行无上限（`report.ts:137-141`）；LAW-02 `patentDeadline` 服务零消费者（`service.ts`、`index.ts:107-114`）；LAW-03 `asOf` 全链未用（`citator.ts:84,226`、`rule-lock.ts:131-136`）；LAW-04 `queryDiffBetween` 名不副实（`lineage.ts:175-190`）；LAW-05 `versions` 顺序依赖资产声明（`baseline.ts:235-255`）；LAW-06 两处可证 `as`（`verify.ts:393`、`baseline.ts:83`）；LAW-07 `statutes.ts` 转发类型文件运行值（`statutes.ts:43`）；LAW-08 法包 8 个导出无生产消费者（`index.ts:85-104`）。
- **S3 patent-document（16）**：S3-013 章节编号不查缺号（`documentCompliance.ts:158-165`）；S3-014 grounds 前缀缺省产出 `.1`（`grounds.ts:21,33-34`）；S3-015 无括号形态会剥正文数字（`paragraphNumbering.ts:50-54`）；S3-016 同名槽位 >100 静默停止（`templateDraft.ts:91,140`）；S3-017 `[^>]*>` 不支持属性内 `>`（`htmlScan.ts:31-32`）；S3-018 只把 `&nbsp;` 当空白（`paragraphNumbering.ts:76-78`）；S3-019 模板缺失抛普通 Error（`templateResolver.ts:133-135`）；S3-020 CSS 转义删除引号值中的 `{};`（`brandInjector.ts:123-129`）；S3-021 全局剥 `data-slot` 可能吞正文（`templateDraft.ts:223`）；S3-022 页码不处理旋转页与既有页码（`pdfPageNumbers.ts:49-59`）；S3-023 Chrome 参数硬编码（`pdfRenderer.ts:87-96`）；S3-024 先 mkdir 后读模板，失败留空目录（`renderPatentDocument.ts:247-258`）；S3-025 internal-record 不盖章也不告警（`renderPatentDocument.ts:303-315`）；S3-026 公开面宽于生产消费（`document/index.ts:20-22`）；S3-027 三份模板白名单（`draftSchema/index.ts:15-18`）；S3-028 `specDraft.ts:53-56` 注释与实现矛盾。
- **S4 patent-filing / patent-data（7）**：S4-018 `build-patent-filing.ts:120-143` 两段 JSDoc 错位；S4-019 `renderBuildResult` warnings 无上限（`:110`）；S4-020 不可见块正则遇同名嵌套截断（`svg-caption.ts:15`）；S4-021 `SerialQueue` 无上限/取消/超时（`serial-queue.ts:16-26`）；S4-022 忽略磁盘上的 `generatedBy.tool`（`delivery-manifest.ts:192-195`）；S4-023 `PATSNAP_*_CODES` 无消费者（`types.ts:363-383`）；S4-024 `deliveryPdf` 同目录判定与 outputDir 的 cwd 基准不同（`engine.ts:454-462`）。
- **S5 patent-knowledge（22）**：KN-09 五个纯再导出 shim（`shared/fts.ts`、`fts-search.ts`、`keywords.ts`、`legal/validity.ts`、`legal/keywords.ts`）；KN-13 `verifyComponents` 句柄未 finally、验证在提交后（`install.ts:288-309`）；KN-14 `dropped` 记录的是请求而非实际删除（`install.ts:190-195`）；KN-16 符号链接无环保护且失败后每次检索重试（`wiki-card-loader.ts:340-355`）；KN-17 `.wiki-meta.json` 的 `relativePath` 直接 `join`（`:302,378`）；KN-18 NULL 穿透 `number`（`corpus-info.ts:44-46`）；KN-19 正文缓存是 FIFO（`wiki-card-loader.ts:295-311`）；KN-20 `getByIds` 无分块（`knowledge-law-search.ts:311-339`）；KN-21 坏 gzip 静默落 utf8（`chunk-compression.ts:49-62`）；KN-22 同一情形两种降级（`knowledge-fts.ts:15` vs `:14`）；KN-23 `snippet` 文档与实现不符（`legal/types.ts:49-54`）；KN-24 `parseArgs` 在 try 外（`bin.ts:15-27`）；KN-25 裸 catch 吞错无日志（`schema-introspector.ts:96`）；KN-26 候选路径不区分文件/目录、不展开 `~`（`config.ts:28-38`）；KN-27 ENOENT 未包装（`corpus-info.ts:55`）；KN-28 构造期全表 COUNT（`kg-store.ts:138-156`）；KN-29 14/29 文件缺 `@module`；KN-30 `getById` 不过滤 `doc_type`（`case-law-search.ts:239-246`）；KN-31 `pragma_table_info` 依赖字面量约定（`install.ts:66-79`）；KN-32 截断后缀造成超限、标题含路径分隔符（`wiki-card-loader.ts:443-451`）；KN-33 严格模式在 SQL LIMIT 后过滤（`knowledge-law-search.ts:436-446`）；KN-34 `search_prefix` 命名误导（`install.ts:114-144`）。

## 8. 跨槽重复与横向线索

本轮被两个以上槽独立命中的问题：

1. **交付/验收侧的"声明被当作权威"**：S4-002（不读 `verified.issues`）、S4-015（README 无条件描述读回）、S3-006（要求项只判文件存在）。三处同一模式：校验对象是"有没有做"，不是"做得对不对"。
2. **静默空结果**：S4-003（PatSnap 缺 `data` → not_found）、S4-004（CNIPR 缺文本 → 零记录）、KN-03（判例 FTS 未命中不回退）、S5 线索（`law-search` 把任何异常包装成 `setup_required`）。共同后果是"查不到"被当成"不存在"。
3. **两份权威**：S3-004（OA 配额双写）、S1 PR-03/PR-15（规则集三条加载路径、base 与 patent 两份资产）、KN-05（两个 `toRecord`）、KN-10（两个 `expandNeighbors`）、DL-03/XP-003（超期月数）。
4. **门禁执行对象错位**：PR-01（已修）、PR-02（digest 绑定只覆盖一种模板）、S4-002（已修）。门禁"装着但在另一层判定"是本轮最集中的失效模式。

## 9. 待外部核实（不是代码缺陷）

1. **2027 年节假日安排**：`assets/work-calendar/cn-holidays.yaml` 声明国办发明电〔2026〕10 号，只做了内部一致性核对；需联网核对文号与日期。2027 年内所有顺延结论依赖它。
2. **判例 FTS 是否索引 `documents.title`**（KN-03 前提）：需真实库上跑一次"仅标题命中"对照。
3. **外部 Sati 管线是否写 `PRAGMA user_version`**：若写了 ≥2，本仓的版本门会拒绝所有真实库（与 KN-01 方向相反）。
4. **`patent-workflow/artifacts` 的 `putContentAddressed` 是否在别处也接受未经校验的 `caseDir`**：S4-001 只修了生产方入口，制品存储本身仍信任调用方。
