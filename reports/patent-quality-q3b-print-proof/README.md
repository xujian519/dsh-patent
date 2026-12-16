# Q3b print-proof review package for the abstract figure paper font size

English | [中文](README.zh.md)

This directory supports the Q3b merge prerequisite for print-proof review and the real-sample expansion check; it does not change code behavior or replace a human conclusion.

## Files

- `print-proof.pdf`: printable A4 sheet (2 pages, with a 50 mm print calibration bar and 17 abstract-figure samples in 40×60 mm frames). Print at A4, 100% / Actual Size, without Fit to Page.
- `print-proof.html`: source file for the PDF, for opening in a browser or adjusting the layout.
- `samples/`: synthetic boundary samples and real-like path/bitmap expansion samples (SVG, PNG, `outlined-with-metadata.figure-input.json`).
- `metrics.md` / `metrics.json`: per-sample `figureMetrics` from the real `build_patent_filing` engine, covering the 40×60 mm placement size, `placedScale`, source summary, font-size source and `shadow.status`.
- `review-checklist.md`: form for recording each sample's legibility and threshold conclusion after printing.

## Print sample categories

- Below 1.0 mm: `below-1.0`, real `real-03-fig2`, `real-03-fig3`
- 1.0–1.5 mm advisory band / exact 1.0 mm: `at-1.0`, `band-1.0-to-1.5`, `scaled-text-at-1.0`, `wide-page-297x420`, `rotated-text`, `outlined-with-metadata`, real `real-03-fig1`, `real-hongjiang-fig1`
- At least 1.5 mm: `at-1.5`, `above-1.5`
- Text-to-path: `outlined-with-metadata` (with sidecar, `figure-input-json`, 1.0 mm), `outlined-no-metadata` (no sidecar, not measured), real `real-um005-fig1` (not measured)
- Raster: `raster-72dpi`, `raster-150dpi` (both not measured; different pixels/DPI/physical size)

The real fixtures reference the existing SVGs under `scripts/fixtures/patent-defect-corpus/cases/`; synthetic samples reproduce boundaries deterministically and contain no real case personal data.

## Real-case expansion results

- `outlined-with-metadata.svg`: first drawing element `scale(0.75)` + `figure-input.json` `label_font_size_mm=7` → `fontSizeSource=figure-input-json`, `paperFontSizeMm=1`, `placedScale=0.190476`, `ok`.
- `wide-page-297x420.svg`: source viewport 297×420 mm, `placedWidthMm=40`, `placedHeightMm=56.5628`, `placedScale=0.13468`, `paperFontSizeMm=1.2121`, `ok`.
- `rotated-text.svg`: under `rotate(15)`, `fontSizeSource=svg-text`, `paperFontSizeMm=1.2`, `ok`.
- `raster-72dpi.png` / `raster-150dpi.png`: physical sizes about 35.28×52.92 / 50.8×76.2 mm; both fill the 40×60 mm box (`placedScale` 1.133858 / 0.787402), both `fontSizeSource=not-measured`, `shadow.status=not-measured`.
- `outlined-no-metadata.svg` and `real-um005-fig1.svg`: `text_count=0`, no sidecar, remain `not-measured`.

## Complete the review

1. Print `print-proof.pdf` and measure the 50 mm calibration bar.
2. Tick and record each sample's legibility in `review-checklist.md`, focusing on whether 1.0 mm is legible, whether 1.0–1.5 mm warrants an advisory, and whether 1.5 mm should remain the band or raise the requirement.
3. Record the review date, equipment, conclusion and whether to adjust the threshold in `review-checklist.md` or a follow-up Q3b report; only then is the Q3b print-proof prerequisite satisfied.
