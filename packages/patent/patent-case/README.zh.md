---
description: "面向 DSH Patent 正式入口的纯可移植案件协议：不可变记录、RFC 8785 编码、准确摘要、提交完整性与确定性状态投影。"
kind: "package-reference"
---

# @deepseek-ai/dsh-patent-case

[English](README.md) | 中文

## 概述

本包定义 DSH Patent 各正式入口可以安全视为已提交案件版本的内容。它解析并校验格式版本 1 记录，为准确内容字节计算摘要，并从记录和已观察字节推导状态；这一过程不访问文件系统或网络。案件包由普通文件夹传输，例如 iCloud Drive；本包不提供该存储，也不声称本机已有文件就一定已到另一台设备。

## 目录

- [服务接口](#service-surface)
- [协议行为](#protocol-behavior)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="service-surface"></a>
## 服务接口

默认导出是挂载在 `ctx.patentCase` 的 Cordis Host 服务。它不保留可变共享状态，并提供与包命名导出行为一致的纯操作：`canonicalizeJson`、`parseCaseJson`、`newEntityId`、`contentDigest`、`canonicalDigest`、`recordDigest`、`validateRecord`、`projectPatentCase`、`validateOperationIntent`、`resolveOperationIntent` 和 `evaluateRestrictions`（另有 `PatentCaseProtocolError` 与协议类型）。`projectPatentCase` 接收带 JSON 文本的记录文件、已观察内容字节和支持的能力名，再按稳定顺序返回记录、内容、提交、资源、候选、决定和限制状态。

<a id="protocol-behavior"></a>
## 协议行为

- 记录使用 `schemaVersion: 1`、随机 128 位实体标识，以及由 RFC 8785 规范 JSON 派生的 SHA-256 记录名。严格解析拒绝重复解码键、重复内容身份、非法 UTF-16 标量字符串、非有限数值、访问器、稀疏槽位和循环引用。
- 内容以准确字节的 SHA-256 寻址。投影区分 `available`、`waiting`、`corrupt` 和 `cleared`；清除记录优先于之后重新出现的字节。
- 只有提交记录、声明的父提交、引用记录、资源定义、版本谱系和未清除的必需内容都齐全且有效时，提交才变为 `ready`。缺失数据保持 `waiting`，损坏内容变为 `blocked`，不支持的必需能力变为 `unsupported`。
- 资源头部只来自已就绪提交。后继会取代其父版本成为头部；同一资源的两个头部仍可见，并带 `requiresResolution: true`；无关资源一起到达本身不构成冲突。
- 限制形成不可变代次关系。并发头部按并集生效，匹配的受控动作会被拒绝，缺少选择器属性时失败关闭；放宽记录必须继承当前头部、替代已命名的继承规则并携带授权引用。并发限制头部尚未解决时，新候选保持等待。
- 只有当目标基准仍然当前、产物和配套内容可用、准确限制代次与当前一致，且同一操作没有产生两个候选时，候选才可用。接受状态与技术可用性分开报告，因此过期候选可以保留早先接受的历史，同时不能继续被采用。
- 决定保留为独立的因果分支。依赖缺失时保持等待，并发接受与拒绝同一证据时报告冲突；`merge` 或 `integrate` 不能在另一决定头部已拒绝某候选或版本时重新引入它，除非更新的明确决定继承该拒绝。
- 专业整合会应用所有匹配所选领域类型的案件级不可变要求，并检查决定候选引用的校验证据。通过结论的 `independent` 或 `joint` 校验必须准确列出快照版本、能力、实现版本、规则版本、当前限制代次、空条件，以及属于该候选的输出；否则决定会以具体原因保持等待、过期或无效。
- 操作意图绑定操作编号、请求摘要、主体、案件、项目、准确基准版本、限制代次和动作。只有完整意图一致才允许同操作重放；同一编号携带另一请求时会在工作开始前抛出 `OPERATION_ID_CONFLICT`。

## Model Experience

### 协议服务

#### What the model sees

本包不为 `ctx.patentCase` 注册工具、提示词章节或 Session 事件，也不增加模型可见文本。后续领域或工具适配器负责向模型解释投影结果。

#### Token effect

无；协议服务不增加请求 token。

#### KV Cache effect

无；它不改变模型请求或可复用前缀。

## Known Limitations and Deferred Work

- **尚未实现存储** — 本包只读取传入的文本和字节。独占创建持久文件、设备数据根、SQLite 索引、物化、导出、导入和 macOS iCloud 协调属于后续阶段。
- **整合证据仍只由协议核对** — 本包核对正式服务是否记录了匹配的要求与证据，但不执行专业校验，也不证明法律结论正确；专业服务拥有该决定，任何非空条件都会让整合保持等待。
- **尚未实现操作意图存储与结果重放** — 本包只比较不可变意图，不持久化意图、保存生成结果，也不在重启后返回先前候选或提交；这些操作属于设备本地存储。
- **不提供平台同步保证** — 本机观察到文件并不能证明已上传或已到另一台设备。iCloud 适配器必须分开显示系统传输状态和案件有效性。
- **无应用层加密** — 版本 1 记录和内容依赖操作系统及存储保护；摘要能发现损坏，但不能证明作者身份。

### 开发备注

无。
