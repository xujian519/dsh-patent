---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-09-patent-teams-task-status

English | [中文](2026-12-09-patent-teams-task-status.zh.md)

## Summary

Declares the persisted patent-teams task status as the package's closed TaskStatus union instead of a bare string.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-09-patent-teams-task-status
baseline: false
changes:
  - root: "event:patent-teams/task-gated"
    previous: "2026-11-29-patent-task-gated-status"
    after: "6e08a399cd98802ad1cd259062742f41b4c93ec50a498747695e35a1a93dd53e"
    decision: same-version
  - root: "event:patent-teams/task-updated"
    previous: "2026-09-16-upstream-sync"
    after: "7c51fc5571bdc2a9edf13afe01abcada7861a1ef484651ab31d9cdd03ba21c99"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Same-version. The wire value remains a JSON string, and every writer emits a value from TaskStatus, so existing records already carry the narrowed set and new readers read them unchanged. Older readers accept the same strings. Adding or removing a status value now changes this root's schema digest and requires its own acknowledgement, which is the behavior the bare string defeated.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/patent/patent-teams/tests: 19 files, 350 tests passed. pnpm run typecheck passed 5 gates. pnpm run verify-persistence-changes walks the acknowledged history.

<a id="dev-note"></a>
## Dev Note

None.
