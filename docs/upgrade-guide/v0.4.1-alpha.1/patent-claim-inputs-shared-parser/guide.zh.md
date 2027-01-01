---
kind: upgrade-guide
description: "权项切分现在复用 parseClaimDocument，编号行不再要求权项引导语，概括引用从属项独立成项。"
---

# 权项输入复用共享解析器

[English](guide.md) | 中文

## 变更

`splitClaims`、`hasClaimNumbering`、`deriveClaimUnits` 与 `deriveCoverageEntries` 现在复用 `parseClaimDocument`，不再维护自己的行首与开头正则。`权利要求1：` 等旧式标题与冒号编号在解析前规范为共享 `N.` 标题，折行按共享解析器直接拼接。像 `2. 壳体；` 这样的编号行即使没有 `一种` 或 `根据权利要求` 之类引导语，也会开启第 2 项；正文不像权项开头不再成为留在上一项的理由。`根据前述权利要求中任一项`、`根据上述权利要求之一` 等概括引用从属项、`依据`／`同` 前缀与 en dash 范围会独立成项并生成覆盖条目，不再并入前一项。前序/特征部分切分同时识别 `其特征是` 与 `其特征在于`；无行首编号文本仍回退为权项 1；`spec-check` 用这些函数派生 `claim_units` 与 `coverage_entries`。

## 迁移

1. 更新依赖“无引导语的编号行留在上一项”的夹具或断言。
2. 更新概括引用从属权项与 `其特征是` 前序的权项输入快照，使每个权项各有条目与覆盖条目。
3. 确认 `deriveClaimUnits` 与 `deriveCoverageEntries` 的权项号、类型与正文与 `parseClaimDocument`/`deriveClaimRefs` 一致，且无编号文本仍产出单项。
