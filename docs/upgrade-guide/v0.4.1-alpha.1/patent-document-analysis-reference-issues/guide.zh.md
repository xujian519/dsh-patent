---
kind: upgrade-guide
description: "analyzeDocumentText 现在返回 referenceIssues，畸形引用仍保持从属，小数子项留在父权项内。"
---

# 文档分析报告权项引用问题

[English](guide.md) | 中文

## 变更

`DocumentAnalysis` 新增必填的 `referenceIssues` 数组，`PatentWritingService.analyzeDocument` 同样随结果返回。每条诊断携带 `kind`（`reversed-range`、`range-too-wide` 或 `unresolved-reference`）、`claimNumber`、UTF-16 `offset`、`raw`、已解析的 `references` 与 `message`。声明了从属引用语的权利要求现在即使编号倒序、超宽、无法解析、自引用、引用不存在或在后权项，也保持 `type: 'dependent'`；倒序或超过 100 项的范围把端点保留在 `references` 中。独立权项只在正文中引用其他权项时仍为 `independent`，引用编号保留在 `references` 中。顶层权项标题复用共享的 `matchClaimHeading` 规则：小数子项（`2.1`、`２．１`、`2.1.1`）与列举标记（`1）`）留在父权项内，全角标题数字与半角等价，超过 10000 的编号不建立权项身份。

## 迁移

1. 在构造 `DocumentAnalysis` 的 TypeScript 夹具或消费方补上 `referenceIssues: []`。
2. 更新原先期待倒序或超过 100 项范围得到空 `references` 的断言；改从 `referenceIssues` 读取诊断。
3. 确认 `analyzeDocument` 对确切修订返回新字段，且小数子项不再产生重复权项编号。
