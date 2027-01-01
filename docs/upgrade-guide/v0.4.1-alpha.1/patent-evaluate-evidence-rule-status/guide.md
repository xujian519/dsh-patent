---
kind: upgrade-guide
description: "evaluate_evidence now fails on configured missing or invalid rule assets and reports rule loading status and warnings."
---

# evaluate_evidence reports rule asset status

English | [中文](guide.zh.md)

## Change

Previously `evaluate_evidence` discarded the rule loader's `source` and `warnings`, so a configured `ruleDirs` that missed, could not read, or failed to parse `evidence-rules.yaml` returned success with an empty rule list. Now configured `ruleDirs` that resolve no readable asset or zero rules fail with `setup_required` before judging; omitting `ruleDirs` keeps the explicit empty-rule mode and reports a warning. Output and rendered prose now include `rulesEvaluated`, `rulesDegraded`, optional `ruleSource`, and `ruleWarnings`, so partial rule-load warnings remain visible instead of looking like a clean empty rule set.

## Migration

1. Correct or provide the configured `ruleDirs` with a readable `evidence-rules.yaml` that defines at least one rule; remove `ruleDirs` only for the intentional empty-rule mode.
2. Update consumers of the tool result schema to accept the new `rulesEvaluated`, `rulesDegraded`, `ruleWarnings`, and optional `ruleSource` fields and to treat `rulesEvaluated: false` or warnings as degraded rather than clean.
3. Confirm: a missing, corrupt, or zero-rule configured asset fails with `setup_required`; a valid asset reports `rulesEvaluated: true` with its source; partial warnings appear in both the structured result and rendered report.
