# W4-8e 回源与补强记录（patent-tools 非附图测试尾量）

- 日期：2026-12-16
- 分支：`fix/patent-w4-8d-8e-nonfigure`（基于 `fix/patent-w4-8b-tools-front`）
- 范围：`G-W5R2-U4`–`U7` 共 30 条（5 + 11 + 9 + 5）

## 结论

30/30 闭合：逐条回源后补齐边界、错误码、行为断言与夹具清理；U4–U7 中与 S7 同源的错误码/路径修复已在 W4-8d 落地，本批补充对应测试防线。

## 本次修复

### U4 工作流 / 图交付（5 条）

- **200 元素边界**：`figure-generate-tool.spec.ts` 补 200 元素通过（100 节点 + 100 边）与 201 元素转 `invalid_tool_input` 并指向 `panels` 的断言。
- **ENOENT 错误码**：`figure-render-plan.ts` 与 `figure-delivery.ts` 的读回失败包装为 `tool_execution_failed`（保留路径与原始原因），补引线标注读回与文档标题盖戳两条 ENOENT 用例。
- **v2 审批 fake 调用**：`figure-verify-tool.spec.ts` 的 v2 验收夹具内嵌 `semanticConfirmation` 与 `caseSemanticDigest`，并断言 verifier 请求收到预期确认；审批 fake 不再闲置。
- **Windows 路径断言**：`figure-vector-tool.spec.ts` 改用 `isAbsolute(payload.absolutePath)` 替代 `startsWith('/')`。
- **错误码口径统一**：`figure-generate-tool.spec.ts` 新增 `expectPatentRejection` 精确断言 code 与消息；`data-knowledge.spec.ts` 以 `codeOf` 断言检索/元数据/知识工具的精确错误码。

### U5 生成工具（11 条）

- **审批门 signal**：`approval-gate.spec.ts` 断言调用方 `AbortSignal` 透传到审批请求。
- **工作根正向对照**：`patent-flexible-plan.spec.ts` 断言 `workRoot` 下计划落盘与默认磁盘 store 读回。
- **checkpoint id**：`patent-workflow-run.spec.ts` 改为解析动态 checkpoint id，不再硬编码。
- **`autoConfirm` 恒真**：断言确认结果精确为 `['confirmed','confirmed']`。
- **完成状态断言**：修正漏写完成标记的 disclosure 夹具，novelty/inventiveness 与 disclosure 用例断言 `completed`，不再接受降级结果。
- **`searchCoverage`**：补搜索轮次与覆盖行为断言，不再只断 `ok`。
- **畸形字典**：`workbench-link-patent-case.spec.ts` 重命名并纠正原「畸形字典被当拒绝」用例，改为断言实际投影行为。
- **固定 tmpdir 清理**：`patent-flexible-plan.spec.ts` 改为唯一临时目录并清理。
- **`rule_gate` 失败路径**：`patent-workflow-run.spec.ts` 补失败规则门用例，断言 `status: 'fail'`、`verdict: 'needs_revision'` 与失败规则 id。
- **提示词路由**：prior-art/citation 路由用例断言实际规格关键词，不再只匹配通用子串。
- **工具参数与路由**：补 `approveStageIds` 透传、`approveStageGates` 下 graph 拒绝 `approveCheckpointId`、持续审批 gate 与后台跨 owner 冲突（与 W4-8d 源码同步）。

### U6 说明书 / 权项（9 条）

- **治疗方法无误杀反例**：`spec-chemical.spec.ts` 覆盖「制备/合成治疗用药物的方法」与 Swiss 型用途不误报。
- **并列图号与背景范围**：`spec-p0-rules.spec.ts` 增加并列图号共享描述反例；`validate-specification.spec.ts` 增加仅背景技术出现数值范围不误报。
- **实施方式正例**：`validate-specification.spec.ts` 验证「实施方式」计数正例并排除「具体实施方式」标题。
- **权项生产者与空数组**：`validate-specification.spec.ts` 以真实草拟权项派生 `claim_units`/`coverage_entries` 并断言矩阵命中；补 `claim_units: []` 分支用例。
- **错误码与 `setup_required`**：`data-knowledge.spec.ts` 对检索失败、元数据失败、无依赖的 `setup_required` 逐项断言精确 code。
- **limit 钳制**：`data-knowledge.spec.ts` 观测知识图谱 limit 钳制实际入参 `[10, 1]`。
- **`revisionTarget:false` 分支**：`legal-gaps.spec.ts` 显式构造 `revisionTarget: false` 覆盖过滤分支。

### U7 法律 / 数据 / 知识（5 条）

- **atom dispose 覆盖**：`registration-dispose.spec.ts` 的 `PACKAGE_ATOMS` 扩至 11 个，补 `tighten`、`figure-analysis`、`admissibility`。
- **`law-search` 错误码与 `level`**：`law-search.spec.ts` 断言 `setup_required` 与 `tool_execution_failed` 精确 code，并断言 `level` 仅对 `scope=law` 透传、guideline 不传入底层检索。
- **`domain_check` manual 与渲染**：`domain-check.spec.ts` 断言 manual 项使 `passed` 为 false，并补合成 `passed: true` 渲染断言。
- **`court` + `case` 与 `total`**：`data-tools.spec.ts` 断言拒绝 `doc_type=case` + `court`，并断言 Google/CNIPR 截断后 `total` 为实际返回条数。
- **数据工具补强**：补家族去重先于 limit、法律状态归一化与空批拒绝、CNIPR 合并保留元数据用例（与 W4-8d 源码同步）。

## 验证

- `pnpm exec vitest run packages/patent/patent-tools/tests packages/patent/patent-core/tests`：317 文件通过 / 2 跳过，6527 用例通过 / 6 跳过。
- 改动源码 21 文件 V8 覆盖率：语句/分支/函数/行均为 100%。
- `pnpm run typecheck`：5 gates passed。
- `pnpm run test:docs`：31 passed。
- `pnpm exec oxlint`（patent-core 证据文件、patent-tools src/tests）：0 warnings / 0 errors（490 文件）。
- `pnpm run duplication`：0 clones。
- `git diff --check`：通过。

## 审阅修复补记（2026-12-16）

- 门禁复跑发现工具目录与快照侧车未随工具描述同步，已重新生成 `docs/tool-catalog.md`/`.zh.md`、刷新 `patent-oa-response` 工具 schema 侧车与 `patent-disclosure-quality` 快照。
- 新增 `figure-io-errors.spec.ts`，覆盖引线标注与文档标题写回失败的类型化 `tool_execution_failed`。
- 补充 graph 审批拒绝/不可用中断提示、`flexible_plan` 活审批门与拒绝自报放行、跨工具实例后台隔离等测试。
- 再次验证结果见 `reports/patent-quality-w4-8d-recheck.md` 的审阅修复补记。
