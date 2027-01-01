---
kind: upgrade-guide
description: "ClaimDiffReport adds comparable and response_diff no longer reports unparseable claim sets as identical or unmodified."
---

# Claim diffs report incomparable inputs

English | [中文](guide.zh.md)

## Change

`ClaimDiffReport` and the `response_diff` tool output now include `comparable`. It is true only when each side is blank or parsed into at least one claim. When either non-empty side fails to parse, `comparable` is false, `changed` is true, and the diff entries are not evidence of no change; `formatClaimDiffReport` prints a cannot-compare message instead of claiming the two sides are identical or unmodified. Both empty inputs remain `comparable: true` and `changed: false` and render a neutral empty message.

## Migration

1. Add `comparable` to constructed `ClaimDiffReport` values and tool-output schema fixtures.
2. Update callers that treated `changed === false` as proof of no modification while `previousParsed` or `nextParsed` was false; check `comparable` first.
3. Confirm an unparseable pair yields `comparable: false` and `changed: true`, identical parsed claims yield `comparable: true` and `changed: false`, and rendered text never says the sides are identical when comparison is unavailable.
