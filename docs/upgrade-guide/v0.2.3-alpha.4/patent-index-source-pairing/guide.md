---
kind: upgrade-guide
description: "Patent and legal index entries that record `verifiedOn` without `sourceDoc` now fail when the index is parsed."
---

# Index entries pair `verifiedOn` with `sourceDoc`

English | [中文](guide.zh.md)

## Change

An index entry that records an entry-level `verifiedOn` date must now also record a non-empty `sourceDoc`. A deployment that supplies its own fee index (`feeTablePath`), patent law index (`baselineDir`), or legal law index (`baselineDir`) and pairs a verification date with no document now fails with the asset package's `IndexAssetError` subclass when that index is parsed. Fee items, reductions, late-payment rules, and the table-level record fail at plugin load; law articles and guideline sections fail with the file. Previously such an entry loaded and consumers treated its value as verified.

The reverse combination stays valid: an entry may name `sourceDoc` before anyone records `verifiedOn`. The packaged indexes already comply.

## Migration

1. In each custom index file, find entries whose `verifiedOn` is a date and whose `sourceDoc` is absent or null. For a fee index these are the table root, every `reductions` item, every `items` item, and every `items[].latePayment` block; for a law index, every article and guideline section.
2. Add the official document to that entry's `sourceDoc`, or set `verifiedOn: null` until the document is recorded.
3. Restart the deployment and confirm the `patent-fees` and `patent-law` plugins load. For `legal-law`, run one verification and confirm the cited law's index parses; the error names `sourceDoc` and `verifiedOn`.
