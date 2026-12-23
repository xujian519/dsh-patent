---
description: "专利撰写工作台会话视图：案件导航、已提交文稿编辑、确定性分析、候选暂存与采纳、版本与快照、导出、DOCX 提取、PDF 预览、恢复稿以及本地化状态。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-patent-writing

[English](README.md) | 中文

## 概述

专利撰写工作台的浏览器半侧。它在 `conversation.view` slot 上注册 `patent-writing` 条目，渲染案件、项目、文稿与可筛选的 PDF 材料导航，并提供已提交文稿编辑器、分析定位、候选采纳、精确版本对照、版本与快照历史、导出、DOCX 提取以及只读 PDF 预览。所有读取与写入都经生成的 `remote.patentWriting` 命名空间到达 Host；视图不直接访问 SQLite、文件或案件目录。

## 目录

- [使用本包](#use-this-package)
- [已提交数据、编辑与恢复](#read-only-data-and-recovery)
- [响应式布局与本地化](#responsive-layout-and-localization)
- [组合](#composition)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

打开「撰写工作台」会话视图标签页。视图列出已授权的受管案件，打开所选案件的已提交项目，列出所选项目的已提交文稿，并读取所选文稿的确切已提交正文。进入编辑后会打开带查找控件的纯文本编辑器，并显示确定性分析的章节与权项定位、防抖保存的本地恢复稿，以及新建、保存、重命名、恢复版本或恢复快照候选。采纳候选前需要明确确认，采纳后由 Host 提交并物化可读文件。历史区列出已提交版本与命名快照，版本对照可并排读取任意两个已提交版本并显示其文本是否一致。材料可按文件名或相对路径筛选。导出会新建工作区文本或 Markdown 文件，DOCX 提取则展示投影文本与可恢复问题。选择 PDF 材料后以只读预览显示其确切已提交字节。

<a id="read-only-data-and-recovery"></a>
## 已提交数据、编辑与恢复

视图使用稳定的案件、项目、文稿、材料与版本身份。切换案件、项目、文稿或材料会中止旧请求并忽略迟到响应。远程失败会映射为分别本地化的权限被拒、案件未接管、限制变化、内容等待、文稿或材料缺失、内容无法读取、大小上限、超时与服务不可用提示；每个失败区域保留重试操作，不替换其他已加载数据。未变化的请求重试会复用同一操作标识；恢复稿按文稿版本与持久化的逐文稿编辑实例隔离，使重新打开的窗口能在同一浏览器配置下恢复该版本的最新恢复稿；载入或清除恢复稿不会覆盖已提交内容，只有采纳候选才会提交。

<a id="responsive-layout-and-localization"></a>
## 响应式布局与本地化

768px 及以上宽度下三栏并排展示导航、文稿工具与材料预览，并提供可拖动或用键盘调整、且为文稿区保留可用宽度的窗格分隔条；更窄的视口通过标签条一次展示一个面板。所有文案都经 `patentWriting` 命名空间的八种随包语言输出，长标识与文稿行会自动换行且不产生横向滚动条。

-----

<a id="composition"></a>
## 组合

本包以 Cordis effect 注册字典与 `conversation.view` 条目（id `patent-writing`，order 41）。其 inject 列表依赖 `slots`、`locale`、`remote`、`remote.patentWriting` 与 `uiResponsive`。随包 Web 组合默认禁用本行；profile patch 将其 `disabled` 设为 `false` 即可在 `ui-patent-workbench` 旁挂载它。

-----

<a id="model-experience"></a>
## 模型体验

无。这个浏览器视图只为人渲染和编辑撰写工作台内容，不注册任何面向模型的内容。

#### KV Cache 影响

无；该视图从不组装或发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **纯文本编辑器** —— 编辑器直接编辑准确的 UTF-8 文稿文本，不提供富文本格式或行内修订。
- **同一版本共享恢复身份** —— 同一浏览器配置下打开同一文稿版本的多个窗口共享同一个持久化恢复稿身份；不同版本保持独立身份。
- **候选仅存在于当前视图** —— 暂存候选在当前选区内保留至采纳或放弃；Host 没有候选列表端点。
- **受上限约束的材料预览** —— PDF 材料通过 Host 字节上限读取，仅在浏览器内置 PDF 查看器中显示；没有独立 PDF 渲染器或标注层。
- **单一选中项目** —— 文稿一次只显示一个选中的项目；跨项目文稿搜索与比较不属于本视图。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

None.

</details>
