---
name: patent-compliance-review
description: 合规审查闸门：用 dsh-patent-rule 的 rule_check 工具与规则库对撰写/答复产物逐条跑规则，规则未过不交付（Fail-Closed）。交付前使用。
---

# 合规审查

对权利要求书、说明书、答复意见逐条运行规则引擎，任何规则未过即打回，不交付。

确定性执行点：`dsh-patent-rule` 的同一规则库在三个时机自动执行——结果门禁（工具结果产出后）、制品结构门禁（交付工具调用前，按声明入参取制品文本）、交付前置门禁。未接管案件沿用会话台账门禁；受管案件把 `rule_check`、`law_verify` 的结果登记为绑定准确输入与限制代次的 `case.validation` 记录，成文工具只接受对当前草案仍有效的记录，不再依赖先写 `matter_log_append`。本技能的 `rule_check` 即门禁要求的其中一环。

## 流程

1. 用 rule_check 工具（patent-tools 注册，dsh-patent-rule 规则引擎）对产物运行规则检查。按产物选 scope：撰写用 `patent-drafting`，专利性/新颖性/创造性分析用 `patent-analysis`，答复用 `patent-oa-response`（并传 notice），无效/复审/侵权用对应作业 scope；不要用默认 `patent`（只有 4 条通用合规规则）。
2. 逐条核对规则输出：命中的规则、涉及文本位置、违反类型。
3. 不通过项 → 修订产物 → 重跑 rule_check → 全部通过才放行。
4. 与 patent-fact-check 顺序：先事实核验、再合规审查；两闸门均过才进 quality-gate 交付放行。

## Fail-Closed

- 规则输出有任何未通过项 → 不交付。
- 规则库未覆盖的领域不视为合规，在交付说明中显式列出未覆盖项。

## 示例拦截

- 权利要求出现功能性限定且无支持依据 → 命中功能性限定规则 → 打回补说明书支持或改写。
- 修改超范围风险（A33）→ 命中修改超范围规则 → 打回核对原始公开文本。
