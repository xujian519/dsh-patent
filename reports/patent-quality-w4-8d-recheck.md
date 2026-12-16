# W4-8d 回源与修复记录（patent-tools 非附图源码尾量）

- 日期：2026-12-16
- 分支：`fix/patent-w4-8d-8e-nonfigure`（基于 `fix/patent-w4-8b-tools-front`）
- 范围：`G-W5R1-S4`、`G-W5R1-S6`、`G-W5R1-S7` 共 32 条（11 + 11 + 10）

## 结论

32/32 闭合：S4、S6、S7 逐条回源，既有防线 10 条确认，其余本次修复并补齐测试；工具描述与 README 同步更新。

## 本次修复

### S4 工作流与图交付（11 条）

- **graph 审批门与放行参数**：`executeGraphRun` 在 `approveStageGates` 开启且存在 live approval 目标时改用 `withLiveApprovalGate`（与 manifest 路径共用）；`approveStageGates` 开启时 graph 传入 `approveCheckpointId` 以 `invalid_tool_input` 拒绝，关闭时才接受。测试覆盖 graph 审批门 signal 转交、动态 checkpoint id、规则门失败与 `approveCheckpointId` 拒绝。
- **flexible-plan 放行入口与工作根**：新增 `approveStageIds` 入参与 schema，`run` 时透传为 `approvalGrants`；默认计划存储经 `defaultPlanStore → resolveWorkflowRunsDir` 使用 `workRoot`。测试断言 `approveStageIds` 透传、默认磁盘 store 读回与 `workRoot` 下落盘路径。
- **路径限制同源**：`verify-patent-figure` 的 `writeAcceptanceRecord` 删去自写宽限分支，统一改用共享 `resolveCaseDir`。
- **完整摘要审批**：`record-figure-review` 审批问题由 12 位短摘要改为内嵌完整 64 位摘要，测试逐字段断言。
- **跨 owner 后台唯一性**：`patent-workflow-run` 新增模块级 `liveBackgroundRuns`（以解析后的案卷目录 + manifest id 为键），在 `jobs.list(owner)` 与 live map 两处拦截同案同清单后台运行，运行 `finally` 清理；补跨 owner 冲突测试。
- **workbench 案卷根限制与否定词**：`workbench-link-patent-case` 的 `caseNumber` 拒绝绝对路径与盘符形式，`caseRoot` 经 `resolve` 后由共享 `resolveConfinedPath` 限制目录；`parseMatterLogStages` 新增 `hasUnnegated`，忽略「未完成」「尚未通过」等否定表述。测试覆盖非法案号、符号链接逃逸（非 win32）与否定词解析。
- **附图标注工作区限制与计数**：`add-patent-figure-references` 新增可选 `workspaceRoot` 依赖并由 `wiring.ts` 传入，`svg_path` 经 `resolveConfinedPath` 限制在工作区根内；`numReferences` 改为请求参考数，family 补全的参考只计入 `annotatedReferences`。`wiring-composition.spec.ts` 断言部署工作区根透传。
- **最长标号匹配**：回源确认 `longestReferenceMatch` 已按最长标号优先，消除子串错号。

### S6 说明书与权项（11 条）

- **实施例计数与编号**：`validate-specification` 的实施例计数同时识别「实施方式」并用负向后顾排除「具体实施方式」；`spec-chemical` 的 `EMBODIMENT` 改为标题/定义形式（行首或句界后的 `实施例N：`），交叉引用「如实施例1所述」不再算重复实施例。测试覆盖实施方式正例、具体实施方式排除与交叉引用。
- **化学百分比范围**：`PERCENTAGE` 的范围分隔符补入 en dash 与 em dash（`[-–—~～至到]`）。
- **附图说明 NFKC**：`drawingListedMarks` 在匹配前对附图说明做 NFKC 归一，与识图结果及标号表半角口径一致；补全角标号用例。
- **覆盖矩阵权项总数**：`spec-claim-coverage` 改用 `claim_units` 中的最大权项编号作为总数；未提供时为 `undefined`、空数组为 `0`。测试覆盖最大编号约束与空数组分支。
- **占位符 deny-list**：`PLACEHOLDER_MARKERS` 扩至 11 项（补「待完善/待填写/待撰写/此处填写/此处补充/FIXME/XXX」），测试逐项断言。
- **未评估项**：`notAssessedItems` 在 `enablement_report` / `claim_breadth_report` 缺失或空白时分别列出 `enablement` 与 `claim-support-breadth`。
- **既有防线回源**：`knownFigureNumbers` 已合并附图说明与识图结果；`mentionedAsToken` 已做 NFKC 归一与边界判断（「第1步」「10℃」不误认）；`claim_units` / `coverage_entries` / `numeral_table` 已由 `claim-inputs.ts` / `spec-check.ts` 生产；发明名称模板已剥离重复「一种」前缀。

### S7 法律、数据与知识工具（10 条）

