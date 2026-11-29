---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-29-patent-task-gated-status

English | [中文](2026-11-29-patent-task-gated-status.zh.md)

## Summary

Adds the post-bounce status to the persisted patent-teams/task-gated event.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-29-patent-task-gated-status
baseline: false
changes:
  - root: "event:patent-teams/task-gated"
    previous: "2026-09-16-upstream-sync"
    after: "3d1ab8c89ef520421ac34fc7ddd7317c096ac07ba415f4aa900c76eaa92f9901"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing records remain valid because the field is optional; readers keep the task's prior status when it is absent. New records write the status the bounce leaves (in_progress), so the Teams UI stops showing a claimed task after rework starts.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/patent/patent-teams/tests: 18 files, 341 tests passed. pnpm exec vitest run packages/client/ui-patent-teams/tests packages/client/ui-brand-patent/tests: 4 files, 68 tests passed.

<a id="dev-note"></a>
## Dev Note

None.
