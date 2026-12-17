---
kind: upgrade-guide
description: "Patent filing builds now default to marked review output, reject failed verification atomically, and open formal delivery only with review and signing receipts."
---

# Adopt formal patent filing delivery and review output names

English | [中文](guide.zh.md)

## Change

`build_patent_filing` now defaults to `deliveryProfile: review`. Review outputs use the derived filename `<outputName>（待确认稿，非提交件）.docx` (and matching `.pdf`), record the non-submission mark in DOCX metadata and the report, and write a v3 `.figure-delivery.json` delivery manifest beside the final file. A failed verification now rejects the call and leaves the previous filing and delivery record intact instead of returning `verification.passed: false` with the new file on disk. `claims-spec` rendered by `render_patent_document` is fixed to review and displays 「审阅稿·非提交件」; it no longer switches to a formal submission version.

Formal delivery is available only through `build_patent_filing` with `deliveryProfile: formal`. It requires `draft`, `caseId`, `filing_review_ref`, `signing_receipt_ref` (scope `filing-formal` issued by `record_figure_review`), a passing strict preflight and a `checks-clear` filing review receipt; filenames include `.formal-<draftDigest hex>`. Formal builds with figures also reject with `filing_figure_font_rejected` when the abstract drawing's measured paper font size is below `Config.figureAbstractMinFontSizeMm` (default 1.0 mm) or cannot be measured (raster sources, text-to-path SVGs without generation metadata, or missing placement metrics); review builds add the same reason to `warnings` when placement metrics are present. Existing v1/v2 delivery manifests remain readable and are not upgraded to formal.

## Migration

1. Update callers that read the DOCX path to use the returned `docxPath` or derive the review stem with `（待确认稿，非提交件）`; name any `delivery_pdf` to match that stem.
2. Replace code that treats `verification.passed === false` as a normal build result: catch `filing_verification_failed` and keep the previous file.
3. For formal calls, run `patent_filing_review_v1`, copy its `receipt.draftDigest`, issue `record_figure_review({ scope: "filing-formal", case_id, draft_digest })`, then pass both `filing_review_ref` and `signing_receipt_ref` with `deliveryProfile: "formal"`; configure `patentFigureCapabilities` with preflight, review and approval providers.
4. Replace `claims-spec` formal workflows with `build_patent_filing`; keep `render_patent_document` `claims-spec` only for review drafts.
5. If overriding content-hygiene terms, migrate them from spec `forbid_text` or local lists into `Config.contentHygienePolicy` categories and verify with `pnpm run test:docs` and a formal build.
6. For formal builds with figures, ensure the abstract drawing is an SVG with measurable `<text>` font-size or generation-side `figure-input.json` metadata; lower `Config.figureAbstractMinFontSizeMm` only as a reviewed deployment choice.

Confirm by checking a review build returns a filename and report containing 「（待确认稿，非提交件）」, a failed verification keeps the old DOCX, a formal build emits a digest-named DOCX plus a v3 manifest, and a below-threshold abstract drawing is rejected with `filing_figure_font_rejected` naming the actual value, threshold and measurement source.
