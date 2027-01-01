---
kind: upgrade-guide
description: "PFIE parsing and consistency checks now reject whitespace-only feature and effect entries and trim every parsed item."
---

# PFIE feature and effect entries reject blank text

English | [中文](guide.zh.md)

## Change

Previously `parsePfeTriples` and PFIE candidate parsing accepted whitespace-only strings in `features` and `effects` as valid Solution content, and the PFE consistency gate counted a directly supplied blank `triple.features` entry as a covered technical feature. Both parsers now trim every entry and reject any list that contains an empty or whitespace-only item with a validation error. Evaluation rendering, targeted fact merging, candidate content checks, and the PFE consistency gate also treat only trimmed non-empty items as content, so a blank feature or effect no longer renders, merges, or counts as coverage. Callers that pass padded or empty arrays, or that compare parsed values against untrimmed input, are affected.

## Migration

1. Trim each `features` and `effects` string before calling `parsePfeTriples`, PFIE candidate parsing, or anything that consumes a PFIE triple.
2. Drop entries that are empty after trimming, or omit the array when no content remains.
3. Confirm: a triple or candidate with a blank feature or effect fails validation with a blank-item error; whitespace-padded valid entries parse trimmed; a problem whose solution features are blank no longer passes the PFE consistency check.
