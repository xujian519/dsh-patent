---
kind: upgrade-guide
description: "The search and extract atoms declare the state keys their handlers read, dispute-framing-refine keeps merged claims, schema-based graph nodes reject unparsable output, and TRIZ model calls rethrow cancellation."
---

# Atom input declarations, structured-output validation and TRIZ cancellation

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-patent-core` atom contracts now declare the state keys their handlers read:

- `search` declares `prior_art`, which the handler merges with fresh search hits instead of overwriting.
- `extract` declares `revision_coverage`, which the handler merges across revision rounds.
- `dispute-framing-refine` declares `dispute_framing_source`. It also writes `dispute_framing_claims` again, now holding the union of the coarse claims and the affected claims read from `office_action` or `grounds`; the merged set was previously computed and discarded.

Graph nodes created by `llmNode` with a `schema` now require structured output. Output that does not parse as a JSON object (code fences are accepted) writes the new `llm_invalid_output` degradation reason and clears the value key, so downstream nodes no longer read unparsable text as a parsed result. `extractInventivenessResult` and `extractEnablementResult` accept fenced JSON and still return an empty object for unparsable legacy state.

TRIZ model calls (`callTrizModel`, used by `extractTrizContradictions` and `extractTrizDirections`) now rethrow cancellation as `StageCancelledError` instead of folding it into an `ok: false` outcome. Its options gained the required `stageId` field used for that error.

## Migration

1. Read `dispute_framing_claims` from the `dispute-framing-refine` stage output when the dispute scope must include claims named only in `office_action` or `grounds`.
2. Treat `llm_invalid_output` alongside `llm_unavailable` when summarizing graph degradations, and expect the value key to be empty rather than raw model text for that reason.
3. Wrap `callTrizModel` callers that swallow `ok: false` outcomes so a `StageCancelledError` propagates to the run boundary, and pass `stageId` in its options.
