---
description: "Legal knowledge-base query seam for the DeepSeek Harness: case-law search, legal regulation search, judicial interpretation search, and guiding case lookup over SQLite FTS5 with an in-memory fallback."
kind: "package-reference"
---

# @deepseek-ai/dsh-legal-knowledge

English | [中文](README.zh.md)

## Summary

Legal knowledge-base query seam for the DeepSeek Harness: case-law search, legal regulation search, judicial interpretation search, and guiding case lookup over SQLite FTS5 with an in-memory fallback, plus an optional `legal_knowledge_search` tool plugin.

## Table of Contents

- [Why it exists](#why-it-exists)
- [Query surface](#query-surface)
- [Model-facing tool](#model-facing-tool)
- [Backends](#backends)
- [Install and configuration](#install-and-configuration)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="why-it-exists"></a>
## Why it exists

Legal research needs to search decisions, regulations, and judicial interpretations without every consumer reimplementing full-text ranking, validity filtering, and the degrade path for a deployment with no database. This package provides one Cordis service, `ctx.legalKnowledge`, over four record families, so tools and skills share one query contract and one set of result fields. The service owns no model-facing surface: consumers own tool schemas and result rendering. The optional `./tool` subpath export is the one shipped consumer, kept as a separate plugin so a deployment that only needs the service mounts no tool.

<a id="query-surface"></a>
## Query surface

`caseLawSearch` queries case-law records with caps and `docType`, `court`, and `caseType` filters; `legalSearch` queries regulations with a level filter and validity options; `judicialInterpretationSearch` queries interpretations with a type filter and validity options; `guidingCaseSearch` queries guiding cases by keyword. `addCaseLawRecords`, `addLegalRegulationRecords`, `addJudicialInterpretationRecords`, and `addGuidingCaseRecords` populate the in-memory stores and only take effect when the engine is not using a database. Hits carry the record fields, a relevance score, and the channel that produced them; validity options filter by the regulation's effective and expiry dates as of a caller-supplied date, and an invalid `asOf` date throws instead of being passed through. Text matching normalizes both query and stored text with NFKC, removes zero-width and format controls, drops NUL, and folds case; terms split on whitespace and punctuation while preserving decimals, dates, percentages, `C++`, `.NET`, case numbers, and single-character Chinese terms, repeated terms count once, and identical scores order deterministically by domain record id on both backends. A blank `court`, `caseType`, or `level` filter is treated as absent. SQLite rows with an invalid enum value, article number, paragraph metadata, or `expired` flag are skipped with a warning instead of being returned as normal hits. An omitted or non-finite limit uses the method default, 5 for case law and 10 otherwise; any other limit is truncated to an integer from 1 up to that method's maximum, 50 for case law and the largest safe integer otherwise.

<a id="model-facing-tool"></a>
## Model-facing tool

`@deepseek-ai/dsh-legal-knowledge/tool` is a function plugin that injects `tools` and `legalKnowledge` and registers `legal_knowledge_search`. Its `scope` selects one family: `regulation` (the default), `case_law`, `judicial_interpretation`, or `guiding_case`. The tool forwards only the filters that belong to the selected scope (`asOf` and `level` for regulations and interpretations as applicable, `docType`, `court`, and `caseType` for case law, `interpretationType` for judicial interpretations) and rejects any filter from another scope with `invalid_tool_input` instead of silently ignoring it; an invalid `asOf` on a dated scope fails with `invalid-as-of`, while an empty value is ignored. It clamps results to 1–20, and returns the hits plus a summary and a rendered hit list whose entries carry each scope's identity, names, article or case number, validity, `via`, score, and bounded text snippets. The model-visible summary and hit fields escape line breaks, tabs, NUL, and Unicode line separators into single-line text and bound long values; a query that is empty after sanitization is rejected as an empty query, and the summary echoes the sanitized query. The description states each backend's relevance-score direction and that `caseType` is an exact value. The summary states that an empty result means this deployment's knowledge base did not match, not that the source does not exist. Mount it inside the same `isolate` realm as the service; the legal preset's `legal-knowledge-index` group does that.

<a id="backends"></a>
## Backends

When a query database exists and `useFts5` is true (the default), the engines open it, probe for FTS5, and search with BM25 ranking; a query that matches nothing through FTS5 falls back to `LIKE` containment, and a database that cannot serve the query degrades to the next rung instead of failing the call. With no database, or with `useFts5: false`, the engines serve the in-memory records added at runtime. Both backends search the same columns and apply the same Unicode normalization, filters, caps, deterministic tie ordering, and empty-result behavior: both split a multi-term query into distinct terms and OR them across those columns, both treat `court` as containment and `docType`, `caseType`, `level`, and `interpretationType` as exact values, and both validate SQLite rows fail-closed before using them. SQLite registers a deterministic normalization function for `LIKE` and post-filter queries and pages validity-filtered results in fixed 50-row windows so a small `limit` cannot degenerate into per-row queries; the SQLite ladder still tries a full-text phrase before its OR rung, so a query whose terms appear as one phrase can narrow that backend's result. Ranking, that phrase rung, and the per-backend score direction are the remaining differences. Case-law search matches case name, full text, and summary; regulation search matches regulation name and article text; interpretation search matches interpretation name, document number, and article text; guiding cases match number, name, key points, and full text. `sqliteHasFts5`, `escapeFtsPhrase`, `joinFtsOrTerms`, `FTS_MIN_RUNES`, and `runFtsSearch` are exported for consumers that build their own queries over the same tables. Both the service and direct engine construction forward warnings to the host logger, so a missing table, damaged query, FTS degradation, or skipped corrupt row is visible in logs rather than silently folded into an empty result.

<a id="install-and-configuration"></a>
## Install and configuration

`resolveLegalKnowledgePaths` resolves `knowledgeDir` (default `~/.dsh/legal-knowledge`) and `sourceDbPath` (default `~/.dsh/legal-knowledge/legal.db`), preferring `legal.db`, then `legal-lite.db`, then the source database. `installLegalKnowledgeDb` builds the query database from the source, and the package ships that installer as the `legal-knowledge-install` CLI:

```sh
npx legal-knowledge-install --from /path/to/legal.db
# --output <path>   default ~/.dsh/legal-knowledge/legal.db
# --no-fts          drop the FTS5 indexes; full-text search degrades to LIKE
```

`--from` is required: the installer's default source path is the file it writes, so a run without it would replace the source with itself. The run opens the source read-only and runs SQLite `VACUUM INTO` into a fresh temporary file beside the output, so committed records from an active WAL are included while uncommitted transactions stay out; it then trims that temporary snapshot and atomically replaces the output. A failed snapshot, trim, or VACUUM removes the temporary file and leaves any existing output untouched, logging a cleanup failure if the removal itself fails. If a WAL source sits on a read-only filesystem without an accessible `-shm` file, SQLite fails the snapshot and the installer reports the error instead of copying an incomplete main database. The service is configured by `knowledgeDir`, `sourceDbPath`, and `useFts5`; an absent default database is the pre-install state, so the service starts in memory rather than failing a read-only open of a file that was never installed.

## Known Limitations and Deferred Work

- **The databases are not shipped.** Case-law and regulation corpora are deployment data resolved from the host; a fresh deployment has no records and every query returns an empty result until `installLegalKnowledgeDb` runs against a source database or a consumer adds in-memory records.
- **The in-memory fallback is keyword matching, not ranking.** It serves what the caller added at runtime; relevance scores and filters are applied over those records, so an empty add list means an empty search regardless of what the deployment's database holds. It orders by matched-term count where SQLite orders by BM25, so the same records can arrive in a different order and the same numeric score means different things per `via`; the matched set, filters, caps, tie ordering, and empty-result behavior are shared.
- **FTS5 availability depends on the Node runtime.** SQLite is available through `node:sqlite`; a runtime without FTS5 degrades to `LIKE` containment, which finds substrings but does not rank by BM25.
- **Validity filtering is date-based.** A regulation with no recorded effective or expiry date is treated as visible; the service does not consult external amendment tables, so a superseded text can stay visible until its dates are recorded. Corrupt SQLite rows are skipped with a logged warning rather than repaired or guessed.
- **The service registers no tool by itself.** `legal_knowledge_search` lives in the separate `./tool` plugin; the service still registers no prompt section or result text, and consumers own every schema and every rendered result.

### Dev Note

None.
