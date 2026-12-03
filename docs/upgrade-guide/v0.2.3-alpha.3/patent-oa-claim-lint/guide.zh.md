---
kind: upgrade-guide
description: "审查意见答复 manifest 新增确定性 claim_lint 阶段，patent_oa_response_v1 由 15 个阶段变为 16 个。"
---

# 答复链新增权项形式检查

[English](guide.md) | 中文

## 变更

`patent_oa_response_v1` 在 `amendment_basis` 与 `legal_gaps` 之间新增确定性阶段 `claim_lint`。该 manifest 由 15 个阶段变为 16 个；模型执行阶段仍为 5 个，因为新阶段不发起模型请求。

该阶段判定修改后权利要求中可机械检查的缺陷：编号连续性（细则第二十二条第二款）、引用方向、多项从属的择一引用形式与「不得作为另一项多项从属权利要求的引用基础」（《专利审查指南》第二部分第二章 3.3.2）、从属权利要求应以附加技术特征对所引用权利要求作进一步限定（细则第二十三条第三款）。

检查对象取自该次运行已经产出的答复正文：`draft` 中「修改后权利要求」标题下的段落，其次依次回退到权项草稿、调用方传入的 `claims`，都没有时降级。报告首行写明本次检查的是哪一份文本，因为 `claims` 可能承载审查员引用的权项而非申请人文本。

输出键：`claim_lint_report`（主输出）、`claim_lint_passed`、`claim_lint_findings`。

影响范围：任何固定 `patent_oa_response_v1` 阶段数或阶段序的产物——运行记录、期望输出、成本估算与团队组合技能。

## 迁移

1. 重新录制固定了 `patent_oa_response_v1` 阶段列表或阶段数的期望输出。
2. 更新按 15 个阶段乘算的成本估算；阶段数是 16，模型调用次数不变。
3. 需要以权项形式阻断答复时改用 `claim_lint_passed` 判定；没有可用权项文本时该阶段降级而不是失败。

确认方式：`patent_oa_response_v1` 的一次运行在 `amendment_basis` 与 `legal_gaps` 之间列出 `claim_lint`；修改后权项跳号的答复使 `claim_lint_passed` 为 false，并带一条 `numbering` 发现。
