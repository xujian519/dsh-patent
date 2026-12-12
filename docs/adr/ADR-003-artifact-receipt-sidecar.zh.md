# ADR-003：制品回执 sidecar

[English](ADR-003-artifact-receipt-sidecar.md) | 中文

状态：Proposed。日期：2026-12-12。

## 摘要

`patent_workflow_run` 把每次注入的具名制品记录在 run 目录下的 sidecar：`<runsDir>/receipts/<runId>.json`。该 sidecar 不属于 `WorkflowRunResult`，run JSON 格式不变。OAS benchmark runner 读取 sidecar，用它证明制品确实被解析并注入，而不只是出现在提示词里。

## 背景

`patent_workflow_run` 在执行前解析 `artifacts: [{ name, ref }]`，并在工具结果里报告 `artifactsResolved`。该回执只存在于面向模型的结果与会话日志；工作流存储持久化的是 `WorkflowRunResult`，没有对应字段。OAS runner 从 `<caseDir>/workflow-runs/` 读取 run 文件，读不到工具结果，因此当前无法区分“run 注入了制品”与“提示词提到了制品”。

把 `artifactsResolved` 加进 `WorkflowRunResult` 会改变持久化类型和所有 run JSON 读取方。sidecar 保持 run 格式稳定，为 benchmark 提供持久回执，并且对既有案卷目录是追加式的。OAS runner 已经管理周边文件：它复制上一轮的 agent state、在每轮前删除陈旧 run 记录，并枚举案卷制品索引。

## 决定

- 当一次 run 至少提供一份具名制品时，`writeRunArtifacts` 在 run 记录持久化后写 `<runsDir>/receipts/<runId>.json`。
- `runId` 是 run 记录的文件名主干 `<caseKey>__<manifestId>`，包含存储层实际使用的 plan 后缀。
- sidecar 用 `writeFileAtomic`、`0o644` 原子写入。version 1 文档包含：
  - `version: 1`；
  - `runId` 与 `manifestId`；
  - `resolved`：每份已解析制品一项，含 `name`、`ref`（`name@digest`）、`digest` 与 `stageId`；
  - `overridden`：每份因显式 `claims` 取胜而跳过的制品一项，含 `name` 与 `digest`。
- 不带制品的 run 不写 sidecar。对本文生效前的记录，sidecar 缺失表示“未注入”。
- 预期注入的读取方（OAS runner 请求了 ref 时）把 sidecar 缺失、损坏或不匹配视为失败，不回退为“未注入”，也不改用别的制品版本。
- 被显式 `claims` 完全覆盖的制品不写 state 键，也不阻止续跑。读取方从 `resolved` 中排除 `overridden` 同名项，得到实际注入的制品。
- OAS runner 在每轮开始前删除复制来的目标 run 记录、Mermaid 文件与 `receipts/<runId>.json` sidecar，保留案卷 `artifacts/` 与 `_matter-log.md`。模型没有调用 `patent_workflow_run` 时，该轮就没有 run 记录或 sidecar 可读。
- `WorkflowRunResult`、run JSON、`SessionEventMap` 与 `SESSION_FORMAT_VERSION` 不变。
- sidecar 归 `patent-tools` 所有；`patent-workflow` 继续拥有 run 记录与 `workflow-runs/` 布局。
- 本文为 Proposed。业主批准转 Accepted 后，T1 变更才合并。

## 后果

- `workflow-runs/` 每次注入制品的 run 可多出一个文件。
- 写入与读取是两个操作；sidecar 写入失败时 run 记录仍可能存在。OAS runner 在请求注入而 sidecar 缺失时使该轮失败，让失败可见而非静默。
- 既有案卷目录仍可读：旧 run 没有 sidecar，读取方按未注入处理。
- 测试须覆盖 sidecar 存在、缺失、JSON 损坏、runId 不符与复制文件清理。OAS run 记录新增由 sidecar 派生的 `artifactsInjected` 项。
- sidecar 不增加模型可见文本，也不增加 Session 事件。

## 不在范围内

- 把制品回执字段加进 `WorkflowRunResult` 或 run JSON。
- 改变制品存储索引或 ref 语法。
- 设置注入率阈值或改变 benchmark 评分。
- 把提示词文本记录为注入证据。

## 遗留风险

- run 记录与 sidecar 是两次写入，不是一次原子事务。两者之间崩溃会留下没有回执的 completed run；OAS runner 把它报为失败轮，而不是接受该 run。
- 当前 OAS 各轮在同一 case/manifest 内共享一个 run id。sidecar 标识 run，不标识轮次；轮次身份由 OAS run 记录的 `rounds` 位置与精确 ref digest 承担。
- 未来 manifest 若从 `claims_draft` 而非 `claims` 派生 `oa_previous_claims`，预期 digest 会改变。采集器必须失败并扩展，不得猜版本。
- OAS runner 之外的读取方须判断 sidecar 缺失表示“未注入”还是“回执不可用”；本文只允许把前者用于 sidecar 生效前的记录。
