---
kind: upgrade-guide
description: "response-ledger now reports sourcesIncomplete and fails required sources whose structured entries are malformed instead of passing them as clean."
---

# Response ledger fails on malformed required sources

English | [中文](guide.zh.md)

## Change

`foldResponseLedger` previously skipped malformed entries and only checked whether a required source was an array, so a required source whose entries all lacked stable identifiers (for example `response_check_violations` entries without `ruleId`, or `claim_lint_findings` entries without `rule`) could leave `passed: true`. It now marks that source in a new `sourcesIncomplete` array on `ResponseLedgerSummary` and `response_ledger_matrix`, and a required incomplete source makes `passed: false` and `response_ledger_passed: false`. Non-object entries and missing stable identifiers count as malformed; a non-array `response_concision_violations` also marks `response-check` incomplete. Optional `parse-conflict` entries that are malformed are reported as incomplete without changing `passed`. The rendered report names incomplete sources and warns that they were not fully folded; `sourcesMissing` remains for absent sources only.

## Migration

1. Any consumer that parses `response_ledger_matrix` or expects a fixed summary object must accept and handle the new `sourcesIncomplete` array, alongside `sourcesMissing`.
2. Ensure every structured finding passed into the ledger carries its stable identifier: `ruleId` for response-check violations, `relation` for adversary-review disputes, `rule` for claim-lint findings, and valid objects for amendment-basis violations and parse conflicts.
3. Confirm: malformed required entries appear in `sourcesIncomplete` and make the ledger fail; valid entries from a partially malformed source are still folded; a malformed optional parse conflict is reported but does not fail `passed`.
