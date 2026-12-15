# W4-5b 回源与修复记录：文书、交付与测试防线

- 日期：2026-12-15
- 分支：`fix/patent-w4-5b-document-tests`（基于 W4-5a 分支 `fix/patent-w4-5a-rule-assets`）
- 范围：`reports/patent-quality-wave4-plan.md` 顺序 8 的 W4-5b：第 28 批「文书与规则资产」余量 23 条，即 `S3-003`..`S3-012`（10 条）与测试质量组 `G-W3R2-T1`（7 个子项）、`G-W3R2-T4`（4 个子项）、`G-W3R2-T5`（2 个子项）。
- 口径：23 条全部闭合。其中 `S3-004`、`T1-1`、`T1-2`、`T1-3`、`T1-6` 与 `T4-3`（rule-pack 零规则部分）共 6 个子项在当前树已修复，本批仅回源确认并补足验证口径；其余 17 条本次修复源码、模板、测试与文档。

## 1. patent-document 文书渲染与工具契约（S3-003..S3-012，10 条，全部 fixed）

| ID | 现状与证据 |
|---|---|
| S3-003 | fixed：`right-evaluation-report` 与 `search-report-form` 的 `.page` 由 `min-height: 297mm` 改为固定 `height: 297mm; overflow: hidden`，`.page-body` 补 `min-height: 0; overflow: hidden`（`template.html` 与 `example.html` 同步，仅 CSS 4 行差异）；`renderPatentDocument.ts` 新增 `countTemplatePages` 统计表单模板 `.page` 外壳，与盖章得到的 PDF 页数不一致时推送「模板页数（X）与 PDF 页数（Y）不一致」warning；`patent-document/README*.md` 同步。测试：`render-patent-document.spec.ts` 新增多页表单保留全部页并回填页脚（`keeps every page of a multi-page form template and backfills all footer page numbers`）与页数不一致告警（`warns when the form template page shells and the PDF page count disagree`）两用例。 |
| S3-004 | fixed（回源确认，W4-5a 已修）：`document/draftSchema/generic.ts` 的 OA 篇幅配额统一由 `@deepseek-ai/dsh-patent-core` 的 `OA_RESPONSE_DRAFT_BUDGET` 推导，不再与 patent-workflow 双写常量；`draft-schema-conformance.spec.ts` 已改为独立冻结字面量 `OA_RESPONSE_EXPECTED_QUOTAS` 对照，不再同源自比较。本批不改代码。 |
| S3-005 | fixed：`brandInjector.ts` 的 `loadBrandFromPath` 对 `documents.patent` 未知键用 `Object.hasOwn` 校验并抛 `DocumentRenderError`（消息列出可用键），`buildBrandStyle` 对未知键同样抛错（原静默跳过），空串/纯空白值仍跳过；`types.ts` 的 `DocumentBrand` 契约注释同步。测试：`brand-injector.spec.ts` 更新 `skips blank values and rejects unknown keys` 并新增 `skips an own key whose value is undefined`。 |
| S3-006 | fixed：`tool/verify-deliverable.ts` 新增可选 `compliance_scope`（`external-filing` 缺省 / `internal-record`）；新增 `isHtmlPath` 识别 `.html`/`.htm`（忽略大小写），rendered 存在且为 HTML 时读文件执行 `checkDocumentCompliance(html, scope)`，每条发现生成 `document_compliance` error 违规；`requirements[].satisfied` 改名 `evidence_complete`（核对表标签由「满足/未满足」改为「证据齐备/证据不齐」，文案）、`VerifyDeliverableOutput.manifest` 注释改为「逐项记录交付版、附图、渲染件与证据，案卷主路径只参与比对不重复登记」，工具描述、参数与输出 schema 同步。测试：`verify-deliverable.spec.ts` 新增默认 HTML 内部工作记录检查、`.htm` 大小写、`internal-record` 跳过与「没有证据的要求报错并按证据不齐处理」等用例；`docs/tool-catalog*.md`、`patent-document/README*.md` 与 `snapshots/session/patent-oa-response/tool-schemas.expected.json` 同步。 |
| S3-007 | fixed：`patent-document/tsconfig.json` 的 project references 补 `../../util/value`、`../../util/error`、`../../util/values` 三条。 |
| S3-008 | fixed：`templateDraft.ts` 的 choice 注入用 `new Set(selected)` 去重后再逐项匹配模板选项，重复选项不再被误报为「模板缺少选项槽」。测试：`template-draft-converter.spec.ts` 新增「重复的 choice 选项去重后只勾选一次，不误报模板缺选项」。 |
| S3-009 | fixed：`templateDraft.ts` 抽出 `slotOpenTagRe` 与 `hasSlotOpenTag`，`injectTextSlot` 在模板没有该 `data-slot` 开标签时抛 `DocumentRenderError`（`模板缺少文本槽位 data-slot="..."`）；开标签存在但缺闭合标签仍按模板损坏安全跳过。测试：`template-draft-converter.spec.ts` 新增「缺失 text 槽位时报错，而不是静默丢弃字段值」。 |
| S3-010 | fixed：`paragraphNumbering.ts` 的 `applyParagraphNumbering` 返回值新增 `declarations`，统计声明属性在文档中的全部出现次数（含嵌套、形态非法与未配对）；`renderPatentDocument.ts` 在 `declarations > 0 && numbered === 0` 时推送「段落编号未生效」warning。测试：`paragraph-numbering.spec.ts` 更新返回值断言，`render-patent-document.spec.ts` 新增声明未生效告警与正常编号两用例。 |
| S3-011 | fixed：`templateResolver.ts` 的 `TemplateManifest` 字段改为只读，`parseTemplateManifest` 返回 `Object.freeze` 的对象与冻结数组，模块级缓存实例不可再被调用方修改。测试：`template-resolver-edge.spec.ts` 新增 `freezes the cached manifest and its lists so callers cannot mutate shared state`。 |
| S3-012 | fixed：`types.ts` 的 `DocumentRenderInput.draft` JSDoc、`tool/render-patent-document.ts` 的 `DESCRIPTION` 与 draft 参数描述补充「figureFiles 只用于校验附图说明条数与摘要附图号，不嵌入渲染件」；`patent-document/README*.md`、`docs/tool-catalog*.md` 与 `snapshots/session/patent-oa-response/tool-schemas.expected.json` 同步。 |

