---
kind: upgrade-guide
description: "A deterministic figure-mark consistency stage joins the disclosure and patentability chains; it reads the configured figure numerals table, reports two-way mismatches and figure-number gaps, and needs workflowStageBudget 32."
---

# Figure-mark consistency

English | [中文](guide.zh.md)

## Change

`patent_disclosure_v1` and `patent_patentability_v1` gain a `figure_consistency` stage after `spec_check`. The atomic `figure-consistency` handler is deterministic and reads `Config.figureNumeralsFile` (default `.sati/figure-numerals.json`) as the only mark source; no copy of the table enters workflow state. The disclosure chain grows from 29 to 30 stages, the patentability chain from 16 to 17; model-calling stages stay at 14 and 5.

The stage extracts body marks with the existing dual-form parser (`壳体（10）` and `壳体10`, never `图1`) and compares them both ways with the table for the resolved scope (`caseId`, its path base, title, or the only table when no case identifier is present). A body numeral missing from the table is an error; a table numeral absent from the body is a warning. Body figure references must fall inside the drawing-description entries; their numbers must be contiguous, ordered, and duplicate-free, and must equal `drawing_count` when that field is supplied.

No drawings or `figureConsistencyEnabled: false` writes `figure_consistency_scope: 'not_applicable'`. An empty table, no matching scope, or a letter-suffixed figure number (`图1A`, outside the first deterministic rule set) writes `'not_assessed'`. Both are recorded by the warn-level `figure-consistency` checkpoint in the `disclosure` and `patentability` `legal-gaps` profiles, so neither reads as a pass. An unassessed figure check stays for manual review and triggers no rewind.

## Migration

1. Raise `workflowStageBudget` to at least 30 (the shipped preset uses 32). The repository default stays 29 as the cost sentinel, so an unconfigured deployment now rejects the 30-stage disclosure manifest at plugin load.
2. `figureConsistencyEnabled` defaults to `true`. Set it to `false` to keep the stage but record `not-applicable`; the check neither blocks nor triggers a rewind.
3. Expect `figure_consistency_report`, `figure_consistency_passed`, `figure_consistency_findings`, `figure_consistency_scope`, and `figure_consistency_status`. Scope values `not_assessed` and `not_applicable` are states, not case ids; `legal-gaps` also reads the legacy spellings for one release.
4. A failed check is a warn-level `legal-gaps` item; it does not flip `legal_gaps_passed`. Treat the findings as review prompts until field calibration supports blocking.
5. Existing runs and records are unaffected until the new stage executes.

**Rollback cost.** Removing the stage restores 29 disclosure stages and 16 patentability stages, and the preset may drop its 32. Keeping the stage adds one deterministic execution per run; it calls no model and triggers no rewind. A `legal_gaps` rewind caused by another gap still reruns `draft_specification → spec_check → figure_consistency → enablement_report → claim_breadth → slop_clean → draft_review` and the later stages; `draft_review` may run three rounds, so the worst case is about 40 stage executions with four extra model calls.

Confirm: a body numeral absent from the table fails; a table numeral absent from the body only warns; `图1` and `图3` with a missing `图2` report a gap; a consistent specification passes; no drawings or the switch off reports not applicable; a letter-suffixed figure number reports not assessed.
