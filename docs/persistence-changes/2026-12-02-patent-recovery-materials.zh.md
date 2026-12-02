---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-02-patent-recovery-materials

[English](2026-12-02-patent-recovery-materials.md) | 中文

## 概述

持久化的工作流恢复点新增可选的初始材料摘要。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-02-patent-recovery-materials
baseline: false
changes:
  - root: "event:patent/workflow-run"
    previous: "2026-11-20-patent-workflow-recovery"
    after: "a0ebc2c23bdf71e7188ad8399c1564302f2618f3d41e37a51d41194466b94fb5"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有记录仍然有效：字段可选，读取方把缺席视为未记录。写入方只为新的暂停写入该字段；续跑读取旧记录时从恢复态提取摘要并写入新运行的记录，不改写已提交的代际。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/patent/patent-workflow/tests/workflow-recovery.spec.ts：16 个测试通过，含旧记录读取与续跑回退提取用例。

<a id="dev-note"></a>
## 开发备注

无。
