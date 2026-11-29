# Agent Note: Patent figure page numbers move to the document layer

Status: implemented

English | [中文](2026-11-29-patent-figure-page-numbers-document-layer.zh.md)

## Problem

The figure tools drew a page number into every SVG when a target office was set. That number belonged to the figure image, so a figure reused in a merged filing carried a page number that conflicted with the filing's own pagination. The delivered DOCX kept its template footer `PAGE` fields, while the PDF was printed with `--no-pdf-header-footer` and HTML had only a static footer placeholder, so two of the three document channels carried no page number.

The same default gap left CNIPA single-figure output unnumbered: `office-profile.ts` set `captionOnlyWhenMultiple` for every office, while the specification always described the first figure as "图1". A filing created without `target_office` therefore had neither a target page nor a figure caption, and the delivery gate had no caption evidence to check.

## Decision

Page numbers are a document property. Figure images carry no page number in any office or format. DOCX and PDF carry per-page numbers; HTML is a preview that shows the total page count and hides it when printed, because browser print engines do not provide per-page counters.

The patent-tools configuration has `figureTargetOffice`, defaulting to `cnipa`, with `none` available per deployment and per call. CNIPA single-figure output carries a caption. The `sheet_number`, `sheet_index`, `sheet_total`, and `sheet_font_mm` inputs remain for one release as deprecated no-ops that emit a warning; `SubmissionLayout.sheetNumber` returns an empty string during that window and is marked `@deprecated`.

Three product constraints govern the change:

- Acceptance follows Chinese patent practice. US and PCT behavior remains a reference capability.
- Figure images never carry page numbers. DOCX and PDF own per-page numbers; HTML reports the total only.
- Figure leader lines must not cross, and crossing must be checkable.

The caption gate shipped with the same decision: `build_patent_filing` checks every `.svg` for a visible `data-dsh-role="caption"` or a non-empty `data-dsh-caption` metadata before rasterization, with `figureCaptionGate` defaulting to `warning`. Laid-out pages write that metadata and `outlineSvgText` restores it after Inkscape drops it, so the evidence survives text-to-path. Utility-model filings reject bitmap figures via `draft.patentType`; the optional `figureMinStrokeWidthMm` proxy warns when the thinnest solid stroke falls below the configured value after the two-thirds reduction.

## Alternatives considered

**Keep page numbers in the image.** Rejected: a figure reused in a merged filing inherits a page number that belongs to another document, and the four delivered cases already delete it by hand.

**Use "第N页 共M页" in PDF.** Rejected for the first release: it needs an embedded Chinese font. The numeric `N/M` form is stable across platforms; Chinese wording remains a later option.

**Paginate HTML with JavaScript.** Rejected: browser pagination is not reproducible, and `@page` cannot count pages. HTML stays a preview and PDF/DOCX provide the authoritative page numbers.

**Default to no submission layout.** Rejected: it preserves the missing-caption path. `none` remains available for callers that need a tight drawing with no page layout.

## Consequences

`pdf-lib` was reviewed and accepted (version 1.17.1, MIT, ESM-compatible); the PDF pass stamps `N/M` on every page and the HTML total is backfilled from the same pass. The default target office changes every generated figure's canvas and caption, so the patent session snapshots and the figure upgrade guide moved with it. Deprecated page-number inputs warn for one release and are removed next.

The caption gate buys a check on the only channel that cannot see image content after rasterization; it costs one version of warning-level tolerance before the default becomes `error`. The utility-model photo rule can reject existing bitmap drafts once a caller declares `patent_type: utility_model`; drafts that omit the type keep building with a warning. The stroke-width proxy stays off until a deployment sets `figureMinStrokeWidthMm`.

## Testing

`patent-document/tests/pdf-page-numbers.spec.ts` pins the stamped page count and the untouched file on failure; `render-patent-document.spec.ts` pins the HTML backfill and the PDF-less warning; `patent-filing/tests/figureless-filing-real-engine.e2e.ts` pins the DOCX footer `PAGE` assertion. Caption evidence is covered by `patent-filing/tests/svg-caption.spec.ts`, the engine gate tests, and the Inkscape metadata-restore cases. The keyless session snapshots replay the patent chains through the shipped profiles.
