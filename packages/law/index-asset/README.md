---
description: "Shipped-index asset format for the legal and patent domains: the YAML mapping step, the strict field readers, the source and verification fields every transcribed entry records, and the load error a malformed index raises."
kind: "package-reference"
---

# @deepseek-ai/dsh-index-asset

English | [中文](README.zh.md)

## Summary

Shipped-index asset format for the legal and patent domains: the YAML mapping step, the strict field readers, the source and verification fields every transcribed entry records, and the load error a malformed index raises.

## Table of Contents

- [Why it exists](#why-it-exists)
- [Asset location](#asset-location)
- [Field readers](#field-readers)
- [Recorded source](#recorded-source)
- [Error contract](#error-contract)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="why-it-exists"></a>
## Why it exists

`@deepseek-ai/dsh-patent-law`, `@deepseek-ai/dsh-patent-fees`, and `@deepseek-ai/dsh-legal-law` each ship a YAML index that a person transcribes by hand and the plugin reads at load; each refuses a malformed field instead of coercing it, and each records where every entry came from. Sharing one implementation is what keeps that rule from drifting between them — a second copy would let the indexes disagree about what `null` means without either gate noticing.

<a id="asset-location"></a>
## Asset location

`resolveIndexAssetDir(override, packaged)` returns the directory an index package reads its YAML files from: the packaged directory beside the calling module unless a non-empty override names another one. `listIndexYamlFiles(dir)` returns that directory's `.yaml` files as absolute paths sorted by file name, so every index package enumerates its shipped entries the same way.

<a id="field-readers"></a>
## Field readers

Each reader either returns the value the asset declared or refuses the file with a message naming the field: `parseYamlMapping(source, label, fail)` for the root mapping, `readString`, `readOptionalString`, `readOptionalDate` (`YYYY-MM-DD` that exists on the calendar), `readCount` (a safe positive integer up to `Number.MAX_SAFE_INTEGER`), `readOptionalCount`, `readOptionalBoolean`, `readEnum` (a closed set), and `readMapping`.

`readOptional*` returns null for an absent or null field rather than a default, and a present value must be non-empty: an empty string is rejected, not read as absent. An amount or an article number that nobody has transcribed stays absent until someone records it. `assertKnownFields(root, allowed, where, fail)` rejects any key outside the closed field set a reader accepts, naming the field path and the unknown key.

`readEntryTopics` returns each topic keyword trimmed. A topic is matched against a proposition as written, so `[" 新颖性 "]` would never match; the keyword itself keeps its spelling.

<a id="recorded-source"></a>
## Recorded source

`readRecordedSource(entry, fail, where?)` reads the two fields every entry of a shipped index carries beside its content: `sourceDoc` (the official document the value came from) and `verifiedOn` (the date a person checked it against that document). Both are null until someone transcribes the entry, which is what lets a consumer tell a transcribed value from a remembered one. A `verifiedOn` without a `sourceDoc` fails the load, because the date would claim a check against a document the entry does not name; a `sourceDoc` without `verifiedOn` stays allowed, so an entry can name its document before anyone checks the value. `readArticleEntries(entries, fail)` reads the article list as a closed schema, rejecting unknown article keys with their field path (`articles[0].paragraph`), duplicate article numbers or duplicate `article` + `amendment` pairs, paragraph lists that are not the contiguous sequence 1..N, blank topic lists, a text/source mismatch, and a transcribed entry that does not record `paragraphs`; `checkRecordedSource(text, source, fail, where)` applies that pairing check to an already-read entry; `sortArticleEntries(entries)` returns a new list ordered by article number and amendment ordinal. An index may add fields of its own beside them — `@deepseek-ai/dsh-patent-fees` adds `effectiveFrom`.

<a id="error-contract"></a>
## Error contract

`IndexAssetError` carries the file the problem came from in `origin`. Readers take an `AssetFail` — a factory the caller binds to one file — instead of an error class, so each index package keeps its own catchable error type (`LawBaselineError`, `FeeTableError`, `LegalLawBaselineError`) while sharing the field rules; all three extend `IndexAssetError`.

<a id="model-experience"></a>
## Model Experience

None, as the library is pure validation over an asset file; every model-facing schema and result is owned by the indexes that consume it.

#### KV Cache effect

Independent; the library contributes no model-visible content, so it never populates or invalidates a reusable KV-cache prefix.

## Known Limitations and Deferred Work

- **Closed key sets, not full schemas** — `readArticleEntries` rejects any article key outside `article`, `amendment`, `paragraphs`, `topics`, `text`, `sourceDoc`, and `verifiedOn`, and `assertKnownFields` lets each law root declare its allowed keys, so a mistyped key such as `paragraph` for `paragraphs` fails the load with its field path instead of reading as absent; value shapes and cross-field rules remain the index package's own tests.
- **Counts are bounded to safe integers** — `readCount` accepts positive integers up to `Number.MAX_SAFE_INTEGER` and rejects larger or non-finite numbers, and `paragraphs` must be the contiguous sequence 1..N.
- **Dates are calendar-validated, not timezone-normalized** — `readOptionalDate` rejects a date that does not exist on the Gregorian calendar, such as `2025-02-29`, while accepting any real `YYYY-MM-DD` day without converting it between zones.
- **No plugin, no service, no state** — the package registers nothing; a host composes it by importing it, and it is not a row in any preset.

### Dev Note

None.
