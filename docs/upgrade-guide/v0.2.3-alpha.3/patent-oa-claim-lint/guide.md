---
kind: upgrade-guide
description: "The office-action response manifest gains a deterministic claim_lint stage, so patent_oa_response_v1 runs 16 stages instead of 15."
---

# Office-action responses gain a claim form check

English | [中文](guide.zh.md)

## Change

`patent_oa_response_v1` gains a deterministic `claim_lint` stage between `amendment_basis` and `legal_gaps`. The manifest runs 16 stages instead of 15; model-backed stages stay at five, because the new stage makes no model request.

The stage decides defects of the amended claims that are mechanically checkable: numbering continuity (Rule 22(2)), reference direction, the alternative-only form for multiple dependent claims and the bar on using one as a basis for another (Guidelines Part II Chapter 2, 3.3.2), and the requirement that a dependent claim further limit the cited claim by additional technical features (Rule 23(3)).

It reads the amended claims from the response the run already produces: the section under a `修改后权利要求` heading in `draft`, then a claim draft, then a caller-supplied `claims` value, and otherwise a degraded result. The report's first line names the source it checked, because `claims` can hold the examiner's quotation rather than the applicant's text.

Output keys: `claim_lint_report` (primary), `claim_lint_passed`, `claim_lint_findings`.

Affected: anything that pins the stage count or stage order of `patent_oa_response_v1` — run records, expected outputs, cost estimates, and the team composition skill.

## Migration

1. Re-record expected output that pins the `patent_oa_response_v1` stage list or count.
2. Update cost estimates that multiply by 15 stages; the count is 16 and the model-call count is unchanged.
3. Gate on `claim_lint_passed` where a response should block on claim form; the stage degrades instead of failing when no claim text is available.

Confirm: a run of `patent_oa_response_v1` lists `claim_lint` between `amendment_basis` and `legal_gaps`, and a response whose amended claims skip a number sets `claim_lint_passed` to false with a `numbering` finding.
