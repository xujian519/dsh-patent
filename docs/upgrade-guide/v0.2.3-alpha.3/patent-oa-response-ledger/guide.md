---
kind: upgrade-guide
description: "The office-action response manifest gains a deterministic response_ledger stage, so patent_oa_response_v1 runs 17 stages instead of 16."
---

# Office-action responses gain a compliance ledger

English | [中文](guide.zh.md)

## Change

`patent_oa_response_v1` gains a deterministic `response_ledger` stage between `claim_lint` and `legal_gaps`. The manifest runs 17 stages instead of 16; model-backed stages stay at five.

The stage folds the findings of four deterministic checks into one ledger: `response_check_violations` and `response_concision_violations` (compliance blocks, concision warns), `adversary_review_disputes` (disagreements and baseline misses only — an `agreement` is not a defect), `amendment_basis_violations`, and `claim_lint_findings`. Each finding carries a stable id (`oa:<ruleId>`, `adv:<statute>@<claims>`, `amend:<claim>`, `lint:<rule>@<claim>`) so a later round can align on it without depending on wording.

It reads structured arrays only; it never parses the rendered Chinese reports. A source that did not produce an array is reported as missing in the ledger rather than counted as clean, and a round where all four are missing degrades instead of passing.

Output keys: `response_ledger_report` (primary), `response_ledger_passed`, `response_ledger_matrix`.

Affected: anything that pins the stage count or stage order of `patent_oa_response_v1`, and `legal_gaps`, which gains a `response-ledger` item at `warn` severity.

## Migration

1. Re-record expected output that pins the `patent_oa_response_v1` stage list or count.
2. Update cost estimates that multiply by 16 stages; the count is 17 and the model-call count is unchanged.
3. Read `response_ledger_matrix.blockingOpen` when a response should block on unsold findings; the stage degrades rather than failing when no source produced structured findings.

Confirm: a run lists `response_ledger` between `claim_lint` and `legal_gaps`, and a run whose compliance check reports a violation yields `blockingOpen` of at least 1 with `response_ledger_passed` false.
