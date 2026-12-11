---
kind: upgrade-guide
description: "专利证据检查把使用公开日期与现有技术截止日比较、回退 Wayback 存档日期，且不再把未分类域名按公开处理。"
---

# 使用公开日期、Wayback 回退与公开意图

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-patent-core` 的 `evaluateFourElements()` 新增可选的现有技术截止日参数。`evaluateTypeSpecific()` 与证据规则条件都会传入截止日：使用公开日期不早于截止日时，时间要件判为不满足，说明中写明截止日。月级日期按月末比较，与 `determinePublicationDate()` 口径一致。不传截止日的调用保持原结果。

`determinePublicationDate()` 在页面标注日期存在但不可解析时回退 Wayback Machine 存档日期，结果 `sourceType` 为 `wayback_machine`，`sourceDate` 保留原始标注文本。

`evaluatePublicIntent()` 对 localhost、私有 IPv4 网段以及 `.local`、`.internal`、`.intranet`、`.lan`、`.corp` 主机返回 `restricted`。只有已列入平台分类表的域名（政府、学术、行业权威、新闻、内容、聚合）返回 `public`。其余主机（包括可解析的公网域名）返回 `unknown`，证据报告相应新增一条 major 级真实性缺陷，提示人工核实。

图引擎给每个节点各自一份状态深拷贝，节点就地改写上下文状态不再影响同超步兄弟节点读到的内容。节点增量仍按原规则合并。

## 迁移

1. 直接调用时传入截止日：`evaluateFourElements(span, reference?.date)`。规则条件已自动传入。
2. 修正假定「可解析 URL 即 `public`」的证据类型与意图断言。未列入分类表的域名现在返回 `unknown`，并新增一条真实性缺陷。
3. 页面日期不可解析且来源是存档链接时，结果取 Wayback 日期。
4. 停止写入节点上下文的 `state`，改为返回增量。就地写入现在被丢弃，兄弟节点也看不到。
