---
description: "只读专利制图工作台 Host 插件：受限案件读取、不可变版本快照、SVG 媒体、可定位问题与面向 Web 工作台的类型化 Remote 方法。"
kind: "package-reference"
---

# @deepseek-ai/dsh-patent-workbench

[English](README.md) | 中文

## 概述

只读专利制图工作台的 Host 半侧。它读取配置的案件根目录，在根内解析每个案件，从不可变 artifact 重算四态附图检查且不跳过审批，并通过 `patentWorkbench` Typert Remote 命名空间暴露结果。它不向案件目录写入，不向浏览器发送文件路径或密钥，并对不可用能力给出明确原因。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

配置 `caseRoot` 指向包含 `<caseId>/` 案件目录的目录。案件目录包含 `workbench-case.json`（schemaVersion 1、`caseId`、`applicationType`、可选 `title` 与 `abstractFigureNumber`）、`figure-sources/` 下的不可变来源，以及 `artifacts/` 下的内容寻址 artifact。`workbench-case.json` 可携带 draft 与其他案件元数据；读取器只使用清单字段与不可变来源。

Remote 命名空间暴露 `listCases`、`readCaseSummary`、`listFigureVersions`、`readFigureSnapshot`、`readFigureVersionSnapshot`、`readFigureMedia`、`readFigureVersionMedia` 与 `readSpecificationParagraph`。每份快照绑定一个 `artifactRef` 与 `artifactDigest`；只有媒体载荷的 artifact 引用、artifact 摘要与 SVG 摘要都与快照一致时浏览器才接受它。新构建推进当前指针后，旧版本仍按不可变 artifact 引用读取。

安全失败在 `workbench/request-failed` Remote 失败中携带稳定的 `WorkbenchError` 码：路径形式案号返回 `INVALID_CASE_ID`，路径形式图 id 或 artifact 引用返回 `PATH_NOT_ALLOWED`，跨案指针或制品返回 `CROSS_CASE_REFERENCE`，制品缺失或损坏返回 `ARTIFACT_UNREADABLE`，SVG 摘要不符返回 `SVG_HASH_MISMATCH`。缺失制品与缺失 SVG 来源会明确报告；读取器不会替换成其他版本，也不会编造通过的检查。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

### 案件读取器

`WorkbenchCaseReader` 把每条文件系统路径限制在配置的根目录内，按图身份校验指针文件名，通过案件制品存储读取 artifact，并核对 artifact、几何、SVG 与说明书摘要。它通过共享的 `buildPdirFigureChecks` 实现重算检查。W1 尚未接线审批校验器，因此语义证据支持保持 `not_assessed`，不会假定为已通过。

### 问题与定位

`buildFigureIssues` 把检查发现、评估缺口与 PDIR 图事项转换为 `FigureIssue` 行，携带实测值、规则来源与定位。部件与标注问题从 PDIR-G 图元和锚点推导毫米区域；只有当来源正文能解析所引段落时才写出说明书引用。同号图、已删除部件与缺失说明书正文会产生明确的不可定位或不带引用结果。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/case-reader.ts`](src/case-reader.ts) | 受限案件、指针、artifact、媒体、版本与段落读取 |
| [`src/figure-issues.ts`](src/figure-issues.ts) | 问题构造、实测值提取与问题定位 |
| [`src/rpc.ts`](src/rpc.ts) | `PatentWorkbenchService` Remote 方法与错误映射 |
| [`src/types.ts`](src/types.ts) | 客户端安全载荷与 `workbench/request-failed` 失败声明 |

Typert 生成由 `./typert` 与 `./remote` 导出的 Host 和 Client Remote 产物。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [专利附图子系统](../../../docs/subsystems/patent-figures.zh.md) —— 不可变来源、附图检查与工作台 DTO 契约。
- [Remote 装配](../../api/remotes/README.zh.md) —— 生成的 `patentWorkbench` 贡献如何到达客户端。
- [工作台视图](../../client/ui-patent-workbench/README.zh.md) —— 渲染这些快照的浏览器半侧。

-----

<a id="model-experience"></a>
## 模型体验

无。这个只读工作台服务为浏览器读取案件制品，不注册任何面向模型的内容。

#### KV Cache 影响

无；该包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **只读范围** —— 不暴露编辑、补丁或审批命令；受限标注编辑属于 W2。
- **无审批校验器** —— 由于 W1 不提供审批密钥或签发方，语义证据确认保持 `not_assessed`。
- **必需清单** —— 没有 `workbench-case.json` 的目录会被忽略，读取器不会猜测旧案卷布局。
- **仅预览能力** —— B3 缩印复核、B4 成品文档复核、D4 覆盖矩阵、电子交付与原生 XML 输出一律报告不可用并说明原因；缩印预览仅作视觉辅助。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

None.

</details>
