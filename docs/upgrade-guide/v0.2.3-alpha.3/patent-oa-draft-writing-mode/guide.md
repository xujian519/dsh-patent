---
kind: upgrade-guide
description: "The patent preset's draft stage now receives three office-action writing patterns in all four model chains, and OA revision rounds degrade explicitly when no previous-round claims artifact is passed."
---

# Patent drafting stages gain writing patterns and explicit revision-round degradation

English | [中文](guide.zh.md)

## Change

The shipped `patent` preset declares `stagePatterns.draft` with three office-action patterns (`wp-oa-novelty-separate`, `wp-oa-inventiveness-3step`, `wp-oa-clarity-support`). `stagePatterns` keys by stage id alone, and `draft` exists in four model chains — patentability, office-action response, invalidation, and reexamination — so every chain's `draft` stage prompt now ends with a `【本阶段写作模式】` block compiled from those patterns. Stages without a declared map keep their previous prompt bytes.

The office-action `draft` guidance also changes its revision-round rule. A revision round now trusts only a `oa_previous_claims@digest` artifact reference passed by the caller. With that reference, the draft must state each amendment's before-text, after-text, and support in the original specification or claims, and restate claim 1. Without it, the draft states that the claims are unamended, restates claim 1, and closes with the single line `缺少上一轮交付物，修改事实未核对`; it must not infer amendments from `claims` parameter numbering, guess the previous round's content, or write conditional phrasing such as `删除前次答复中的进一步限定（如有）`.

The draft prompt grows by roughly the three-pattern block — measured at about 7.0k characters against a 2.5k-character static instruction in `patent_oa_response_v1` — so every `draft` call in the four chains costs the corresponding input tokens.

## Migration

1. Deployments that pin draft-stage prompt content or token budgets should account for the appended block; redeploy the `patent` preset to pick it up. A deployment that does not want the patterns removes `stagePatterns.draft` from its `writing-patterns` row; the schema requires 3 to 5 ids, so keep or drop the whole entry rather than trimming it.
2. Callers that pass `oa_previous_claims@digest` keep the established amendment narrative; callers that do not now receive the explicit degradation line instead of conditional revision phrasing.
3. Re-record recorded-session fixtures only if they pin the assembled draft prompt; keyless replay scripts built from `patent/model-call` events are unaffected because that event does not record the prompt.

Confirm: a `patent_oa_response_v1` run whose draft stage executes ends with the `【本阶段写作模式】` block listing the three pattern ids, and a revision round started without `oa_previous_claims@digest` contains `缺少上一轮交付物，修改事实未核对` and no conditional amendment statement.
