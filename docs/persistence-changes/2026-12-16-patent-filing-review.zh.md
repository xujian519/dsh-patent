---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-16-patent-filing-review

[English](2026-12-16-patent-filing-review.md) | 中文

## 概述

新增可忽略的 patent/filing-review 事件，记录已评估的提交前审核 receipt 及其内容寻址引用。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

事件以 ignorable: true 追加，旧读取器直接跳过。现有 patent/workflow-run、patent/legal-gaps 与 patent/evidence-ledger 事件的 schema 保持不变；只有 patent_filing_review_v1 产出 receipt 时才写该事件。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/patent/patent-core/tests/filing-review.spec.ts packages/patent/patent-workflow/tests/filing-review-receipt.spec.ts packages/patent/patent-tools/tests/filing-review-run.spec.ts packages/patent/patent-filing/tests/filing-preflight.spec.ts packages/patent/patent-tools/tests/filing-evidence-composition.spec.ts：通过；pnpm run typecheck：通过。

<a id="dev-note"></a>
## 开发备注

无。
