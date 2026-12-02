---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-02-patent-plan-compiled

[English](2026-12-02-patent-plan-compiled.md) | 中文

## 概述

新增可忽略的 patent/plan-compiled 事件，记录一次工作流运行所选择的确定性计划。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-02-patent-plan-compiled
baseline: false
changes:
  - root: "event:patent/plan-compiled"
    previous: null
    after: "5a1423df01edd3a15f473c0f3a8a984961949d7c43e21636773ec9fa7cd164c8"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

旧读者会跳过该事件，因为它以 ignorable: true 追加。计划编译关闭时，运行执行与持久化运行记录均不改变；只有部署启用计划编译时才产生该事件。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/patent/patent-workflow/tests packages/patent/patent-tools/tests：3102 个测试通过；pnpm run verify-plan-compiler：18 个理由信号通过。

<a id="dev-note"></a>
## 开发备注

无。
