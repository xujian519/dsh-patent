---
kind: upgrade-guide
description: "披露链与可专利性链新增确定性附图标记一致性阶段；读取配置的附图标记表，报告双向不一致与图号跳号，并需要 workflowStageBudget 32。"
---

# 附图标记一致性

[English](guide.md) | 中文

## 变更

`patent_disclosure_v1` 与 `patent_patentability_v1` 在 `spec_check` 之后新增 `figure_consistency` 阶段。原子 `figure-consistency` 不调用模型，读取 `Config.figureNumeralsFile`（缺省 `.sati/figure-numerals.json`）作为唯一标记源；标号表不会复制进工作流状态。披露链由 29 个阶段增至 30，可专利性链由 16 增至 17；模型调用阶段仍为 14 与 5。

该阶段用现有双形态抽取器识别正文标号（`壳体（10）` 与 `壳体10`，`图1` 不计），并按解析出的作用域（`caseId`、其路径末段、标题，或没有案件标识时的唯一一条表）与标号表双向比对。正文标号未在表中登记为错误；表中的标号未在正文出现为提示。正文引用的图号必须落在附图说明条目内；图号须连续、按顺序、不重复，并在给出 `drawing_count` 时与声明数量一致。

无附图或 `figureConsistencyEnabled: false` 写 `figure_consistency_scope: 'not_applicable'`。空表、找不到匹配作用域或图号带字母后缀（`图1A`，超出首期确定性规则）写 `'not_assessed'`。`disclosure` 与 `patentability` 的 `legal-gaps` 清单以 warn 级 `figure-consistency` 检查项记录这两种状态，均不读成通过。未评估的图检留待人工复核，不触发回退。

## 迁移

1. 把 `workflowStageBudget` 提高到至少 30（随包 preset 用 32）。仓库默认值仍为 29（成本哨兵），未配置的部署现在会在插件加载时拒绝 30 阶段的披露 manifest。
2. `figureConsistencyEnabled` 缺省为 `true`。设为 `false` 时阶段仍运行，但记录 `not-applicable`，不阻断也不回退。
3. 阶段输出新增 `figure_consistency_report`、`figure_consistency_passed`、`figure_consistency_findings`、`figure_consistency_scope` 与 `figure_consistency_status`。`not_assessed` 与 `not_applicable` 是状态值，不是案件 id；`legal-gaps` 在一个发布周期内也读取旧拼写 `unassessed`／`not-applicable`。
4. 图检未通过是 warn 级 `legal-gaps` 项，不翻转 `legal_gaps_passed`。在存量校准支持阻断前，把发现当作复核提示。
5. 新阶段执行前，已有运行与记录不受影响。

**回退成本。** 删除该阶段后，披露链恢复 29 个阶段、可专利性链恢复 16 个，preset 可以撤回 32。保留阶段时，每轮多一次确定性执行；图检不调用模型，也不触发回退。其他缺口引起的 `legal_gaps` 回退仍会重跑 `draft_specification → spec_check → figure_consistency → enablement_report → claim_breadth → slop_clean → draft_review` 及下游账本与门禁；`draft_review` 自身最多三轮，最坏约 40 次阶段执行，多 4 次模型调用。

确认：正文标号不在表中报错；表标号不在正文只提示；图1、图3 缺图2 报跳号；双向一致通过；无附图或关闭开关记不适用；图号带字母后缀记未评估。
