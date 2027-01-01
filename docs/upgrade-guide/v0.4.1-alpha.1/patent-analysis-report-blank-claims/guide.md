---
kind: upgrade-guide
description: "patent_analysis_report now rejects empty or blank claim text instead of reporting full clarity and identified features."
---

# Analysis reports reject blank claims

English | [中文](guide.zh.md)

## Change

Previously `patent_analysis_report` accepted an empty `claims` array and empty or whitespace-only claim strings; the report could then show a 100 clarity score, count the blank as a technical feature, and emit the “identified distinctive features” insight. The tool now rejects an empty array or any empty/whitespace-only element with `invalid_tool_input` naming the offending index. The pure `buildAnalysisReport` also filters blank items in `computeClarityScore`, `computeCompletenessScore`, and `extractTechnicalFeatures` (preserving original claim numbers for mixed input), so blank text has zero scores, no features, and no positive feature insight.

## Migration

1. Pass at least one non-blank claim string to `patent_analysis_report`; remove empty array entries instead of padding with whitespace.
2. If calling `buildAnalysisReport` directly, remove blank items or expect them to be ignored without renumbering the surviving claims.
3. Confirm: empty or blank `claims` returns `invalid_tool_input` with the index, while a valid mixed-free claim list still yields its prior features, scores, and insights.
