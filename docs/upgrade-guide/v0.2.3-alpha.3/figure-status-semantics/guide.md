---
kind: upgrade-guide
description: "Figure comparison and consistency reports add a four-state status; consistent remains for one release."
---

# Figure checks report four-state status

English | [中文](guide.zh.md)

## Change

`compare_patent_figure_analysis` and `check_patent_figure_consistency` now return `status`: `passed`, `failed`, `not_assessed`, or `not_applicable`. `consistent` keeps its old shape and now equals `status === 'passed'`, so it is `false` when the input was not assessed.

`compare_patent_figure_analysis` reports `not_assessed` when both sides have no marks. `check_patent_figure_consistency` reports `not_assessed` when `claim_context` is missing or no numeric mark can be compared. A blocking defect plus an unmeasured check is `failed`.

The `figure-consistency` atom adds `figure_consistency_status`; `figure_consistency_passed` remains for one release. The atom now writes `figure_consistency_scope: not_assessed` / `not_applicable`; `legal-gaps` also reads the legacy `unassessed` / `not-applicable` spellings for one release, and reads the new status first.

The tool boundary still rejects an empty `figures` or `bindings` array with `invalid_tool_input`; the pure functions can return `not_assessed` for an empty input.

Affected: workflow consumers that treated `consistent: true` or an empty findings array as a pass, and snapshots that pinned the old tool descriptions.

## Migration

1. Read `status` instead of `consistent` or `findings.length === 0`. Treat `not_assessed` and `not_applicable` as neither pass nor failure.
2. Supply `claim_context` to `check_patent_figure_consistency` when claim/description alignment must be assessed.
3. Keep `figures` and `bindings` non-empty at the tool boundary; empty arrays remain input errors.
4. Update snapshots that pinned the old tool descriptions.

Confirm: two empty component lists return `status: "not_assessed"` with `consistent: false`; a missing mark returns `status: "failed"`; a clean comparison with marks returns `status: "passed"`.
