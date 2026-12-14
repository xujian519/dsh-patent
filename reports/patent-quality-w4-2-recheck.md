# W4-2 回源与修复记录：脚本门禁与评测

- 日期：2026-12-15
- 分支：`fix/patent-w4-2-scripts-gates`（基线 `origin/master` 的 W4-4 合并点，含 #1193 与上游 `dsh-v0.3.0-rc.2` 同步）
- 范围：`reports/patent-quality-wave4-plan.md` 顺序 5 的 W4-2（原批 26）：W6 S1 6 条、S2 10 条、S3 7 条与 W7-05，名义 24 条。
- 口径：23 条 W6 S1–S3 P2 全部核对并修复/确认已修；W7-05 在 W7 已闭合，本次只回源确认。S2-09、S2-10、S2-12 的修复已在基线树中（分别对应图渲染器发现、规则引用步骤计数、报告型门禁进静态聚合），本次补测试/确认现状并更新台账。

## 1. W6 S1：OAS 门禁与运行核心（6 条，全部 fixed）

| ID | 现状与证据 |
|---|---|
| S1-03 | fixed：`scripts/patent-oas-protocol.ts` 的 `EvaluationDigestInput` 增加必填 `rubrics`，`evaluationDigest` 把每个 case 的 rubric 正文与问题空间、模板、协议版本一并 canonical 摘要；`EVALUATOR_PROTOCOL_VERSION` 升为 2。`patent-oas-gate-core.ts`、`patent-oas-run-core.ts`、`verify-patent-oas-gold.ts` 和测试均传入完整金标 rubric；已用 `verify-patent-oas-gold.ts --write` 重录 `gate.yaml` 的 `evaluationDigest` 并同步 3 条已提交基线。测试：`patent-oas-gate.spec.ts` 的「rubric 正文进入摘要…」。 |
| S1-04 | fixed：`GateVerdict` 新增 `unassessed`，`evaluateRun` 把未被本面 case 观测、又不在显式豁免中的问题空间节点列出，`formatVerdict` 始终打印 `[unassessed] … 未被本面的 case 观测,不参与判定`；无需 `gate.yaml` 的 `surfaces` 豁免。测试：`patent-oas-gate.spec.ts`「没有配置豁免时也报出该面未观测的节点」。 |
| S1-05 | fixed：`patent-oas-run-core.ts` 的 `parseRunnerOptions` 先经 `validateRunnerArgs` 校验，拒绝未知开关、`--flag=value` 写法、缺值开关和非选项参数，不再退化为全量采集。测试：`patent-oas-run.spec.ts`「未知开关、--flag=value 写法与非选项参数一律拒绝…」。 |
| S1-06 | fixed：`loadGold` 校验第 1 轮 `statement` 与 `rubric` 非空（与轮次 statement 对齐），空任务不再进入评分。测试：`patent-oas-gate.spec.ts`「第 1 轮 statement 或 rubric 为空即拒绝」。 |
| S1-08 | fixed：抽出 `dimensionScoreProblems` 统一终局与逐轮维度校验（分数范围、逐次分数个数/范围/均值、多运行时缺逐次分数），终局维度补重复 index 检查，重复不再双计权重。测试：`patent-oas-gate.spec.ts`「终局维度重复 index 即失败…」「多次运行缺逐次分数在终局维度也失败」。 |
| S1-09 | fixed：`planRun` 统一 `caseIds: []` 与未给出同义（金标全集），更新 `RunPlanOptions.caseIds` JSDoc；`run-patent-oas.ts` 两处调用点删除补偿逻辑，直接传 `caseIds`。测试：`patent-oas-run.spec.ts`「caseIds 为空数组与缺省同义」。 |

## 2. W6 S2：verify-patent-* 门禁（10 条，全部 fixed）

