---
kind: upgrade-guide
description: "The filing draft declares its patent type, and build_patent_filing rejects bitmap or photo figures for a utility model."
---

# Utility-model figure photos are rejected

English | [中文](guide.zh.md)

## Change

`SpecDraft` gains an optional `patentType` (`invention` or `utility_model`). The claims-spec draft schema accepts it, and both document channels read the same field; omitting it keeps the previous behavior.

`build_patent_filing` now checks the patent type before rasterizing figures. A utility model with any `.png`, `.jpg`, or `.jpeg` figure is rejected with `filing_utility_model_photo`, because the Guidelines Part I Chapter 2 §7.3(1) require utility-model drawings to show the product's shape and construction. An invention, or a draft that omits `patentType`, only gets a warning for bitmap figures.

Affected: utility-model filings that pass bitmap or photo figures today. Drafts that omit `patentType` still build, with a warning that the photo exception could not be judged.

## Migration

1. Add `patentType: 'utility_model'` to the draft for utility-model filings.
2. Replace bitmap or photo figures with line drawings (`generate_patent_figure` or `generate_structure_figure` output) before building; the build rejects them before Chrome runs.
3. Add `patentType: 'invention'` where bitmap figures are intentional, so the result records that the exception was reviewed.
4. Confirm: a utility model with a PNG figure fails with `filing_utility_model_photo`; the same draft with an SVG line drawing builds.
