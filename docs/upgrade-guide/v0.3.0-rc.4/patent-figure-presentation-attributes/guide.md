---
kind: upgrade-guide
description: "PDIR-G version 2 now records typed fill, line style, visibility, and text anchor/direction; legacy geometry stays readable without synthesized styles and new builds use engine version 2."
---

# PDIR-G records typed presentation attributes

English | [中文](guide.zh.md)

## Change

Before, PDIR-G kept only shapes, owners, roles, and style pointers, so an SVG serialized from it always drew hollow non-text shapes, solid lines, and unanchored text without rotation, and Graphviz outlines lost their fill and line style. Style changes therefore could not be distinguished from geometry changes in the persisted geometry body.

Now `solveFigure` writes PDIR-G `version: 2` with `fill`, `lineStyle`, and `visibility` on every non-raw element, plus `textAnchor` and `textDirection` on text; `raw` fragments carry only visibility. Direct-draw and Graphviz providers derive those fields from the same layout attributes, and anchor occlusion uses the same fill and visibility basis. `renderPdirGeometry` serializes solid/hollow fills, solid/dashed/dotted/dash-dot/no-stroke line styles, text anchors, and the vertical-up rotation, and omits hidden elements. Unversioned or version 1 geometry remains readable with the fields absent and no defaults written back; formal builds now record `PDIR_ARTIFACT_ENGINE_VERSION = '2'` as their engine and rule version. Affected: consumers that parse or produce `geometryContent` or `PdirGeometry`, compare geometry or artifact digests, or pin the engine or rule version.

## Migration

1. Update readers and producers of `PdirGeometry` or `geometryContent` to accept version 1 or 2; read `fill`, `lineStyle`, `visibility`, `textAnchor`, and `textDirection` when present and keep them absent for legacy records.
2. Rebuild formal artifacts with `build_pdir_figure_artifact` when you need recorded styles; old artifacts remain readable, while old semantic and delivery receipts stay bound to the previous digests.
3. Update expectations pinned to `engine.version`, `digests.ruleVersion`, or workbench `ruleSource.version` for new builds to `2`.
4. Confirm by re-parsing an old geometry file (fields stay absent), then building one figure and checking that `geometry.json` has `version: 2` and the rendered SVG keeps solid/hollow, dashed, anchor, and rotation attributes.
