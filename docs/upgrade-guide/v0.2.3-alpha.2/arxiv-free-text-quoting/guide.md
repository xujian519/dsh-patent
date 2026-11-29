---
kind: upgrade-guide
description: "arXiv free-text queries from paper_search are now sent as one quoted all: phrase; fielded syntax still passes through."
---

# arXiv free-text queries are quoted

English | [中文](guide.zh.md)

## Change

`paper_search` now sends every arXiv query that does not start with a recognized field prefix as one quoted `all:"…"` phrase. Consecutive whitespace collapses to one space, and backslashes and double quotes are escaped. Embedded colons, quoted words, `AND`, and `OR` are therefore literal text.

A query that starts with `ti:`, `au:`, `abs:`, `co:`, `jr:`, `cat:`, `rn:`, `id:`, or `all:` still passes through as arXiv native syntax. Other literature sources are unchanged.

The previous behavior prepended `all:` without quoting, so a free-text colon such as `graph neural network: a survey` was parsed as field syntax and could be rejected or mis-searched.

## Migration

1. Free text needs no change; punctuation is now safe. For example, `graph neural network: a survey` becomes `all:"graph neural network: a survey"`.

2. Boolean or fielded queries must start with a field prefix. Use `ti:transformer AND cat:cs.LG` for native syntax. `attention AND transformer` is now a literal phrase, so it does not act as a boolean query.

3. Confirm the change by searching arXiv through `paper_search` with a free-text query containing a colon. The call returns results or a normal zero-hit answer instead of an arXiv malformed-query error.