## 2. G-W3R2-T1：已知缺陷零防线（7 子项，全部 fixed）

| 子项 | 现状与证据 |
|---|---|
| T1-1 空续页 | fixed（回源确认，树上已修）：`templateDraft.ts` 的 `foldEmptySlotPages` 按草案内容折叠空的可选续页；`template-draft-converter.spec.ts` 已有「草案不给续页槽位时整页移除，不交付空白页」「草案给出续页槽位时保留该页并剥离属性」等用例覆盖。本批不改代码。 |
| T1-2 表单双页码恒真 marker | fixed：回源确认原 `'第 '` 恒真 marker 已不在当前树（`draft-schema-conformance.spec.ts` 现为模板机械提取与独立配额期望）；本批在 `render-patent-document.spec.ts` 新增多页表单页脚回填用例（断言 4 页页码与总页数、PDF 字节与伪 Chrome 写出完全一致即不额外盖章）与页数不一致告警用例，使表单不盖 `N/M`、逐页页脚回填有实效判据。 |
| T1-3 citator supersededBy fail-open | fixed（回源确认，W4-5a LAW-01 已修）：`citator.ts` 的 `decideSectionValidity` 与 `verify.ts` 共用 `isSuccessorTranscribed`，声明后继版本但 `versions` 未转录该版本时 fail-closed 返回 `unverified`；`citator.spec.ts` 已有 `versions` 为空与不匹配两用例。本批不改代码。 |
| T1-4 docx-media 解压上限 | fixed：`docx-media.ts` 新增 `MAX_DOCX_ENTRIES = 2048`、`MAX_DOCX_ENTRY_BYTES = 8 MiB`、`MAX_DOCX_TOTAL_BYTES = 64 MiB`，`unzipSync` 的 `filter` 累计条目数、单条原大小与总解压大小，超限记录说明并拒绝条目，解压结束后抛 `PatentFilingError`（`filing_docx_unreadable`，消息含具体超限项）；抽 `limitProblem` 保持分支可测。测试：`docx-media.spec.ts` 新增单条超限、条目数超限与总大小超限三用例。 |
| T1-5 generatedBy.tool 与非原子写 | fixed：`delivery-manifest.ts` 的 `writeFigureDeliveryManifest` 改用 `@deepseek-ai/dsh-atomic-write` 的 `writeFileAtomic(path, text, { mode: 0o644 })`；`parseGeneratedBy` 校验 `tool === 'build_patent_filing'`，缺 tool 或其他工具名一律报错，不再用常量顶替读到的值；`patent-filing/package.json` 新增 `@deepseek-ai/dsh-atomic-write` 依赖并补 `tsconfig.json` reference。测试：`delivery-manifest.spec.ts` 新增缺 tool 与未知 tool 两用例；新增 `delivery-manifest-atomic.spec.ts` 以 mock 断言原子写调用路径、canonical 正文与 `mode: 0o644`。 |
| T1-6 patent-cache 共享 in-flight 取消 | fixed（回源确认，树上已修）：`patent-cache.ts` 的共享 in-flight 加载让每个等待方保留自己的取消，首个调用方取消只结束自身等待，最后一个等待方取消才 abort 底层请求；`patent-cache.spec.ts` 已有 `keeps a joined caller alive when the caller that started the load cancels`、`aborts the shared request once its last waiter cancels` 与已取消调用方不发起加载等用例。本批不改代码。 |
| T1-7 KgStore 运行期 FTS 降级 | fixed：`kg-store.ts` 新增 `ftsDegraded` 标志与 `ftsQuery()`；运行期 FTS5 语句抛错（索引被删或损坏）时置降级、`ftsMode()` 返回 `none`，`searchByKeyword`、`searchNodesForTerms` 的 phrase、trigram 整句与 OR 多词分支统一回退 LIKE 且不再反复访问坏索引。测试：`kg-store.spec.ts` 新增 phrase、OR 整句与 OR 词项三个运行期索引消失降级用例。 |

