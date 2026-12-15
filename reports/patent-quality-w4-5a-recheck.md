# W4-5a 回源与修复记录：文书与规则门禁

- 日期：2026-12-15
- 分支：`fix/patent-w4-5a-rule-assets`（基线 `origin/master`）
- 范围：`reports/patent-quality-wave4-plan.md` 顺序 8 的 W4-5a：第 28 批「文书与规则资产」中的 W3 源码轮 12 条（`PR-02`..`PR-10`、`DL-02`、`LAW-01`、`DL-03`）与测试质量组 `G-W3R2-T2` 1 组 3 个子项，共 15 条。第 28 批其余条目（S3 系列与 `G-W3R2-T1/T4/T5`）留给 W4-5b。
- 口径：15 条全部闭合。其中 `DL-03` 在树上已由既有提交（主题 `fix(patent-deadline): report the started months of delay on overdue annual fees`）修复，本批不改代码；`PR-10` 回源更正为 medical 域实际存在 1 条 `synonym_match`（`MED-INV-001`），本次处理空串/空白词恒命中；`G-W3R2-T2` 三个子项为本次测试强化。

## 1. patent-rule 规则门禁（PR-02..PR-10，9 条，全部 fixed）

| ID | 现状与证据 |
|---|---|
| PR-02 | fixed：`delivery-gate.ts` 的 `DraftDigestProjection` 改为判别联合（`spec` / `template` / `unprojectable`）；`projectDraftDigests` 优先按 claims-spec 的 `SpecDraft` 投影，校验抛出 `DraftValidationError` 时回退尝试模板草案；enforce 下模板草案按无法核对拒绝，缺失理由点名「模板草案」「claims-spec」「matchesDraftTexts」；shadow 下非 spec 上报 `{ kind: 'unverifiable' }`。`renderDeliveryDigestObservation` 文案改为「草案不是可投影的 claims-spec SpecDraft（未通过结构校验或为模板草案）」。`rule_check` 新增可选 `caseId` 入参（空白报 `invalid_tool_input`，提示省略按会话级记录、传案号或案卷目录归属案卷），并同步 `patent-rule/README*.md`、`patent-tools/README*.md`、`docs/tool-catalog*.md` 与 `snapshots/session/patent-oa-response/tool-schemas.expected.json`；`verify-tool-catalog` 通过。测试：`delivery-gate.spec.ts` 新增模板草案 enforce/shadow/非校验异常继续抛出与 caseId 归卷用例，`engine-tools.spec.ts` 新增 caseId 可选与空白拒绝用例。 |
| PR-03 | fixed：`index.ts` 的 `manifestPath` 分支改为与目录分支一致地应用 `loadActivationOverrides` 与 `applyRuleOverrides`，并合并 `overrides.warnings`/`patchIssues`；`apply-branches.spec.ts` 新增 `'applies activation-overrides.yaml on the manifest path too'` 对照用例。 |
| PR-04 | fixed：`rule-pack.ts` 的 base 层目录未找到或没有可加载规则文件时抛 Error（提示「base 缺失时不能注册零规则门禁」）；`index.ts` 的 `resolveGateCheckTypes` 对未知检查类型、absence-based 族与空集合抛错，`apply` 中 `selectGateRules` 选不出规则也抛错，不再注册零规则门禁；`RuleOutputGate` 自身空规则直通保留给 W4-5b `G-W3R2-T4` 处理。测试：`rule-pack.spec.ts` 新增 base 缺失与无可加载规则文件失败用例，`structural-gate.spec.ts` 新增未知族、缺失即违规族、空族与空选择失败用例。 |
| PR-05 | fixed：`RuleLoader.parsePremise` 返回 `{ ok: true; premise? }` 或 `{ ok: false }`，非数组、全空白或含非法正则的 premise 使整条规则不加载（与补丁路径口径一致）；正则校验消息改为规则未加载。测试：`rule-loader.spec.ts` 新增非数组、全空白、非法正则拒绝用例。 |
| PR-06 | fixed：`citation-gate.ts` 定义 `BLOCKING_DECISIONS = new Set(['out-of-range', 'mismatch'])` 并导出 `isBlockingCitationDecision`；`unverified`/`not-indexed` 不再阻断（与 `patent-law` 默认 warn 对齐），拒绝文案改为提示按现行索引修正条号或冲突引用，未转录/未索引/索引不可用不要删除合法引用。测试：`citation-gate.spec.ts` 新增判定表与门禁行为用例。 |
| PR-07 | fixed：`citation-gate.ts` 新增 `CitationGateIndexOptions` 与 `loadCivilCitationIndex(dir)`，逐文件捕获缺失/畸形并汇总 `baselines` 与 `issues` 不抛出；专利与民事索引按目录缓存；`blockingCitationDecisions(text, options)` 将随包专利索引异常捕获为拒绝理由「随包专利法条索引不可用，无法核验引用」，民事索引 `issues` 也转为拒绝理由；`index.ts` 补 citationGate 契约 JSDoc。测试：`citation-gate.spec.ts` 新增 `loadCivilCitationIndex` 两用例与缺失/畸形索引转阻断理由两用例。 |
| PR-08 | fixed：`patent-core/src/rule/types.ts` 的 `RuleSetValidationIssue` 新增 `fatal?: boolean`；`parseRuleSetFromYaml` 将 parse-error、非记录、缺 `rules` 字段与零有效规则标为 `fatal: true`，规则级错误保持非致命；`loadRuleSetFromFile` 仅对 `fatal === true` 抛错，不再靠消息前缀判定。测试：`rule-loader.spec.ts` 新增零规则、缺 `rules` 字段抛错与 fatal 分级用例。 |
| PR-09 | fixed：`evidenceComplianceGuards.ts` 的 `evi011GuardConditionFields` 对映射表外的条件名抛 Error 并列出支持条件；海外声明字段集合与拒绝文案改为按实际缺失字段生成。测试：`guard.spec.ts` 新增未知条件抛错与只点名缺失海外声明两用例。 |
| PR-10 | fixed（含回源更正）：W3 记录称全量规则 `synonym_match` 为 0 条，实际 `assets/rules/domains/medical/inventiveness.yaml:32` 的 `MED-INV-001` 使用 `synonym_match`，资产加载时可命中。本次修复空串/空白词恒命中：`RuleLoader.parseSynonymMatchCheck` 拒绝空白 keyword；`RuleEngine.patternMatches` 跳过空白变体；`synonym-engine.matchKeyword` 跳过空白候选；`parseSynonyms` 跳过空白 key（告警）、过滤空白 value（告警）、全部空白时跳过条目。测试：`rule-loader.spec.ts` 与 `synonym-engine.spec.ts` 新增空白 keyword/同义词拒绝与不命中用例。 |

