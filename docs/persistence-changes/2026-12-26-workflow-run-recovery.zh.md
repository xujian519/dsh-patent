---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-26-workflow-run-recovery

[English](2026-12-26-workflow-run-recovery.md) | 中文

## 概述

为 patent/workflow-run 的恢复记录增加可选的 operation run 身份，并为中断的外部操作增加可选的 outcomeUnknown 报告。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

两个字段均为可选，已有记录继续有效。旧读取器会忽略操作日志，仍可能在不检查日志的情况下按恢复点续跑；因此混合版本部署在启用日志前必须停止旧工作流写者。新读取器把没有完成回执的操作记录视为结果未知，并要求显式确认后才允许重试。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/patent/patent-workflow/tests packages/patent/patent-core/tests/graph 通过 55 个测试文件、691 项测试；patent-plantask-recovery 的 headless 快照 replay 与 JsonFileWorkflowRunStore 往返测试通过。

<a id="dev-note"></a>
## 开发备注

无。
