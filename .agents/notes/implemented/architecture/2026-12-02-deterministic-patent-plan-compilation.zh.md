# Agent Note: 确定性计划编译

Status: implemented

[English](2026-12-02-deterministic-patent-plan-compilation.md) | 中文

## 问题

无效与复审 manifest 无论请求只主张新颖性、只主张创造性，还是只主张形式理由，都会执行 `novelty` 与 `inventiveness` 两个模型阶段。执行未被主张的分析既浪费模型调用，又让其结论泄漏进撰写、`legal-gaps` 与审批问题；运行记录也没有「考虑了哪些理由、为什么其他理由没有分析」的结构化凭证。

## 决策

由确定性计划编译器选择 manifest 运行实际执行哪些分析阶段。

`WorkflowStage.selection` 分三类：`mandatory`（缺省，始终执行）、`analysis`（任一 `requiresGrounds` 被主张时执行）、`dependent`（任一 `requiresStages` 执行时执行）。无效与复审把 `novelty`/`inventiveness` 标为 `analysis`，把 `citation-check` 标为 `dependent`。`validateWorkflowManifest` 拒绝空理由表、自指/后续/`dependent` 依赖与重复条目。

`@deepseek-ai/dsh-patent-core` 的 `compilePlan` 先校验基础 manifest，再按逐理由覆盖表解析已主张理由，把 `consumes`、`approval-gate.review_keys` 与 `citation-check.ref_text_keys` 过滤为已执行阶段，并校验编译结果。`coverageForProgram` 把每个法定理由映射到专属分析阶段或 `draft`/确定性检查；`derivePlanSignal` 与 `grounds` 原子读同一份 `grounds_text`/`input` 正文。理由不在表中、信号为空或全部为否定表述时回退为执行全部分析阶段；编译失败回退到基础 manifest。

`Config.planCompilation` 缺省 `off`，随包专利 preset 运行 `enforce`。运行会把选择以可忽略的 `patent/plan-compiled` 事件追加，并写到 `data/cases/<caseId>/outputs/plan-selection.json`；结果携带 `planId`，`legal-gaps` 把被跳过的理由标为 `not-selected`。`enforce` 执行编译结果。`patent-plan-shadow-report` 汇总回退率与将跳过率，用于回看选择记录。

## 考虑过的替代方案

**模型驱动的规则探查。** 由模型把意图映射到阶段，与目标项目一致。否决：选择必须可复现、可审计，漏选在运行记录中不可见。

**懒注册 worker。** 否决：本仓在装配时加载插件；有价值的是选择性执行，而不是注册时机。

**独立的计划映射资产。** 否决：第二个事实源会与 manifest 的阶段 id 漂移；把标注放在阶段上，选择规则与阶段契约同处一地。

## 影响

只有运行请求编译且服务存在时才编译；`off` 保留完整 manifest，也不写计划产物。启用的计划会改变撰写提示词的上游上下文，其缓存前缀与全量 manifest 运行不同。

关键词识别可能漏掉新表述的理由，因此回退方向是多跑而非少跑。本部署只有单一操作者、没有灰度对象，所以随包 preset 直接执行编译结果；报告保留为度量覆盖缺口的诊断工具。理由全部为 `unknown` 的案卷会出现在报告里，而不是被静默裁剪。

交付门仍按 `manifestId` 与 `ok: true` 匹配，无法要求「本次确实分析了某理由」；`requiredStages` 证据条件延期。

## 测试

`packages/patent/patent-core/tests/plan-compiler.spec.ts` 覆盖选择、回退、确定性与拒绝路径；`misc-workflow-manifest.spec.ts` 覆盖阶段选择校验。`packages/patent/patent-workflow/tests/plan-signal.spec.ts` 覆盖覆盖表与信号推导，`plan-event.spec.ts` 覆盖可忽略事件与服务方法。`packages/patent/patent-tools/tests/patent-workflow-run.spec.ts` 覆盖 enforce/shadow 选择、`groundsText`、回退、计划感知 runId 与 `plan-selection.json` 产物；`patent-workflow.spec.ts` 覆盖产物写入及其失败路径。`pnpm run verify-plan-compiler` 检查覆盖表/标注一致、必经阶段保留、确定性摘要与反例。
