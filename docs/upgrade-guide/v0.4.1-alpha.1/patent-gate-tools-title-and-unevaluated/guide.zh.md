---
kind: upgrade-guide
description: "rule_check 无可评估规则时改为报错并为双输入未评估结果加 unevaluated，domain_check 新增 title 且缺输入时把宣传语清单项判为 manual。"
---

# 专利门禁工具在缺输入时失败关闭

[English](guide.md) | 中文

## 变更

过去 `rule_check` 在 scope 或领域过滤后没有可评估规则时，以及 scope 只含被跳过的双输入规则且没有可解析通知书时，仍返回 `blocked: false` 的成功结果并渲染“无违规”。现在没有任何规则适用于该 scope 时抛出 `invalid_tool_input` 代码的 `PatentToolError`。只有双输入规则适用且均未评估时，结果携带 `unevaluated: true` 并渲染“未评估”而不是“无违规”；调用方不得把它当作通过。

`domain_check` 新增可选 `title` 输入，并为宣传语规则声明规则级依赖：`commercial-language` 需要 `claims`，`abstract_commercial_advertising` 需要 `abstract`，`title_prohibited_word` 需要 `title`。缺少输入时，受影响的清单项（包括 `MECH-DC-004` 与 `SOFT-DC-004`）报 `manual`，原因点明缺失输入与未执行规则；不再因为规则未命中而判 `pass`。

## 迁移

1. 更新调用 `rule_check` 的脚本与模型提示：把抛出的 `invalid_tool_input` 错误当作配置问题，检查 `scope`、规则域与规则资产，而不是重试同一输入。
2. 处理 `rule_check` 结果时，先把 `unevaluated === true`（以及渲染文本“未评估”）与空 `violations` 区分开，不得直接视为干净；需要评估双输入规则时提供 `notice`。
3. 申请文件相应部分可得时，向 `domain_check` 传入 `title`（以及 `claims`、`abstract`），并逐项复核 `manual` 项及其原因。
4. 确认：没有可评估规则的 scope 抛出错误；带解析通知书的双输入运行报告已评估或已跳过规则而非 `unevaluated`；输入齐全时 `domain_check` 的 `MECH-DC-004` 与 `SOFT-DC-004` 可通过，省略 `title` 时它们报 manual 且原因含“未执行规则：title_prohibited_word”。
