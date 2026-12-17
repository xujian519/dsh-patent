# W4-8c 回源与修复记录（patent-tools 前半测试质量）

- 日期：2026-12-16
- 分支：`fix/patent-w4-8b-tools-front`（叠加 W4-8b 未提交改动）
- 范围：`G-W4R2-T1`–`T4` 共 41 条（12 + 8 + 9 + 12）

## 结论

41/41 闭合：T1、T2、T3 的既有防线回源确认，本次修复并补强 claim-figure-coverage 空集、index.spec 路由/化学恒真断言与 hierarchy 顺序号防线；T4 补齐测试 Context 与临时目录清理。

## 本次修复

- **T2 claim-figure-coverage 空集**：`checkClaimFigureCoverage` 对空 `bindings` 不再返回 `covered: true`，改为 `covered: false` 且摘要为「未提供任何权利要求技术特征，无法核对图面覆盖。」；工具层仍以 `invalid_tool_input` 拒绝空 `bindings`。`claim-figure-coverage.spec.ts` 同步断言。
- **T3 index.spec 恒真断言与工具清单**：
  - `uses the Config imageModel override for the figure route` 改为注入假 `llm` 与附件服务并真实调用 `analyze_patent_figure`，断言模型流收到 `img-p/img-m`；路由回落后用例会变红。
  - `resolves Config.chemistryIndexFile ...` 改为在其余四个输出路径均为绝对路径、仅 `chemistryIndexFile` 为相对值时移除工作区根，断言加载失败并点名 `chemistryIndexFile`；忽略该配置键会让用例变红。
  - `wiring-composition.spec.ts` 改为精确断言无知识服务时的 43 个工具集合；`registration.spec.ts` 标明 43 个常驻工具并断言精确集合，`wiring-composition.spec.ts` 另断言挂载 `patentKnowledge` 后加入 `patent_case_anchors` 共 44 个工具。
- **T3 figure-hierarchy 顺序号**：保留层级误报用例，并直接断言 `attributionCandidates` 在「权利要求1或2」与同形声明节点下不生成归属候选（去掉前缀过滤会出现矛盾归属）。
- **T4 测试资源清理**：
  - 新增 `tests/context-lifecycle.ts`，37 个测试文件统一登记根 `Context` 并在 `afterEach` 释放；自行管理 `Context` 的 5 个文件（`filing-artifact-acceptance`、`filing-evidence-composition`、`loader-composition`、`wiring-composition`、`patent-pdf-download-channel`）确认全部释放，其中 `wiring-composition` 的清理回调改为返回 Promise 以便等待、PDF 通道用例用 `finally` 释放。
  - `figure-delivery.spec.ts` 增加 `afterAll` 删除 `beforeAll` 创建的临时目录。
  - `figure-freecad-renderer.spec.ts` 跟踪 `tempDir()` 创建的全部目录（含 `spec()` 默认 `outputDir` 与 `fakeFreecad()`）并在 `afterEach` 清理。
  - `figure-graphviz-real-render.spec.ts` 与 `figure-freecad-real-render.spec.ts` 把顶层/套件工厂里的 `mkdtempSync` 移入 `beforeAll`，`afterAll` 按存在清理；`skipIf` 跳过时不再创建目录。Inkscape 套件已按需创建并登记清理。

## 回源确认（既有防线）

- **T1 已知缺陷零防线**：PatSnap 通道不可用不编造「未返回该号」而抛通道不可用（`patent-pdf-download-fallback.spec.ts`、`patent-pdf-download.spec.ts`）；MANIFEST 续传同时校验 size 与 sha1（`patent-pdf-download.spec.ts`）；响应体读取受期限与调用方取消约束（`patent-pdf-download-transfer.spec.ts`）；`record=true` 经 HTTP 通道无截图有告警（`patent-pdf-download.spec.ts`）；截图位于专利页导航之后、PDF 导航之前（`patent-pdf-download-ego.spec.ts`，W4-8b 补）。`transfer.spec` 的「兜底通道未返回该号」断言覆盖 resolver 确实未返回条目的防御分支，与生产通道不可用抛错路径分离。
- **T2 fail-open 钉成契约**：`legal_gaps_passed` 对 block 级未评估、缺源与 `needs-review` 判 false（`legal-gaps.spec.ts`）；`tighten` 删载体不写 `draft_tightened`（`tighten-atom.spec.ts`）；`figure-description` 不再固化「本发明实施例」缺陷（`figure-description.spec.ts`）；`evidence-check` 零对象为 `not_assessed`（`figure-evidence-check.spec.ts`、`figure-verify-tool.spec.ts`、`patent-filing/tests/figure-evidence.spec.ts`，W4-8b）；`eligibility` 的 `needs-review` 由 `legal-gaps` 的 `notAssessed` 消费（`eligibility-atom.spec.ts`、`legal-gaps.spec.ts`）。
- **T3 覆盖错觉**：`registration.spec.ts` 精确断言无知识服务时的 43 个常驻工具，`wiring-composition.spec.ts` 同时断言挂载 `patentKnowledge` 后的 44 工具集合；`numeral-store.spec.ts` 覆盖显式/preferred 占用 `reserved` 与跨部件标号唯一性；`figure-verification.spec.ts` 按 artifact 记录的 0 mm 净距重算 v1 render check（忽略记录值改用默认 1.5 mm 会失败），选项默认值与 malformed 选项用例齐备。

## 验证

- `pnpm exec vitest run packages/patent/patent-tools/tests`：194 文件通过 / 2 跳过，4121 用例通过 / 6 跳过。
- 聚焦验证：`claim-figure-coverage.spec.ts`、`figure-hierarchy-check.spec.ts`、`index.spec.ts`、`figure-delivery.spec.ts`、`figure-freecad-renderer.spec.ts`、`figure-graphviz-real-render.spec.ts`、`figure-freecad-real-render.spec.ts`、`data-knowledge.spec.ts` 共 8 文件 / 174 用例通过。
- `pnpm run typecheck`：5 gates passed。
- `pnpm run test:docs`：31 passed（含 tech debt counters）。
- `pnpm exec oxlint packages/patent/patent-tools/tests packages/patent/patent-tools/src/figure/claim-figure-coverage.ts`：0 warnings / 0 errors。
- `claim-figure-coverage.ts` 覆盖率：语句/分支/函数/行 100%。
- `git diff --check`：通过。
