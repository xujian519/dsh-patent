---
kind: upgrade-guide
description: "Figure rotation now warns when the top faces the wrong way for CNIPA, generate_structure_figure accepts rotate_deg, and verify_patent_figure grades photo and landscape findings by patent type and office."
---

# Figure rotation warns when the top faces the wrong way

English | [中文](guide.zh.md)

## Change

`rotate_deg` keeps its clockwise semantics and rotates about the printable-area centre. `generate_structure_figure` now accepts the same field, so a landscape structure view can be placed into a portrait area without rotating it outside the tool.

Under CNIPA, a clockwise `90` leaves the top of the drawing on the right, while a landscape drawing requires the top at the left, which is `270`; a `180` turn leaves the drawing upside down. Both now return an actionable warning and still apply the requested rotation — the tool never silently changes the angle. PCT and USPTO return no rotation warning. The `rotate_deg` description now recommends `270` for a landscape drawing instead of `90`.

`verify_patent_figure` accepts `target_office` and `patent_type` for `delivery_review`, and its findings carry an optional `advisory` flag: advisory findings are reported but do not block delivery. With `patent_type: "utility_model"` a raster/photo finding (`<image>`) is blocking, because a utility-model drawing must show the claimed shape and structure; for an invention (the default) it stays advisory. A landscape finding cites the Chinese orientation rule and is blocking for `cnipa` (the default) and advisory for `pct` and `uspto`.

Affected: callers that pass `rotate_deg: 90` under CNIPA (new warning, output unchanged), `generate_structure_figure` callers that rotated externally, and consumers of `verify_patent_figure` findings that must now read `advisory`.

## Migration

1. In a CNIPA filing, pass `rotate_deg: 270` for a landscape drawing instead of `90`.
2. Pass `target_office` and `patent_type` to `verify_patent_figure` for utility models and non-CNIPA offices so finding severities match the filing.
3. Treat a finding with `advisory: true` as a report item and every other finding as blocking.

Confirm: a CNIPA call with `rotate_deg: 90` returns a warning containing `图顶朝右` and the written sheet still carries `rotate(90)`; the same drawing with `target_office: "pct"` returns no rotation warning; a utility-model photo finding has no `advisory` flag while an invention's has `advisory: true`.
