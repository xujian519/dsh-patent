---
kind: upgrade-guide
description: "Structure figures now draw automatic center lines for visible cylinders by default, add cylinder manifest and summary output, and report center-line conflicts as blocking render findings."
---

# Structure figures gain automatic center lines

English | [中文](guide.zh.md)

## Change

`generate_structure_figure` defaults `auto_centerlines` to `Config.structureFigureAutoCenterlines`, whose default is now `true`. For each ordinary projection view it draws thin dash-dot center lines on visible cylindrical features (through hole, blind hole, shaft), taking the initial candidate, a shortened retry, or skipping the group with a warning when it conflicts with text, leaders, other strokes, or the canvas. ISO, exploded, and detail views draw none, and manual `centerlines` stay unchanged. Newly rendered manifests add per-view `cylinders` records; the tool result adds `cylinderSummary` only when a manifest carries `cylinders`, so old recorded manifests omit it and their canonical output is unchanged.

`verify_patent_figure` adds two blocking findings: `centerline-crosses-leader` for a center line crossing a leader or terminal, and `centerline-overlap` for a center line collinear with another stroked line over 0.2 mm. Strict generation (`figureFailOnRenderFindings`) can therefore fail on conflicting manual center lines.

Formal `mechanical.structure` and `mechanical.assembly` builds accept `auto_centerlines` in the figure input and serialize it as PDIR-S payload `autoCenterlines`. `build_pdir_figure_artifact` writes the deployment default into newly compiled inputs; a persisted payload without `autoCenterlines` stays off and renders no automatic lines. Accepted automatic segments become PDIR-G `centerline` geometry.

Affected: callers comparing structure manifests or results, deployments running strict render-finding checks, and PDIR payload producers or readers.

## Migration

1. To keep prior structure drawings unchanged, pass `auto_centerlines: false` per call or set `Config.structureFigureAutoCenterlines: false`.
2. Update manifest and result expectations for new `cylinders` fields and `cylinderSummary`; treat an absent summary as a legacy manifest.
3. Under strict rendering, move or remove manual center lines reported by the new findings; automatic lines already shorten or skip themselves.
4. PDIR producers should write `auto_centerlines` or `autoCenterlines` explicitly when choosing a value; readers should accept the optional field and keep absent payloads off.
5. Confirm on a cylindrical model: default output includes center lines and `cylinderSummary`, `auto_centerlines: false` keeps geometry without automatic lines while still reporting cylinders, and `verify_patent_figure` reports the new codes for conflicting lines.
