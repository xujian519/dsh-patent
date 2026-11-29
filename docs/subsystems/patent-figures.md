# Patent figures

English | [中文](patent-figures.zh.md)

The figure subsystem turns a controlled figure input into a filing-ready drawing: geometry or Graphviz rendering, layout on the target office's sheet, render review, text-to-path conversion, and a raster for the document channels. [dsh-patent-tools](../../packages/patent/patent-tools/README.md) owns generation and review; [dsh-patent-document](../../packages/patent/patent-document/README.md) owns the claims-spec HTML/PDF, and [dsh-patent-filing](../../packages/patent/patent-filing/README.md) owns the DOCX filing. The [figure page-number upgrade guide](../upgrade-guide/v0.2.3-alpha.2/figure-page-numbers/guide.md) lists the user-visible changes.

## Chinese filing rules

| Rule | Where it is enforced |
| --- | --- |
| A4 sheet, 25/25/15/15 mm margins, drawing number directly below the drawing | `figure/office-profile` + `figure/submission-page` |
| Every figure numbered when the application has two or more; CNIPA single-figure output also numbered | `figureCaption` and the caption gate |
| Black ink unless colour carries technical content | `style` policy in `drawingComplianceChecks` |
| Legible when reduced to two thirds | character-height proxy; optional stroke-width proxy |
| Utility-model drawings show shape and construction; photos and bitmaps are rejected | `build_patent_filing` draft `patentType` |
| Figure marks use parentheses in the claims; bare marks are flagged | `claim-lint` `mark-parentheses` |
| A mark names one component and a component uses one mark | `validate_specification` term/mark consistency |

## Seven pipeline layers

1. **Input** — structured blocks, vector geometry, or raw DOT. `panels` renders several panels sharing one numeral series.
2. **Render** — Graphviz through the bundled WASM engine or the `dot` subprocess; vector figure types build SVG fragments directly.
3. **Layout** — `buildSubmissionPage` places the drawing on the office sheet, draws the caption, and returns `pageScale`, placed size, and character height.
4. **Render review** — `checkFigureRendering` measures text crossings, clearance, overlaps, hatch collisions, canvas overflow, font height, leader crossings, and the optional stroke-width proxy.
5. **Text-to-path** — Inkscape converts `<text>` to outlines when `figureTextToPath` is enabled; the caption metadata is carried across.
6. **Export** — Inkscape exports png/pdf from the laid-out SVG when the host provides the port.
7. **Document** — the filing rasterizes the SVG and embeds it in the DOCX; page numbers come from the document layer.

## Page numbers belong to the document

No figure image carries a page number. The DOCX template footer writes a `PAGE` field per page; `render_patent_document` stamps `N/M` on every PDF page; the HTML preview shows the total page count and hides that line when printed. `sheet_number`, `sheet_index`, `sheet_total`, and `sheet_font_mm` are deprecated no-ops and disappear in the next release.

## Caption evidence

The visible caption is a `<text data-dsh-role="caption">` below the drawing. A laid-out page also writes `<metadata data-dsh-caption="图N"/>`, and `outlineSvgText` restores that metadata when Inkscape drops it, so the filing gate can still see the caption after text-to-path. `build_patent_filing` checks every `.svg` for either form; `captionInImage` declares per figure that a caption exists. Bitmaps cannot be inspected and only produce a hint. `verify_patent_filing` cannot see captions inside the embedded images.

## Leader crossings

Segments marked `data-dsh-role="leader"` are compared pairwise. A proper crossing or a collinear overlap reports `leader-crossing`; shared endpoints and T-junctions do not, and fewer than two leaders never report. More than 200 leaders downgrades the check to `not-measured`. Customer SVGs without the role are outside the automatic check and need manual review. Generation output carries the role and the golden fixtures assert zero crossings.

## Panels and 图1A

Under `target_office: 'cnipa'`, `panels` output emits a warning: Chinese applications expect one integer figure number per drawing, while `FIG.1A/1B` is a US-style partial-view convention. The tool does not split panels into separate integer figures. Callers that need `图1A` numbering today keep the panel suffix and treat it as a customer-specific layout; a conversion step remains a later option. USPTO output keeps the panel suffixes without the warning.

## Not assessed

- Stroke width in the review path: the review consumes evidence and has no source SVG, so the 2/3 proxy stays unassessed there.
- Captions inside embedded DOCX images: the verifier reads the DOCX, not the picture bytes.
- Customer SVGs without `data-dsh-role`: crossings, clearance, and roles are only measurable on generated output.
- Whether a drawing is technically clear: the rules measure geometry and typography; the examiner judges content.

## Related pages

- [Patent subsystem](patent.md) — services, tools, and workflow manifests.
- [dsh-patent-tools README](../../packages/patent/patent-tools/README.md) — configuration, figure tools, and review output.
- [Figure page-number upgrade guide](../upgrade-guide/v0.2.3-alpha.2/figure-page-numbers/guide.md) — migration for page numbers, captions, and the caption gate.
- [Utility-model photo gate](../upgrade-guide/v0.2.3-alpha.2/utility-model-figure-photos/guide.md) — bitmap rejection and `patentType`.
