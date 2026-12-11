---
kind: upgrade-guide
description: "图引擎把调用方取消上报为 StageCancelledError，状态无法深拷贝时直接报错；引用校验新增 status 键，区分通过与被跳过。"
---

# 图取消与状态拷贝改为显式上报

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-patent-core` 的图执行（`run()`、`resume()` 与检查点执行）现在把调用方取消上报为 `StageCancelledError`，不再抛 `GraphEngineError`。`stageId` 为待执行节点名以 `,` 连接；取消发生在最后一个超步之后时为 `graph`。节点内取消原本就使用该类型，现在一处判断即可覆盖两种来源。

`cloneState()` 不再在 `structuredClone` 失败时回退 JSON 往返。状态里含函数、Symbol 或类实例时直接抛 `GraphEngineError` 并点名原因；旧回退会静默丢掉这些值，同一超步的兄弟节点拿到的快照与运行状态不一致。

`EdgeRouter` 可以返回 `{ targets, apply }` 代替裸数组。引擎在计算下一超步前调用 `apply(state)`，重试路由因此能在不改入参 state 的前提下写入计数、清理被回退阶段的产出。返回数组的写法语义不变。

`citation-check` 原子与引用校验子图新增 `citation_check_status` 键，取值为 `passed`、`partial`、`skipped` 或 `failed`。`citation_check_grounded` 的取值保持不变：`skipped` 与 `partial` 仍为 `true`，需要区分「跳过校验」与「校验通过」时读新键。

## 迁移

1. 用 `isStageCancelledError` 捕获图取消；`GraphEngineError` 不再覆盖取消。
2. 保持图状态可序列化（字符串、数字、数组、普通对象、`Date`）。把函数与类实例移出状态，或在调用 `run()` 前转换。
3. 需要在路由时写状态，就返回 `{ targets, apply }`；返回数组的既有路由继续可用。
4. 需要区分真实通过与否，读 `citation_check_status`。
