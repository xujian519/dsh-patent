---
kind: upgrade-guide
description: "Figure captions are now verified against the expected figure number, hidden/cropped/duplicate/renumbered captions are rejected, metadata and captionInImage are evidence clues rather than proof, and document-carried captions are checked for position and duplicate drawing."
---

# Figure caption identity and figure order

English | [中文](guide.zh.md)

## Change

Caption checks now accept the expected figure number and the corresponding evidence. `checkSvgCaptionEvidence` and `checkDeclaredCaptionEvidence` replace the boolean metadata shortcut, and `svgHasCaptionEvidence(svg, options?)` is true only when the result passes. For every figure in order, `build_patent_filing` expects `图N` and rejects a visible caption with another number, duplicate captions, hidden or cropped caption text, non-caption figure-like text, and `图1A/1B` renumbering. `captionInImage` only declares that a caption is inside the image; bitmap figures and declaration-only figures are reported as `not_assessed` and are warned or rejected by `figureCaptionGate`. `data-dsh-caption` metadata only aids tracing after text-to-path: metadata-only SVGs fail, while outlined figures pass only when the acceptance binding carries the expected figure number and final figure review passed.

Visible figure-number ranges are now reported by submission layout and sheet results (`visibleCaptions` and `visibleFigureNumbers` on page, sheet and metric results; `visibleFigureNumbers` in layout output and assembled page output). `assemble_patent_figures` rejects a source whose own visible caption disagrees with its expected figure number or cannot be uniquely identified; metadata alone no longer suppresses caption drawing, and abstract figures strip source captions.

When the document carries figure captions, `readDocxDelivery` exposes `figureCaptions` and `invalidFigureCaptions`, and `validateDocxFigureCaptions` checks that each caption directly follows its figure, covers the expected order, has no duplicates and does not duplicate a caption drawn inside the image. `verify.py` applies the same position/order checks to the DOCX drawing section. New error codes are `filing_figure_caption_invalid`, `filing_figure_caption_unverified` and `filing_figure_caption_duplicate`.

Affected: consumers of `svgHasCaptionEvidence`, `build_patent_filing` caption warnings/error codes, `assemble_patent_figures` input validation and output fields, and DOCX delivery readers.

## Migration

1. Replace metadata-only caption fixtures with a visible `data-dsh-role="caption"` element containing the expected `图N`, or add acceptance binding and final figure review evidence for text-to-path outlines.
2. Update `captionInImage` callers: it is a source declaration, so bitmaps need final figure review or acceptance binding to pass the error gate; do not expect it to skip SVG checks.
3. Fix figure sources that carry `图1A/1B`, duplicate captions, hidden/cropped captions, or a figure number that disagrees with its position before running `assemble_patent_figures`; read the new `visibleFigureNumbers` field when auditing output.
4. If your template or pipeline writes document-carried captions, place each `图N` paragraph directly after its figure paragraph, keep one caption per figure in order, and remove any in-image caption or `data-dsh-caption` metadata for the same figure.
5. Handle the new error codes `filing_figure_caption_invalid`, `filing_figure_caption_unverified` and `filing_figure_caption_duplicate` in callers that map `build_patent_filing` failures.