## 3. G-W3R2-T4 / T5：弱判据固化与并发资源（6 子项，全部 fixed）

| 子项 | 现状与证据 |
|---|---|
| T4-1 verify-deliverable「文件存在即满足」 | fixed：与 S3-006 同一改动——`requirements[].satisfied` 改为 `evidence_complete` 并明确只核对至少给出一份证据且每个证据文件存在，不判断语义满足；无证据文案改为「按证据不齐处理」；`verify-deliverable.spec.ts` 更新断言并为 HTML 渲染件补文书合规违规用例。 |
| T4-2 output-gate 零规则放行 | fixed：`RuleOutputGate` 构造时校验 `ruleSet.rules.length === 0` 并抛 Error（带 plain-error 行内注释，提示空规则集不得静默放行输出）；`output-gate.spec.ts` 将原「零规则集仍放行」用例改为 `empty rule set → constructor rejects instead of silently passing all output`。 |
| T4-3 rule-pack 零规则放行 | fixed（回源确认，W4-5a PR-04 已修）：`rule-pack.ts` 在 base 缺失或没有可加载规则文件时抛错，`index.ts` 对未知检查类型、空族与空选择抛错，不再注册零规则门禁；`rule-pack.spec.ts` 与 `structural-gate.spec.ts` 已有失败用例。本批不改代码。 |
| T4-4 patent-cache maxEntries:0 仍缓存 | fixed：`AsyncResultCache` 构造器校验 `Number.isSafeInteger(maxEntries) && maxEntries >= 1`，否则抛带 plain-error 行内注释的 `RangeError`；`set` 淘汰循环改为 `this.map.delete(this.map.keys().next().value as string)`（去掉原 `v8 ignore` 与不可达 undefined 分支，`verify-tech-debt-counters` 计数保持不变）。测试：`patent-cache.spec.ts` 将 `maxEntries: 0` 固化用例替换为 0、-1、1.5、NaN、Infinity 构造拒绝，并新增容量 1 淘汰回源用例。 |
| T5-1 template-resolver 资产改名窗口 | fixed：`template-resolver.spec.ts` 删除把受版本管理模板 HTML `renameSync` 改名再改回的并发窗口用例（不可稳定复现，中断会遗留 `.bak`）；缺失 HTML 分支由 `template-resolver-edge.spec.ts` 的隔离文件系统用例 `reports a template whose HTML file is missing` 覆盖。 |
| T5-2 figureless-filing 顶层 mkdtemp 与 skipIf 清理 | fixed：`figureless-filing-real-engine.e2e.ts` 把 `mkdtempSync` 从模块顶层移入 `describe` 内的 `beforeAll`，`afterAll` 保持清理，`describe.skipIf` 跳过时不再创建临时目录。 |

