---
kind: upgrade-guide
description: "Approval signing now requires a non-blank issuer and signing key configured together and rejects whitespace-only receipt actors."
---

# Approval signer settings must be configured as a non-blank pair

English | [中文](guide.zh.md)

## Change

Previously patent-tools, patent-workbench, figure capability preflight, and managed readers accepted a single-sided or whitespace-only approval issuer or signing key, and `ManagedWorkbenchCaseReader` could trust an issuer without any signing key. Configuration, receipt validation, and verification now share `resolveApprovalSignerSettings`: a configured signer needs a non-blank issuer (trimmed before recording) and a non-blank signing key (validated without trimming, so HMAC output is unchanged). A single-sided or whitespace-only pair fails plugin load, service/reader/writer construction, or `record_figure_review` instead of enabling a predictable key or trusting unsigned receipts. Approval receipts also reject whitespace-only `reviewer` and `issuer` values, and signing or verification rejects whitespace-only keys.

## Migration

1. Configure `figureApprovalIssuer` and `figureApprovalKey` together with non-blank values; configure `figureWaiverApprovalIssuer` and `figureWaiverApprovalKey` together with a distinct issuer, and workbench `approvalIssuer`/`approvalKey` together. Omit unused optional fields instead of setting whitespace-only values (the workbench's default pair of empty strings still disables signing).
2. Ensure any trusted issuer is accompanied by its signing key; re-create managed readers and writers with the corrected pair.
3. Confirm: the profile and workbench load, a signed receipt verifies with the original key (including leading or trailing spaces), recorded issuers are trimmed, and single-sided or whitespace-only settings fail before signing or verification.
