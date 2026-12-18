# W4 记录：`patent-tools` 前半（源码轮 + 测试轮）

基线为 W3 记录提交。本文件记录 W4 两轮的发现、三条 P0 的修复与验证。
范围清单见 `reports/patent-quality-w4-scope.md`。

## 1. 总览

| 槽 | 范围 | 文件 | 行数 | P0 | P1 | P2 | P3 | 合计 |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| S1 | 入口 / config / `tool/internal` | 36 | 5,323 | 1 | 1 | 7 | 26 | 35 |
| S2 | 规则 YAML + `tool/*.ts` 分诊 | 31 + 77 | 4,979 + 24,975 | 1 | 7 | 7 | 6 | 21 |
| S3 | PDF 6 通道 + atoms + review | 24 | 6,630 | 0 | 2 | 12 | 10 | 24 |
| S4 | figure 契约与数据层 | 35 | 7,090 | 0 | 3 | 5 | 19 | 27 |
| S5 | figure 检查与渲染后端 | 25 | 7,919 | 0 | 0 | 5 | 13 | 18 |
| **源码轮合计** | | **228** | **56,916** | **2** | **13** | **36** | **74** | **125** |
| S1-R2 | 入口 / config / PDF tests | 10 | 4,483 | 0 | 4 | 11 | 10 | 25 |
| S2-R2 | figure 检查与验收 tests | 11 | 5,779 | 1 | 2 | 4 | 12 | 19 |
| S3-R2 | atoms tests | 16 | 4,934 | 0 | 3 | 11 | 10 | 24 |
| S4-R2 | figure 契约 tests | 28 | 5,081 | 0 | 4 | 6 | 8 | 18 |
| S5-R2 | figure 渲染 tests | 19 | 7,831 | 0 | 0 | 9 | 5 | 14 |
| **测试轮合计** | | **84** | **28,108** | **1** | **13** | **41** | **45** | **100** |
| **W4 合计** | | **312** | **85,024** | **3** | **26** | **77** | **119** | **225** |

源码轮另产出 `src/tool/*.ts` 77 文件的分诊表（44 个注册工具 + 33 个共享模块，0 个未注册）。

三轮累计 P0：S1-01（`caseId` 路径穿越）、S2-01（等同依据错误）、S3-02（`response-check` 零理由 fail-open，原 P1 上调）。

## 2. 三条 P0 与修复

### P0-1 模型入参 `caseId` 可穿越案卷根（W4R1-S1-01）

- 症状：`workflow-helpers.ts` 的 `resolveWorkflowRunsDir` 对绝对路径直接 `join(caseId, 'workflow-runs')`，对含分隔符的相对值 `join(cwd, caseId, ...)`；`patent_workflow_run`、`flexible_plan`、`record_figure_review`、`response_diff` 都没有接收 `workbenchCaseRoot`，模型可让制品写到任意目录，`response_diff` 还能读取任意 `artifacts/` 的正文。
- 对照：`patent-filing` 的 `resolveCaseDir`（W3 修复）与 `verify_patent_figure` 在工作根模式下用 `assertDeliverableName` 限制案号为单段目录名。
- 修复：
  - `workflow-helpers.ts` 新增 `confinedCaseRoot`：配置工作根时 `assertDeliverableName(caseId)` 后解析为 `<cwd>/<workRoot>/<caseId>`；
  - `resolveWorkflowRunsDir` / `resolveCaseDir` / `resolveCaseOutputsDir` / `resolveRunPersistTarget` / `runWorkflowWithPersist` 增加可选 `workRoot`；
  - 四个工具的 deps 增加 `workRoot`，`wiring.ts` 从 `config.workbenchCaseRoot` 注入。
