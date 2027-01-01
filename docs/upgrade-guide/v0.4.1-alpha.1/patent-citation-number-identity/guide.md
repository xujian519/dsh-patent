---
kind: upgrade-guide
description: "Citation grounding now extracts patent numbers only with at least six digits and requires exact country and numeric-body identity instead of substring matching."
---

# Citation grounding requires complete patent numbers

English | [中文](guide.zh.md)

## Change

Previously the citation extractor accepted any `[A-Z]{2}` prefix plus one digit (for example `CN1` or `CN12345`), and `checkCitations` considered a patent citation grounded when either identifier was a substring of the other, so a short prefix or truncated number could pass against a real publication number. Patent number extraction now requires a two-letter country code plus at least six consecutive digits with token boundaries; grounding compares the full country code and numeric body (publication or grant suffix differences are tolerated, but prefixes, truncations, other countries, and numbers with extra characters are not). Output text containing only short patent-like tokens now yields a skipped citation check rather than a passed grounding, and truncated or unrelated numbers remain uncited.

## Migration

1. Emit complete publication numbers (for example `CN123456789A`) in conclusions and `prior_art`; short prefixes or partial numbers will no longer ground and may be reported as uncited or skipped.
2. Update tests, fixtures, or consumers that relied on omitted kind-code suffixes becoming grounded by substring containment, or on `CN1`-style tokens being accepted.
3. Confirm: a full number grounds order-only suffix variants and its exact `prior_art` match, while `CN1`, `CN12345`, truncated prefixes, different country codes, and altered tokens never ground.
