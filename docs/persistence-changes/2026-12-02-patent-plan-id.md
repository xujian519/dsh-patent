---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-02-patent-plan-id

English | [中文](2026-12-02-patent-plan-id.zh.md)

## Summary

Adds an optional planId to the persisted patent/workflow-run event, identifying the deterministic plan a run executed.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-02-patent-plan-id
baseline: false
changes:
  - root: "event:patent/workflow-run"
    previous: "2026-12-02-patent-recovery-materials"
    after: "1d8c8e7d4432423cf163e707bea6466a4e3d68d7e3e2685ca99ece7b930a35a3"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing records remain valid: planId is optional, readers that do not know it ignore it, and absence means the run used the base manifest with plan compilation off or shadowed. Writers set it only when a compiled plan is applied; no discriminator or existing field changes meaning.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/patent/patent-core/tests: 112 files / 1984 tests passed; pnpm run typecheck, pnpm run build:check, and pnpm run test:docs passed.

<a id="dev-note"></a>
## Dev Note

None.
