---
kind: upgrade-guide
description: "审查意见答复 manifest 新增确定性 response_ledger 阶段，patent_oa_response_v1 由 16 个阶段变为 17 个。"
---

# 答复链新增答复合规账本

[English](guide.md) | 中文

## 变更

`patent_oa_response_v1` 在 `claim_lint` 与 `legal_gaps` 之间新增确定性阶段 `response_ledger`。该 manifest 由 16 个阶段变为 17 个；模型执行阶段仍为 5 个。

该阶段把四个确定性检查的 finding 折叠成一本账：`response_check_violations` 与 `response_concision_violations`（合规阻断、表达质量提示）、`adversary_review_disputes`（只收分歧与基线遗漏——`agreement` 不是缺陷）、`amendment_basis_violations`、`claim_lint_findings`。每条 finding 带稳定 id（`oa:<ruleId>`、`adv:<statute>@<claims>`、`amend:<claim>`、`lint:<rule>@<claim>`），使后续轮次能按它对齐而不依赖措辞。

它只读结构化数组，从不解析渲染后的中文报告。没有产出数组的源在账本里记为「未提供结构化结果」，不当作「无问题」；四个源都缺时降级而不是通过。

输出键：`response_ledger_report`（主输出）、`response_ledger_passed`、`response_ledger_matrix`。

影响范围：任何固定 `patent_oa_response_v1` 阶段数或阶段序的产物，以及 `legal_gaps`——它的答复清单新增 `response-ledger` 项，severity 为 `warn`。

## 迁移

1. 重新录制固定了 `patent_oa_response_v1` 阶段列表或阶段数的期望输出。
2. 更新按 16 个阶段乘算的成本估算；阶段数是 17，模型调用次数不变。
3. 需要以「仍有未销账 finding」阻断答复时读 `response_ledger_matrix.blockingOpen`；没有任何源产出结构化结果时该阶段降级而不是失败。

确认方式：一次运行在 `claim_lint` 与 `legal_gaps` 之间列出 `response_ledger`；合规检查报出违规的运行使 `blockingOpen` 至少为 1，且 `response_ledger_passed` 为 false。
