---
kind: upgrade-guide
description: "The OA response chain now compares previous-round claims, exposes a response_diff tool over exact artifact references, and writes oa_previous_claims / oa_previous_claim_strategy back at completion."
---

# Previous-round claim comparison

English | [中文](guide.zh.md)

## Change

`response_diff` is a new deterministic tool. Its `previous` and `current` arguments are `name@digest` artifact references resolved under `<caseDir>/artifacts/`; the tool reads those exact versions and reports added, removed, amended, renumbered, and unchanged claims. A missing file or digest mismatch fails the call instead of falling back to the newest version. Claims are aligned by normalized text first and by claim number second, so a pure renumbering lands in `renumbered` without also appearing in `removed` and `added`. The tool calls no model, and its `basisHint` is only a candidate location for the A33 check.

`response-plan` now reads `previous_claims` and, when both sides parse, writes `response_diff_report` and `claims_changed` beside the plan. With a previous round present and no textual change, the plan clears the notice-driven amendment rows and states that the claims are unmodified. Without a usable previous round, it writes `artifacts_missing: ['oa_previous_claims']` and the explicit line `缺少上一轮交付物，修改事实未核对`; it does not invent previous content. An unparseable previous text is treated as missing and reported as a `previous-claims-unparseable` gap.

A completed `oa_response` run writes the round's claims back as `oa_previous_claims` and its claim strategy as `oa_previous_claim_strategy`. The closeout prefers `claims_draft` and falls back to `claims` (the claims under review when the response chain has no separate claims stage); the strategy falls back from `claim_strategy` to `claim_strategy_report` to an injected `previous_claim_strategy`. A response that amends claims should pass them as `claims`, because the response body has no structured claims output to copy. A run that paused at an approval gate writes neither.

The artifact read path now distinguishes the two roles. `claims_draft` still injects `claims`; `oa_previous_claims` injects `previous_claims` and, without an explicit `claims` argument, also `claims`. An explicit `claims` argument wins for `claims`, and a fully skipped `claims_draft` appears in `artifactsOverridden`.

## Migration

1. Callers that pass `oa_previous_claims` now get `previous_claims` in addition to the `claims` fallback. An explicit `claims` argument still wins for `claims`.
2. Consumers of `response-plan` that assumed the plan always has a previous round must read `artifacts_missing` and must not read a missing previous round as "the claims are unchanged".
3. `response_diff` requires `caseId` and two exact `name@digest` references. It never resolves by artifact name alone; store the refs returned by the producing run.
4. The tool schema catalog and the `patent-oa-response` tool-schema snapshot now include `response_diff`. Re-record a fixture that pins the full tool list; keyless replay that only replays model calls is unaffected.
5. A paused OA response run writes no `oa_previous_*` artifacts. Resume it to completion before the next round references those names.

Confirm: a completed `patent_oa_response_v1` run with a `caseId` leaves `oa_previous_claims` under `<caseDir>/artifacts/`; `response_diff` on the previous and current refs reports a pure renumbering as `renumbered` with zero `removed` and `added`; and a `response-plan` run without `previous_claims` carries `artifacts_missing: ['oa_previous_claims']` and no fabricated previous-round statement.
