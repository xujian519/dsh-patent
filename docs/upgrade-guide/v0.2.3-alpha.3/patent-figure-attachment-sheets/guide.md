---
kind: upgrade-guide
description: "A new assemble_patent_figures tool stacks unplaced figure SVGs into submission attachment sheets with per-figure captions and optional 40×60 mm abstract figure; page numbers stay out of every produced file."
---

# Figure attachments assemble without page numbers

English | [中文](guide.zh.md)

## Change

`assemble_patent_figures` is a new model-facing tool. It takes figure SVGs in figure-number order and writes `figure-sheet-1.svg`, `figure-sheet-2.svg`, … into `output_dir` (default: deployment `figureOutputDir`, then the working directory). Each sheet places one figure by default; `figures_per_sheet: 2` stacks two figures vertically. Captions follow the target office (`图1`, `Fig. 1`, `FIG. 1`) and sit under their own figure.

The tool never draws page numbers: no page text, no `data-dsh-role="sheet-number"`, no pagination. Sheet order is in the file name only. Pagination stays with the filing document footer or the submission system.

Inputs are expected to be unplaced graphics (`target_office: "none"` output, direct-draw SVG, or `generate_structure_figure` view files). A figure that already carries caption evidence or a visible caption text is not captioned twice. Mixing portrait and landscape figures on one sheet fails with `invalid_tool_input`; pass them on separate pages or rotate them to one direction first. A figure that has to shrink below 25% emits a warning.

`abstract_figure` names a 1-based figure number and writes `abstract-figure.svg` scaled into a 40×60 mm box, without a caption or page number. Supplying `body_font_size` also measures the reduced character height and warns when it falls below the deployment `figureMinCharHeightMm`.

`export_pdf: true` exports one PDF per sheet through the host Inkscape port and needs Inkscape plus the subprocess service; without them the call fails with `setup_required` before writing a partial PDF.

The `patent-illustrator` worker contract now lists the new tool, so workers that assemble attachments no longer need an out-of-band step.

Affected: callers that previously assembled attachments by hand or relied on the document path for figure pagination, and expected tool lists that pin the illustrator worker.

## Migration

1. Generate figures with `target_office: "none"` (or use the direct-draw/structure outputs) when you plan to assemble them; pass those paths to `assemble_patent_figures`.
2. Keep page numbers in the filing document footer or the submission system. Do not add them to assembled sheets.
3. Put portrait and landscape figures on separate sheets, or rotate them to one direction before assembly.
4. Export PDF only where Inkscape and the subprocess service are available; otherwise ship the SVG sheets.
5. Update expected tool lists such as the `patent-illustrator` worker contract to include `assemble_patent_figures`.

Confirm: two figures with `figures_per_sheet: 2` produce one A4 sheet with two captions and no page-number element, and `abstract_figure: 1` writes a 40×60 mm `abstract-figure.svg`.
