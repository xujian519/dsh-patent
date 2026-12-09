---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-09-patent-teams-task-status

[English](2026-12-09-patent-teams-task-status.md) | 中文

## 概述

把落盘的 patent-teams 任务状态声明为本包已有的闭集 TaskStatus，取代裸 string。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-09-patent-teams-task-status
baseline: false
changes:
  - root: "event:patent-teams/task-gated"
    previous: "2026-11-29-patent-task-gated-status"
    after: "6e08a399cd98802ad1cd259062742f41b4c93ec50a498747695e35a1a93dd53e"
    decision: same-version
  - root: "event:patent-teams/task-updated"
    previous: "2026-09-16-upstream-sync"
    after: "7c51fc5571bdc2a9edf13afe01abcada7861a1ef484651ab31d9cdd03ba21c99"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

同版本。线格式仍是 JSON 字符串，所有写方都从 TaskStatus 取值，因此既有记录本就在收窄后的集合内，新读取方原样读取。旧读取方接受同样的字符串。增删状态值现在会改变该根的 schema 摘要并要求单独确认，这正是裸 string 抹掉的行为。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/patent/patent-teams/tests：19 个文件、350 个用例通过。pnpm run typecheck 通过 5 个门。pnpm run verify-persistence-changes 遍历已确认的历史。

<a id="dev-note"></a>
## 开发备注

无。
