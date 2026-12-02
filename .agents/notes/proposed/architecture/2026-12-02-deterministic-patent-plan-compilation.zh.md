# Agent Note: 确定性计划编译

Status: proposed

[English](2026-12-02-deterministic-patent-plan-compilation.md) | 中文

## 问题

无效与复审 manifest 无论请求只主张新颖性、只主张创造性，还是只主张形式理由，都会执行 `novelty` 与 `inventiveness` 两个模型阶段。执行未被主张的分析既浪费模型调用，又让其结论泄漏进撰写、`legal-gaps` 与审批问题；运行记录也没有「考虑了哪些理由、为什么其他理由没有分析」的结构化凭证。

## 提案

在 manifest 运行前编译确定性计划。`WorkflowStage.selection` 增加三类：`mandatory`（缺省，始终执行）、`analysis`（任一 `requiresGrounds` 被主张时执行）、`dependent`（任一 `requiresStages` 执行时执行）。无效与复审把 `novelty`/`inventiveness` 标为 `analysis`，把 `citation-check` 标为 `dependent`。

`coverageForProgram` 把每个法定理由映射到专属分析阶段或 `draft`/确定性检查；理由不在表中、信号为空或全部为否定表述时，回退为执行全部分析阶段。`derivePlanSignal` 与 `grounds` 原子读同一份 `grounds_text`/`input` 正文，编译器与执行阶段不会分叉。

`Config.planCompilation` 缺省 `off`。`shadow` 只记录选择不生效；`enforce` 执行编译结果。选择在运行前以可忽略的 `patent/plan-compiled` 事件追加，运行结果携带 `planId`，`legal-gaps` 把被跳过的理由标为 `not-selected`。编译失败回退到基础 manifest。

## 验收标准

- 三类标注通过校验；`dependent` 不能指向自身、后续阶段或另一个 `dependent`。
- 未被主张的分析阶段被跳过并记录原因；必经阶段永不被删除。
- 空信号、全部否定与未登记理由均回退为执行全部分析阶段。
- 同一信号与阶段集得到相同 planId。
- 内置理由 manifest 通过 `verify-plan-compiler`。

## 风险

- 关键词识别可能漏掉新表述的理由。因此回退方向是多跑而非少跑，是否启用以 shadow 指标决定。
- 交付门仍按 `manifestId` 与 `ok: true` 匹配，无法要求「本次确实分析了某理由」；`requiredStages` 证据条件延期。
- 启用的计划会改变撰写提示词的上游上下文，其缓存前缀与全量 manifest 运行不同。

## 考虑过的替代方案

**模型驱动的规则探查。** 由模型把意图映射到阶段，与目标项目一致。否决：选择必须可复现、可审计，漏选在运行记录中不可见。

**懒注册 worker。** 否决：本仓在装配时加载插件；有价值的是选择性执行，而不是注册时机。

**独立的计划映射资产。** 否决：第二个事实源会与 manifest 的阶段 id 漂移；把标注放在阶段上，选择规则与阶段契约同处一地。
