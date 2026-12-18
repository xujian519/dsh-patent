---
kind: upgrade-guide
description: "Specification validation now separates claim figure-mark references, specification support and description/figure mark correspondence, and corrects utility-model drawing citations."
---

# Figure mark references and legal citations are separate

English | [中文](guide.zh.md)

## Change

`validate_specification` now reports claim figure-mark references under `claim_figure_mark_reference`, separate from `claim_coverage` (whether claim features appear in the specification) and `figure_mark_consistency` (two-way description/figure mark correspondence). A claim mark reference is `not_applicable` when the claims cite no marks, `passed` or `failed` against the figure marks, and `not_assessed` when the claims are missing or contain unbracketed mark-like tokens; a figure-analysis run without reliable claims lists a non-blocking `claim-figure-marks` not-assessed item.

The utility-model missing-drawings violation now cites 《专利法实施细则》第二十条第五款 and 《专利审查指南》第一部分第二章 7.3; Patent Law Article 27 governs design images and photos. Claims no longer satisfy a specification-body mark mention, a numeral-table entry no longer suppresses a dangling mark missing from the analysed figure, and step ordinals or physical quantities are no longer read as component marks. `FigureConsistencyEvaluation` adds `claimMarkReferences` and `markCorrespondenceStatus` without removing existing fields.

Affected: consumers filtering `validate_specification` violations or `not_assessed` ids, and callers of the figure-consistency evaluator.

## Migration

1. Route claim bracketed-mark findings by `claim_figure_mark_reference`; keep `figure_mark_consistency` for `figure-mark-unlisted`, `figure-mark-dangling` and `figure-mark-unmentioned`.
2. Handle the optional `claim-figure-marks` not-assessed item when figure analysis is present without claims or with unreliable claim mark syntax; it is not a blocking rule.
3. Re-run specification checks for cases whose figure marks appeared only in claims or the numeral table: previously suppressed unmentioned warnings or dangling errors now surface.
4. Update evaluator consumers to read the new fields where needed; existing fields retain their meaning.
