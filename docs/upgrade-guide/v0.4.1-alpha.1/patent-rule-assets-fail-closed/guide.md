---
kind: upgrade-guide
description: "Explicitly selected patent rule layers and electrical assets now fail to load when missing or empty instead of continuing with fewer rules."
---

# Explicit patent rule layers fail closed

English | [中文](guide.zh.md)

## Change

Previously `loadPatentFullRuleSet` warned and skipped missing generated or merged rule files, `loadRulePack` and `additionalRuleDomains` skipped missing or empty domains, and `loadElectricalRuleSet` returned zero rules without a warning when the electrical asset was absent, so a deployment with a partial custom `rulesDir` or misspelled domain kept running with fewer rules. Now `loadPatentFullRuleSet` raises `PatentRuleAssetError` for every missing required `nuo-*.yaml` or hand-merged file (naming all missing files and candidate directories); missing or empty manifest domains and `additionalRuleDomains` fail load; explicit `patent-electrical` and domain scopes fail when their asset or directory has no rule files; and `rule_check` reports those failures as `setup_required`. `RuleOutputGate` results carry optional `assetWarnings` for remaining optional-layer warnings (such as a missing `activation-overrides.yaml`), and patent-teams fails a task gate when the rule gate reports them.

## Migration

1. Restore the complete packaged `assets/rules/patent/` set when using a custom `rulesDir`, including all `nuo-*.yaml`, `current-law.yaml`, `mady-gap-rules.yaml`, `oa-response-form.yaml`, and `electrical-section-h.yaml` if `patent-electrical` is used.
2. Fix or remove misspelled or empty manifest `domains` and `additionalRuleDomains` entries; each declared layer must exist and yield at least one rule.
3. Confirm: loading the profile and running `rule_check` for the selected scope succeeds, missing required layers fail with the file or layer named, and the rule gate reports no `assetWarnings` for required assets.
