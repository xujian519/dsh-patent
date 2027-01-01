---
kind: upgrade-guide
description: "审批签发现在要求同时配置非空白签发方与签名密钥，并拒绝仅含空白的 receipt 审批人/签发方。"
---

# 审批签发配置必须成对且非空白

[English](guide.md) | 中文

## 变更

过去 patent-tools、patent-workbench、附图能力预检与受管读取器接受单一或仅含空白的审批签发方或密钥，`ManagedWorkbenchCaseReader` 甚至可在没有签名密钥时信任签发方。现在配置、receipt 校验与验签共用 `resolveApprovalSignerSettings`：已配置签发需要非空白签发方（记录前 trim）与非空白签名密钥（只校验不 trim，保持 HMAC 结果不变）。单向或仅含空白的配置会在插件加载、服务/读取器/写入器构造或 `record_figure_review` 时失败，而不是启用可预测密钥或信任未签名回执。审批 receipt 也拒绝仅含空白的 `reviewer` 与 `issuer`，签发与验签拒绝仅含空白的密钥。

## 迁移

1. 同时配置非空白的 `figureApprovalIssuer` 与 `figureApprovalKey`；同时配置 `figureWaiverApprovalIssuer` 与 `figureWaiverApprovalKey`（签发方需不同），工作台的 `approvalIssuer`/`approvalKey` 也须成对。未使用的可选字段请省略，不要设为空白（工作台默认的两个空字符串仍表示禁用签发）。
2. 确保每个可信签发方都配有签名密钥；用修正后的配置重新创建受管读取器与写入器。
3. 确认：profile 与工作台可加载，带首尾空格的原始密钥仍能验签已签发 receipt，记录中的签发方已 trim，单向或仅含空白的配置在签发与验签前失败。