| ID | 现状与证据 |
|---|---|
| S2-03 | fixed：`verify-patent-rule-alignment.ts` 的 `checkCorrections` 对空 `corrections` 报错并返回，空勘误不再静默通过。测试：`verify-patent-rule-alignment.spec.ts`「rejects an empty corrections list」。 |
| S2-04 | fixed：`cites` 对声明了 `paragraph`/`item` 的条文要求引用也明确到该款/项，删除单向放宽；`rule-procedure-alignment.yaml` 的 `EX-PRC-002`（细则 48 条）与 `P-PRC-004`（专利法 41 条、细则 65 条）共 3 处按规则实际引用粒度改为条级条文。测试：`verify-patent-rule-alignment.spec.ts`「requires a paragraph or item only when the rule cites it」。 |
| S2-05 | fixed：`verify-patent-rule-alignment.ts` 新增 `anchorInCode`（TypeScript scanner 屏蔽注释、保留代码与字符串），`kind: source` 锚点只出现在注释中即失败；`rule-procedure-alignment.yaml` 删除 `unity.ts` 的免责声明 source 链接（该文并不实现外观设计合案判定），`period.ts` 锚点改为代码 `return addCalendarDays(start, period.count)`。测试：`verify-patent-rule-alignment.spec.ts`「rejects a source anchor that only appears in comments」。 |
| S2-06 | fixed：`verify-patent-rule-citations.ts` 新增 `MIN_PACKAGED_RULES = 100`（当前语料 114 条），`checkPackagedRuleCitations` 低于下限报错，`writeMissingBasisKinds` 低于下限拒绝写入。测试：`verify-patent-rule-citations.spec.ts` 的 100 条夹具与「corpus is below the lower bound」。 |
| S2-07 | fixed：`verify-patent-core-exports.ts` 要求 `@public` 写成 `@public <reason>; expires YYYY-MM-DD`，校验格式、日历日期、是否过期、是否在已有包外消费者时冗余，并设 `PUBLIC_EXPORT_BUDGET = 63` 上限；`packages/patent/patent-core/src/index.ts` 清理全部冗余标记，63 个零包外消费者导出逐个/逐组写明理由与 2027-06-30 有效期；README 双语说明同步。测试：`verify-patent-core-exports.spec.ts` 的结构化标记与预算用例。 |
| S2-08 | fixed：`verify-patent-authority-eval.ts` 删除被逐探针严格相等检查覆盖、恒不可达的 0.98 引用正确率分支；退出条件改为明确列出逐探针匹配、必引条文写入答案、错误口径为零、位阶一致。测试：`verify-patent-authority-eval.spec.ts`「rejects a mismatched required probe…」。 |
| S2-09 | fixed（回源确认，树上已修）：图渲染器发现提交起 `verify-patent-figure-renderers.ts` 用 `discoverRendererModules` 按 `*renderer*.ts` 发现渲染器，未登记即抛错；当前 spec 不再钉固定数量 8。 |
| S2-10 | fixed（回源确认，树上已修）：规则引用步骤计数提交起 `verify-patent-authority-closeout.ts` 用 `amendmentRehearsalFailures` 返回的步骤 id `failedSteps.includes('rules')` 计数，该步骤在 `rehearse-patent-amendment.ts` 内调用 `checkPackagedRuleCitations()`；不再用中文问题文本子串推断。 |
| S2-12 | fixed（回源确认，树上已修）：报告型门禁接入聚合的提交为两条报告型门禁增加 `--check` 脚本并接入 `run-gates.ts` 的 `ci-static` 共享静态组，`run-gates.spec.ts` 有聚合断言。 |
| S2-17 | fixed：`verify-patent-oas-gold.ts` 的 `--write` 先计算当前摘要并用 `validateProblemSpace` 与 `validateGateConfig`（不含已落盘基线比对）校验问题空间与门槛配置，失败即返回 1 且不改 `gate.yaml`，通过后才重录。测试：`verify-patent-oas-gold.spec.ts` 的 `--write` 先校验/有效重录两例。 |

