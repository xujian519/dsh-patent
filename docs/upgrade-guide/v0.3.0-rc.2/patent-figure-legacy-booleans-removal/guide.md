---
kind: upgrade-guide
description: "Compare, consistency and coverage tool outputs drop the legacy consistent and covered booleans."
---

# Legacy consistent and covered figure booleans removed

English | [中文](guide.zh.md)

## Change

`compare_patent_figure_analysis` and `check_patent_figure_consistency` no longer return `consistent`; read `status` (`status === 'passed'` is the old true value). `check_claim_figure_coverage` no longer returns `covered`; read `referenceStatus`, `relationStatus` and `semanticReviewStatus`. The same removal applies to the corresponding exported reports in `@deepseek-ai/dsh-patent-tools`.

Tool output schemas set `additionalProperties: false`, so callers or snapshots that still pin `consistent` or `covered` fail validation or diffing.

Affected: SDK or script callers that read `consistent` / `covered`, and fixtures or snapshots pinning the three tool output schemas.

## Migration

1. Replace `result.consistent === true` with `result.status === 'passed'` for `compare_patent_figure_analysis` and `check_patent_figure_consistency`; treat `failed` / `not_assessed` / `not_applicable` as not passing.
2. Replace `result.covered` with `result.referenceStatus === 'passed'` and, when relations are declared, `result.relationStatus === 'passed'`; `semanticReviewStatus` stays `not_assessed` unless a verified review result is supplied.
3. Remove `consistent` / `covered` from fixtures and refresh saved tool schemas.

Confirm: no tool output contains `consistent` or `covered`; a passing comparison or consistency result carries `status: "passed"`; a fully bound coverage result carries `referenceStatus: "passed"`.
