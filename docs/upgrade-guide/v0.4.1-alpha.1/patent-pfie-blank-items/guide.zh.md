---
kind: upgrade-guide
description: "PFIE 解析与一致性检查现在拒绝仅含空白的特征和效果条目，并对解析出的每项做 trim。"
---

# PFIE 特征与效果条目拒绝空白文本

[English](guide.md) | 中文

## 变更

过去 `parsePfeTriples` 与 PFIE 候选解析会把 `features`、`effects` 中仅含空白的字符串当作有效 Solution 内容，PFE 一致性门禁也会把直接传入的空白 `triple.features` 条目计为已承接的技术特征。现在两个解析器都会对每项做 trim，并在列表含空字符串或纯空白项时以校验错误拒绝。评估渲染、定向事实合并、候选内容判定与 PFE 一致性门禁也都只把 trim 后非空的条目视为内容，因此空白特征或效果不再被渲染、合并或计为承接。传入带首尾空白或空数组的调用方，以及拿解析值与未 trim 输入比较的调用方会受影响。

## 迁移

1. 在调用 `parsePfeTriples`、PFIE 候选解析或任何消费 PFIE 三元组之前，先对每个 `features`、`effects` 字符串做 trim。
2. 删除 trim 后为空的条目；没有剩余内容时省略该数组。
3. 确认：含空白特征或效果的 triple 或候选在校验时报空白条目错误；带首尾空白的有效条目解析为 trim 后的值；方案特征为空白的 problem 不再通过 PFE 一致性检查。
