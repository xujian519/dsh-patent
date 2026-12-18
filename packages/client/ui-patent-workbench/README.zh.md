---
description: "只读专利制图工作台会话视图：案件列表、PDIR-S 部件与关系树、共享同一 SVG 字节的正式原图/摘要图/缩印预览、四态检查、带说明书正文的可定位问题、响应式面板与本地化文案。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-patent-workbench

[English](README.md) | 中文

## 概述

只读专利制图工作台的浏览器半侧。它在 `conversation.view` slot 上注册 `patent-workbench` 条目并渲染三栏：含 PDIR-S 部件树的案件/图导航、所选不可变图版本的正式原图/摘要图/缩印预览，以及带可定位问题、说明书正文与能力限制的检查面板。所有读取都经生成的 `remote.patentWorkbench` 命名空间；视图不调用任何写命令。

## 目录

- [使用本包](#use-this-package)
- [图文双向定位](#bidirectional-location)
- [响应式布局与本地化](#responsive-layout-and-localization)
- [组合](#composition)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

打开「制图工作台」会话视图标签页。视图列出 Host 提供的案件，加载所选案件概要与图版本，并渲染当前或所选历史快照。每张图显示来自其不可变制品的交付 SVG、四态检查、带不可用原因的能力行与问题列表。只有媒体载荷的 artifact 引用、artifact 摘要与 SVG 摘要都与已加载快照一致时才渲染；不一致时显示本地化的版本不一致错误。

正式原图、摘要图与缩印预览三种模式都渲染所选不可变版本的同一份 SVG 字节。缩印模式标明仅作视觉辅助、不是 B3 正式缩印复核；摘要图模式在当前图不是摘要指定图时明确提示并提供切换入口。

-----

<a id="bidirectional-location"></a>
## 图文双向定位

选择一条问题时，视图在 SVG 上高亮其毫米区域，选中对应的 PDIR 部件（若有），并显示由 `readSpecificationParagraph` 解析出的说明书段落引用与正文。点击 PDIR 树中的部件时，视图从 PDIR-G 高亮其区域并选中第一条相关发现。没有区域的问题只定位到图号；同号图、已删除部件与无法解析的说明书引用会给出明确原因，不猜测位置或引用。

-----

<a id="responsive-layout-and-localization"></a>
## 响应式布局与本地化

768px 及以上宽度下三栏并排展示；更窄的视口通过标签条一次展示一个面板，使图面预览与问题详情可达且不互相遮挡。视图在图面画布内提供 50%–200% 缩放并保持页面无横向滚动条，长中文名称自动换行，所有文案都经 `patentWorkbench` 命名空间的八种随包语言输出。加载、空与错误状态均已本地化；网络、接口、超时、案件缺失、图缺失、制品损坏与版本不一致失败都不会显示为检查通过。

-----

<a id="composition"></a>
## 组合

本包以 Cordis effect 注册字典与 `conversation.view` 条目（id `patent-workbench`，order 40）。其 inject 列表依赖 `slots`、`locale`、`remote`、`remote.patentWorkbench` 与 `uiResponsive`。随包 Web 组合在 `ui-patent-teams` 旁挂载它。

-----

<a id="model-experience"></a>
## 模型体验

无。这个浏览器视图只为人渲染不可变附图证据，不注册任何面向模型的内容。

#### KV Cache 影响

无；该视图从不组装或发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **只读** —— 标签页不提供标注编辑、SVG 编辑或写命令；受限编辑属于 W2。
- **缩印仅预览** —— 缩印预览是视觉辅助；B3 缩印复核、B4 成品文档复核与 D4 覆盖矩阵仍不可用并如实显示。
- **证据等级** —— Host 尚未接线审批校验时，语义证据支持显示为 `not_assessed`。
- **历史版本** —— 可按不可变 artifact 引用选择历史版本；暂无并排差异视图。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

None.

</details>
