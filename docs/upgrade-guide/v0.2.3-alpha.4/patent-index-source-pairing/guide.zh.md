---
kind: upgrade-guide
description: "专利与法律索引条目记录 `verifiedOn` 时必须同时记录 `sourceDoc`，否则索引解析会失败。"
---

# 索引条目的 `verifiedOn` 必须对应 `sourceDoc`

[English](guide.md) | 中文

## 变更

条目级 `verifiedOn` 非空时，现在必须同时记录非空的 `sourceDoc`。部署方自备的费用索引（`feeTablePath`）、专利法索引（`baselineDir`）或法律法索引（`baselineDir`）若只记录核验日期而不记录来源文书，会在该索引解析时以资产包的 `IndexAssetError` 子类失败：费用条目、减缴规则、滞纳金规则与表级记录在插件加载期失败；法条条目与审查指南章节在解析文件时失败。此前这类条目可以加载，消费方会把它的值当作已核验。

反向组合仍然合法：条目可以先记录 `sourceDoc`，稍后再补 `verifiedOn`。随包索引均已满足该规则。

## 迁移

1. 在各自定义索引文件中，找出 `verifiedOn` 为日期而 `sourceDoc` 缺失或为 null 的条目。费用索引包括表根、每个 `reductions` 条目、每个 `items` 条目与每个 `items[].latePayment` 块；法条索引包括每个 article 与审查指南 section。
2. 为该条目的 `sourceDoc` 补上官方文书，或在记录文书之前把 `verifiedOn` 设为 null。
3. 重启部署，确认 `patent-fees` 与 `patent-law` 插件正常加载。对 `legal-law`，执行一次核验并确认被引法律的索引能解析；错误消息会点名 `sourceDoc` 与 `verifiedOn`。
