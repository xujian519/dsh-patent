# Figure compliance fixtures

English | [中文](README.zh.md)

Golden inputs for the figure-annotation work tracked by issue #994. Each group records the expected caption, page-number state, and render findings so a change to one judgement can be reviewed against the same baseline.

The expectations are declarative. Tests that need a rendered page run the figure tools; tests that only need source evidence read the SVG or PNG directly.

| Group | Files | Expected caption | Expected page number | Expected findings | Purpose |
| --- | --- | --- | --- | --- | --- |
| Single CNIPA figure | `single-cnipa.svg` | 图1 after layout | None | None | CNIPA single-figure caption and zero image page numbers |
| Three figures | `three-figures/main-view.svg`, `three-figures/section-view.svg`, `three-figures/detail-view.svg` | 图1, 图2, 图3 after layout | None | None | Multi-figure caption sequence and zero image page numbers |
| Eight leaders | `leaders-8.svg` | 图1 after layout | None | No `leader-crossing` | Leader roles and non-crossing geometry |
| Structure multi-view | `structure-multiview.svg` | 图1 after layout | None | None | One figure number shared by multiple views |
| Customer bitmap | `customer-photo.png` | Not available in the image | None | Bitmap caption warning from the filing gate | Bitmap path with no in-image caption evidence |
| Fake and valid caption evidence | `fake-caption.svg`, `metadata-caption.svg` | 图1 for `metadata-caption.svg`; none for `fake-caption.svg` | None | `fake-caption.svg` has no caption evidence; `metadata-caption.svg` passes | Caption gate reverse and positive cases |

## Notes

- All SVGs use `width` and `height` in millimetres and a matching `viewBox`, so a page layout can place them without an extra unit conversion.
- `fake-caption.svg` hides a caption in an XML comment and in `<defs>`. A caption gate must strip both before matching.
- `metadata-caption.svg` carries `<metadata data-dsh-caption="图1"/>`. This is the evidence that must survive Inkscape text-to-path.
- `customer-photo.png` is a 1×1 bitmap placeholder. Its role is the bitmap branch, not image content review.
