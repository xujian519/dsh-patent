---
kind: upgrade-guide
description: "Figure images stop drawing page numbers, page numbers move to DOCX/PDF, CNIPA defaults to A4 with captions, filed figures are gated for captions, and the sheet_number inputs are deprecated."
---

# Figure page numbers move to the filing document

English | [中文](guide.zh.md)

## Change

`generate_patent_figure`, `generate_structure_figure`, and their panel outputs no longer draw a page number into any SVG, PNG, or PDF. A figure image no longer carries `data-dsh-role="sheet-number"`, and the "未写页码" warning is gone.

Page numbers now belong to the filing document. `build_patent_filing` writes DOCX page numbers through the template footer `PAGE` fields. `render_patent_document` stamps `N/M` on each PDF page after the Chrome render. HTML is a preview: it shows the total page count returned by the PDF pass and hides that line when printed.

`sheet_number`, `sheet_index`, `sheet_total`, and `sheet_font_mm` remain accepted for one release. Passing any of them emits a deprecation warning and changes nothing; `SubmissionLayout.sheetNumber` returns an empty string and is marked `@deprecated`. The next release removes the inputs.

`figureTargetOffice` is a new `@deepseek-ai/dsh-patent-tools` configuration field. Its default is `cnipa`, so a call that omits `target_office` now lands the figure on A4 with a caption. Pass `target_office: 'none'` for one call, or set `figureTargetOffice: none` for the deployment, to keep a tight drawing with no submission layout. CNIPA single-figure output now carries "图1"; PCT and USPTO single-figure output stays unnumbered.

Affected: deployments that rely on unconfigured figure output, callers that pass page-number inputs, and snapshots or golden outputs that assert the old image bytes.

`build_patent_filing` now checks every `.svg` figure before rasterization for a visible `<text data-dsh-role="caption">` or a non-empty `data-dsh-caption` metadata; submission pages write that metadata, so it survives text-to-path. Text inside comments or `defs`/`symbol`/`clipPath`/`mask` blocks does not count. The new `figureCaptionGate` setting records a hint by default and rejects the build under `error`; the next release changes the default to `error`. Bitmaps cannot be inspected, so an undeclared bitmap yields a hint. `captionInImage` declares one boolean per figure and must match `figureFiles` in length. `verify_patent_filing` cannot see captions inside the embedded images, so this build-time gate is the only caption check.

## Migration

1. Remove `sheet_number`, `sheet_index`, `sheet_total`, and `sheet_font_mm` from figure tool calls. Read page numbers from the DOCX/PDF instead of `layout.sheetNumber`.
2. If a caller needs the old tight canvas, pass `target_office: 'none'` on that call or set `figureTargetOffice: none` in the `@deepseek-ai/dsh-patent-tools` plugin config.
3. Set `figureTargetOffice` explicitly when a deployment must not use the CNIPA default. Accepted values: `cnipa`, `pct`, `uspto`, `none`.
4. Re-record expected SVG output where the old page-number element or the missing CNIPA single-figure caption was pinned. Expect a caption line and A4 layout.
5. Confirm: a CNIPA figure without `target_office` contains "图1" and no `sheet-number`. Build a DOCX and a PDF; each page carries a page number, and passing `sheet_number: false` adds no page number to the figure.
6. Add a caption or `data-dsh-caption` to figures that lack one, or declare `captionInImage`. Set `figureCaptionGate: error` once the figure library is clean.
