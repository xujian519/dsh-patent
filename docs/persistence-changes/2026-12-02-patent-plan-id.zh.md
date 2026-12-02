---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-02-patent-plan-id

[English](2026-12-02-patent-plan-id.md) | 中文

## 概述

为持久化的 patent/workflow-run 事件增加可选的 planId，标识本次运行实际执行的确定性计划。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

已有记录仍然有效：planId 是可选字段，旧读者忽略它；缺失表示本次运行使用基础 manifest（计划编译关闭或为 shadow）。写入方只在编译计划真正执行时设置该字段，不改变任何现有判别符或字段语义。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/patent/patent-core/tests：112 个文件 / 1984 个测试通过；pnpm run typecheck、pnpm run build:check、pnpm run test:docs 均通过。

<a id="dev-note"></a>
## 开发备注

无。
