---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-29-patent-task-gated-status

[English](2026-11-29-patent-task-gated-status.md) | 中文

## 概述

为持久化的 patent-teams/task-gated 事件补充打回后的任务状态。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

该字段可选，已有记录仍然有效；读取方在字段缺失时保留任务此前的状态。新记录写入打回后的状态（in_progress），团队 UI 因此在返工开始时不再把任务显示为“已认领”。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/patent/patent-teams/tests：18 个文件、341 个测试通过。pnpm exec vitest run packages/client/ui-patent-teams/tests packages/client/ui-brand-patent/tests：4 个文件、68 个测试通过。

<a id="dev-note"></a>
## 开发备注

无。
