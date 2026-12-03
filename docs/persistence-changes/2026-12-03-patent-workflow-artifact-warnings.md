---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-03-patent-workflow-artifact-warnings

English | [中文](2026-12-03-patent-workflow-artifact-warnings.zh.md)

## Summary

Adds an optional `warnings` array to the persisted `patent/workflow-run` event.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-03-patent-workflow-artifact-warnings
baseline: false
changes:
  - root: "event:patent/workflow-run"
    previous: "2026-12-02-patent-plan-id"
    after: "9cfb1c32327ff10268db2c4a3ebdf32999117b308678f53c022a43583c833b71"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing records remain valid: `warnings` is optional and absence means no non-fatal export warning was recorded. Readers that do not know the field ignore it; the workflow run store now validates and preserves it. No writer version bump is required.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/patent/patent-workflow/tests/workflow-store.spec.ts packages/patent/patent-workflow/tests/artifacts-store.spec.ts packages/patent/patent-workflow/tests/artifacts-collect.spec.ts packages/patent/patent-tools/tests/workflow-artifacts.spec.ts: 39 tests passed.

<a id="dev-note"></a>
## Dev Note

None.
