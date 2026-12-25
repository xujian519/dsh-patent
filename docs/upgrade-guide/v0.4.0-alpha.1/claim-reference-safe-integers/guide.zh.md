---
kind: upgrade-guide
description: "权利要求引用解析现在只接受安全正整数，报告 unsafe-range 缺陷，并以有界迭代展开区间。"
---

# 权利要求引用要求安全正整数

[English](guide.md) | 中文

## 变更

权利要求引用解析、claim-lint、claim-chart 引用关系推导与行首权项编号，现在先把十进制数字解析为安全正整数，再进行比较或区间展开。端点超过 `Number.MAX_SAFE_INTEGER`、非有限、为 0 或无法表示的区间不再被舍入成另一个权项号，也不会在区间循环中自旋。不安全端点不会进入 `refersTo`，可安全表示的端点仍保留，并在 `referenceDefects` 中记录 `{ kind: 'unsafe-range', raw }`。

`ClaimReferenceDefect` 新增 `unsafe-range` 变体，claim-chart 输出 schema 接受它作为 `reference-range` 的 problem，`claim_lint` 会报告编号超出可安全表示范围的错误。无法安全表示的行首编号按非权项正文处理，超大交叉引用会被忽略。合法引用与合法区间（跨度不超过 1000）保持原有展开与缺陷行为。

## 迁移

1. 合法权利要求引用与合法区间无需修改。
2. 对 `ClaimReferenceDefect.kind` 做穷尽分支或校验 `claim-chart` JSON 的消费方需要处理 `unsafe-range`。
3. 若生成的权利要求文本使用了超大编号，应改为目标权项号；解析器现在会报告缺陷，而不是展开或卡死。
