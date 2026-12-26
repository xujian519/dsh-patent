---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-26-plantask-recovery

[English](2026-12-26-plantask-recovery.md) | 中文

## 概述

新增必需的 patent/plantask-recovery Session 事件，保存带版本的 plantask 状态、所有者、轮次、generation、检查点和操作事实。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

该事件故意设为不可忽略。旧读取器不认识该必需事件时会拒绝整个会话，而不是从过期审批状态继续，也不会静默跳过或自行解释。新读取器仍把旧 patent/plantask 事件仅作为观察记录，只从 schemaVersion 2 恢复记录恢复权威状态。由于旧读者的拒绝语义已经安全，Session 格式版本保持 4；混合版本工作区仍须在启用新恢复协议前停止旧写者。

<a id="verification"></a>
## 验证

packages/patent/patent-workflow/tests/plantask-recovery.spec.ts 中的持久化会话重开与服务重启测试通过；pnpm run typecheck 通过。

<a id="dev-note"></a>
## 开发备注

无。
