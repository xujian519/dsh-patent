---
description: "Figure preparation, strict delivery and acceptance records treat an unmeasured figure as a failed gate."
kind: upgrade-guide
---

# Figure evidence gates reject unmeasured deliveries

English | [中文](guide.zh.md)

## Change

`build_pdir_figure_artifact` reports `ready: false` in `prepare` when the figure type has no PDIR solver, or when a Graphviz figure type has no host layout renderer. `issues` names the missing capability. Previously `prepare` reported `ready: true` and `build` rejected the input later, after an approval could already have been granted.

The strict render gate (`Config.figureFailOnRenderFindings`) now rejects `not_assessed` as well as `failed`. A figure whose structure could not be measured is no longer delivered under strict; the error text distinguishes 未通过 from 未能评估. The acceptance record written by `verify_patent_figure` gains optional `deliveryReview` and `compliance` reports. A record without them is read as not assessed, and the tool now writes both: delivery review aggregates `blocking`/`advisory`, or writes `not_assessed` when delivery review is off; compliance writes `not_assessed` with the missing inputs named when colour, figure-number or abstract-figure evidence is unavailable.

`build_pdir_figure_artifact` also carries render-check and terminal warnings in `issues`, and `buildPdirFigureArtifact` returns the `renderCheck` it actually ran. Duplicate `mechanical.structure.views` names and `system.hierarchy` cycles now fail as `invalid_tool_input` and `invalid-pdir` instead of compiling to duplicate view ids or an empty tree.

## Migration

1. Read `prepare.ready` and `prepare.issues` before asking for a figure approval. Do not rely on `build` rejecting a type that `prepare` accepted.
2. Deployments with the strict gate on: supply a complete style and geometry so the render check can measure, or turn the gate off deliberately. Expect `not_assessed` inputs to fail instead of passing.
3. Acceptance readers: treat a missing `deliveryReview` or `compliance` as not assessed. Re-run `verify_patent_figure` to record both reports.
4. Rename duplicate structure views and break hierarchy cycles before building.
