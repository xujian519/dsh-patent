---
kind: upgrade-guide
description: "直绘图型带 `view_name` 时会在绘图区上方画出该视图名，SVG 因此变高，也可能变宽。"
---

# `view_name` 画在绘图区上方

[English](guide.md) | 中文

## 变更

`generate_patent_figure` 原先只把 `view_name` 用于 SVG 文档标题和附图说明句。直绘图型——剖视图、电路布局、结构化视图——现在还在绘图区上方居中画一行视图名，带 `data-dsh-role="view-name"`。

图幅随这行表头增长：高度加一个字高加半个字高的间距，视图名比图形宽时宽度也增加。图形本身不变，只向下居中平移。空白的 `view_name` 仍然不加图内文字。

影响范围：传入 `view_name` 并比对生成 SVG、版面填充率或图元落点位置的一方。

## 迁移

1. 重新录制带 `view_name` 的预期 SVG：新输出含 `view-name` 文本节点，并用 `<g transform>` 把原主体下移右移。
2. 需要保持原来图内无字的图形，省略 `view_name` 或传空白字符串；文档标题回落到图型名。
3. 交付复核不用改：必需词语与墨迹范围检查已豁免 `view-name` 文本。

确认：`view_name: "A-A"` 生成的剖视图在绘图区上方含一个 `<text … data-dsh-role="view-name">A-A</text>`；同一调用不传 `view_name` 则不出现该节点。
