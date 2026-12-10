---
description: "Approval receipt signing and verification reject an empty key instead of producing an unsigned receipt."
kind: upgrade-guide
---

# Approval receipt signing requires a non-empty key

English | [中文](guide.zh.md)

## Change

`approvalReceiptSignature`, `signApprovalReceipt` and `verifyApprovalReceiptSignature` now reject an empty signing key with `ApprovalReceiptError('signature-invalid')`. Verification rejects the empty key before evaluating an unsigned receipt, so an empty key can no longer stand in for "no signature". A receipt carrying no `signature` still verifies as unsigned when a real key is configured.

## Migration

1. Configure a non-empty `figureApprovalKey` for every deployment that issues or verifies figure approvals.
2. Remove empty-string key values; treat a missing key as "no signing" instead of setting it to an empty string.
3. Runtime callers that caught the old unsigned result must handle `ApprovalReceiptError` with code `signature-invalid` when the key is empty.
