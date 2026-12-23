---
description: "专利制图工作台会话视图：案件列表、PDIR-S 部件与关系树、共享同一 SVG 字节的正式原图/摘要图/缩印预览、四态检查、带说明书正文的可定位问题、可重新审批的受限标注编辑、旧版本并排回读、响应式面板与本地化文案。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-patent-workbench

[English](README.md) | 中文

## 概述

专利制图工作台的浏览器半侧。它在 `conversation.view` slot 上注册 `patent-workbench` 条目并渲染三栏：含 PDIR-S 部件树的案件/项目/图导航、所选不可变图版本的正式原图/摘要图/缩印预览，以及带可定位问题、说明书正文、能力限制与按需启用的受限编辑的检查面板。所有读取与写入都经生成的 `remote.patentWorkbench` 命名空间；只有 Host 报告 `restricted-edit` 能力时才显示编辑控件。

## 目录

- [使用本包](#use-this-package)
- [稳定身份与恢复](#stable-identity-and-recovery)
- [图文双向定位](#bidirectional-location)
- [受限编辑与重新审批](#restricted-editing-and-re-approval)
- [响应式布局与本地化](#responsive-layout-and-localization)
- [组合](#composition)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

打开「制图工作台」会话视图标签页。视图列出 Host 提供的兼容案件和已提交受管项目，加载所选案件或项目概要与图版本，并渲染当前或所选历史快照。选择案件不会自动选择项目；只有用户明确选择项目后，视图才加载仅有项目投影的数据。每张图显示来自其不可变制品的交付 SVG、四态检查、带不可用原因的能力行与问题列表。只有媒体载荷的 artifact 引用、artifact 摘要与 SVG 摘要都与已加载快照一致时才渲染；不一致时显示本地化的版本不一致错误。

正式原图、摘要图与缩印预览三种模式都渲染所选不可变版本的同一份 SVG 字节。缩印模式标明仅作视觉辅助、不是 B3 正式缩印复核；摘要图模式在当前图不是摘要指定图时明确提示并提供切换入口。

<a id="stable-identity-and-recovery"></a>
## 稳定身份与恢复

视图把 `CaseSummary.caseId` 当作不透明的稳定身份使用。受管模式由 Host 返回案件的 `MatterId`；legacy 模式只在兼容读取时让同一字段承载旧案件键。图以 `figureId` 标识，不可变版本以 `artifactRef`、`artifactDigest`、`svgSha256` 与语义摘要共同标识。存在项目时，待完成的读取和修订命令会把完整 `ProjectRef`、图身份与不可变版本身份共同纳入缓存和重置键。切换案件、项目、图或版本会中止旧请求并忽略迟到响应，即使两个案件或项目复用相同项目编号、显示标题或图号也不会误用。

远程失败会保留 `WorkbenchError.details`。`CONTENT_WAITING`、`CASE_NOT_ADOPTED`、授权被拒、`patentCase` 服务不可用、格式不受支持或工具尚未适配等受管原因会映射为不同的本地化恢复提示，明确告知用户等待同步、检查授权、更新应用或更换入口后再重试。窄屏面板、取消与重试行为保持不变。

-----

<a id="bidirectional-location"></a>
## 图文双向定位

选择一条问题时，视图在 SVG 上高亮其毫米区域，选中对应的 PDIR 部件（若有），并显示由 `readSpecificationParagraph` 解析出的说明书段落引用与正文。点击 PDIR 树中的部件时，视图从 PDIR-G 高亮其区域并选中第一条相关发现。没有区域的问题只定位到图号；同号图、已删除部件与无法解析的说明书引用会给出明确原因，不猜测位置或引用。

-----

<a id="restricted-editing-and-re-approval"></a>
## 受限编辑与重新审批

当 `restricted-edit` 能力可用时，右栏增加移动标号或调整引线锚点、按毫米落点移动、部件或视图改名、删除标号组的控件。每次操作发送一条绑定所选快照 artifact 引用、artifact 摘要与 SVG 摘要的版本化补丁。补丁成功后刷新当前版本、显示待审批徽标与新摘要，并自动在并排对比选择中打开旧版本。修订待审批时，面板显示待审批提示与重新审批按钮；共享兼容路径的审批以待审批 artifact 身份与语义摘要调用 `approveRevision`，项目审批则携带所选 `ProjectRef` 调用 `approveProjectRevision`；项目补丁同样使用 `applyProjectAnnotationPatch`。过期或冲突结果会显示本地化错误并刷新当前快照，不掩盖失败。窄屏下编辑面板仍在问题标签页内可达。

-----

<a id="responsive-layout-and-localization"></a>
## 响应式布局与本地化

768px 及以上宽度下三栏并排展示；更窄的视口通过标签条一次展示一个面板，使项目选择、图面预览、问题详情与编辑控件均可达且不互相遮挡。视图在图面画布内提供 50%–200% 缩放并保持页面无横向滚动条，长中文名称自动换行，所有文案都经 `patentWorkbench` 命名空间的八种随包语言输出。加载、空与错误状态均已本地化；网络、接口、超时、案件缺失、图缺失、制品损坏与版本不一致失败都不会显示为检查通过。

-----

<a id="composition"></a>
## 组合

本包以 Cordis effect 注册字典与 `conversation.view` 条目（id `patent-workbench`，order 40）。其 inject 列表依赖 `slots`、`locale`、`remote`、`remote.patentWorkbench` 与 `uiResponsive`。随包 Web 组合默认禁用本行；profile patch 将其 `disabled` 设为 `false` 即可在 `ui-patent-teams` 旁挂载它。

-----

<a id="model-experience"></a>
## 模型体验

无。这个浏览器视图只为人渲染不可变附图证据，不注册任何面向模型的内容。

#### KV Cache 影响

无；该视图从不组装或发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **仅限受限编辑** —— 标签页支持受限标注补丁与语义重新审批；CAD 几何编辑、自由 SVG 编辑、交付审批与原生 XML 输出不在范围内。
- **窄模式修订无交付资格** —— 窄模式编辑保持影子修订，并显示本地化的拒绝反馈。
- **缩印仅预览** —— 缩印预览是视觉辅助；B3 缩印复核、B4 成品文档复核与 D4 覆盖矩阵仍不可用并如实显示。
- **证据等级** —— Host 未配置审批校验时，语义证据支持显示为 `not_assessed`。
- **对比范围** —— 并排对比只做历史不可变版本的视觉回读，不生成字段级差异。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

None.

</details>
