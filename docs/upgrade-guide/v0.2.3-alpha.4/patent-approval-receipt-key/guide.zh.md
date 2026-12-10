---
description: "审批 receipt 的签发与校验拒绝空密钥，不再产出无签名 receipt。"
kind: upgrade-guide
---

# 审批 receipt 签发要求非空密钥

[English](guide.md) | 中文

## 变更

`approvalReceiptSignature`、`signApprovalReceipt` 与 `verifyApprovalReceiptSignature` 现在对空签名密钥抛 `ApprovalReceiptError('signature-invalid')`。校验先拒绝空密钥，再判断无签名 receipt，空密钥不再被当成「没有签名」。配置了真实密钥时，不带 `signature` 的 receipt 仍按无签名校验。

## 迁移

1. 所有签发或校验附图审批的部署都配置非空 `figureApprovalKey`。
2. 删除空字符串密钥；未配置密钥应当是「不签名」，不要写成空串。
3. 依赖旧「无签名」返回值的运行时代码，在密钥为空时改为处理 `signature-invalid` 的 `ApprovalReceiptError`。