- 验证：`tests/patent-workflow.spec.ts` 新增「工作根拒绝 `../`、`a/b`、绝对路径、`..\` 四种写法」；`tests/response-diff-tool.spec.ts` 新增工具级拒绝用例；`patent-tools` 185 文件 / 3,724 用例通过；`pnpm run typecheck` 5 gates 通过。
- **返工（测试轮 S1 发现）**：`confinedCaseRoot` 原用 `join(cwd, root, caseId)`，而 `workbenchCaseRoot` 允许绝对路径，`join` 会把绝对根拼到 cwd 下（`/base` + `/Users/x/cases` → `/base/Users/x/cases`）。已改为 `resolve(cwd, root, caseId)`，并补绝对根用例。`patent-filing` 的 `case-dir.ts:37` 一直用 `resolve`，两棵树现已同源。

### P0-2 等同认定依据写错司法解释与条号（W4R1-S2-01）

- 症状：`current-law.yaml:46` 与 `mady-gap-rules.yaml:386` 的 `legalBasis` 均为「法释〔2009〕20 号第 17 条（2016 修正）」。
- 权威索引：等同定义在《关于审理专利纠纷案件适用法律问题的若干规定》（2020 年第三次修正）**第十三条**（`cn-interpretation-patent-disputes.yaml:11,141-146`）；该规定第 17 条是**诉讼时效**（`:173-176`）。`rule_check` 会把 `legalBasis` 原样渲染给模型。
- 修复：两处改为正确依据；检查式改为匹配旧文号 `〔2001〕21 号`，并补 `〔2009〕20 号` 错引分支；`basisKind` 保持 `practice-note`（`suggestBasisKind` 的枚举不含司法解释，条号由测试钉住）。
- 验证：`merged-rule-assets.spec.ts` 改为「旧文号命中、错引 2009/20 命中、现行依据不命中」；`patent-rule` 27 文件 / 569 用例通过；`verify-patent-rule-citations` 门禁通过。

### P0-3 `response-check` 在零驳回理由时判通过（W4R1-S3-02，原 P1 上调）

- 症状：`response-check.ts` 只判断 `notice.kind === 'missing'`；`rejectionTypes: []` 时双输入规则 `evaluateDualRule` 返回 null，PR-OA-008/009 既不违规也不进 `unevaluated`，`passed = true`；报告同时写「无从对照」。
- 后果：扫描件、补正通知书、OCR 失败等真实输入下答复合规门禁恒通过；下游 `legal-gaps` 的 `response-compliance`（block）读到 `true`。
- 修复：`notice.kind === 'missing' || notice.notice.rejectionTypes.length === 0` 时把双输入规则一律放入 `unevaluated`；报告文案改为「PR-OA-008/009 未评估」。
- 验证：`response-check-atom.spec.ts:307` 改为断言 `unevaluated === ['PR-OA-008','PR-OA-009']`；`legal-gaps` 的 `pendingKey` 使 `response-compliance` 转为 `not-assessed`；78 用例与 `drafting` 相关 7 用例通过。

## 3. P1 清单（12 条，待 W7 重排）

| ID | 文件:行 | 症状 | 工作量 |
|---|---|---|---|
| W4R1-S1-02 | `tool/internal/invalidity-json.ts:123-159` | `ClaimRefIssue` 五元闭集缺 `reference-range` 分支，权利要求区间缺陷被静默丢弃，报告可写「引用关系缺陷（0 条）/未检出」 | S |
| W4R1-S2-02 | `nuo-compliance-enforceable.yaml:7-34,35-49`；`nuo-patent-law.yaml:43-58,297-316` | 4 条规则完全无 `legalBasis`，`suggestBasisKind(undefined)` 返回 `practice-note`，引用门禁静默放行 | S |
| W4R1-S2-03 | 22 个规则文件的 `version` 字段 | 163 条规则全部无有效期字段；2026 版指南已改 6 节，无法机器判定规则是否现行 | M |
| W4R1-S2-04 | `nuo-compliance-enforceable.yaml:35-49` + `activation-overrides.yaml:321-325` | `CON-COMP-0104` 语义反转 + 恒真前提，正常路径永不生效；补丁缺失时恢复 block 会误拦所有不含「审查指南」的文本 | S |
| W4R1-S2-05 | `rule-check.ts:217-226,348-350` | `rule_check` 丢弃 patent-full / 电气 / 域包的全部加载警告，资产损坏表现为「规则变少」 | S |
| W4R1-S2-06 | `synonyms.yaml:1-4`；`synonym-engine.ts:69-85` | 192 行同义词资产对任何判定零生效（46 组与唯一 `synonym_match` 规则关键词无一相交），文件头声明与实现相反 | S |
| W4R1-S2-07 | `rule-check.ts:101-106`；`rule-pack.ts:53-59` | `domains/legal` 5 条规则无 scope 永不可达；`patent-electrical`=9 条 vs `patent-chemical`=127 条，域 scope 并集语义不同 | M |
| W4R1-S2-08 | `nuo-patent-examination-rules.yaml` EX-SEL-001/002/003 等 60 条 | 单元素 `structural` 规则以「缺失 X」表达禁令，对没提「智力活动」的文本报 critical「缺失 智力活动」 | M |
| W4R1-S3-01 | `legal-gaps.ts:795` | `legal_gaps_passed` 对 block 级「未评估」fail-open；下游 `draft-quality-ledger` 显示 ✅「法条缺口无阻断项」 | M |
| W4R1-S3-10 | `legal-gaps.ts:269,320` | 证据审查引指南 4.3.2（专利权人举证），应为 4.3.1；claim-lint 漏引细则第二十五条（引用方向/多项从属） | S |
| W4R1-S4-01 | `numeral-store.ts:348-351,364-389,277-303` | 显式号与 `preferred` 不查 `reserved`；`mergeScope` 不查跨 componentId 的号唯一性 → 两个部件同号 | M |
| W4R1-S4-02 | `figure-description.ts:27` | 硬编码「本发明实施例提供的」；实用新型草案附图说明与正文术语矛盾 | S |
| W4R1-S4-03 | `hierarchy-check.ts:48-51,66-70` | 正则把「根据权利要求1所述的装置10」读成层级声明，误报并要求改正确的权利要求或重绘图 | S |

## 4. P2 横向模式（36 条）

1. **门禁与未评估**：`legal_gaps_passed` 语义（S3-01，见 P1）；`evidence-check` 零对象 → `not_applicable`（S5-06）；`filing-form-audit` 不传 `patent_type`，实用新型「必须附图」规则不可达（S1-03，若按门禁失效可升 P1）。
2. **路径与生命周期**：`wiring.ts` 的可选服务在 apply 时采样，加载顺序冻结能力（S1-06）；空字符串路径解析到工作区根（S1-07）；裸案号在两组工具里解析成两棵树（S1-09）；`registerPackageAtoms` 进进程全局表，多实例覆盖/卸载误删（S1-04）。
3. **模型输入边界**：`figure_analysis` 输入 schema 拒绝 `analyze_patent_figure` 自己的输出（S1-05）；`MARK_COMPONENT_SCHEMA` 的 snake/camel 分裂（S1-27）；附图索引不校验嵌套元素（S4-06）。
4. **PDF 通道**：默认部署下编造「兜底通道未返回该号」（S3-03）；MANIFEST 续传信任 `path` 不校验 sha1（S3-04）；取回 body 无期限（S3-05，根因 CAL-S5-002）；`record=true` 在 scrape 路径无证据（S3-06）；截图拍的是 PDF 画面而非专利页（S3-07）；每次下载同步 spawn 一个结果被丢弃的 ego 探针（S1-08）。
5. **figure 契约**：结构线稿复用键漏 `rotate_deg`/`figure_count`（S4-04）；`style.types` 键不校验规范图型 id（S4-05）；`svg-viewport` 属性正则命中 `stroke-width` 且只认双引号（S4-07）；v1 摘要组合双写（S4-08）。
6. **figure 检查与渲染**：标号按子串首命中、「支架座」先命中「支架」（S5-02）；布局入口无规模分档，`neato` 800 节点同步卡 139 s（S5-03）；FreeCAD 固定临时名写在共享 `outputDir`（S5-04）；写盘与复核净距判据不同源（S5-05）；括号剥离吞掉 `(RS485)` 这类部件名（S5-01）。
7. **规则资产**：判例/决定来源不可定位（S2-09）；证据/程序依据错配（S2-10）；`X-REF-003` 依据与规则无关（S2-11）；override 去重理由与事实不符（S2-12）；`citation-exemptions` 无审批/有效期（S2-13）；侵权时效未引专利法第 74 条（S2-14）；图号/标号两套权威（S2-15）。
8. **atoms 与 review**：`response_ledger` 源缺失不影响 `passed`（S3-08）；block 门禁的「未评估」依赖报告中文子串（S3-09）；`tighten` 删载体只记不拦且无人消费（S3-11）；review 附图映射缺 4 类（S3-12）；`rejection_decision_date` 名为决定日实按送达日、不处理推定收到 15 日（S3-13）；超 25 字发明名称被替换为「技术方案」（S3-14）。

## 5. 本槽重点结论

### 5.1 PDF 通道权威判定

6 个文件无重复下载实现：ego 取字节、scrape 取链接、HTTP 取字节、PatSnap 取链接各有唯一归属；`downloadPdfFromUrl` 同时服务首轮与兜底轮，是单点权威。没有死文件；但四处「声明了却未生效」：`EgoDownloadResult.warnings`、`record`（scrape runner 不读）、MANIFEST 的 `sha1`、`resolveRunner`（恒等于 `runEgo`）。跨包重复仅 `tool-literature` 与 `patent-data` 各自调用同一组三检（XP-002 已登记）。

### 5.2 `figure` 的失败方向

- 五项交付检查没有一项能用空输入换到 `passed`；`evidence-check` 的 `not_applicable` 要求 PDIR 里一个对象都没有，而 `pdir/compile.ts:174` 强制至少一张附图。
- 四渲染器共用 spawn 骨架，全部有期限与 `finally dispose`，临时目录在失败/取消路径都清理；不清理的只有最终产物路径上的半成品。
- 未发现 Python 脚本注入面：payload 走「对象 → JSON 字符串 → Python 字面量」，三处都用 `replace(..., () => literal)`。

### 5.3 规则资产

- 31 文件 / 163 条规则：142 条有 `legalBasis`（97.3%），115 条可核验到条/节/案号（78.8%），4 条完全无来源，**163/163 无有效期字段**。
- `activation-overrides.yaml` 覆盖 103 条，103/103 命中，无悬空/重复；28 条 block 降级，保留 3 条红线。
- `citation-exemptions.yaml` 当前为空表，`basisKind: exempt` 未登记会让门禁失败，属 fail-closed；但机制本身无审批/有效期。

### 5.4 入口与 `tool/internal`

- `wiring.ts` 50 处注册、44 个唯一工具；单实例 disposer 正确，问题是 atom/handler 进进程全局表。
- `tool/internal` 的 JSON 边界校验总体落实：`defineTool` 在 execute 前做 schema 校验，`additionalProperties:false` 生效；缺口是 `invalidity-json` 的闭集漏一支、`figure-schemas` 比自家输出窄。

## 6. 测试轮（84 文件 / 28,108 行）

| 槽 | 范围 | 文件 | 行数 | P0 | P1 | P2 | P3 | 合计 |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| S1 | 入口 / config / PDF tests | 10 | 4,483 | 0 | 4 | 11 | 10 | 25 |
| S2 | figure 检查与验收 tests | 11 | 5,779 | 1 | 2 | 4 | 12 | 19 |
| S3 | atoms tests | 16 | 4,934 | 0 | 3 | 11 | 10 | 24 |
| S4 | figure 契约 tests | 28 | 5,081 | 0 | 4 | 6 | 8 | 18 |
| S5 | figure 渲染 tests | 19 | 7,831 | 0 | 0 | 9 | 5 | 14 |
| **合计** | | **84** | **28,108** | **1** | **13** | **41** | **45** | **100** |

### 6.1 测试轮的 P0 与修复

**`failed` 检查不进交付门禁**（W4R2-S2-01，影响 4×4=16）

- 症状：`compareChecks` 只产生 `content-mismatch`（记录≠重算）与 `not-assessed`。记录如实写下 `failed`、重算也是 `failed` 时，`consistent: true`、`issues: []`；`delivery-verification.ts:163` 与 `figure-evidence.ts:162` 都只处理 `aggregate === 'not_assessed'`，`aggregate === 'failed'` 没有分支 → `blocking.length === 0` → 放行。
- 后果：一张被复核为「文字被线条贯穿」的图，只要验收记录如实记录，就能通过最终交付。
- 修复：`compareChecks` 对 `recomputed[name].status === 'failed'` 追加 `check-failed` issue；`FigureCapabilityErrorCode` 增加该码。两个消费方的 `for (const issue of verified.issues)` 自动把它计入 `blocking`。
- 验证：`figure-verification.spec.ts` 新增「记录与重算一致但 renderCheck failed → consistent true 且 issues 含 `check-failed`」；`patent-tools` + `patent-filing` + `patent-core` 321 文件 / 6,127 用例通过。

### 6.2 测试轮的 P1（去重后 11 条）

| ID | 文件:行 | 症状 | 关系 |
|---|---|---|---|
| W4R2-S1-01 | `workflow-helpers.ts:115-120` | 绝对工作根用 `join` 解析错误 + 四个工具只有 `response_diff` 有工具级拒绝用例 | P0-1 返工，已修 |
| W4R2-S1-02 | `patent-pdf-download-transfer.ts:99` | body 读取无期限；测试只覆盖「响应前挂起」 | 源码 W4R1-S3-05 的测试缺口 |
| W4R2-S1-03 | `merged-rule-assets.spec.ts:103-108` | P0-2 只钉检查式、不钉 `legalBasis` 文本 | 已补断言 |
| W4R2-S1-04 | `patent-pdf-download-channel.spec.ts:177-198` | 20 ms 激活窗口固定 sleep，CI 负载下可能偶发 | 待核，未复现 |
| W4R2-S2-02 | `figure-verification.spec.ts:41-46` | 净距判据不同源，测试完全未覆盖；v1 选项用例取默认值 | 源码 W4R1-S5-05 的测试缺口 |
| W4R2-S2-03 | `figure-evidence-check.spec.ts:202-221` | 空证据 `not_applicable` 被钉成期望，无交付门禁反例 | 源码 W4R1-S5-06 的测试缺口 |
| W4R2-S3-01 | `legal-gaps.spec.ts:261-278` | block 级全部未评估仍断言 `legal_gaps_passed === true` | 与源码 W4R1-S3-01 同条 |
| W4R2-S3-02 | `eligibility-atom.spec.ts:248-256` | `needs-review` 不写 pending，聚合门禁判 passed | **新发现** |
| W4R2-S3-03 | `tighten-atom.spec.ts:219-226` | 载体删除只记字符串、仍写出 `draft_tightened` | 与源码 W4R1-S3-11 同条 |
| W4R2-S4-01 | `figure-description.spec.ts:6-8` | 4 条断言把「本发明」缺陷钉成期望，修复会撞红 | 与源码 W4R1-S4-02 同条 |
| W4R2-S4-02 | `numeral-store.spec.ts:496-513` | 标号唯一性不变量完全缺失；夹具自己写了两个 `numeral:'10'` | 源码 W4R1-S4-01 的测试缺口 |
| W4R2-S4-03 | `numeral-store.spec.ts:515-521` | `reserved` 只对自动分配有测试，显式/preferred 绕过后无防线 | 源码 W4R1-S4-01 的测试缺口 |
| W4R2-S4-04 | `figure-hierarchy-check.spec.ts:49-52` | 用例名承诺「权利要求序号不参与」，实际靠节点过滤，误报无防线 | 源码 W4R1-S4-03 的测试缺口 |

### 6.3 测试轮横向模式

1. **已知生产缺陷无防线**：PDF 四条 P2（编造兜底原因、sha1 不校验、body 无期限、record/截图）全部没有测试；其中「兜底通道未返回该号」被 `transfer.spec.ts:54-55` 精确断言成期望。
2. **测试把 fail-open 钉成契约**：`legal_gaps_passed` 三处、`tighten` 载体、`figure-description`、`claim-figure-coverage` 空集通过、`evidence-check` 零对象。
3. **覆盖错觉**：`figure-hierarchy-check` 的顺序号用例、`wiring-composition` 的 40 名清单（实际 44）、`index.spec.ts` 的 route/化学恒真、`figure-verification` 的 v1 选项取默认值。
4. **真实 seam 执行良好**：`node-checks` 装 graphviz + Noto CJK，`node-cad-render` 装 FreeCAD/Inkscape 并跑 `verify-test-skips --require-zero`；三个 `*-real-render` 用真实子进程与几何断言，不是「有命令就跳过」。
5. **资源泄漏**：约 76 个 `Context` 只创建不 dispose；`figure-delivery` 无 `afterAll`；`figure-freecad-renderer` 每次 `tempDir()` 多建一个目录；被 `skipIf` 的 suite 工厂仍建临时目录。

## 7. P3 索引（74 条）

- S1（26 条）：`W4R1-S1-10`~`W4R1-S1-35`——损坏索引当退化、`index-store.save` 绕过锁、`omitUndefined` 吞 Date/Map、abort 后仍等满 backoff、`ir-metrics` 死导出、化学索引只写不读、`upstream-channel` 文档漂移、制品阶段映射两份、`wiring` 920 行职责集中、根入口 6 个工厂未导出、10 个错误码未 raise、配置无非正校验、提示预算硬编码、README 43/44 漂移、SVG 写路径可越界等。
- S2（6 条）：pack 清单描述漂移、软件域注释引已改号节、7 个工厂未从 `index.ts` 导出、`0.34` 表达 1/3、phase 中文顿号、`PR-CLM-002` 依据不可定位。
- S3（10 条）：模块级规则缓存无 owner、`spec-check` 参数不校验类型、9 个输出键无消费者、`legal_gaps_items` 无消费者且截断 8 条、report「全序」声明不成立、`response-ledger` 定级与注释相反、novelty 用中间阶段产物、`timeoutMs` 两套语义、`resolveRunner` 恒等包装、`tighten` 把数组当对象读。
- S4（19 条）：图号只查唯一不查连续、v1 序列化不校验、版本降级覆盖新表、浅拷贝污染缓存、死摘要、身份剥离残留映射行、多父后写覆盖、无引用记 `passed`、图型不符按计数推断、`office-profile` 文档矛盾、`plot` 网格 0.15 进 `thin`、面板手写「图中：」、体例目录坏文件连坐、chain 缺案级身份、空 bindings `covered:true`、无消费者的构建器、共享可变规则集、忽略存储返回 ref、`formatMm(NaN)`。
- S5（13 条）：`evidence-check` 零对象、`pos` 非有限数、段落正则不同源、决策节点无分支、失败留半成品、`initial` 占号不画、复用命中不复核几何、相对路径指令丢障碍、标注跳过只警告、`part_size_mm` 可省、wasm 实例缓存竞态、`JSON.parse as T`、DOT 续行（实测不成立，撤销）。

## 8. 跨槽线索

| ID | 文件:行 | 线索 |
|---|---|---|
| X-W4-01 | `tool/build-pdir-figure-artifact.ts:302`；`figure/artifact.ts:186-194` | v2 构造把 `deliveredSvgSha256` 预填为 `checkedSvgSha256`，`appendArtifactChain` 拒绝覆盖，`sheetSvgSha256` 无生产者——交付链无法记录真正的落版 SVG 哈希 |
| X-W4-02 | `figure/pdir-checks.ts:163-176` | `supportingEvidence` 的相对路径证据直接 `readFile`，未比对 `source.sha256` |
| X-W4-03 | `figure/annotation/render.ts:153`；`leader-line.ts:966` | `withSvgIdentity` 在元素已有 entity 时静默不改写，重复标注路径依赖此行为 |
| X-W4-04 | `wiring.ts:339-350` | `resolveRunner` 每次下载同步 spawn ego 探针并丢弃结果 |
| X-W4-05 | `spec-figure-marks.ts:302-391`；`check-patent-figure-consistency.ts:1-8` | 图号/标号一致性两套权威（文本侧 vs 分析侧），W5 定主 |
| X-W4-06 | `tool/patent-plan-task.ts`；`tool/patent-flexible-plan.ts` | 两套 HITL plan 状态机，W5 定权威 |

## 9. 待外部核实（不是代码缺陷）

1. 2026 版《专利审查指南》的施行日与 6 个 `staleSections` 的改号事实——**已外部核实（2026-12-18）**：局令第84号自 2026-01-01 施行，6 条改号/删除与 `guideline-changes-2026.yaml` 的 6 条 `renames`、索引的 6 条 `staleSections` 一致，无需改动；证据见 `reports/patent-quality-external-verification-2026-12-18.md`。
2. 司法解释文号「法释〔2001〕21 号」的外部原文——**已外部核实（2026-12-18）**：文号对应《最高人民法院关于审理专利纠纷案件适用法律问题的若干规定》（2001-07-01 施行），2001 年原文第十七条为等同条款，2020 年第三次修正后为第十三条；`current-law.yaml` 的现行依据与检查式一致，无需改动；见同一报告。
3. CNIPA 图纸的页边距 25/25/15/15、单幅是否必须编号、彩色附图条件、法定最小字高。
4. Graphviz 对 `\`+换行 续接属性名的词法——**已实测不成立**，`dot -Tsvg` 报 `syntax error near '\'`，W4R1-S5-07 撤销。
5. PatSnap 真实返回的 `number` 形态是否与 `normalizePatentNumber` 同规范。
6. `domains/legal` 是否服务于本仓之外的「法律模式」产品。
7. EVI-002「证据合法性」最贴切的民诉法条文。

## 10. 待裁决

1. **`legal_gaps_passed` 的两态语义**：当前 `legal_gaps.spec.ts:340-361` 明确钉住「block 级未评估不阻断」。若按交付口径要求「未评估不得显示通过」，需改聚合与账本两处。
2. **`caseId` 的威胁模型**：W4 修复只在配置 `workbenchCaseRoot` 时限制案号为单段目录名；未配置工作根时仍接受绝对/相对路径（与 Sati 兼容一致）。若要求无条件限制，需要产品/安全 owner 确认。
3. **`figure_analysis` 输入 schema 的窄化是否有意**：若有意，S1-05 改为文档修复而非放宽 schema。
