---
description: "The drawing style gains office-level leader bend and baseline strategies, and enabling either changes generated leader geometry."
kind: upgrade-guide
---

# Leader bend and baseline strategies

English | [中文](guide.zh.md)

## Change

`DrawingStyle.leader` gains two office-level fields:

- `bend: 'none' | 'single'` allows a leader to bend once: a pointing segment reaches the numeral row, then a horizontal run closes the last label gap.
- `baseline: 'none' | 'column'` places a cluster of numerals on one shared baseline; each pointing segment ends on the baseline and the run follows it along the baseline to the numeral's slot. It requires `bend: 'single'`; the style resolver rejects `baseline: column` with `bend: none` as `style_invalid_combination`.

Both default to `none`, so generated SVGs and their bytes stay unchanged unless an office style file sets them. The two fields stay office-only; `figure/style.yml` in a case directory rejects them like the existing `leader.strategy`.

When a leader is a polyline, its SVG segments carry `data-dsh-leader-part="point"` and `"run"`, the run segment uses the `<groupId>-leader-run` identity, the render check's axis-angle rule applies to neither a `run` segment nor a baseline pointing segment (the near-parallel and hatch checks still cover every segment), two collinear `run` segments do not report `leader-crossing`, and `label-gap` measures once per `data-annotation-id`.

The public TypeScript types change shape. `LeaderSolveOptions` gains required `bend` and `baseline`; `LeaderTarget` gains optional `clusterId`; `LeaderPlacement` replaces `line` with `path` and `occupied` with `corridors` plus `textBox`, and adds optional `baseline`; `LabelGapMeasurement` gains required `annotationId`. Any code that constructs these options or reads a placement adapts at compile time; the SVG byte output does not change while both strategies stay `none`.

Because the built-in style now carries the two fields, `ResolvedStyle.digest` changes for every resolution. Stored `styleRef` digests from earlier releases are not recomputed during verification, but a deployment that compares digests across versions sees a new value.

`verify_patent_figure` now returns an optional `labelGaps` array, one `{ text, gapMm }` entry per paired leader annotation. With the deployment's `figureLeaderLabelGapMm` set it also reports `label-gap` outside `figureLeaderLabelGapToleranceMm`.

## Migration

1. Take no action to keep the current drawing: the defaults disable both strategies.
2. To enable either strategy, set it in the office style file at `<figureStyleDir>/<office>.yml`, for example `leader: { bend: single, baseline: column }`. Do not set it in a case `figure/style.yml`; that file rejects the keys.
3. Regenerate the affected figures and run `verify_patent_figure` on the output. Compare the source-millimetre `labelGaps` and `leader-crossing` / `leader-angle` findings before and after.
4. Expect a new `styleRef.digest` in newly built `drawing_artifact` records. Update any external record that pins the old digest.
5. Consumers that validate the `verify_patent_figure` result strictly must accept the optional `labelGaps` array; a missing array means no paired annotation was measured.
6. Code that builds `LeaderSolveOptions`, `LeaderTarget` or `LabelGapMeasurement`, or reads `LeaderPlacement.line` / `.occupied`, must adopt the new members listed above; the type checker names each site.
7. To roll back, remove the two keys and regenerate; the previous straight-line output returns byte for byte.
