---
description: "受管专利撰写 Typert Remote Host 服务：在公共专利案件合约上读取已提交文稿与材料、执行确定性文本分析，并暂存文稿候选。"
kind: "package-reference"
---

# @deepseek-ai/dsh-patent-writing

[English](README.md) | 中文

## 概述

受管专利撰写 Host 服务从公共专利案件包读取已提交的撰写文稿与 PDF 材料，对纯文本文稿执行确定性分析，并暂存新建或保存文稿候选而不发布提交。它注册 `patentWriting` Typert Remote 服务，仅通过 `ctx.patentCase` 与仅宿主可用的案件写入器访问案件数据。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

挂载插件时需要非空的 `workspaceRoot` 且 `ctx.patentCase` 可用。`materialListLimit` 限制 `listMaterials` 返回的材料数量，默认 200、最小值为 1；`materialReadMaxBytes` 限制 `openMaterial` 读取的字节数，默认 33554432 字节、最小值为 1024；`documentReadMaxBytes` 限制 `readDocument`、`analyzeDocument`、`exportDocument`、`restoreDocumentCandidate`、快照恢复与恢复稿的读取字节数，默认 16777216 字节、最小值为 1024；`docxArchiveEntryLimit` 与 `docxUncompressedByteLimit` 在省略时采用 `docx-kit` 默认预算，且必须是正整数。空工作目录、越界上限或缺失 `ctx.patentCase` 会在加载时以 `INVALID_CONFIG` 失败，或在首次案件调用时以 `writing/service-unavailable` 失败；不存在旧式文件系统回退。

服务在公开方法上通过 `@Remote` 暴露 `patentWriting` Remote 命名空间，包清单发布生成的 `./typert` 与 `./remote` 入口。每次 Remote 调用只从 Gateway 调用上下文读取调用者身份；请求字段不携带主体，案件读写仍经 `ctx.patentCase` 逐案检查。非 owner 调用方需要与调用资源匹配的 `remoteAccess` 策略授权：`listAuthorizedMatters` 触及 `global`，其余方法从 `matterId` 参数读取并命名 `patent-matter` 资源。每次指定案件的调用还会通过公共投影评估生效中的案件限制，使用稳定的撰写动作名：`writing.case.read` 用于案件与材料列表及本地索引读取，`writing.document.read` 用于文稿读取，`writing.document.analyze` 用于分析，`writing.material.read` 用于材料字节，`writing.index.rebuild` 用于索引重建，`writing.document.{create,save,rename,adopt,snapshot.create,export}` 用于文稿写入，`writing.recovery.{read,write,clear}` 用于恢复稿；限制拒绝或无法评估时以 `writing/operation-not-allowed` 与 `details.patentCaseCode: POLICY_DENIED` 失败。导出、恢复稿写入与清除以及本地索引重建会在产生本机副作用前通过 `ctx.patentCase.assertCaseAccess` 核对案件写权限，读取需要读权限，每次调用与持久化写入都会重新核对授权。案件协议失败映射为稳定的 Remote 错误码：`writing/operation-not-allowed`、`writing/case-not-adopted`、`writing/restriction-changed`、`writing/revision-stale`、`writing/content-waiting`、`writing/document-conflict`、`writing/operation-outcome-unknown`、`writing/service-unavailable` 与 `writing/case-unreadable`，原始协议类别放在 `details.patentCaseCode`；本地校验与存储拒绝使用 `writing/invalid-input`、`writing/project-not-found`、`writing/document-not-found`、`writing/document-unreadable`、`writing/document-too-large`、`writing/material-not-found`、`writing/material-unreadable` 与 `writing/material-too-large`。取消以 `gateway/cancelled` 返回。

