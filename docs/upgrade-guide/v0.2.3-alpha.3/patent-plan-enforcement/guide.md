---
kind: upgrade-guide
description: "The shipped patent preset now enforces compiled plans, so invalidation and reexamination runs skip the analysis stages their asserted grounds do not select."
---

# Patent workflows enforce compiled plans

English | [中文](guide.zh.md)

## Change

The shipped `patent` agent preset sets `planCompilation: enforce` on `@deepseek-ai/dsh-patent-workflow`; it previously ran `shadow`, which recorded the plan without applying it. An invalidation or reexamination manifest run now executes only the analysis stages its asserted grounds select: `novelty` and `inventiveness` run when the request asserts the corresponding ground, and `citation-check` runs only when one of them runs. Every unannotated stage stays mandatory.

The run still appends the ignorable `patent/plan-compiled` event and writes `data/cases/<caseId>/outputs/plan-selection.json`; the result carries `planId`, now with `applied: true`. An empty, all-negated, or unregistered ground signal falls back to running every analysis stage, as does a compilation error, so the direction of a miss is extra model calls rather than a missing analysis. `legal-gaps` reports a ground whose analysis was skipped as `not-selected` instead of `not-assessed`, and an enforced plan changes the draft prompt's upstream context.

`patent-plan-shadow-report` remains available, but it now audits recorded selections and coverage gaps instead of gating the switch to `enforce`.

## Migration

1. To keep running every analysis stage, set `planCompilation: off` for `@deepseek-ai/dsh-patent-workflow` in the deployment patch; `shadow` records the selection without applying it.
2. Re-record expected output that pins the executed stage list of an invalidation or reexamination run whose input asserts only some grounds.
3. Expect `applied: true` and a `planId` on runs that compiled a plan; the delivery gate still matches a run by `manifestId` and `ok: true`, so it needs no change.

Confirm: a run whose input asserts only 专利法第26条第4款 executes neither `novelty` nor `inventiveness` and reports those grounds as `not-selected`; a run whose input carries an unregistered ground executes both analysis stages.
