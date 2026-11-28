# Agent Note: Patent figure page numbers move to the document layer

Status: proposed

English | [中文](2026-11-29-patent-figure-page-numbers-document-layer.zh.md)

## Problem

The figure tools draw a page number into every SVG when a target office is set. That number belongs to the figure image, so a figure reused in a merged filing carries a page number that conflicts with the filing's own pagination. The delivered DOCX keeps its template footer `PAGE` fields, while the PDF is printed with `--no-pdf-header-footer` and HTML has only a static footer placeholder, so two of the three document channels carry no page number.

The same default gap leaves CNIPA single-figure output unnumbered: `office-profile.ts` sets `captionOnlyWhenMultiple` for every office, while the specification always describes the first figure as "图1". A filing created without `target_office` therefore has neither a target page nor a figure caption, and the delivery gate has no caption evidence to check.

## Proposal

Page numbers become a document property. Figure images carry no page number in any office or format. DOCX and PDF carry per-page numbers; HTML is a preview that shows the total page count and hides it when printed, because browser print engines do not provide per-page counters.

The patent-tools configuration gains `figureTargetOffice`, defaulting to `cnipa`, with `none` available per deployment and per call. CNIPA single-figure output gains a caption. The `sheet_number`, `sheet_index`, `sheet_total`, and `sheet_font_mm` inputs stay for one release as deprecated no-ops that emit a warning; `SubmissionLayout.sheetNumber` returns an empty string during that window and is marked `@deprecated`.

Three product constraints govern the change:

- Acceptance follows Chinese patent practice. US and PCT behavior remains a reference capability.
- Figure images never carry page numbers. DOCX and PDF own per-page numbers; HTML reports the total only.
- Figure leader lines must not cross, and crossing must be checkable.

## Alternatives considered

**Keep page numbers in the image.** Rejected: a figure reused in a merged filing inherits a page number that belongs to another document, and the four delivered cases already delete it by hand.

**Use "第N页 共M页" in PDF.** Rejected for the first release: it needs an embedded Chinese font. The numeric `N/M` form is stable across platforms; Chinese wording remains a later option.

**Paginate HTML with JavaScript.** Rejected: browser pagination is not reproducible, and `@page` cannot count pages. HTML stays a preview and PDF/DOCX provide the authoritative page numbers.

**Default to no submission layout.** Rejected: it preserves today's missing-caption path. `none` remains available for callers that need a tight drawing with no page layout.

## Acceptance criteria

- All three offices emit SVG with no `data-dsh-role="sheet-number"` element and no page-number drawing call.
- DOCX has a `PAGE` field in each section's effective default footer; PDF has one stamped number per page; HTML shows the total returned by the PDF pass.
- CNIPA single- and multi-figure SVG output contains "图1" or "图N"; `generate_structure_figure` follows the same caption rule.
- Passing a deprecated page-number input produces a warning and `layout.sheetNumber === ''`.

## Risks

`pdf-lib` must pass ESM, source-launch, CI, and atomic-write checks before PR-1 depends on it; rejection degrades PDF to no page numbers and needs product sign-off. The default target office changes every generated figure's canvas and caption, so snapshots and upgrade guides move with PR-3. Caption evidence must survive Inkscape text-to-path through `<metadata data-dsh-caption>`, which is the largest failure mode in the caption gate.