`patentWriting` 服务暴露已提交案件状态。`listAuthorizedMatters` 返回配置工作目录下已授权的排序案件标识；其可见性只按逐案读取授权过滤，案件限制规则约束指定案件的动作，而不约束案件发现。`openCase` 按项目分组已提交文稿，包含有效 `patent.adoption.project` 记录与项目范围资源中的项目标识，并从项目记录取得标题。`listDocuments` 按项目过滤，`readDocument` 在核对版本声明的字节数不超过 `documentReadMaxBytes` 后将指定版本或唯一已提交头版本读取为严格 UTF-8 文本，`analyzeDocument` 将确定性章节、权利要求与编号问题绑定到该确切版本。未解决的多头资源、不可用内容状态、无效元数据、重复版本记录以及不支持的撰写资源都会以稳定的 `writing/*` Remote 失败码拒绝处理。

`listMaterials` 返回已提交的 `patent.adoption.file` 资源中按 `.pdf` 路径后缀或 `application/pdf` 媒体类型判定为 PDF 的材料，按案件相对路径与资源标识排序，并通过 `total` 与 `truncated` 报告 `materialListLimit` 的截断情况。`openMaterial` 在加载前按版本声明的长度核对 `materialReadMaxBytes`，超过上限以 `writing/material-too-large` 拒绝，再通过 `readCaseRevision` 读取指定版本或唯一头版本，核对对外返回的摘要与元数据身份，并返回 base64 编码的 PDF 字节而不解析内容。

`createDocumentCandidate` 与 `saveDocumentCandidate` 暂存不可变候选，绝不发布提交或创建可读文件。每次调用都以 `operationId` 调用 `beginOperation`；同一请求重试会以 `status: 'replayed'` 返回已有候选。新建要求项目已存在且路径未被该项目任何已提交或已暂存文稿使用，保存会拒绝已非当前已提交头版本的基准版本；失败使用 `writing/project-not-found`、`writing/document-conflict` 或 `writing/revision-stale`。服务按案件串行化暂存调用，在写入前复核案件限制代次，并在每次持久化写入前观察取消信号。限制代次推进后，已有候选会带已记录的限制原因失效且重试不能复活；候选登记与提交发布在案件写锁内再次核对代次，迟到结果以 `writing/restriction-changed` 拒绝。新建文稿资源标识由规范创建意图与 `operationId` 派生，其元数据记录的领域类型为 `patent.writing.document`。

`createDocumentCandidate`、`saveDocumentCandidate`、`renameDocumentCandidate`、`restoreDocumentCandidate` 与 `restoreDocumentSnapshotCandidate` 只暂存不可变候选，不发布提交。`renameDocumentCandidate` 保留文稿资源标识并写入新的元数据记录，因此旧版本仍保留旧路径元数据；它会拒绝与其他文稿冲突的项目路径或过期的基准版本。`restoreDocumentCandidate` 将某个确切旧版本的正文复制为基于调用方当前基准版本的新候选，`restoreDocumentSnapshotCandidate` 则从不可变命名快照记录执行同样的恢复候选。

`adoptDocumentCandidate` 核对候选仍可用且处于当前基准，写入 `case.revision` 并通过宿主写入器发布一条引用该候选的 `case.commit`。如果提交或物化中途失败，使用相同 `operationId` 与请求重试会复用已记录的提交并重试物化。采纳成功后物化工作目录可读文件：显式 `materializeRelativePath` 优先，新建文稿默认使用其项目相对路径，后续版本默认使用带版本后缀的同级文件（如 `docs/spec.<short-revision>.md`）。物化绝不替换已绑定文件，冲突以 `writing/document-conflict` 返回。

