---
kind: upgrade-guide
description: "The graph engine reports caller cancellation as StageCancelledError, fails when state cannot be deep-copied, and citation checks record a status key that separates a pass from a skipped check."
---

# Graph cancellation and state copying now report their outcome

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-patent-core` graph runs (`run()`, `resume()`, and checkpointed runs) now reject caller cancellation with `StageCancelledError` instead of `GraphEngineError`. The `stageId` is the pending node names joined by `,`, or `graph` when cancellation lands after the last superstep. Node-level cancellation already used this type, so one guard covers both sources.

`cloneState()` no longer falls back to a JSON round-trip when `structuredClone` fails. State containing functions, symbols, or class instances now throws `GraphEngineError` and names the cause; the JSON fallback used to drop those values without any degradation marker, so sibling nodes in the same superstep saw a snapshot that differed from the run state.

`EdgeRouter` may return `{ targets, apply }` instead of a bare array. The engine calls `apply(state)` before computing the next superstep, so a retry router writes counters and clears rewound stage outputs without mutating the state it was given. Array returns keep their previous meaning.

The `citation-check` atom and the citation-check subgraph write a new `citation_check_status` key with `passed`, `partial`, `skipped`, or `failed`. `citation_check_grounded` keeps its previous values: it stays `true` for `skipped` and `partial`, so read the status key when a skipped check must not count as a pass.

## Migration

1. Catch graph cancellation with `isStageCancelledError`. `GraphEngineError` no longer covers it.
2. Keep graph state serializable (strings, numbers, arrays, plain objects, `Date`). Move functions and class instances out of state, or convert them before calling `run()`.
3. To route with state writes, return `{ targets, apply }` from the router. Existing routers that return an array keep working.
4. To distinguish a real citation pass from an unverifiable one, read `citation_check_status`.
