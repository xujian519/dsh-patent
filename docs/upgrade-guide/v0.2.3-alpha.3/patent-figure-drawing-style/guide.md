---
kind: upgrade-guide
description: "Figure line widths, fonts, and leader defaults move from module constants into a configurable four-layer drawing style."
---

# Figure drawing style becomes configurable

English | [中文](guide.zh.md)

## Change

Figure style now resolves in four layers: the built-in office baseline, the drawing-type defaults, an optional office file, and an optional case file. The built-in layers stay in module constants.

`Config.figureStyleDir` sets the office-file directory. It defaults to `data/figure-styles` relative to the workspace root. Place one file per target office at `<dir>/cnipa.yml`, `<dir>/pct.yml`, or `<dir>/uspto.yml`; the file's `office` must match its name. `extends` names another known `{id, version}` and must stay in the same office. A missing default directory is not an error; an explicitly configured unreadable directory fails style resolution.

A case may override a whitelisted subset with a case file passed as `caseStyleFile`; the default case layout stores it at `data/cases/<caseId>/figure/style.yml` as `figure/style.yml` in the case directory. The whitelist is `lineWidthsMm`, `fonts`, `hatch`, `leader.labelGapMm`, `leader.toleranceMm`, `leader.clearanceMm`, `leader.pushStepMm`, `leader.pushLimitMm`, and `sheet.marginsMm`. `floors`, `terminal`, `leader.paperGapMinMm`, `leader.requireLeaderLines`, and `leader.strategy` are office-only. Case margins and character heights may only tighten the office values.

The resolved style carries `id`, `version`, `basis`, the inheritance `chain`, a SHA-256 `digest`, and the case `overrides`. These fields become the artifact `styleRef`; a style change invalidates prior figure evidence.

Unknown fields, unknown or cyclic `extends`, a cross-office parent, an override outside the whitelist, and a value below the office minimum fail with `StyleError` naming the file and field path. The resolver reads the directory each time it resolves a style; plugin load does not preload it.

## Migration

1. Keep deployment-wide limits in `figureFontMm`, `figureMinFontMm`, `figureMinCharHeightMm`, `figureMinStrokeWidthMm`, and `figureMinSheetFillRatio`; they stay the configuration defaults and render/review floors.
2. Move office-wide deviations into `data/figure-styles/<office>.yml`. Start from the built-in baseline and state only changed leaves:

   ```yaml
   id: firm-cnipa
   version: 1
   basis: Firm drafting standard 2026
   office: cnipa
   lineWidthsMm:
     outline: 0.5
   fonts:
     bodyMm: 3.5
   ```

3. Put case deviations in `figure/style.yml`; list only leaves that differ from the office file.
4. Confirm with a style resolution for each office and drawing type: two calls return the same `digest`, and an invalid `extends` raises `StyleError`.
5. To roll back, remove `figureStyleDir` and the case `figure/style.yml`, or point `figureStyleDir` at an empty directory. The built-in baseline and drawing-type defaults then apply.
