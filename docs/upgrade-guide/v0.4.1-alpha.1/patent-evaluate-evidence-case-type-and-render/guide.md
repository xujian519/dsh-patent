---
kind: upgrade-guide
description: "evaluate_evidence now normalizes case types against a closed set, rejects unknown values, and renders type-specific evidence details in the model-visible result."
---

# Evidence case types are validated and evidence details are rendered

English | [中文](guide.zh.md)

## Change

Previously `evaluate_evidence` accepted any non-blank `caseType`: a padded, differently cased, full-width, or misspelled value still matched EVI-020 while the burden assessment fell back to the ordinary preponderance standard. Now `normalizeCaseType` folds full-width characters, trims whitespace, lowercases, and resolves the supported Chinese/English aliases to `invalidation`, `infringement`, or `new_product_method`; the tool rejects blank or unknown values with `invalid_tool_input`. The pure engine returns `unknown` burden holder and standard for an unrecognized case type, and `case_type_identified` fails instead of treating a non-blank string as identified. The rendered result now includes per-element public-use four-element met/score/detail lines with a supplement list for missing elements, date determination (determined date, prior-art result, reference date, source, method, reliability), burden difficulty, and chain integrity; existing scores, rules, and flagged issues remain.

## Migration

1. Pass one of the supported canonical case types or aliases; fix callers, fixtures, or models that relied on arbitrary strings being accepted or on the preponderance fallback.
2. Update text-snapshot assertions for `evaluate_evidence` to expect the new type-specific lines while keeping assertions on the structured result unchanged.
3. Confirm that padded, mixed-case, and alias inputs produce the same burden standard and EVI-020 match, unknown or blank values fail with `invalid_tool_input`, and public-use output exposes each requirement and missing-element remedy.
