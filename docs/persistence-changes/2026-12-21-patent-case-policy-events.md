---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-21-patent-case-policy-events

English | [中文](2026-12-21-patent-case-policy-events.zh.md)

## Summary

Adds two log-only Session events for managed patent cases: `patent-case/session-binding` records the explicit Session-to-matter binding, and `patent-case/external-change` records ordinary file-tool writes that need explicit case adoption.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-21-patent-case-policy-events
baseline: false
changes:
  - root: "event:patent-case/external-change"
    previous: null
    after: "8252bbdebc970752afa453a19c152b1ea307f2b88e2e65f55b51664cd034b6e1"
    decision: same-version
  - root: "event:patent-case/session-binding"
    previous: null
    after: "4435351cd01f27bd23af69527d26e18543c959e4d318c1a9ecccf674b5fa836b"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing event schemas are unchanged. Both new events are required-on-read: older readers without their definitions refuse to interpret a log containing them instead of silently dropping a binding or a case-write notice. Writers append them only for managed-case policy activity, so legacy Sessions remain unchanged.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/patent/patent-case-policy/tests/policy.spec.ts passed; pnpm run typecheck and pnpm run verify-persistence-catalog passed.

<a id="dev-note"></a>
## Dev Note

None.
