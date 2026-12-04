---
kind: upgrade-guide
description: "随包专利 preset 改为执行编译计划，无效与复审运行会跳过主张理由未选中的分析阶段。"
---

# 专利工作流执行编译计划

[English](guide.md) | 中文

## 变更

随包 `patent` agent preset 对 `@deepseek-ai/dsh-patent-workflow` 设 `planCompilation: enforce`，此前为 `shadow`（只记录计划、不生效）。无效与复审 manifest 运行现在只执行主张理由选中的分析阶段：请求主张对应理由时执行 `novelty` 与 `inventiveness`，`citation-check` 仅在其中一个执行时执行。未标注的阶段一律必经。

运行仍追加可忽略的 `patent/plan-compiled` 事件并写入 `data/cases/<caseId>/outputs/plan-selection.json`；结果携带 `planId`，此时 `applied: true`。信号为空、全部否定或理由未登记时回退执行全部分析阶段，编译失败同样回退，因此漏判的方向是多跑模型而非漏掉分析。`legal-gaps` 把被计划跳过的理由记为 `not-selected` 而不是 `not-assessed`；生效的计划会改变撰写提示词的上游上下文。

`patent-plan-shadow-report` 仍可用，但改为回看选择记录与覆盖缺口的诊断，不再把关切 `enforce`。

## 迁移

1. 需要始终执行全部分析阶段时，在部署 patch 里为 `@deepseek-ai/dsh-patent-workflow` 设 `planCompilation: off`；设 `shadow` 则只记录选择不生效。
2. 重新录制固定了「输入只主张部分理由」的无效或复审运行阶段列表的期望输出。
3. 编译出计划的运行会带 `applied: true` 与 `planId`；交付门仍按 `manifestId` 与 `ok: true` 匹配，无需改动。

确认方式：输入只主张专利法第26条第4款时，运行不执行 `novelty` 与 `inventiveness`，并把这两个理由标为 `not-selected`；输入含未登记理由时，两个分析阶段都执行。
