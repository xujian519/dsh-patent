---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-23-max-tokens-lowered-cap

English | [中文](2026-12-23-max-tokens-lowered-cap.zh.md)

## Summary

Adds an optional `maxTokens` to the `max-tokens` finish reason on the `finish` stream chunk embedded in `assistant/message` and `assistant/attempt`: the output cap the adapter received when `LlmRuntime` lowered it below the request's cap to fit the context window.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-23-max-tokens-lowered-cap
baseline: false
changes:
  - root: "event:assistant/attempt"
    previous: "2026-12-21-response-identifiers"
    after: "117fb8243463c0614eb63def8fb987035272172a2a35fffb861eec799c1d2197"
    decision: same-version
  - root: "event:assistant/message"
    previous: "2026-12-21-response-identifiers"
    after: "f510b38957da3819a9e2f3a896431045fc9124b45f4319d506057db7602383ee"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing records remain valid. An absent value means the adapter received the request's own cap, or the version that wrote the record did not report lowered caps. No reader of the log derives behavior from the field: request assembly, replay, recovery, and projections do not read it, and `dsh-compaction-basic` reads it only from the live `agent/request-finish` payload of the attempt that just finished. Older readers keep it as opaque data: `expandAssistantStream` returns the chunk of a raw `chunk` record unchanged, and the agent loop and the compaction summarizer read only `kind` from a `max-tokens` reason. Its predecessor is the integrated response-identifiers schema, so the resulting `assistant/attempt` and `assistant/message` schemas retain both the transport `diagnostic` and the response identifiers.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/llm/llm/tests/output-cap.spec.ts packages/llm/llm/tests/assistant-stream.spec.ts packages/compaction/compaction-basic/tests/compaction-loop-repro.spec.ts: 67 tests passed. They include a reply cut at a lowered cap whose finish reason carries that cap, a reply cut at the request's own cap whose reason carries none, and an agent turn whose logged `assistant/attempt` keeps the lowered cap. pnpm run test:snapshot snapshots/session/headless.snapshot.ts -t 'compaction-reply-cut': 1 test passed; the JSONL log of the replayed session contains the `assistant/attempt` whose finish reason carries the lowered cap.

<a id="dev-note"></a>
## Dev Note

None.
