---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-02-patent-recovery-materials

English | [中文](2026-12-02-patent-recovery-materials.zh.md)

## Summary

Adds an optional initial-material digest set to the persisted workflow-run recovery point.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-02-patent-recovery-materials
baseline: false
changes:
  - root: "event:patent/workflow-run"
    previous: "2026-11-20-patent-workflow-recovery"
    after: "a0ebc2c23bdf71e7188ad8399c1564302f2618f3d41e37a51d41194466b94fb5"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing records remain valid: the field is optional and readers treat its absence as unrecorded. Producers write it only for new pauses; a resumed run that reads an older record derives the digest from its recovery state and writes it to the new run's record without rewriting the stored generation.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/patent/patent-workflow/tests/workflow-recovery.spec.ts: 16 tests passed, including the legacy-record read and resume derivation cases.

<a id="dev-note"></a>
## Dev Note

None.