## 2. patent-deadline / patent-law 法律口径（DL-02、LAW-01、DL-03，3 条，全部 fixed）

| ID | 现状与证据 |
|---|---|
| DL-02 | fixed：专利法第 29 条两款按外国/本国优先权分野，2020 修正后两款均覆盖发明与实用新型（12 个月）、外观设计（6 个月）；原按专利类型在 1/2 款间二选一的依据错误。`deadline-entries.ts` 的 `priorityItems` legalBasis 统一改为 `'专利法第29条第1款、第2款'` 并补注释；细则第 36 条恢复优先权仅限发明与实用新型，`ctx.query.kind !== 'design'` 限制保留正确。`statutes.spec.ts` 更新发明期望并补外观设计（`dueDate '2024-09-10'`）与实用新型（`dueDate '2025-01-10'`）用例。 |
| LAW-01 | fixed：`guideline-view.ts` 导出 `isSuccessorTranscribed(baseline)`（`supersededBy === null` 或 `versions` 含 `revision === supersededBy`），`resolveGuidelineView`、`citator.ts` 的 `decideSectionValidity` 与 `verify.ts` 的 `verifySection` 共用；声明了后继版本但 `versions` 未转录该版本时，两处都 fail-closed 返回 `unverified`（reason 提示索引没有该版本的节修订记录、无法判断哪些节未修改），未受影响 section 不再被误判有效。测试：`verify.spec.ts` 新增 versions 为空与不匹配两用例（含未受影响 section 亦 unverified），`citator.spec.ts` 与 `branches.spec.ts` 各补 supersededBy 未转录用例；`patent-law/README*.md` 同步 fail-closed 语义；随包 `assets/law/cn-examination-guidelines.yaml` 的 `supersededBy` 与转录版本一致。 |
| DL-03 | fixed（回源确认，树上已修）：当前树已包含提交主题 `fix(patent-deadline): report the started months of delay on overdue annual fees` 对「已超期月数」的实现与回归测试，`report.ts` 与 `deadline-entries.ts` 对应条目已闭合，本批不改代码。 |

## 3. G-W3R2-T2：测试质量（3 子项，全部 fixed）