`listDocumentVersions` 按创建时间与版本标识由旧到新返回已提交版本。`createDocumentSnapshot` 为确切版本记录一条命名的不可变 `patent.writing.snapshot` 记录与提交；`listDocumentSnapshots` 返回一个文稿的已提交快照列表，快照创建通过其提交操作重放。`exportDocument` 将 `txt` 或 `markdown` 请求的确切已提交 UTF-8 正文写到工作目录中的独占路径，拒绝覆盖已有文件、案件包内部路径与符号链接越界，并保留前导 UTF-8 BOM 与确切版本摘要；写出前会重新核对案件写权限与生效限制。`extractDocxDocument` 通过 `docx-kit` 投影已提交撰写文稿或接管文件的 DOCX，应用配置的压缩包预算并返回可恢复的压缩包、XML 与空文本问题。`writeRecoveryDraft`、`readRecoveryDraft` 与 `clearRecoveryDraft` 将本机编辑恢复稿保存在 `patentCase.config.deviceRoot/writing-recovery` 下，按受信主体、Profile、案件、项目、文稿、编辑实例与基准版本隔离；编辑序号不新于已有恢复稿的写入会返回 `status: 'ignored'` 并保留较新的恢复稿，排队执行的写入或清除会在本机文件副作用前重新核对案件写权限与生效限制。`readLocalIndex` 与 `rebuildLocalIndex` 通过 `ctx.patentCase` 暴露可重建案件目录的摘要；`readLocalIndex` 在返回缓存摘要前读取当前案件投影以评估生效限制，`rebuildLocalIndex` 在重建前通过 `ctx.patentCase.assertCaseAccess` 要求案件写权限。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

### 已提交状态索引

`ManagedWritingSnapshot` 携带共享案件应用能力集读取一次案件投影，并通过 `@deepseek-ai/dsh-patent-case` 的 `indexCaseProjection` 查询，不再自行索引原始记录。它把 `patent.writing.document` 资源解析到确切的 `case.revision` 记录与一份被引用的元数据记录，校验资源、项目、版本以及元数据归属，并拒绝歧义的单头状态。文稿元数据包含 `resourceId`、`projectId`、`relativePath`、`documentType` 与 `operationId`；材料元数据来自 `patent.adoption.file`，必须与资源及版本标识一致。项目标识来自项目记录与项目范围资源，可选标题来自有效的 `patent.adoption.project` 记录，每个项目采用首条标题。

### 确定性文本分析

`analyzeDocumentText` 逐行扫描纯文本，不做会改变源偏移的规范化。它识别 `权利要求书`、`说明书`、`说明书摘要`、`说明书附图`、`技术领域`、`背景技术`、`发明内容`、`附图说明`、`具体实施方式` 与 `实施例` 等专利标题，允许前导 Markdown 标题标记或中文序号标点。章节将源文本划分为确切的 UTF-16 区间；权利要求书章节中的权利要求，或全部为 `other` 章节的文稿中的权利要求，会携带源区间、独立或从属分类以及排序后的引用权利要求编号。权利要求只要声明从属引用语即判为从属，即使引用编号无法解析；顶层标题复用共享的 `matchClaimHeading` 规则，`2.1` 等小数子项留在父权项内，`1）` 列举项不开启新权项。引用表达式解析范围与 `、`、`或`、`或者`、`和`、`及` 等列表连接符；倒序或超过 100 项的范围把端点保留在 `references` 中，并新增 `referenceIssues` 条目（`reversed-range` 或 `range-too-wide`）；无法解析、自引用、引用在后权项或不存在的权项会新增 `unresolved-reference` 条目，携带源偏移、原始片段与已解析编号。编号问题将权利要求或方括号段落的编号标记分类为重复、乱序、缺号或格式错误。全角编号（`１．`、`权利要求１`、`[０００１]`、`［０００１］`）与半角得到等价的权项、引用、类型与编号问题，章节文本、权项文本与偏移仍指向原文。

### 候选暂存

