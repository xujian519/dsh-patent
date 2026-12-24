---
description: "逐调用受管专利案件适配器：无路径制品存储、候选登记、精确对象读取与逐案授权集成。"
kind: "package-reference"
---

# @deepseek-ai/dsh-patent-case-tools

[English](README.md) | 中文

## 概述

本包把专业专利工作流代码接入受管公共案件层。它提供逐调用 `CaseToolScope`、以不可变案件对象和领域元数据记录为后端的无路径 `ScopedArtifactStore`、由宿主控制的原始对象写入、带输入绑定联合校验与门禁校验辅助的专业校验记录、绑定不可伪造 `OperationContext` 的候选登记，以及通过 `ctx.patentCase` 完成的精确对象读取。本包是纯库，不注册 Cordis 服务、工具或模型可见文本。

## 目录

- [包接口](#package-surface)
- [受管制品存储](#managed-artifact-storage)
- [联合校验](#joint-validation)
- [门禁校验](#gate-validation)
- [候选登记](#candidate-registration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="package-surface"></a>
## 包接口

`createCaseToolScope(service, options)` 是主要入口。`service` 必须在宿主调用点取得 `ctx.patentCase`，以绑定当前调用者身份。`options` 需要提供 `operation`（`OperationStartRequest`，交给 `beginOperation`）或已经签发的 `context`（`OperationContext`，通过 `readOperationResult` 校验），并提供已授权的 `workspaceRoot` 与宿主 `producer` 身份（`id`、`version`、`actorName`）。它返回逐调用的 `CaseToolScope`，包含操作上下文、案件/项目元数据、`ScopedArtifactStore`、`artifactRefs`、`readObject(digest)`、`readRevision(resourceId, revisionId)`、`putObject(content)`、`putValidation(write)`、`readValidations()`、`readGateValidations()`、`putOperationEvidence(name, text)` 与 `registerCandidate(options?)`。`putObject` 保存准确不可变字节并返回其 `sha256:` 摘要与字节长度，不暴露记录写入方法。`putValidation` 记录绑定操作限制代次的 `case.validation`，并返回不可变记录编号、校验编号与限制代次。`readRevision` 只对操作基准版本中声明的版本返回准确已提交字节与元数据；未声明的组合会在读取前以 `RECORD_INVALID` 拒绝。`readValidations()` 返回案件投影中由 ready 候选拥有的有效 `case.validation` 记录，`readGateValidations()` 则返回供输入绑定门禁核对使用的全部有效 `case.validation` 记录；两者的限制代次变化时都以 `RESTRICTION_CHANGED` 失败。不保存进程级“当前案件”；并发案件使用各自的 scope。

workspace 或 producer 字段为空时以 `RECORD_INVALID` 拒绝创建；非操作上下文或其他服务实例签发的上下文以 `AUTHORIZATION_DENIED` 拒绝；每次读写都继承案件服务的可信 `ctx.invocation` 授权。`capabilities` 会继续传给投影与记录读取。

每次作用域读取、原始对象写入、制品写入、校验写入和候选登记都会比较当前案件限制代次与操作上下文。代次变化时，操作在可见之前以 `RESTRICTION_CHANGED` 失败；调用方应从当前状态创建新作用域，不复用旧作用域。

<a id="managed-artifact-storage"></a>
## 受管制品存储

`ManagedScopedArtifactStore` 实现 `@deepseek-ai/dsh-patent-workflow/artifacts` 的 `ScopedArtifactStore` 端口。`putArtifact` 通过宿主写入器把 UTF-8 字节写成不可变案件对象，并把校验后的元数据登记为领域记录 `patent.tools.artifact`；它绝不写入 `<caseDir>/artifacts/` 或 `index.json`。`putContentAddressed` 写入不含工作流来源字段的纯证据内容，并在另一操作已保存相同字节时复用匹配的已有证据登记；`CaseToolScope.putOperationEvidence` 则发布由当前操作持有的证据元数据，使修订重放始终绑定本操作的记录。读取在案件投影中按准确 ref 查找，通过 `readCaseObject` 读取对象并同时校验内容摘要与制品摘要，不回退到最新指针。缺失、等待、清除、损坏或冲突元数据映射为稳定的 `ArtifactError` 错误码。

原始 `putObject(content)` 写入用于几何、SVG 与其他由制品内容摘要引用的修订来源。工作流制品元数据保留 `name`、`<name>@<digest>` ref、制品摘要、完整对象摘要、字节长度、媒体类型、stage id、manifest id、run id、可选恢复来源、操作编号和创建时间。纯证据记录在 `getArtifact` 中不返回 `ArtifactMeta`，也不出现在 `listArtifacts`；同一内容之后调用 `putArtifact` 会补充工作流元数据。重复 ref 保留最早元数据；损坏或不支持的制品记录以 `index-unreadable` 失败关闭。

`putManagedCadResource` 校验 CAD 资源名与 UTF-8 JSON 正文，只通过 `CaseToolScope.putObject` 写入，并返回准确的 `sha256:` 对象摘要；`registerManagedCadResources` 把这些摘要显式加入候选提交。`readManagedCadResource` 按严格 UTF-8 解码并再次核对完整摘要，不信任调用方给出的引用。这些辅助函数不创建旧 run 索引条目。

`readRevision` 为专业适配器提供准确输入字节，不向适配器暴露案件原始路径，也不隐式选择当前头版本。请求的资源与版本必须同时出现在操作上下文的基准版本中，读取仍会重新核对当前限制代次并经过案件服务的可信调用者授权。

校验写入接受能力名、实现版本、规则版本、输入引用、输出摘要、结论、条件与可选的整合版本引用。省略 `validationId` 时按操作与校验内容派生；案件写入器在 Matter 写锁内核对编号，因此同一编号且内容相同时返回已有记录，同一编号对应不同内容时以 `RECORD_INVALID` 拒绝。整合版本引用必须匹配操作声明的基准版本及其已提交快照摘要；缺失或不匹配的绑定会在写入前以 `RECORD_INVALID` 拒绝。


<a id="joint-validation"></a>
## 联合校验

`createJointValidationBody`、`createJointValidationWrite`、`putJointValidation`、`jointValidationStaleReasons` 与 `queryJointValidations` 把一条 `joint` 校验绑定到准确输入引用、带已提交快照摘要的资源版本引用、能力实现版本与规则版本、限制代次、输出摘要、结论和条件。结论为通过的校验不能保留条件；绑定至少需要一个输入引用和一个资源版本，重复或格式错误的引用、摘要、版本或限制代次以 `RECORD_INVALID` 拒绝。`putJointValidation` 在绑定限制代次与当前作用域不一致时以 `RESTRICTION_CHANGED` 拒绝，并通过 `putValidation` 记录结果；`queryJointValidations` 从当前投影读取由 ready 候选拥有的有效案件校验，把同能力记录分为当前与过期结果。能力、实现版本、规则版本、输入引用、资源版本引用、整合模式、限制代次、预期输出摘要、结论或条件任一变化都会使旧记录过期；其他能力的记录会被忽略。

<a id="gate-validation"></a>
## 门禁校验

`textGateInputRef(label, text)` 与 `canonicalGateInputRef(label, value)` 从准确文本或规范 JSON 构造输入标记；空标签以 `RECORD_INVALID` 拒绝。`createGateValidationWrite(scope, input)` 与 `putGateValidation(scope, input)` 记录通过、失败或未评估的校验，包含能力、实现版本、规则版本、排序后的输入引用、可选输出摘要与条件；通过但仍含条件、重复摘要、空字段或空输入列表均被拒绝。`checkGateValidations(scope, requirements)` 经 `readGateValidations()` 读取门禁校验历史，只有当前限制代次下结论通过、无残留条件、输入引用覆盖全部必需标记且能力、实现版本与规则版本一致的记录才能满足要求。未满足的要求报告对应记录的过期原因（`implementation-version`、`rule-version`、`input-refs`、`restriction-generation`、`outcome`、`conditions`）；没有同能力记录时失败列表为空。门禁校验刻意不要求候选归属，因为它们发生在交付候选存在之前；交付工具登记候选时必须要求这些当前记录。

<a id="candidate-registration"></a>
## 候选登记

`registerCandidate(options?)` 请求宿主写入器在案件 Matter 锁内为当前 scope 的操作发布或恢复唯一的不可变 `case.candidate` 记录，并登记其操作结果引用。目标默认取操作上下文声明的基准版本；显式目标也必须在上下文中声明。候选引用本 scope 写入的全部制品内容摘要和元数据记录编号、按编号识别的全部校验记录（去重），并可追加调用方给出的制品摘要、领域记录编号与输入引用。每条待写校验的输出摘要都必须属于候选制品，且 `requiredValidations` 中的每项都必须匹配一条结论为通过、无残留条件、能力/实现版本/规则版本完全一致、限制代次为当前代次、输出属于候选制品且输入版本绑定到候选目标的专业校验：只有候选至多有一个既有目标版本时才可省略 `integration`，任何整合版本引用都必须匹配候选目标版本及其已提交快照摘要，而具有两个或更多既有目标版本的候选必须用整合版本引用精确覆盖每个目标。这些检查在写入新候选前执行，并会按重放候选自身的目标与制品重新核对；缺少或未绑定的要求以 `POLICY_DENIED` 失败，校验输出不在候选中则以 `RECORD_INVALID` 失败。同一操作重放会核对本次写入的制品与选项均已被已有候选覆盖，再返回已有候选；若候选发布后、结果引用登记前中断，则按操作编号恢复同一条记录；候选编号冲突、新增未登记制品、目标或选项变化、已有提交、记录缺失或候选属于其他操作时拒绝，同一 Matter 的并发尝试会竞争案件锁而不会生成重复候选。

## Model Experience

无；本包是宿主适配库，不注册工具、提示词章节或模型可见文本。后续工具适配器负责模型可见内容。

#### KV Cache effect

无关；本包不改变模型请求或可复用前缀。

## Known Limitations and Deferred Work

- **逐调用适配器，不是完整工具层**：本包提供受管制品存储、对象写入与候选登记；其余撰写、成文、工作流运行与非图面收据调用点仍需各自的受管适配或失败关闭路径。
- **无进程级上下文**：调用方必须为每次调用创建新 scope，不得跨案件或并发调用缓存同一个 scope。
- **候选登记是提交边界**：本包登记候选；用户决定、专业验收与提交发布仍由案件服务和宿主工作流负责。
- **精确读取每次扫描案件投影**：`getArtifact` 与 `listArtifacts` 每次从案件包记录派生元数据；使用可重建 SQLite 索引是后续优化。

### 开发备注

无。
