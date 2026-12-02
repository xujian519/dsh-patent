---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-02-patent-plan-compiled

English | [中文](2026-12-02-patent-plan-compiled.zh.md)

## Summary

Adds an ignorable patent/plan-compiled event recording the deterministic plan a workflow run selected.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-02-patent-plan-compiled
baseline: false
changes:
  - root: "event:patent/plan-compiled"
    previous: null
    after: "5a1423df01edd3a15f473c0f3a8a984961949d7c43e21636773ec9fa7cd164c8"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Older readers skip the event because it is appended with ignorable: true. Run execution and the persisted run record are unchanged when plan compilation is off; the event exists only when a deployment enables plan compilation.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/patent/patent-workflow/tests packages/patent/patent-tools/tests: 3102 tests passed; pnpm run verify-plan-compiler: 18 reason signals passed.

<a id="dev-note"></a>
## Dev Note

None.