`ManagedDocumentWriter` 将一次宿主调用绑定到 `createCaseHostWriter` 与服务生产者身份，服务按案件串行化暂存调用。新建操作校验项目，从 `operationId` 派生稳定资源标识，检查已提交与已暂存文稿路径，写入或复用 `case.resource`、元数据与不可变内容对象，然后登记一个以 `null` 为基准版本的候选。保存操作解析目标文稿与基准元数据，在操作尚无候选时从新快照检查已提交头版本是否等于 `baseRevisionId`，写入内容对象，并以基准元数据记录登记一个以基准版本为目标的候选。两条路径都会在写入前比较新快照的限制代次与操作意图，并在每次持久化写入前检查调用信号。

### 文稿生命周期、快照、导出与恢复

候选采纳发布的新版本以候选目标基准为父版本，并使用由提交 `operationId` 派生的版本标识。提交记录引用可用候选；候选采纳不单独写成决定记录，因为已提交候选相对旧基准会变为过期状态。写操作在宿主服务中按案件串行化，从操作标识派生确定性身份，并在持久化写入前将新快照的限制代次与操作意图比较。快照记录与提交保存不可变版本元数据及内容摘要以支持列表与恢复，恢复稿则保留为案件包之外的设备本机临时状态。导出路径在独占创建前先做词法检查再做 `realpath` 检查，DOCX 提取仅通过 `readCaseRevision` 读取已提交字节并应用配置的提取预算。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/types.ts`](src/types.ts) | 客户端安全的服务载荷、分析结果与撰写错误码 |
| [`src/errors.ts`](src/errors.ts) | 构造 Remote 失败并将 `PatentCaseProtocolError` 归类为 `writing/*` 错误码 |
| [`src/document-analysis.ts`](src/document-analysis.ts) | 确定性章节、权利要求与编号分析 |
| [`src/case-model.ts`](src/case-model.ts) | 为文稿、项目与 PDF 材料索引已提交案件投影 |
| [`src/managed-document-writer.ts`](src/managed-document-writer.ts) | 通过宿主案件写入器幂等暂存候选、重命名、采纳、提交发布与物化 |
| [`src/document-snapshots.ts`](src/document-snapshots.ts) | 不可变命名快照记录、列表与提交创建 |
| [`src/document-export.ts`](src/document-export.ts) | 确切已提交正文的独占工作目录导出 |
| [`src/recovery-drafts.ts`](src/recovery-drafts.ts) | 按主体、Profile、编辑实例与基准版本隔离的本机恢复稿 |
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

无；`patentWriting` 不注册工具、提示段或 Session 事件。其文稿读取、分析结果与候选结果仅返回给直接服务调用方与 Remote 客户端，后续工具或工作台消费者负责任何模型可见的呈现。

#### Token 影响

无；该服务不增加请求 Token。

#### KV Cache 影响

无；该服务既不装配也不改变模型请求。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **仅支持受管案件包** — 服务需要 `ctx.patentCase` 与已配置的 `workspaceRoot`；不支持旧目录、本机 SQLite 状态或直接路径访问。
- **客户端视图需显式开启** — 撰写视图在 `@deepseek-ai/dsh-client-ui-patent-writing` 中，经 `patentWriting` Remote 命名空间读取本服务；随附的 Web 组合把该行置为 disabled 且不挂载本宿主服务，部署需在 profile patch 中挂载服务并开启该行。
- **仅支持纯 UTF-8 文稿与 PDF 字节** — 文稿读取按严格 UTF-8 解码，分析接受文本；DOCX 提取仅限已提交撰写文稿与接管文件，PDF 文本提取、OCR、渲染与 DOCX 编辑不在本包范围内。
- **仅支持单一已提交头版本** — 未解决的多头、不可用内容状态与不支持的撰写资源会被直接拒绝，不会选择某个版本或合并分支；存在多个案件提交头时拒绝发布提交。
- **快照与恢复稿不是备份** — 命名快照在案件包中绑定确切版本，恢复稿保存在设备本机临时区；两者都不替代完整案件包备份。
- **没有删除操作** — 删除文稿资源或清除案件对象不在撰写服务范围内。

<a id="dev-note"></a>
### 开发备注

无。
