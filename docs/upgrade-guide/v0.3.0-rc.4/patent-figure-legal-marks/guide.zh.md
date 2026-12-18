---
kind: upgrade-guide
description: "说明书校验分别报告权项标号引用、说明书支持与图文标号对应，并校正实用新型缺图依据。"
---

# 附图标记引用与法源分别报告

[English](guide.md) | 中文

## 变更

`validate_specification` 现在把权项引用附图标记的发现放在规则 `claim_figure_mark_reference` 下，与 `claim_coverage`（权项技术特征是否在说明书记载）及 `figure_mark_consistency`（说明书文字与图面标号双向对应）分开报告。权项未引用标号时标号引用为 `not_applicable`；引用的标号都在图面为 `passed`，缺失为 `failed`；权项全文缺失或含未加括号的类标号写法时为 `not_assessed`，此时有附图分析结果的校验另列非阻断的 `claim-figure-marks` 未评估项。

实用新型缺图违规改为引用《专利法实施细则》第二十条第五款与《专利审查指南》第一部分第二章 7.3；《专利法》第二十七条用于外观设计的图片或照片。权项中的提及不再算作说明书正文提及，标号表登记不再掩盖图面缺失的悬空标号，步骤号与物理量也不再被读作部件标号。`FigureConsistencyEvaluation` 新增 `claimMarkReferences` 与 `markCorrespondenceStatus`，现有字段不删除。

受影响：按规则号或未评估项 id 过滤 `validate_specification` 结果的消费方，以及附图一致性求值器的调用方。

## 迁移

1. 权项括号标号的发现改按 `claim_figure_mark_reference` 过滤；`figure_mark_consistency` 继续承载 `figure-mark-unlisted`、`figure-mark-dangling` 与 `figure-mark-unmentioned`。
2. 在有附图分析但缺权项或权项标号写法不可靠时处理可选的 `claim-figure-marks` 未评估项；它不阻断提交。
3. 对只在权项或标号表出现标号的案件重跑说明书校验：此前被压下的未提及提示或悬空标号错误现在会报出。
4. 需要时让求值器消费方读取新增字段；现有字段含义不变。
