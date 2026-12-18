---
kind: upgrade-guide
description: "Figure case checks now share one per-figure collection service, so legacy or basic figures are reported as unassessed instead of failed and partial figure sets cannot claim the whole case passed."
---

# Figure case checks follow per-figure evidence

English | [中文](guide.zh.md)

## Change

Before, `verify_patent_figure` wrote case checks only when `claims` were supplied, treated legacy v1 artifacts as having no marks, and both filing gates skipped all case checks when any selected figure was `basic`. Figures were also paired with delivery references by array position.

Now the case checks come from one per-figure collection and per-rule evaluation shared by acceptance writing, `build_patent_filing`, and `verify_patent_filing`. `verify_patent_figure` always records `case.checks`; a figure without structured PDIR facts (legacy v1 or basic-only) is reported with its figure number and reason as `not_assessed` rather than as a failure, determinable conflicts among PDIR figures still fail when another figure is basic, and an all-basic case leaves the case rules not applicable to the basic route. Figure order follows explicit figure numbers in delivery manifests, and a figure set whose PDIR declares more figures than the acceptance file covers is reported as partial rather than passed.

The capability request `CaseCheckVerificationRequest.acceptance` is optional; a verifier can read the acceptance file itself. `@deepseek-ai/dsh-patent-workflow/artifacts` exports `readFigureAcceptanceFile` and bumps `ARTIFACT_API_VERSION` to `7`.

Affected: callers that inspect written `figure-acceptance.json` `case.checks`, mixed PDIR/basic filing workflows, and consumers reading `ARTIFACT_API_VERSION`.

## Migration

1. Re-run `verify_patent_figure` with `claims` for each figure of any mixed PDIR/basic or legacy case whose acceptance file was written before this change, merging with `parent_acceptance_ref`. The new run records per-figure reasons and consistent case checks.
2. In `figureEvidenceGate: error` workflows, either convert remaining basic figures to v2 PDIR artifacts or keep the whole case on the basic route; a mixed case now fails on the unassessed figure instead of silently passing.
3. If a consumer pins `ARTIFACT_API_VERSION`, update the expected value to `7`; no other artifact subpath names changed.
4. Confirm that re-running `build_patent_filing` and `verify_patent_filing` on the rewritten acceptance reports the same case-check statuses and figure-number locations.
