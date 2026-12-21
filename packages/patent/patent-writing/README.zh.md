---
description: "受管专利撰写 Host 服务：在公共专利案件合约上读取已提交文稿与材料、执行确定性文本分析，并暂存文稿候选。"
kind: "package-reference"
---

# @deepseek-ai/dsh-patent-writing

[English](README.md) | 中文

## 概述

受管专利撰写 Host 服务从公共专利案件包读取已提交的撰写文稿与 PDF 材料，对纯文本文稿执行确定性分析，并暂存新建或保存文稿候选而不发布提交。它注册 `patentWriting` 服务，仅通过 `ctx.patentCase` 与仅宿主可用的案件写入器访问案件数据。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

挂载插件时需要非空的 `workspaceRoot` 且 `ctx.patentCase` 可用。`materialListLimit` 限制 `listMaterials` 返回的材料数量，默认 200、最小值为 1；`materialReadMaxBytes` 限制 `openMaterial` 读取的字节数，默认 33554432 字节、最小值为 1024；`documentReadMaxBytes` 限制 `readDocument` 与 `analyzeDocument` 读取的字节数，默认 16777216 字节、最小值为 1024。空工作目录、越界上限或缺失 `ctx.patentCase` 会在加载时以 `INVALID_CONFIG` 失败，或在首次案件调用时以 `WRITING_SERVICE_UNAVAILABLE` 失败；不存在旧式文件系统回退。

`patentWriting` 服务暴露已提交案件状态。`listAuthorizedMatters` 返回配置工作目录下已授权的排序案件标识。`openCase` 按项目分组已提交文稿，包含有效 `patent.adoption.project` 记录与项目范围资源中的项目标识，并从项目记录取得标题。`listDocuments` 按项目过滤，`readDocument` 在核对版本声明的字节数不超过 `documentReadMaxBytes` 后将指定版本或唯一已提交头版本读取为严格 UTF-8 文本，`analyzeDocument` 将确定性章节、权利要求与编号问题绑定到该确切版本。未解决的多头资源、不可用内容状态、无效元数据、重复版本记录以及不支持的撰写资源都会以稳定的 `PatentWritingError` 错误码拒绝处理。

`listMaterials` 返回已提交的 `patent.adoption.file` 资源中按 `.pdf` 路径后缀或 `application/pdf` 媒体类型判定为 PDF 的材料，按案件相对路径与资源标识排序，并通过 `total` 与 `truncated` 报告 `materialListLimit` 的截断情况。`openMaterial` 在加载前按版本声明的长度核对 `materialReadMaxBytes`，超过上限以 `WRITING_MATERIAL_TOO_LARGE` 拒绝，再通过 `readCaseRevision` 读取指定版本或唯一头版本，核对对外返回的摘要与元数据身份，并返回 base64 编码的 PDF 字节而不解析内容。

`createDocumentCandidate` 与 `saveDocumentCandidate` 暂存不可变候选，绝不发布提交或创建可读文件。每次调用都以 `operationId` 调用 `beginOperation`；同一请求重试会以 `status: 'replayed'` 返回已有候选。新建要求项目已存在且路径未被该项目任何已提交或已暂存文稿使用，保存会拒绝已非当前已提交头版本的基准版本；失败使用 `WRITING_PROJECT_NOT_FOUND`、`WRITING_DOCUMENT_CONFLICT` 或 `WRITING_REVISION_STALE`。服务按案件串行化暂存调用，在写入前复核案件限制代次，并在每次持久化写入前观察取消信号。新建文稿资源标识由规范创建意图与 `operationId` 派生，其元数据记录的领域类型为 `patent.writing.document`。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

### 已提交状态索引

`ManagedWritingSnapshot` 为一次 `readCaseProjection` 结果中的记录建立索引。它把 `patent.writing.document` 资源解析到确切的 `case.revision` 记录与一份被引用的元数据记录，校验资源、项目、版本以及元数据归属，并拒绝歧义的单头状态。文稿元数据包含 `resourceId`、`projectId`、`relativePath`、`documentType` 与 `operationId`；材料元数据来自 `patent.adoption.file`，必须与资源及版本标识一致。项目标识来自项目记录与项目范围资源，可选标题来自有效的 `patent.adoption.project` 记录，每个项目采用首条标题。

