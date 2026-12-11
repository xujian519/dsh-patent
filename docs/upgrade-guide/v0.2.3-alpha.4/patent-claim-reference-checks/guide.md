---
kind: upgrade-guide
description: "Claim lint flags enumeration-style multiple dependent claims and the drafting validator rejects duplicate and multiple-dependent reference bases; line-leading sub-item numbers no longer split claims."
---

# Claim reference checks cover enumeration, duplicate bases and sub-items

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-patent-core` claim lint (`lintClaimText` and the `claim-lint` atom) now reports `multiple-dependent` when a claim cites two or more claims in an enumeration style: `权利要求 1、2`, `权利要求 1 和 2`, or `权利要求 1 及 2`. Previously only `和` and `及` triggered the rule, so `权利要求 1、2 所述` passed. Alternative wording (`或`, `任一项`, `之一`) and range citations (`1 至 3`, `1-3`) are not reported.

The claim drafting validator (`validateClaims`, used by the `claim-draft` atom) adds two error rules: `duplicate_reference` when a dependent claim lists the same parent twice, and `multiple_dependent_basis` when a multiple dependent claim cites another multiple dependent claim as a basis. Single dependent claims that cite a multiple dependent claim remain valid.

Claim text splitting (`splitClaimSegments`, `deriveClaimRefs`, and the claim chart paths built on them) no longer treats a line-leading sub-item number such as `1.1` as a new claim number. The sub-item stays inside its parent claim. Duplicate claim numbers are still reported by `validateClaimTextStructure` and now keep the first segment instead of replacing it with a later sub-item.

## Migration

1. Expect new `multiple-dependent` findings for claims written as `权利要求 1、2`. Rewrite them as `根据权利要求 1 或 2` or `根据权利要求 1 至 2 中任一项`.
2. Expect `duplicate_reference` and `multiple_dependent_basis` findings from `validateClaims` on drafts that were previously accepted. Both are errors, so a draft carrying them no longer validates clean.
3. Claim text that puts `1.1`-style sub-items on their own lines now keeps them with the parent claim; claim numbers and reference edges for the parent claim include those lines.
