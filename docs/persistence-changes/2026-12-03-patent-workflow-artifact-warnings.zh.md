---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-03-patent-workflow-artifact-warnings

[English](2026-12-03-patent-workflow-artifact-warnings.md) | 中文

## 概述

为持久化的 `patent/workflow-run` 事件新增可选的 `warnings` 数组。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-03-patent-workflow-artifact-warnings
baseline: false
changes:
  - root: "event:patent/workflow-run"
    previous: "2026-12-02-patent-plan-id"
    after: "9cfb1c32327ff10268db2c4a3ebdf32999117b308678f53c022a43583c833b71"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有记录仍然有效：`warnings` 可选，缺失表示没有记录非致命导出告警。不识别该字段的读取方会忽略它；工作流运行存储现在会校验并保留它。无需提升写入版本号。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/patent/patent-workflow/tests/workflow-store.spec.ts packages/patent/patent-workflow/tests/artifacts-store.spec.ts packages/patent/patent-workflow/tests/artifacts-collect.spec.ts packages/patent/patent-tools/tests/workflow-artifacts.spec.ts：39 个测试通过。

<a id="dev-note"></a>
## 开发备注

无。