## 3. W6 S3：脚本评测与运行（7 条，全部 fixed）

| ID | 现状与证据 |
|---|---|
| S3-04 | fixed：`patent-authority-metrics.ts` 的两份生成物改由 `@deepseek-ai/dsh-atomic-write` 的 `writeFileAtomic` 写入（同目录临时文件 + rename），不再两次 `writeFileSync`。 |
| S3-05 | fixed：`buildCoverage` 的语料行改为按 `extent.paths` 的文件名匹配索引文书名（含日期/文号后缀前缀匹配），删除「其余全部归部门规章」的兜底；现有 7 条司法解释与 8 条部门规章仍 100%。测试：`patent-authority-metrics.spec.ts` 验证删除一条路径后计数变 7、无关路径计数变 0。 |
| S3-06 | fixed：`run()` 改为异步原子写并补测试覆盖写出、`--check` 一致、重复生成幂等与篡改后 `--check` exit 1。测试：`patent-authority-metrics.spec.ts` 的 `run` 用例。 |
| S3-08 | fixed：`patent-plan-shadow-report.ts` 结尾改用 `import.meta.main` 入口守卫，新增 `scripts/patent-plan-shadow-report.spec.ts` 覆盖解析、聚合、渲染与 CLI 入口。 |
| S3-09 | fixed：同上，`parseSelection`、`summarizeSelections`、`renderShadowReport`、`collectShadowSummary`、`selectionFiles` 均有行为测试（含非法 JSON、字段缺失/类型错误计数）。 |
| S3-10 | fixed：`--json` 只向 stdout 输出一个 JSON 摘要，空集提示与错误改走 stderr；测试断言空集 stdout 仍可 `JSON.parse`。 |
| S3-11 | fixed：`selectionFiles` 改为以 `cwd: root` 配合统一正斜杠 glob `*/outputs/plan-selection.json` 解析，消除 Windows 分隔符拼接；空 case 根、根不存在、空记录、未知参数均返回 exit 1。测试覆盖空根/缺根/未知参数/多根。 |

## 4. W7（1 条，回源确认）

| ID | 现状与证据 |
|---|---|
| W7-05 | fixed（W7 已闭合）：`patent-authority-metrics.spec.ts` 的 `summarizeHashes` 用例覆盖 `unavailable` 第三态与「哈希未校验：N 个载体不可用」文案；本次未改该行为。 |

## 5. 验证

- `pnpm run typecheck`：通过（5 gates，0 failed）。
- 受影响脚本测试：`scripts/verify-patent-rule-alignment.spec.ts`、`verify-patent-rule-citations.spec.ts`、`verify-patent-oas-gold.spec.ts`、`verify-patent-core-exports.spec.ts`、`verify-patent-figure-renderers.spec.ts`、`verify-patent-authority-eval.spec.ts`、`verify-patent-authority-closeout.spec.ts`、`patent-oas-gate.spec.ts`、`patent-oas-run.spec.ts`、`patent-authority-metrics.spec.ts`、`patent-plan-shadow-report.spec.ts` 共 11 文件 / 312 用例通过（随后补充 README 与文档门禁复跑）。
- 门禁实跑：`verify-patent-rule-alignment`、`verify-patent-rule-citations`、`verify-patent-core-exports`、`verify-patent-oas-gold`、`verify-patent-law-coverage`、`verify-patent-authority-eval --check`、`verify-patent-authority-closeout --check`、`patent-authority-metrics --check` 全部通过；`patent-authority-metrics` 已重生成提交报告（索引源未变，修正一条已漂移的无条号依据行）。
- `pnpm run lint`、`pnpm run duplication`（0 clones）、`pnpm run test:docs`（31/31）通过；`docs/TECH_DEBT.md` 的 `patent-core/src/index.ts` 裁定上限 860 → 920（`@public` 理由/有效期标注增加行数）。
