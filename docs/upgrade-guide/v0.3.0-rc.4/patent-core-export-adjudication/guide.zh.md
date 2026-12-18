---
kind: upgrade-guide
description: "`@deepseek-ai/dsh-patent-core` 在复核 `@public` 标记后移除十个没有包外导入的根入口导出。"
---

# patent-core 复核并收窄根入口公开面

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-patent-core` 对其 62 个 `@public` 根入口导出逐个复核，移除了十个既没有包外导入、也不补全任何已导入 API 的名字：

- 理由识别：`detectPatentSubject`、`identifyDesignGrounds`、`identifyInvalidationGrounds` 与 `identifyReexaminationGrounds` 不再是根入口导出。`v0.2.1-rc.2` 升级指南已把它们列为移除的运行时符号；定义模块仍为 `grounds` 内建处理器与 `derivePlanSignal` 保留它们。
- 计划摘要：`digestPlan` 与 `digestSignal` 留在计划编译器内部。`compilePlan` 返回的 `selection.signalDigest` 与 `digest` 提供同一结果。
- 版本读取器：`readFigureAcceptanceVersion` 与 `readApprovalReceiptVersion` 留在验收与审批校验器内部。`FigureAcceptanceVersion` 与 `ApprovalReceiptVersion` 类型仍会导出。
- 内部助手：`runeSlice`（反套话引擎使用的文本工具）与 `resolveTrimmedKey`（内建处理器使用的阶段状态读取器）留在定义它们的模块。

其余 52 个标记现在写明所补全的已导入 API，或记录它的已发布指南；导出预算从 63 降为 52。

从 `@deepseek-ai/dsh-patent-core` 导入上述十个名字的调用方会受影响。

## 迁移

1. 针对 `@deepseek-ai/dsh-patent-core` 重新构建；缺失的名字已从 `packages/patent/patent-core/src/index.ts` 移除。
2. 理由识别改用 `registerBuiltinAtoms()` 注册的 `grounds` 内建处理器，或需要计划信号时改用 `derivePlanSignal(program, text, source)`。理由类型（`GroundFinding`、`InvalidationGround`、`ReexaminationGround`、`DesignInvalidationGround`、`SharedGround`、`PatentSubject`）仍会导出。
3. 计划摘要改为读取 `compilePlan` 返回的 `CompiledPlan` 上的 `selection.signalDigest` 或 `digest`。
4. 验收或审批版本改用 `parseFigureAcceptanceJson`/`assertFigureAcceptanceFile` 或 `assertApprovalReceiptEnvelope`/`parseApprovalReceiptEnvelopeJson`，它们会执行版本校验。导出的 `FigureAcceptanceVersion` 与 `ApprovalReceiptVersion` 类型继续可用。
5. 读取已裁剪的状态键改用仍会导出的 `readStateText` 与 `resolveKeyList`；`runeSlice` 没有根入口替代品。
6. 运行 `pnpm run verify-patent-core-exports`。新增的根入口名字需要包外导入者，或写明所服务已导入 API 或已发布指南的 `@public` 标记。
