---
kind: upgrade-guide
description: "search 与 extract 原子声明执行器实际读取的状态键，dispute-framing-refine 写回合并后的权项，基于 schema 的图节点拒绝不可解析输出，TRIZ 模型调用重新抛出取消。"
---

# 原子输入声明、结构化输出校验与 TRIZ 取消

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-patent-core` 的原子契约现在声明执行器实际读取的状态键：

- `search` 声明 `prior_art`：执行器把它与本次检索命中合并，而不是覆盖。
- `extract` 声明 `revision_coverage`：执行器在反哺轮次间并入上一轮的覆盖结果。
- `dispute-framing-refine` 声明 `dispute_framing_source`；并把合并后的权项重新写入 `dispute_framing_claims`，其值为粗定位权项与 `office_action`／`grounds` 中涉及权项的并集——此前这组合并值算完即被丢弃。

`llmNode` 创建且声明 `schema` 的图节点现在要求结构化输出：原文不是可解析的 JSON 对象时（接受代码围栏包裹），写入新的 `llm_invalid_output` 降级原因并清空值键，下游不再把无法解析的文本当作已解析结果。`extractInventivenessResult` 与 `extractEnablementResult` 接受围栏包裹的 JSON，对历史状态中不可解析的值仍返回空对象。

TRIZ 模型调用（`callTrizModel`，由 `extractTrizContradictions` 与 `extractTrizDirections` 使用）现在以 `StageCancelledError` 重新抛出取消，不再折成 `ok: false` 结果；其 options 新增必填的 `stageId`，用于该错误。

## 迁移

1. 争议范围需要包含仅在 `office_action` 或 `grounds` 中点名的权项时，从 `dispute-framing-refine` 的阶段产出读取 `dispute_framing_claims`。
2. 汇总图降级时把 `llm_invalid_output` 与 `llm_unavailable` 并列处理，并注意该原因下值键为空而不是原始模型文本。
3. 吞掉 `ok: false` 结果的 `callTrizModel` 调用方需要让 `StageCancelledError` 传到运行边界，并在 options 中传入 `stageId`。
