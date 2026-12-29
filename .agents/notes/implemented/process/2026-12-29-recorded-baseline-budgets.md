# Agent Note: Recorded baseline budgets keep accepted findings from growing

Status: implemented

English | [中文](2026-12-29-recorded-baseline-budgets.zh.md)

## Problem

Every gate that records its existing findings in a `scripts/` baseline rejects a finding its baseline does not allow, and each baseline file can still be edited to allow more. Nothing measured how much a baseline records, so a change that blessed a new finding read as one more JSON line, and the accepted totals only ever went up.

## Decision

**`scripts/verify-baseline-budgets.ts` measures every recorded baseline and compares it with a ceiling.** The gate lists every `scripts/*baseline*.json`, measures each one by the metric `scripts/baseline-budgets.json` declares for it, and fails when a measurement exceeds its ceiling. It runs as a leaf of `pnpm run hygiene`.

**Each baseline shape has one metric.** `recorded-counts` sums every recorded allowance of an inventory baseline; `array-lengths` counts the entries of every top-level array; `key-counts` counts the keys of every top-level object; `skip-budget` reads each platform's `skipped` count. A measurement without a ceiling, a ceiling for a key the metric does not measure, a baseline the manifest does not record, a manifest entry whose file is absent, and a baseline recorded as both budgeted and exempt all fail.

**A baseline under its ceiling reports how far the ceiling can come down.** Lowering the ceiling is the retirement step a follow-up change makes. The gate does not require a ceiling to equal the measured value, because the inventory gates tolerate stale allowances until their own `--prune` runs, and forcing equality would make an unrelated change edit a shared baseline.

**`scripts/preset-mode-baseline.json` is exempt with a reason.** It declares which authority rows each shipped preset is held to; its own gate fails a mode that drops a required row, so it records no tolerated finding.

## Alternatives considered

**Force every ceiling to equal the measured value.** Rejected: fixing one recorded finding in an unrelated change would then have to edit a shared baseline file, which the inventory gates deliberately avoid.

**Derive each ceiling from the baseline file itself.** Rejected: a baseline that grew would raise its own ceiling.

**One budget number across all baselines.** Rejected: an inventory counts allowances, a pair list counts entries, and a skip baseline counts skipped cases per platform. One number either hides growth in the smaller metric or rejects a legitimate shape.

**Cover every baseline JSON in the repository.** Rejected: benchmark and documentation baselines record measurements rather than accepted debt. The gate covers `scripts/`, where repository gates keep their baselines.

## Consequences

Allowing a new finding now requires raising a ceiling in `scripts/baseline-budgets.json`, which reaches review as a number that changed. Retiring findings lowers the measured value and prints the ceiling it can take; a retirement change lowers the ceiling in the same pull request. A new baseline file fails the gate until it is budgeted or exempted with a reason. The gate measures recorded size, not whether an entry is stale: pruning stays with each baseline's own `--prune` command.
