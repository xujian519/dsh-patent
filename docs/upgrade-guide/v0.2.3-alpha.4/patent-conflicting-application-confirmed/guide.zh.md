---
kind: upgrade-guide
description: "抵触申请阶段改把确认结果写入 `conflicting_application_confirmed`，调用方的候选键 `conflicting_applications` 保持原样。"
---

# 抵触申请结果移出候选键

[English](guide.md) | 中文

## 变更

`conflicting-application` 原子过去把确认列表写回 `conflicting_applications`——它读取候选的同一个状态键。因此工作流运行结果里这个键的含义取决于阶段是否跑过；回退或重跑的阶段只判定已经确认过的条目；证据台账还会把未判定的候选记为已使用的抵触申请。

现在该原子写入 `conflicting_application_confirmed`，`conflicting_applications` 保持调用方传入的内容。受影响的是：从 `patent_workflow_run` 结果或 `patent/workflow-run` 会话事件里读 `conflicting_applications` 取确认列表的调用方，以及证据台账——`CA-n` 收据改由 `conflicting_application_confirmed` 生成。

同一版本还有两处阶段结论变化。答复正文没有「修改后权利要求」段时，`claim-lint` 以 `[claim-lint] 答复正文没有「修改后权利要求」段…` 降级，不再把整篇答复当权项审查；它能识别 `**权利要求全文**` 形式的标题。`extract` 在全量模式输出不是 JSON 对象时落降级标记，原文仍留在 `extraction_result`。`amendment-basis` 同样能认出带强调的权利要求标题，并在下一个 `一、`/`（一）` 式标题处截断，A33 比对的是权项而不是整篇答复。

## 迁移

1. 读取确认结果的地方，把 `conflicting_applications` 换成 `conflicting_application_confirmed`。
2. 候选仍放在 `conflicting_applications` 传入；阶段不再覆盖该键。
3. 下游检查或台账步骤若把 `conflicting_applications` 当已使用冲突读，改读 `conflicting_application_confirmed`；只给候选不再产生冲突收据。
4. 重跑一次答复或无效工作流确认：候选全部仍在 `conflicting_applications`，确认项出现在 `conflicting_application_confirmed`，没有权项段的答复把 `claim_lint` 记为降级阶段。
