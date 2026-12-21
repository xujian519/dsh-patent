---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-21-patent-case-policy-events

[English](2026-12-21-patent-case-policy-events.md) | 中文

## 概述

新增两条仅记录用途的 Session 事件：`patent-case/session-binding` 记录会话与受管案件的显式绑定，`patent-case/external-change` 记录需要显式接管为案件候选的普通文件写入。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

现有事件结构不变。两条新事件均为读取时必需：尚未定义它们的旧读取器会拒绝解释包含这些事件的日志，而不是静默丢弃绑定或案件写入提示。写入方仅在受管案件策略活动中追加这些事件，旧式会话保持不变。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/patent/patent-case-policy/tests/policy.spec.ts 通过；pnpm run typecheck 与 pnpm run verify-persistence-catalog 通过。

<a id="dev-note"></a>
## 开发备注

无。
