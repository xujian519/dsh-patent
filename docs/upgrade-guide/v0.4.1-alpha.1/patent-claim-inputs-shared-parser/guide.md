---
kind: upgrade-guide
description: "Claim splitting now reuses parseClaimDocument, so numbered lines no longer need a claim preamble and omnibus references become dependent claims."
---

# Claim inputs share the claim parser

English | [中文](guide.zh.md)

## Change

`splitClaims`, `hasClaimNumbering`, `deriveClaimUnits`, and `deriveCoverageEntries` now reuse `parseClaimDocument` instead of their own line and prefix patterns. Legacy line-start headings such as `权利要求1：` and colon numbering are normalized to the shared `N.` heading before parsing, and folded lines follow the shared parser's direct concatenation. A numbered line such as `2. 壳体；` now starts claim 2 even without a preamble such as `一种` or `根据权利要求`; lines are no longer kept in the previous claim because their body does not look like a claim opening. Omnibus dependent references such as `根据前述权利要求中任一项` and `根据上述权利要求之一`, prefixes `依据`/`同`, and en-dash ranges form their own dependent units and coverage entries instead of merging into the previous claim. `其特征是` is recognized alongside `其特征在于` for the preamble/characterized split, unnumbered text still falls back to claim 1, and `spec-check` derives `claim_units` and `coverage_entries` from these functions.

## Migration

1. Update fixtures or expectations that relied on a numbered line without a claim preamble staying in the previous claim.
2. Update claim-input snapshots for omnibus dependent claims so each claim has its own unit and coverage entry, and for `其特征是` preambles.
3. Confirm `deriveClaimUnits` and `deriveCoverageEntries` match `parseClaimDocument`/`deriveClaimRefs` claim numbers, types, and texts for your inputs, and unnumbered text still produces one claim.
