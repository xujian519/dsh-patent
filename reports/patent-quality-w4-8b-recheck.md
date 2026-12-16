# W4-8b 回源与修复记录（patent-tools 前半）

- 日期：2026-12-16
- 分支：`fix/patent-w4-8b-tools-front`
- 范围：`G-W4R1-T1`–`T8` 共 36 条

## 结论

36/36 闭合：既有修复 30 条在本次回源确认，产品裁决回源 1 条，另 5 条本次修复并补测试。

## 本次修复（5 条）与裁决回源（1 条）

- **T2 wiring 可选服务晚绑定**：`attachments` 在 `analyze_patent_figure` 调用时解析；`patentKnowledge` 的检索/语料/wiki/kg 依赖改为 getter，在每次调用时读取当前服务；`patent_case_anchors` 通过 `ctx.inject(['patentKnowledge'])` 注册；`subprocess` 派生的图渲染/导出/剖切/文字转路径端口改为调用时解析；`llm` 模型端口与附图路由/能力解析器改为调用时解析，`imageModel` 半配置仍在加载期失败。新增晚挂载回归测试。
- **T4 截图对象**：`buildDownloadScript` 的 `record=true` 截图移到跳转 PDF 之前，拍的是 Google Patents 专利页；测试断言截图位于专利页导航之后、PDF 导航之前。
- **T5 v1 摘要组合**：`buildLegacyDrawingArtifact` 不再内联重算 `artifactDigest` 字段表，改为构造带占位摘要的草稿后复用 `recomputeLegacyArtifactDigest`。
- **T1 evidence-check 零对象（产品裁决回源）**：按 `reports/patent-quality-figure-p2-audit.md` 的 2026-12-10 产品裁决，整案无可举证对象时 `evidence-check` 保持 `not_applicable`，交付门禁放行；`not_assessed` 仍拒绝。恢复 `figure-evidence-check`、`figure-verify-tool` 与 `patent-filing/tests/figure-evidence.spec.ts` 的阻断/放行双侧门禁用例。
- 测试防线：新增/更新 `wiring-composition.spec.ts`、`figure-evidence-check.spec.ts`、`figure-verify-tool.spec.ts`、`figure-evidence.spec.ts`、`patent-pdf-download-ego.spec.ts`。

## 既有修复回源（30 条）

- **T1**：`filing-form-audit` 已传 `patent_type`；`legal_gaps_passed` 已将 block 级未评估判为失败。
- **T2**：空字符串输出路径按缺省处理；裸案号经共享 `lookupCaseRoot`/`resolveCaseDir` 收敛；`registerPackageAtoms` 以 Cordis effect 撤销。
- **T3**：`FIGURE_ANALYSIS_INPUT_SCHEMA` 与 `analyze_patent_figure` 输出对齐；`MARK_COMPONENT_SCHEMA` 字段名统一；附图索引校验嵌套元素。
- **T4**：PatSnap 通道不可用时报通道级 warning；MANIFEST 续传校验 sha1；`networkFetch` 超时已覆盖 body（W4-8a）；`record=true` 的 HTTP 路径 warning 已存在；ego 探针已移除。
- **T5**：结构线稿复用键含 `rotate_deg`/`figure_count`；`style.types` 校验规范图型 id；`svg-viewport` 属性正则不命中 `stroke-width` 且支持单引号。
- **T6**：标号按最长匹配；布局按规模分档；FreeCAD 临时名随机化；写盘与复核净距同源；括号剥离保留 `(RS485)` 等名称内括注。
- **T7**：判例/决定来源与法条依据已在批次 9–21 对齐；`X-REF-003` 依据相关；override 理由与 `citation-exemptions` 审批/有效期门禁落地；侵权时效引专利法第 74 条；图号/标号口径统一。
- **T8**：`response_ledger` 必需源缺失不通过；`legal-gaps` 用结构化 pending 键而非中文子串；`tighten` 删载体降级；review 附图映射覆盖全部渲染/交付检查；`rejection_decision_delivery_date` 命名与电子送达口径已落地；发明名称超长只告警不替换。

## 验证

- `pnpm exec vitest run packages/patent/patent-tools/tests`：194 文件通过 / 2 跳过，4121 用例通过 / 6 跳过。
- 覆盖率：`wiring.ts`、`figure/evidence/check.ts`、`tool/patent-pdf-download-ego.ts` 语句/分支/函数/行 100%。
- `pnpm exec vitest run packages/patent/patent-tools/tests/wiring-composition.spec.ts packages/patent/patent-tools/tests/figure-evidence-check.spec.ts packages/patent/patent-tools/tests/figure-verify-tool.spec.ts packages/patent/patent-tools/tests/patent-pdf-download-ego.spec.ts packages/patent/patent-filing/tests/figure-evidence.spec.ts`：5 文件 / 140 用例通过。
- `pnpm run typecheck`：5 gates passed。
- `pnpm run test:docs`：31 passed（含 tech debt counters）；`git diff --check`：通过。
