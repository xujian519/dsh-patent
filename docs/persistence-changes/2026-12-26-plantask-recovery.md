---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-26-plantask-recovery

English | [中文](2026-12-26-plantask-recovery.zh.md)

## Summary

Adds the required patent/plantask-recovery Session event carrying versioned plantask state, owner, rounds, generation, checkpoint, and operation facts.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-26-plantask-recovery
baseline: false
changes:
  - root: "event:patent/plantask-recovery"
    previous: null
    after: "1b2f06ca93f70c7dfe8aa2f55f9bd366eeeeae1acd1145b064839f43b44eac98"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The event is deliberately non-ignorable. An older reader built before this addition treats it as an unknown required event and refuses the Session instead of continuing from stale approval state; it does not silently skip or reinterpret the record. A new reader keeps legacy patent/plantask events observational and restores authority only from schemaVersion 2 recovery records. The Session format version remains 4 because the refusal behavior is safe; mixed-version workspaces still require old writers to stop before the new recovery protocol is enabled.

<a id="verification"></a>
## Verification

Persisted Session reopen and service restart tests passed in packages/patent/patent-workflow/tests/plantask-recovery.spec.ts; pnpm run typecheck passed.

<a id="dev-note"></a>
## Dev Note

None.