- **`evaluate_evidence.language` 接入**：`EvidenceExternalInputs` 新增 `language?: string`，`conditions.ts` 对 `evidence_translated` 做三态判断——`translated === true` 或语言为中文视为已译；`translated === false` 或非中文语言判失败；两者均缺/空白保持待定；工具层转发 `args.language`。测试覆盖中文原件、外文原件失败、空白待定与非中文语言。
- **检索 `total` 语义**：`patent_search` 的 CNIPR 分支 `total` 改为截断后的 `servedHits.length`，Google 分支改为 `hits.length`，与其他检索工具一致，并补截断后总数断言。
- **`court` + `case` 组合**：`patent_case_search` 在 `doc_type=case` 与非空 `court` 同时出现时以 `invalid_tool_input` 拒绝，描述同步说明。
- **`level` 作用域**：`law_search` 仅 `scope=law` 时透传 `level`，`guideline` 忽略，search 与 `searchStrategy` 同口径。
- **错误码区分**：`law_search` / `patent_case_search` 检索执行异常改为 `tool_execution_failed`，缺失端口或库路径不存在仍为 `setup_required`，并保留 `KnowledgeDbVersionError`；测试精确断言错误码与消息。
- **法律状态号码归一与合并**：`patent_legal_status` 先经 `normalizePatentNumber` 归一、过滤空项，空批以 `invalid_tool_input` 拒绝，再按归一后号码截断 20；CNIPR 重查改为 `mergeCniprLegalStatus`，保留首通道元数据并清除 error，只替换 `status` / `events` / `channel`，匹配也按归一号码。
- **`domain_check.passed`**：`passed` 仅在无 error 且清单无 `manual` 项时为 `true`，描述同步；测试覆盖 manual 使 `passed` 为 false 与通过渲染分支。
- **既有防线回源**：家族去重已先于 `limit` 截断；空 `patents: []` 在归一后同样拒绝（本次补断言）。

## 回源确认（既有防线）

- S4：`longestReferenceMatch` 最长标号匹配、flexible-plan 默认工作根、`verify-patent-figure` 归档/读取路径共享实现。
- S6：`knownFigureNumbers` 合并、`mentionedAsToken` 边界与 NFKC、三个 state 键生产者、发明名称重复前缀剥离。
- S7：检索家族去重先于截断、`patents: []` 失败语义、`setup_required` 与版本错误的既有区分。

## 验证

- `pnpm exec vitest run packages/patent/patent-tools/tests packages/patent/patent-core/tests`：317 文件通过 / 2 跳过，6527 用例通过 / 6 跳过。
- 改动源码 21 文件（`conditions.ts`、`wiring.ts`、`figure-text.ts` 及 18 个工具文件）V8 覆盖率：语句/分支/函数/行均为 100%。
- `pnpm run typecheck`：5 gates passed。
- `pnpm run test:docs`：31 passed。
- `pnpm exec oxlint`（patent-core 证据文件、patent-tools src/tests）：0 warnings / 0 errors（490 文件）。
- `pnpm run duplication`：0 clones。
- `git diff --check`：通过。

## 审阅修复补记（2026-12-16）

审阅发现后补充修复：

- 后台运行唯一性状态移入 `createPatentWorkflowRunTool` 实例闭包，跨会话冲突文案不再建议读取其他会话无法访问的 job；补工具实例隔离测试。
- graph 审批门中断提示按 `approveStageGates` 生成：开启时提示重新前台运行或使用 `resumeCheckpointId`，不再指向被拒绝的 `approveCheckpointId`；审批服务不可用文案同步修正。
- `flexible_plan` 接入 `approveStageGates` 与审批服务惰性查询闭包，开启时拒绝 `approveStageIds` 并复用 live approval gate；wiring 与测试同步。
- `validate_specification` 未评估原因改为领域表述并同步 README；证据中文语言判断收敛到共享 `isChineseEvidenceLanguage`，EVI-011 守卫复用。
- 化学实施例标题同时支持行首无冒号标题（`## 实施例 2`、`实施方式三`），保留交叉引用排除。
- 图渲染写回失败包装为 `tool_execution_failed`，`v8 ignore` 仅保留不可达不变量分支并补写回失败测试；删除 `CniprSearchAttempt.total` 死字段。
- 重新生成 `docs/tool-catalog.md`/`.zh.md`，刷新 `patent-oa-response` 工具 schema 侧车与 `patent-disclosure-quality` 快照。

再次验证：`patent-tools`/`patent-core`/`patent-rule` 全量测试 346 文件 / 7151 用例通过；改动源码 V8 覆盖率 100%；`typecheck`、`test:docs`、`verify-tool-catalog`、`verify-tech-debt-counters`、`verify-patent-core-exports`、`verify-export-jsdoc`、`oxlint`、`duplication` 通过；全部 15 个 `patent-*` headless 快照回放通过。
