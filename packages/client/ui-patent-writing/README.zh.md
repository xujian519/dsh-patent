---
description: "专利撰写工作台会话视图：已授权案件、已提交项目与文稿、PDF 材料、只读内容预览、本地化错误与权限状态，以及响应式导航。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-patent-writing

[English](README.md) | 中文

## 概述

专利撰写工作台的浏览器半侧。它在 `conversation.view` slot 上注册 `patent-writing` 条目，渲染案件、项目、文稿与 PDF 材料导航，并提供只读文稿正文与 PDF 预览。所有读取都经生成的 `remote.patentWriting` 命名空间；视图不调用任何写入或提交方法。

## 目录

- [使用本包](#use-this-package)
- [只读数据与恢复](#read-only-data-and-recovery)
- [响应式布局与本地化](#responsive-layout-and-localization)
- [组合](#composition)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

打开「撰写工作台」会话视图标签页。视图列出已授权的受管案件，打开所选案件的已提交项目，列出所选项目的已提交文稿，并读取所选文稿的确切已提交正文。材料列表读取所选案件有大小上限的 PDF 材料；选择材料后以只读 PDF 预览显示其确切已提交字节。

<a id="read-only-data-and-recovery"></a>
## 只读数据与恢复

视图使用稳定的案件、项目、文稿、材料与版本身份。切换案件、项目、文稿或材料会中止旧请求并忽略迟到响应。远程失败会映射为分别本地化的权限被拒、案件未接管、限制变化、内容等待、文稿或材料缺失、内容无法读取、大小上限、超时与服务不可用提示；每个失败区域保留重试操作，不替换其他已加载数据。

<a id="responsive-layout-and-localization"></a>
## 响应式布局与本地化

768px 及以上宽度下三栏并排展示导航、文稿内容与材料预览；更窄的视口通过标签条一次展示一个面板。所有文案都经 `patentWriting` 命名空间的八种随包语言输出，长标识与文稿行会自动换行且不产生横向滚动条。

-----

<a id="composition"></a>
## 组合

本包以 Cordis effect 注册字典与 `conversation.view` 条目（id `patent-writing`，order 41）。其 inject 列表依赖 `slots`、`locale`、`remote`、`remote.patentWriting` 与 `uiResponsive`。随包 Web 组合在 `ui-patent-workbench` 旁挂载它。

-----

<a id="model-experience"></a>
## 模型体验

无。这个浏览器视图只为人渲染已提交撰写内容，不注册任何面向模型的内容。

#### KV Cache 影响

无；该视图从不组装或发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **只读浏览** —— 本包只列出并读取已提交案件、文稿与材料；编辑、候选创建、采纳、导出、恢复稿、快照与索引重建控件推迟到后续工作台步骤。
- **受上限约束的材料预览** —— PDF 材料通过 Host 字节上限读取，仅在浏览器内置 PDF 查看器中显示；没有独立 PDF 渲染器或标注层。
- **单一选中项目** —— 文稿一次只显示一个选中的项目；跨项目文稿搜索与比较不属于本视图。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

None.

</details>
