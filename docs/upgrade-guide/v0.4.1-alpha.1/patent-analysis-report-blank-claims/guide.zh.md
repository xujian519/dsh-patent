---
kind: upgrade-guide
description: "patent_analysis_report 现在拒绝空或纯空白权项，不再为其给出满分清晰度与已识别特征洞察。"
---

# 分析报告拒绝空白权项

[English](guide.md) | 中文

## 变更

过去 `patent_analysis_report` 接受空 `claims` 数组及空串或纯空白权项；报告可能给出 100 分清晰度、把空白计为一条技术特征并输出“已识别到可区别技术特征”的洞察。现在工具以 `invalid_tool_input` 拒绝空数组或任一空串/纯空白项并点名下标。纯函数 `buildAnalysisReport` 也在 `computeClarityScore`、`computeCompletenessScore` 与 `extractTechnicalFeatures` 中过滤空白项（混合输入保留原权项编号），因此空白文本得分为 0、无特征、也无正面特征洞察。

## 迁移

1. 向 `patent_analysis_report` 传入至少一条非空白权项文本；删除数组中的空项，不要用空白占位。
2. 直接调用 `buildAnalysisReport` 时同样移除空白项，或接受其被忽略且不重排剩余权项编号。
3. 确认：空或纯空白 `claims` 返回带下标的 `invalid_tool_input`，合法权项列表仍得到原有特征、评分与洞察。
