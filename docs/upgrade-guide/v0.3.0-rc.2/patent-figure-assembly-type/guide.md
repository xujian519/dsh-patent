---
kind: upgrade-guide
description: "Assembly structure drawings now resolve the mechanical.assembly type and payload instead of mechanical.structure."
---

# Assembly structure drawings use mechanical.assembly

English | [中文](guide.zh.md)

## Change

`generate_structure_figure` calls that pass `model_paths` (a multi-part assembly or exploded view) now resolve drawing style for `mechanical.assembly` instead of `mechanical.structure`, and the tool rejects `model_paths` with fewer than two files. Calls with a single `model_path` or a directory batch remain `mechanical.structure`.

PDIR compilation now recognizes `mechanical.assembly` with an `assembly` payload. It requires at least two `model_paths`, requires `callouts[].model` on every callout, and rejects `exploded` together with `details`; `mechanical.structure` semantics are unchanged. `mechanical.assembly` has no PDIR solver yet, so `build_pdir_figure_artifact` still rejects it for formal builds, matching `mechanical.structure`.

Affected: offices whose `types.mechanical.structure` overrides were relied on for assembly drawings, and callers that compile assembly structure input with `typeId: "mechanical.structure"`.

## Migration

1. Move assembly-drawing style overrides from `types.mechanical.structure` to `types.mechanical.assembly` in the office style file.
2. Keep `model_path` for single-part structure drawings and use `model_paths` with at least two parts for assembly drawings; give every callout a `model` index.
3. Pass `typeId: "mechanical.assembly"` when compiling assembly structure input into PDIR directly.

Confirm: a `generate_structure_figure` call with `model_paths` reads the `mechanical.assembly` style layer; a PDIR compile of that input produces `typeId: "mechanical.assembly"` and an `assembly` payload; single-model calls still produce `mechanical.structure`.
