---
kind: upgrade-guide
description: "validateElements 拒绝未拆分要素的已编号权项，对比表结论把未拆要素的权项标为未评估。"
---

# 权利要求对照表保留未拆分权项

[English](guide.md) | 中文

## 变更

`validateElements` 现在拒绝权利要求原文中已编号但没有任何要素的权项，并点名缺失权项；`claim-chart` 原子据此打回重做。`ClaimChart.claimNos` 在要素权项号之外并入从权利要求文本解析出的权项。`deriveNoveltyCoverageByClaim` 与 `deriveInvalidityConclusion` 包含 `claims` 中声明的全部权项；未拆出要素的权项以 `covered: false`、空 `missing` 与 `unassessed: true` 输出，其区别特征条目带 `unassessed: true` 与空 `elementIds`。渲染文本写出 `未评估（图表未拆分该权项的要素）`，图表 JSON schema 同时接受覆盖与区别特征条目上的 `unassessed`。

## 迁移

1. `claim_chart_build` 的模型输出必须为每个已编号权项至少拆出一个要素；更新依赖部分拆分通过的夹具，使其期待校验重做或失败。
2. 更新 `InvalidityConclusion` 与 `ClaimNoveltyCoverage` 的消费方与快照，处理 `unassessed: true`，不要假设这些权项会缺席。
3. 确认遗漏权项 2 要素的图表无法通过 `validateElements`，直接派生的结论仍把权项 2 列为未评估。
