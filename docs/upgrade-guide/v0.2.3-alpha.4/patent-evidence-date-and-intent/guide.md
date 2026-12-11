---
kind: upgrade-guide
description: "Patent evidence checks compare public-use dates with the prior-art cutoff, fall back to Wayback dates, and stop treating an unclassified domain as public."
---

# Public-use dates, Wayback fallback and public intent

English | [中文](guide.zh.md)

## Change

`evaluateFourElements()` in `@deepseek-ai/dsh-patent-core` takes an optional prior-art cutoff date. `evaluateTypeSpecific()` and the evidence rule conditions pass the cutoff, so the time element now fails when the public-use date is not earlier than it, and the detail names the cutoff. Month-level dates compare at month end, matching `determinePublicationDate()`. Callers that omit the cutoff keep the old result.

`determinePublicationDate()` falls back to the Wayback Machine date when the page date is present but unparsable. The result reports `sourceType: 'wayback_machine'`; `sourceDate` keeps the original page text.

`evaluatePublicIntent()` returns `restricted` for localhost, private IPv4 ranges and `.local`, `.internal`, `.intranet`, `.lan`, `.corp` hosts. Only domains already listed in the platform tables (government, academic, authority, news, content, aggregator) return `public`. Every other host, including a resolvable public domain, returns `unknown`, and the evidence report adds a major authenticity issue asking for manual review.

Each graph node receives its own deep copy of the state snapshot, so a node that writes its context state no longer changes what sibling nodes in the same superstep read. Node deltas merge as before.

## Migration

1. Pass the cutoff when checking public use directly: `evaluateFourElements(span, reference?.date)`. Rule conditions already do this.
2. Fix evidence-type and intent assertions that assumed `evaluatePublicIntent()` returns `public` for any resolvable URL. Expect `unknown` for unlisted domains and handle the added authenticity issue.
3. Expect a Wayback date when the page date is unreadable and the URI is an archive link.
4. Stop writing to the node context `state`; return a delta instead. The write is now discarded rather than visible to siblings.
