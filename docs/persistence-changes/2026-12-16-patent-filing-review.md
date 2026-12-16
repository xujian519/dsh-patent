---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-16-patent-filing-review

English | [中文](2026-12-16-patent-filing-review.zh.md)

## Summary

Adds an ignorable patent/filing-review event recording the evaluated filing-review receipt and its content-addressed reference.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-16-patent-filing-review
baseline: false
changes:
  - root: "event:patent/filing-review"
    previous: null
    after: "4ddf3507552c07cb0f838fb84cd99bbc29344115c7a3c2cfb1bbbc001293b8ea"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Older readers skip the event because it is appended with ignorable: true. Existing patent/workflow-run, patent/legal-gaps and patent/evidence-ledger events keep their schemas; the event appears only when patent_filing_review_v1 produces a receipt.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/patent/patent-core/tests/filing-review.spec.ts packages/patent/patent-workflow/tests/filing-review-receipt.spec.ts packages/patent/patent-tools/tests/filing-review-run.spec.ts packages/patent/patent-filing/tests/filing-preflight.spec.ts packages/patent/patent-tools/tests/filing-evidence-composition.spec.ts: passed; pnpm run typecheck: passed.

<a id="dev-note"></a>
## Dev Note

None.