## 4. 本批修改范围

- 源码：`patent-document`（`brandInjector.ts`、`draftConverter/templateDraft.ts`、`paragraphNumbering.ts`、`renderPatentDocument.ts`、`templateResolver.ts`、`types.ts`、`tool/render-patent-document.ts`、`tool/verify-deliverable.ts`）、`patent-filing`（`delivery-manifest.ts`、`docx-media.ts`）、`patent-data`（`patent-cache.ts`、`types.ts`）、`patent-knowledge`（`kg-store.ts`）、`patent-rule`（`output-gate.ts`）及对应测试；新增 `patent-filing/tests/delivery-manifest-atomic.spec.ts`。
- 模板：`right-evaluation-report` 与 `search-report-form` 的 `assets/template.html` 与 `example.html`（`.page` 固定高度与溢出隐藏 CSS）。
- 依赖与类型配置：`patent-filing/package.json`、`patent-filing/tsconfig.json`、`patent-document/tsconfig.json`、`pnpm-lock.yaml`。
- 文档/目录/快照：`patent-document/README*.md`、`docs/tool-catalog*.md`、重录的 `patent-document/README.i18n.yaml`、`docs/tool-catalog.i18n.yaml`、`snapshots/session/patent-oa-response/tool-schemas.expected.json`。
- 报告与台账：新增 `reports/patent-quality-w4-5b-recheck.md` 并更新 `reports/patent-quality-p2-register.md`（S3 条目、`G-W3R2-T1/T4/T5` 组、§6 第 28 批备注与 §8 统计）。

## 5. 验证

- `pnpm run typecheck`：5 gates passed。
- 改动文件覆盖率：按包组合运行相关测试（含 `patent-document/tests` 全量与 `patent-filing`、`patent-knowledge`、`patent-rule`、`patent-data` 相关用例）559 用例通过；再对 `patent-filing` 与 `patent-rule` 全量目录运行 46 文件 / 893 用例通过，`delivery-manifest.ts` 与 `output-gate.ts` 补齐至 100%。`docx-media.ts` 抽 `limitProblem` 后单独复跑 `docx-media.spec.ts`：6 用例通过，语句/分支/函数/行覆盖率 100%。全部改动源码文件覆盖率 100%。
- `pnpm exec vitest run --config vitest.snapshot.config.ts -t patent-oa-response`：1 用例通过（重放快照）；`DSH_SNAPSHOT=refresh` 已刷新 `tool-schemas.expected.json`（仅 render_patent_document 与 verify_deliverable 描述/参数变化）。
- `pnpm run test:docs`：31 passed；`pnpm run verify-tool-catalog`：PASS；`pnpm run verify-tech-debt-counters`：PASS（`patent-cache.ts` 去除 `v8 ignore` 后计数未变）；`pnpm run verify-translation-pairing --write docs/tool-catalog.md packages/patent/patent-document/README.md`：重录 2 个配对记录。
- `pnpm run lint`：0 warnings / 0 errors；`pnpm run duplication`：0 clones；`pnpm run build`：11 gates passed。
- `pnpm run hygiene`：`verify-no-nested-ternary` 修复后通过（`docx-media.ts` 三目链改 `limitProblem` 语句分支）；其余 36 项通过，仅 `pnpm run constraints` 因本地残留的未跟踪历史构建目录（`packages/client/synapse`、`packages/experimental/app-cast` 等 17 个已迁移包的旧 `lib`/`node_modules` 目录，均非本批改动且不在版本控制中）报「expected a package here」，干净检出无这些目录。

## 6. 对台账的影响

- `S3-003`..`S3-012`（10 条）与 `G-W3R2-T1`（7 子项）、`G-W3R2-T4`（4 子项）、`G-W3R2-T5`（2 子项）共 23 条全部转 fixed；其中 `S3-004`、`T1-1`、`T1-2`、`T1-3`、`T1-6` 与 `T4-3` 共 6 子项为当前树既有修复回源确认。
- p2-register §8：已修/已闭合 212 → 235，仍 open 估算 268 → 245。
