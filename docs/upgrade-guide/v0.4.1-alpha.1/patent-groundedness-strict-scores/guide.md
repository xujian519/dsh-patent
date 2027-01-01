---
kind: upgrade-guide
description: "The groundedness atom now strictly validates feature inputs and complete 0-1 model scores, isolates features in data blocks, and enforces prompt_char_limit across source and features."
---

# Groundedness validates scores and isolates feature data

English | [中文](guide.zh.md)

## Change

Previously `groundedness` coerced features through `String(...)`, accepted non-array, empty, partial, unknown, duplicate, or out-of-range score responses, and reported “全部特征均有充分原文依据” for malformed responses; the feature list was also concatenated into the instruction area without any character budget. Now the handler requires features to be non-empty unique strings (trimmed); feature matching normalizes extraction metadata suffixes such as `[必要性:...]`, `[依赖:...]`, `[待确认...]`, and trailing `（推测依据：...）` annotations while the prompt data block keeps the original text. Model `scores` must be a non-empty array whose items are objects with a non-empty `feature` and finite 0-1 `score`, covering every expected feature exactly once. Malformed or incomplete responses degrade retryably instead of claiming full grounding; LLM call failure remains fail-open `skipped`. The source and feature list are serialized as isolated JSON data blocks, the instruction area tells the model to treat both as data only, and `prompt_char_limit` is shared across the source and serialized feature budget; when the budget cuts content the state carries `groundedness_truncated: true` and feedback names the evaluated feature count instead of claiming all features were assessed.

## Migration

1. Update pipeline inputs so `features` contains only non-empty strings without duplicates; adjust fixtures or callers that supplied objects, blanks, or duplicate features.
2. Update tests and consumers that expected malformed score JSON to return a raw `groundedness_result` or the old unnamed-placeholder behavior; expect a retryable degradation with `_error` instead.
3. For low `prompt_char_limit` deployments, expect `groundedness_truncated: true` and truncated feedback; raise the limit if every feature must be scored.
4. Confirm valid complete scores still report low features and threshold bands, while empty/missing/duplicate/unknown/illegal scores and injected feature text stay isolated or fail closed.
