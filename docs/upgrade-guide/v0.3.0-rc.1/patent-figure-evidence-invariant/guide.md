---
kind: upgrade-guide
description: "Filing and assembly now require a case-level figure acceptance reference; figureEvidenceGate defaults to error, assemble_patent_figures takes figures with figure numbers, and the delivery record is version 2 with every figure binding."
---

# Figure evidence is required before filing and assembly

English | [中文](guide.zh.md)

## Change

`figureEvidenceGate` now defaults to `error` in both the plugin config and direct library calls. A filing with figures must provide a case-level `acceptance_ref`; the build evaluates every draft figure 1..N with the same criteria (formal PDIR v2 artifact, five recomputed checks, `consistent=true`, no blocking or unassessed issue, approved manual review with a verifiable receipt, and matching source bytes). The previous `warning` default silently let a filing through when no acceptance reference was given.

`assemble_patent_figures` now takes `acceptance_ref`, `figures: [{ path, figure_number }]` and an optional `case_id` instead of `figure_paths`. The array order is the sheet order, and each `figure_number` must equal its index + 1. `figureAssembleGate` defaults to `require`, which rejects a missing or failed acceptance with `figure_evidence_rejected`; `warn` keeps the layout but marks the result `degraded` and must be limited to named, dated exemptions. The tool schema has no `force` or `skip` parameter.

The delivery record is version 2 and stores every figure binding (`figures[]`). `verify_patent_filing` walks every figure in the record; `figure_delivery_refs` supplies the matching content-addressed delivery references. Version 1 records remain readable for existing filings.

`analyze_patent_figure` guidance now uses `image_path`; an SVG input must be rasterized to PNG first.

## Migration

1. Before filing or assembly, run `verify_patent_figure` to write `acceptance_out` and `record_figure_review` to issue the approval receipt; pass the returned `figure_acceptance@…` reference as `acceptance_ref`.
2. Change `assemble_patent_figures` callers from `figure_paths: [...]` to `figures: [{ path, figure_number: 1 }, …]` and pass `acceptance_ref` plus `case_id`.
3. Pass `figure_delivery_refs` from `build_patent_filing` to `verify_patent_filing` for multi-figure filings. `figure_delivery_ref` remains for a single figure.
4. Existing cases are blocked until they have an acceptance record. For a trial or a named, dated exemption, set `figureEvidenceGate: warning` or `figureAssembleGate: warn` and treat the result as `degraded`, never as a formal deliverable.
5. A deployment that has not published `patentFigureCapabilities` now reports `setup_required` under the default gate instead of recording a warning.

**Rollback.** Set `figureEvidenceGate: warning` and `figureAssembleGate: warn` to restore the previous permissive behavior and mark outputs `degraded`. Version 1 delivery records still verify. Reverting the package restores the old defaults; already written version 2 records remain readable by the newer reader.
