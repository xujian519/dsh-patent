---
kind: upgrade-guide
description: "validateElements rejects unsplit numbered claims and claim-chart conclusions mark claims without elements as unassessed."
---

# Claim charts keep unsplit claims visible

English | [中文](guide.zh.md)

## Change

`validateElements` now rejects any numbered claim present in the claim text that has no elements, naming the missing claim; the `claim-chart` atom retries with that error. `ClaimChart.claimNos` includes claims parsed from the claim text in addition to element claim numbers. `deriveNoveltyCoverageByClaim` and `deriveInvalidityConclusion` include every claim declared in `claims`; a claim without elements is emitted with `covered: false`, empty `missing`, and `unassessed: true`, while its distinguishing entry carries `unassessed: true` and empty `elementIds`. The renderer prints `未评估（图表未拆分该权项的要素）`, and the claim-chart JSON schema accepts `unassessed` on novelty and distinguishing entries.

## Migration

1. Model responses for `claim_chart_build` must split at least one element for every numbered claim; update fixtures that passed partial splits to expect a validation retry or failure.
2. Update consumers and snapshots of `InvalidityConclusion` and `ClaimNoveltyCoverage` to handle `unassessed: true` instead of assuming such claims are absent.
3. Confirm a chart missing claim 2's elements fails `validateElements`, and a directly derived conclusion still lists claim 2 as unassessed.