### 确定性文本分析

`analyzeDocumentText` 逐行扫描纯文本，不做会改变源偏移的规范化。它识别 `权利要求书`、`说明书`、`说明书摘要`、`说明书附图`、`技术领域`、`背景技术`、`发明内容`、`附图说明`、`具体实施方式` 与 `实施例` 等专利标题，允许前导 Markdown 标题标记或中文序号标点。章节将源文本划分为确切的 UTF-16 区间；权利要求书章节中的权利要求，或全部为 `other` 章节的文稿中的权利要求，会携带源区间、独立或从属分类以及排序后的引用权利要求编号。引用表达式解析范围与 `、`、`或`、`或者`、`和`、`及` 等列表连接符；超过 100 项或起止颠倒的范围不贡献引用编号。编号问题将权利要求或方括号段落的编号标记分类为重复、乱序、缺号或格式错误。

### 候选暂存

`ManagedDocumentWriter` 将一次宿主调用绑定到 `createCaseHostWriter` 与服务生产者身份，服务按案件串行化暂存调用。新建操作校验项目，从 `operationId` 派生稳定资源标识，检查已提交与已暂存文稿路径，写入或复用 `case.resource`、元数据与不可变内容对象，然后登记一个以 `null` 为基准版本的候选。保存操作解析目标文稿与基准元数据，在操作尚无候选时从新快照检查已提交头版本是否等于 `baseRevisionId`，写入内容对象，并以基准元数据记录登记一个以基准版本为目标的候选。两条路径都会在写入前比较新快照的限制代次与操作意图，并在每次持久化写入前检查调用信号。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/types.ts`](src/types.ts) | 客户端安全的服务载荷、分析结果与撰写错误码 |
| [`src/errors.ts`](src/errors.ts) | 携带稳定领域错误码的 `PatentWritingError` |
| [`src/document-analysis.ts`](src/document-analysis.ts) | 确定性章节、权利要求与编号分析 |
| [`src/case-model.ts`](src/case-model.ts) | 为文稿、项目与 PDF 材料索引已提交案件投影 |
| [`src/managed-document-writer.ts`](src/managed-document-writer.ts) | 通过宿主案件写入器幂等暂存新建与保存候选 |
| [`src/service.ts`](src/service.ts) | `PatentWritingService`、配置解析与公开宿主方法 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [专利案件协议](../patent-case/README.zh.md) — 本包使用的记录校验、投影、操作与宿主写入器原语。
- [专利案件接管](../patent-case-adoption/README.zh.md) — 旧目录如何成为项目以及带 `patent.adoption.file` 元数据的接管文件。

-----

<a id="model-experience"></a>
## 模型体验

### 受管撰写宿主服务

#### 模型看到的内容

无；`patentWriting` 不注册工具、提示段或 Session 事件。其文稿读取、分析结果与候选结果仅返回给直接服务调用方，后续工具或工作台消费者负责任何模型可见的呈现。

#### Token 影响

无；该服务不增加请求 Token。

#### KV Cache 影响

无；该服务既不装配也不改变模型请求。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **仅支持受管案件包** — 服务需要 `ctx.patentCase` 与已配置的 `workspaceRoot`；不支持旧目录、本机 SQLite 状态或直接路径访问。
- **仅支持候选暂存** — 新建与保存只登记不可变候选；采纳候选、发布提交、恢复草稿状态与物化可读文件均未在此实现，本包不会创建提交。
- **尚无 Remote 或客户端界面** — 该宿主服务尚未通过 Typert Remote 暴露，也没有撰写工作台 UI 消费它；本增量的调用方是直接 Host 服务使用者。
- **仅支持纯 UTF-8 文稿与 PDF 字节** — 文稿读取按严格 UTF-8 解码，分析接受文本；DOCX 提取、导出、PDF 文本提取、OCR 与渲染不在本包范围内。
- **仅支持单一已提交头版本** — 未解决的多头、不可用内容状态与不支持的撰写资源会被直接拒绝，不会选择某个版本或合并分支。
- **没有重命名或删除操作** — 文稿路径与身份一旦暂存即不可变；移动、重命名或删除文稿资源需要后续能力。

<a id="dev-note"></a>
### 开发备注

无。
