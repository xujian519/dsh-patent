---
kind: upgrade-guide
description: "Figure layout now rejects re-laying laid-out pages, shares placement records between main pages and abstract views, and embeds DOCX figures in the template's actual page area."
---

# Unified figure placement records

English | [中文](guide.zh.md)

## Change

Before, `assemble_patent_figures` accepted an already laid-out A4 page as a whole-page thumbnail and shrank it again, the single-page and sheet layout paths kept no comparable placement record, and `build.py` embedded every main figure at the spec width (14.5 cm) regardless of the template's actual page area, so tall figures could overflow and main/abstract placements recorded no layout digest or shared original-image reference.

Now `buildSubmissionPage`, `buildFigureSheet`, `buildAbstractFigure`, and `assemble_patent_figures` share `figure/figure-layout`. A laid-out main page or abstract view passed back as a figure body is rejected with `invalid_tool_input` instead of being scaled twice, a source caption plus a new caption is rejected instead of drawing the figure number twice, and `assemble_patent_figures` accepts `rotate_deg` (0/90/180/270) under the same rotation rules. Results report `layout` or `layouts` with role, page policy (`packed-sheet` versus `document-one-per-page` or `abstract-box`), rotation, caption role, whitespace, actual embedded size, `sourceRef`, and `layoutDigest`. The filing engine embeds main figures in the template's actual page area (page size minus margins), caps tall figures by the available height, warns when a source SVG is already a laid-out page, and writes a per-placement `layout` object into `figure_metrics`; main and abstract placements share `sourceRef` and have distinct layout digests. Layout records that overflow the area, disagree on the original reference, or reuse one digest are rejected with `filing_figure_layout_invalid`; old engine reports without `layout` stay readable. Affected: callers that pass laid-out pages to `assemble_patent_figures`, `buildSubmissionPage`, or `buildFigureSheet`, code reading `figure_metrics` placement widths, and tests pinned to the old 145 mm template width.

## Migration

1. Pass unlaid figure bodies (for example `generate_patent_figure` with `target_office: "none"` or direct-draw fragments) to `buildSubmissionPage`, `buildFigureSheet`, `buildAbstractFigure`, and `assemble_patent_figures`; keep laid-out pages for standalone delivery.
2. For wide figures that need the top on the left under CNIPA, pass `rotate_deg: 270` (90 and 180 still produce orientation warnings).
3. Read `figureMetrics[].layout` for role, policy, rotation, caption role, area, placed size, `sourceRef`, and `layoutDigest`; treat a missing `layout` as an older engine report and do not synthesize defaults.
4. Update expected main-figure widths and heights from the spec width (145 mm) to the template page area (about 146.51 × 246.23 mm for the shipped template), or compute them from the template margins.
5. Confirm by assembling a unlaid figure body (page `layouts` and abstract `layout` share `sourceRef`, digests differ), checking that a laid-out page is rejected, and building one filing to see `layout.role`, `page_policy: document-one-per-page`, and `area_*` values in `figure_metrics`.
