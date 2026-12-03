---
kind: upgrade-guide
description: "The search atom can run multiple rounds, reports four deterministic coverage dimensions, and feeds a warn-level legal-gaps checkpoint; the new Config fields default to the single-round behavior."
---

# Search rounds and coverage

English | [中文](guide.zh.md)

## Change

`search` now reports coverage beside its hits. Four dimensions are deterministic: `keyword-family` (at least two query terms appear in a title or snippet), `source-diversity` (at least two patent-office prefixes or URL hosts), `time-spread` (at least two publication years), and `assignee` (at least two applicants). A dimension whose field no hit carries is `notAssessed` and leaves the denominator, so a provider without `assignee` does not lower the score. `assessCoverage(hits, query)` is the pure function exported from `@deepseek-ai/dsh-patent-core`.

Three `Config` fields reach the atom as workflow state keys: `maxSearchRounds` (hard cap including the first round), `coverageThreshold` (satisfied-dimension count that stops the loop), and `maxResultsPerRound` (per-round hit cap; unset keeps the run's `maxResults`). Both defaults are off (`1` and `0`): one search call, and `search_summary` is byte-identical to the previous output. `coverageThreshold: 0` writes `search_coverage_assessed: false`.

When enabled, the atom keeps the first query, then tries each `keywords` entry and progressively broadened forms until the threshold is met or the cap is reached. Every round's query, hit counts, and score go into `search_summary`. A later failing round keeps the hits already collected and records the error; a first-round failure still degrades as before.

The `disclosure` and `patentability` `legal-gaps` profiles gain a warn-level `search-coverage` checkpoint. A failed threshold names the missing dimensions without flipping `legal_gaps_passed`. A missing coverage report emits a `search-coverage` retry signal; the disclosure manifest routes it to `search`, while `rewindTo` remains `extract_problem` for other gaps. The shipped preset enables three rounds and threshold two.

The nuo provider now maps `assignee` from the source hit; the optional field is absent when the source leaves it empty.

## Migration

1. No action keeps the previous behavior: `maxSearchRounds: 1` and `coverageThreshold: 0` are the defaults, and the call count and summary do not change.
2. To enable multi-round search, set `maxSearchRounds` above 1 and `coverageThreshold` to 1–4. `maxResultsPerRound` bounds each round independently of the tool's `maxResults`.
3. `legal_gaps_items` gains `search-coverage`: `not-applicable` means the deployment disabled the gate, `failed` is a non-blocking warning, and `not-assessed` means the search stage produced no report.
4. Treat the coverage block and per-round lines in `search_summary` as additions that appear only when `coverageThreshold` is non-zero.
5. The `patent_workflow_run` and `flexible_plan` state carries `search_max_rounds` and `coverage_threshold`; a record that pins the whole state shows these keys, and they do not affect a run with the gate off.

Confirm: with no configuration, one search call is made and `search_coverage_assessed` is false; with `maxSearchRounds: 3` and `coverageThreshold: 2`, a first round that satisfies two dimensions stops after one call, while an unsatisfied first round runs three rounds and records each query; a hit set without `assignee` reports that dimension as not assessed and excludes it from the score.
