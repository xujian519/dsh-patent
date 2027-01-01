---
kind: upgrade-guide
description: "analyzeDocumentText now returns referenceIssues, keeps malformed references dependent, and keeps decimal subitems inside their parent claim."
---

# Document analysis reports claim-reference issues

English | [中文](guide.zh.md)

## Change

`DocumentAnalysis` now includes a required `referenceIssues` array, also returned by `PatentWritingService.analyzeDocument`. Each entry carries `kind` (`reversed-range`, `range-too-wide`, or `unresolved-reference`), `claimNumber`, UTF-16 `offset`, `raw`, parsed `references`, and `message`. A claim that declares a dependent reference now stays `type: 'dependent'` even when its numbers are reversed, too wide, unresolved, self-referencing, missing, or later-referencing; reversed and wider-than-100 ranges keep their endpoints in `references`. An independent claim that only cites another claim in its body remains `independent`, with the citation kept in `references`. Top-level claim headings use the shared `matchClaimHeading` rule: decimal subitems (`2.1`, `２．１`, `2.1.1`) and list markers (`1）`) stay in the parent claim, full-width heading digits parse like half-width, and claim numbers above 10000 are not claim identities.

## Migration

1. Update TypeScript fixtures or consumers that construct `DocumentAnalysis` to include `referenceIssues: []`.
2. Update assertions that expected reversed or wider-than-100 ranges to produce empty `references`; read `referenceIssues` for the diagnostic instead.
3. Confirm `analyzeDocument` returns the new field for an exact revision and that decimal subitems no longer create duplicate claim numbers.
