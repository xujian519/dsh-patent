---
description: "面向 DSH Patent 正式入口的可移植案件协议：不可变记录、确定性投影、设备本地操作日志与案件包存储。"
kind: "package-reference"
---

# @deepseek-ai/dsh-patent-case

[English](README.md) | 中文

## 概述

本包定义 DSH Patent 各正式入口可以安全视为已提交案件版本的内容。它解析并校验格式版本 1 记录，为准确内容字节计算摘要，不访问文件系统即可投影不可变观察结果，拥有设备本地的操作意图与结果引用日志，并通过宿主授权的配置工作位置和 OperationContext 提供不可变案件包存储。案件包由普通文件夹传输，例如 iCloud Drive；本包不声称本机已有文件就一定已到另一台设备。

## 目录

- [服务接口](#service-surface)
- [协议行为](#protocol-behavior)
- [设备本地操作日志](#device-local-operation-journal)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="service-surface"></a>
## 服务接口

默认导出是挂载在 `ctx.patentCase` 的 Cordis Host 服务。它不保留可变全局状态，并提供与包命名导出行为一致的纯操作：`canonicalizeJson`、`parseCaseJson`、`newEntityId`、`contentDigest`、`canonicalDigest`、`recordDigest`、`validateRecord`、`projectPatentCase`、`validateOperationIntent`、`resolveOperationIntent` 和 `evaluateRestrictions`（另有 `PatentCaseProtocolError` 与协议类型）。`projectPatentCase` 接收带 JSON 文本的记录文件、已观察内容字节和支持的能力名，再按稳定顺序返回记录、内容、提交、资源、候选、决定和限制状态。

`Config.workspaces` 显式列出允许包含 `_patent-case/packages` 的本地工作目录；服务不自动发现目录。`beginOperation`、`readOperationResult` 和 `recordOperationResult` 只接受由同一服务实例签发的上下文；案件包写入方法 `initializeCasePackage`、`putCaseObject`、`putCaseRecord`、`publishCaseCommit` 和 `recordCaseOperationResult` 同时要求已授权工作目录和匹配案件与操作的上下文。`readCaseProjection` 在核对工作目录后只读扫描案件包并重建投影。

<a id="protocol-behavior"></a>
## 协议行为

- 记录使用 `schemaVersion: 1`、随机 128 位实体标识，以及由 RFC 8785 规范 JSON 派生的 SHA-256 记录名。严格解析拒绝重复解码键、重复内容身份、非法 UTF-16 标量字符串、非有限数值、访问器、稀疏槽位和循环引用。
- 内容以准确字节的 SHA-256 寻址。投影区分 `available`、`waiting`、`corrupt` 和 `cleared`；清除记录优先于之后重新出现的字节。
- 只有提交记录、声明的父提交、引用记录、资源定义、版本谱系和未清除的必需内容都齐全且有效时，提交才变为 `ready`。缺失数据保持 `waiting`，损坏内容变为 `blocked`，不支持的必需能力变为 `unsupported`。
- 授权案件包写入把准确对象和记录不替换地写入 `_patent-case/packages/<matter-id>`，只有全量投影为 `ready` 后才最后发布提交记录，并通过扫描不可变文件重建状态，不依赖共享索引或 SQLite 目录。设备私有暂存位于设备根 `staging/patent-case`，不会进入案件包。
- 提交发布和 `recordCaseOperationResult` 在同一 Matter 的设备本机短锁下串行执行。POSIX 系统使用内核文件锁；竞争返回 `CONCURRENT_WRITE`，宿主进程退出时内核释放锁。Windows 的本机写入锁尚未接入，提交发布和案件结果登记以 `SERVICE_UNAVAILABLE` 失败关闭。不同设备不共享本机锁，并发提交通过不可变父版本形成可发现分支。
- 资源头部只来自已就绪提交。后继会取代其父版本成为头部；同一资源的两个头部仍可见，并带 `requiresResolution: true`；无关资源一起到达本身不构成冲突。
- 限制形成不可变代次关系。并发头部按并集生效，匹配的受控动作会被拒绝，缺少选择器属性时失败关闭；放宽记录必须继承当前头部、替代已命名的继承规则并携带授权引用。并发限制头部尚未解决时，新候选保持等待。
- 只有当目标基准仍然当前、产物和配套内容可用、准确限制代次与当前一致，且同一操作没有产生两个候选时，候选才可用。接受状态与技术可用性分开报告，因此过期候选可以保留早先接受的历史，同时不能继续被采用。
- 决定保留为独立的因果分支。依赖缺失时保持等待，并发接受与拒绝同一证据时报告冲突；`merge` 或 `integrate` 不能在另一决定头部已拒绝某候选或版本时重新引入它，除非更新的明确决定继承该拒绝。
- 专业整合会应用所有匹配所选领域类型的案件级不可变要求，并检查决定候选引用的校验证据。通过结论的 `independent` 或 `joint` 校验必须准确列出快照版本、能力、实现版本、规则版本、当前限制代次、空条件，以及属于该候选的输出；否则决定会以具体原因保持等待、过期或无效。
- 操作意图绑定操作编号、请求摘要、主体、案件、项目、准确基准版本、限制代次和动作。只有完整意图一致才允许同操作重放；同一编号携带另一请求时会在工作开始前抛出 `OPERATION_ID_CONFLICT`。

<a id="device-local-operation-journal"></a>
## 设备本地操作日志

`Config.deviceRoot` 选择一个操作系统用户下各正式宿主共用的应用私有根目录，默认是 `~/.dsh/patent-case/device`。首次操作会以独占方式创建 `device.json`，保存随机设备编号、本机操作者编号和显示名。操作意图位于 `operations/intents/<operationId>.json`，结果引用位于 `operations/results/<operationId>.json`，案件锁位于 `locks/cases/<matterId>.lock`；完整临时文件先同步，再通过不替换的硬链接发布，最后清理临时文件。

`beginOperation(request)` 拒绝调用方携带主体，从 `device.json` 构造主体，并返回 `started` 或 `replayed`。`readOperationResult(context)` 返回已保存的 `{ kind, recordId }` 或 `undefined`；`recordOperationResult(context, result)` 是底层日志方法，返回 `recorded` 或 `replayed`，并拒绝为同一操作写入不同结果。`recordCaseOperationResult` 先核对案件包中对应的有效候选，或已通过完整性核验的提交，再写入结果；`publishCaseCommit` 在发布提交后写入同一结果引用，因此同操作重放不会把已有候选改写为提交。`OperationContext` 被冻结并登记在服务实例私有的 `WeakMap` 中；克隆、序列化、伪造或其他实例签发的上下文都会以 `AUTHORIZATION_DENIED` 失败。

## Model Experience

### 协议服务

#### What the model sees

本包不为 `ctx.patentCase` 注册工具、提示词章节或 Session 事件，也不增加模型可见文本。后续领域或工具适配器负责向模型解释投影结果。

#### Token effect

无；协议服务不增加请求 token。

#### KV Cache effect

无；它不改变模型请求或可复用前缀。

## Known Limitations and Deferred Work

- **案件包功能只覆盖本机不可变读写** — 尚未建立可重建的 SQLite 派生索引，也没有可读文件物化、崩溃遗留暂存清理、备份导入导出或 macOS iCloud 适配；读取需要扫描整个案件包，Windows 的提交发布和结果登记保持失败关闭。
- **整合证据仍只由协议核对** — 本包核对正式服务是否记录了匹配的要求与证据，但不执行专业校验，也不证明法律结论正确；专业服务拥有该决定，任何非空条件都会让整合保持等待。
- **本机结果日志不证明另一设备具备对应数据** — 日志只绑定本机操作和结果引用；跨设备可见性仍由普通文件传输和案件包投影决定。
- **不提供平台同步保证** — 本机观察到文件并不能证明已上传或已到另一台设备。iCloud 适配器必须分开显示系统传输状态和案件有效性。
- **无应用层加密** — 版本 1 记录和内容依赖操作系统及存储保护；摘要能发现损坏，但不能证明作者身份。

### 开发备注

无。
