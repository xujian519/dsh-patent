---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-21-response-identifiers

[English](2026-12-21-response-identifiers.md) | 中文

## 概述

增加服务端响应的两个可选诊断标识：嵌在 `assistant/message` 和 `assistant/attempt` 里的 `finish` 流块增加 `requestId` 与 `traceId`；`LlmFailure` 在已有的 `requestId` 旁增加 `traceId`，`assistant/attempt`、`llm/retry` 和 `turn/end` 都内嵌它。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-21-response-identifiers
baseline: false
changes:
  - root: "event:assistant/attempt"
    previous: "2026-09-26-transport-cause-diagnostic"
    after: "fef957e516c4e189121d5ffafb038ddea72d2f24f4cd825220e35b81fa855f1a"
    decision: same-version
  - root: "event:assistant/message"
    previous: "2026-09-26-transport-cause-diagnostic"
    after: "5cfe9ce25b727fe9f914ed1f4370faa00b6377e27aa4c514289ab7aa2f98aadb"
    decision: same-version
  - root: "event:llm/retry"
    previous: "2026-09-26-transport-cause-diagnostic"
    after: "9745ef069f4436d205cf987a3b0cfdcb99617f4103893351e0fe2cdcdcc0a953"
    decision: same-version
  - root: "event:turn/end"
    previous: "2026-09-26-transport-cause-diagnostic"
    after: "7504d17cea407156e6ae0e3ff83920abf72de7cdfb0b50082ed999599fcb00dc"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有记录仍然有效。缺少某个标识表示日志没有记录它：响应没有携带，或写入该记录的版本不为这类响应记录标识。两个标识可以只出现一个。没有读者依据这些字段改变行为：请求组装、回放、恢复、重试决策和投影都不读取它们。旧版本读者把它们当作不透明数据保留：`expandAssistantStream` 只检查原始 `chunk` 记录的键，不检查其中流块的键；`BlockAssembler` 只从 finish 流块读取 `reason` 和 `replayState`；当前格式没有读者检查 failure 的键。旧版本的 `LlmError.fromFailure` 在重新抛出的运行时错误里丢掉不认识的 `traceId`，已存储的记录不变。本次变更没有修改这些读者。在合并后的历史里，本记录排在 `2026-09-26-transport-cause-diagnostic` 之后；合并后的 schema 同时保留可选的传输 `diagnostic` 与响应标识。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/llm/llm/tests/assistant-stream.spec.ts packages/llm/llm/tests/adapter-failure.spec.ts packages/llm/llm-deepseek/tests/adapter.spec.ts packages/session/session-persistence-jsonl/tests/jsonl.spec.ts：295 个测试通过。其中包括：带两个标识的 finish 流块原样通过 `AssistantStreamAccumulator` 和 `expandAssistantStream`；JSONL 会话里 `assistant/message` 的 finish 流块、`assistant/attempt` 的 failure 和 `turn/end` 的 failure 在进程重启后读回时保留两个标识；一次 Agent 回合写入日志的 finish 流块带有两个响应头的值。

<a id="dev-note"></a>
## 开发备注

无。
