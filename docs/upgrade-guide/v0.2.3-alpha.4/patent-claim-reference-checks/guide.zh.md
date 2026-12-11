---
kind: upgrade-guide
description: "权项形式检查补上「、」并列的多项从属，撰写校验拒绝重复父项与多项从属引用基础；行首子项编号不再切分权项。"
---

# 权项引用检查覆盖并列引用、重复基础与子项编号

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-patent-core` 的权项形式检查（`lintClaimText` 与 `claim-lint` 原子）现在对并列列举的多项从属报 `multiple-dependent`：`权利要求 1、2`、`权利要求 1 和 2`、`权利要求 1 及 2`。此前只有「和」「及」触发，`权利要求 1、2 所述` 会被放行。择一措辞（`或`、`任一项`、`之一`）与区间引用（`1 至 3`、`1-3`）不报。

权项撰写校验（`validateClaims`，由 `claim-draft` 原子调用）新增两条 error：同一父项重复列出时报 `duplicate_reference`；多项从属以另一项多项从属为引用基础时报 `multiple_dependent_basis`。单项从属引用多项从属仍然合法。

权项文本切分（`splitClaimSegments`、`deriveClaimRefs` 及依赖它们的 claim chart 路径）不再把行首子项编号（如 `1.1`）当作新权项号，子项保留在所属权项内。重复权项号仍由 `validateClaimTextStructure` 报告，且不再由后出现的子项覆盖第一条。

## 迁移

1. 以 `权利要求 1、2` 撰写的多项从属会新增 `multiple-dependent`；改写为「根据权利要求 1 或 2」或「根据权利要求 1 至 2 中任一项」。
2. 此前能通过校验的草稿可能新增 `duplicate_reference` 或 `multiple_dependent_basis`；两者都是 error，带这两类缺陷的草稿不再判为通过。
3. 把 `1.1` 式子项单独成行的权项文本，现在这些行归属原权项；该权项的编号与引用关系包含这些行。