| 子项 | 现状与证据 |
|---|---|
| 配额表自比较 | fixed：`patent-document/tests/draft-schema-conformance.spec.ts` 删除对 `generic.ts` 导出常量的导入，新增冻结字面量 `OA_RESPONSE_EXPECTED_QUOTAS`（两个事实小节 1000/7、两个论证小节 1500、三个表格行 20/15/30），断言改为对照独立期望。 |
| rule-parity 词汇域不相交 | fixed：`patent-rule/tests/rule-parity.spec.ts` 替换恒真词汇域比较，改为结构性不变量——core 规则 checkType 为 `patent_*` 前缀且至少声明一个匹配字段、无 `check` 属性；资产规则无 checker 字段且 `check.type` 与 core 不重叠；两套 ID 无交集；并更正注释资产数 123→125。 |
| 缓存/预编译复用只断「结果相同」 | fixed：`patent-knowledge/tests/kg-store.spec.ts` 用外部 `DatabaseSync` 改写/插入验证命中与 miss 负缓存、`nodeCacheMaxEntries: 1` 验证 LRU 淘汰回源；`case-law-search.spec.ts` 用 `vi.spyOn(DatabaseSync.prototype, 'prepare')` 断言重复 search 不重编译并断言 `via === 'fts'/'like'`；`wiki-card-loader.spec.ts` 改写源文件后断言仍读缓存、读 69 张卡触发 64 条 FIFO 淘汰后再读回源得到新内容。 |

## 4. 本批修改范围

- 源码：`patent-rule`（`index.ts`、`RuleLoader.ts`、`RuleEngine.ts`、`citation-gate.ts`、`delivery-gate.ts`、`rule-pack.ts`、`synonym-engine.ts`、`evidenceComplianceGuards.ts`）、`patent-tools`（`tool/rule-check.ts`）、`patent-core`（`rule/types.ts`）、`patent-deadline`（`deadline-entries.ts`）、`patent-law`（`citator.ts`、`verify.ts`、`guideline-view.ts`）及对应测试。
- 文档/快照/目录：`patent-rule/README*`、`patent-tools/README*`、`patent-law/README*`、`docs/tool-catalog*`、`docs/TECH_DEBT.md`（`RuleLoader.ts` 899 → 916 计数）、`snapshots/session/patent-oa-response/tool-schemas.expected.json` 与 4 个重录的 `*.i18n.yaml`。
- 新增 `reports/patent-quality-w4-5a-recheck.md` 并更新 `reports/patent-quality-p2-register.md`（4.3 节状态、`G-W3R2-T2`、§6 第 28 批备注与 §8 统计）。

## 5. 验证

- `pnpm run typecheck`：5 gates passed。
- `pnpm vitest run packages/patent/patent-rule/tests`：28 文件 / 618 用例通过；改动源文件覆盖率 100%（`index.ts`、`evidenceComplianceGuards.ts`、`RuleEngine.ts`、`RuleLoader.ts`、`citation-gate.ts`、`delivery-gate.ts`、`rule-pack.ts`、`synonym-engine.ts`）。
- `pnpm vitest run packages/patent/patent-law/tests`：15 文件 / 353 用例通过；`citator.ts`、`guideline-view.ts`、`verify.ts` 覆盖率 100%。
- `pnpm vitest run packages/patent/patent-deadline/tests`：11 文件 / 155 用例通过；`deadline-entries.ts` 覆盖率 100%。
- `pnpm vitest run packages/patent/patent-tools/tests/drafting-engine.spec.ts packages/patent/patent-tools/tests/engine-tools.spec.ts`：2 文件 / 123 用例通过；`rule-check.ts` 覆盖率 100%。
- `pnpm vitest run packages/patent/patent-core/tests`：123 文件 / 2379 用例通过；`rule/types.ts` 为纯类型声明（0 运行语句），`fatal` 行为由 `patent-rule` 的 RuleLoader 用例覆盖。
- `pnpm vitest run packages/patent/patent-document/tests/draft-schema-conformance.spec.ts packages/patent/patent-knowledge/tests/{kg-store,case-law-search,wiki-card-loader}.spec.ts`：4 文件 / 141 用例通过。
- `pnpm vitest run --config vitest.snapshot.config.ts -t patent-oa-response`：1 用例通过（重放快照）。
- `pnpm run test:docs`：31 passed（含翻译配对重录后）；`pnpm run verify-tech-debt-counters`：PASS；`pnpm run verify-tool-catalog`：PASS；`pnpm run verify-translation-pairing --write docs/tool-catalog.md packages/patent/patent-rule/README.md packages/patent/patent-tools/README.md packages/patent/patent-law/README.md`：重录 4 个配对记录。
- `pnpm run lint`：0 warnings / 0 errors；`pnpm run duplication`：0 clones；`pnpm run build`：11 gates passed。

## 6. 对台账的影响

- `PR-02`..`PR-10`、`DL-02`、`LAW-01`、`DL-03`（12 条）与 `G-W3R2-T2`（3 条）全部转 fixed。
- p2-register §8：已修/已闭合 197 → 212，仍 open 估算 283 → 268。
