---
kind: upgrade-guide
description: "Figure tools adopt a unified relation vocabulary and add relation and case-acceptance fields."
---

# Figure tools adopt relation vocabulary and new relation statuses

English | [中文](guide.zh.md)

## Change

`analyze_patent_figure` now reports `connections[].kind` from the 12 PDIR `RelationKind` values or `unknown` (the old `mechanical` value becomes `connects`), and adds optional `connections[].direction` (`directed` or `undirected`). Model-visible tool schemas and snapshots change.

`generate_patent_figure` accepts optional `connections[].kind` (`data_flow`, `control_flow`, `supports`, `connects`; default `data_flow`, with `data_flow`/`control_flow`/`supports` directed and `connects` undirected) and optional `sections.relations` for cross sections, whose endpoints are `parts[].label` values.

`compare_patent_figure_analysis` accepts optional `relations` and `figureNumber` on each side, returns `expectedRelationCount`, `actualRelationCount` and `relationStatus`, and adds relation findings (`missing-relation`, `unexpected-relation`, `reversed-relation`, `relation-kind-mismatch`, `relation-figure-mismatch`). A relation whose direction is missing or whose kind is `unknown` is `not_assessed`.

`check_claim_figure_coverage` accepts optional `figure_number` and `relation` on a binding and optional `relations` per figure. It adds `referenceStatus`, `relationStatus` and `semanticReviewStatus` to its output and new relation finding codes; `covered` remains for one release and no longer represents the three statuses.

`verify_patent_figure` adds optional `parent_acceptance_ref` to merge a figure record into an existing case-level acceptance file and return a new `figure_acceptance@` reference.

Affected: callers that pin tool schemas or snapshots, read `analyze_patent_figure` connection kinds, or treat `covered: true` as full coverage.

## Migration

1. Replace `mechanical` with `connects` when reading `analyze_patent_figure` connections; treat a missing `direction` as not assessed rather than absent.
2. Pass `relations` (with `direction` where known) to `compare_patent_figure_analysis` when topology matters, and read `relationStatus` alongside `status`.
3. For `check_claim_figure_coverage`, read `referenceStatus`, `relationStatus` and `semanticReviewStatus` instead of `covered`; pass per-figure `relations` or the relation status stays `not_assessed`.
4. Pass `parent_acceptance_ref` when aggregating multiple figures into one case acceptance file.
5. Refresh snapshots that pin the changed tool schemas.

Confirm: a `block_diagram` connection with `kind: "connects"` projects as an undirected `connects` relation; an `analyze_patent_figure` connection without `direction` yields `relationStatus: "not_assessed"`; adding a second figure with `parent_acceptance_ref` returns a file containing both figure records.
