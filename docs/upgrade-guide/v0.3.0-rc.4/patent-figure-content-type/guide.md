---
kind: upgrade-guide
description: "Figure rules now separate raster containers from photos, evaluate utility-model structure expression from drawing type and evidence, and thread and cross-check application type across draft, PDIR, acceptance and preflight."
---

# Figure content, containers and application type

English | [中文](guide.zh.md)

## Change

Figure content assessment now lives in `assessFigureContent` (drawing-type registry). For a utility model, effect/performance types and process types (flow, state, sequence) fail deterministically even when the figure name is renamed; structural types (`mechanical.section`, `mechanical.assembly`, `mechanical.structure`, `electrical.circuit`, schematics) pass only with locatable component, view or relation evidence and line-art/CAD source evidence. Missing evidence is `not_assessed`, and figure-name matching is only a clue. In `validate_specification`, `utility_model_figure_content` no longer follows figure names alone; a blocking `figure-structure-expression` not-assessed item is added when structure evidence is missing. `checkUtilityModelFigureContent` keeps its signature but accepts optional `figureAnalysis` and returns only deterministic violations.

A raster container is no longer treated as a photo. In delivery review, `<image>` without content evidence reports an unassessed `figure-raster-container` finding; `figure-photo` is emitted only when `figure_content` (or `figureContent` option) declares `source=photo`, and a utility-model photo needs `photoExceptionConfirmed`. Findings and `verify_patent_figure` output add `not_assessed: true` for unassessed items. In `build_patent_filing`, `.png/.jpg/.jpeg` or an SVG `<image>` carries a raster container: a utility model without `source=line-art` rejects with `filing_raster_container_unverified`; `source=photo` rejects with `filing_utility_model_photo` unless `photoExceptionConfirmed` is true; an invention reports a container or photo hint.

`FigureContentIdentity` (content, source, purpose) is recorded on plan items, PDIR figures, acceptance records and preflight inputs; optional `figureContents` (aligned with `figureFiles`) is accepted by drafts and `FilingContent`. Application type is cross-checked across draft, content model, PDIR artifact and acceptance record: conflicts reject with `filing_application_type_conflict` or preflight rule `application_type_conflict`, and `verify_patent_figure` rejects a `patent_type` that disagrees with the artifact. Acceptance records add optional `applicationType` and `content` fields; a v2 acceptance record for a `utility_model` artifact that declares neither `applicationType` nor `reviewCriteria.delivery.patentType` is reported as `not_assessed` and requires supplementing the type; `createFilingPreflightProvider` inputs add `figureContents`.

Affected: consumers of `verify_patent_figure` delivery findings, `validate_specification` rule/not-assessed ids, `build_patent_filing` error codes, and acceptance/preflight readers.

## Migration

1. Pass `figure_content` to `verify_patent_figure` when a figure is confirmed line art (`source=line-art`) or a photo (`source=photo`, plus `photoExceptionConfirmed` and basis where applicable); otherwise handle `figure-raster-container` as unassessed instead of expecting `figure-photo`.
2. Update fixture expectations for `<image>` and bitmap files: containers produce `figure-raster-container` or `filing_raster_container_unverified`, and only declared photos produce `figure-photo` / `filing_utility_model_photo`.
3. Populate `draft.figureContents` for bitmap sources that are confirmed line art or confirmed photo exceptions; provide structured `figure_analysis` (`figureType`, component kinds, connections) when validating a utility model so structure expression can pass.
4. Route utility-model structure gaps by the blocking `figure-structure-expression` not-assessed id; keep `utility_model_figure_content` for deterministic effect/process failures.
5. Align application types across draft, PDIR artifact and acceptance records before formal preflight; handle `application_type_conflict` and `filing_application_type_conflict` instead of defaulting to invention.
