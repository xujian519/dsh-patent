---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-26-workflow-run-recovery

English | [中文](2026-12-26-workflow-run-recovery.zh.md)

## Summary

Adds optional operation-run identity to patent/workflow-run recovery records and an optional outcomeUnknown report for interrupted external operations.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-26-workflow-run-recovery
baseline: false
changes:
  - root: "event:patent/workflow-run"
    previous: "2026-12-03-patent-workflow-artifact-warnings"
    after: "8d82c4e6a9a67fc6ff0197b12a81997c192d740a891220c4c815cfa83fe2f674"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing records remain valid because both fields are optional. Old readers ignore the operation journal and therefore can still resume from recovery without consulting it; mixed-version deployments must stop old workflow writers before enabling the journal. New readers treat an operation record without a completion receipt as unknown and require explicit retry confirmation.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/patent/patent-workflow/tests packages/patent/patent-core/tests/graph passed 55 files and 691 tests; the patent-plantask-recovery headless snapshot replay and JsonFileWorkflowRunStore round-trip test passed.

<a id="dev-note"></a>
## Dev Note

None.
