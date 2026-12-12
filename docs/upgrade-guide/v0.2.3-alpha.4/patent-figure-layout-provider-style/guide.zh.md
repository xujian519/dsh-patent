---
description: "已发布的附图布局请求新增必填的解析后体例字段。"
kind: upgrade-guide
---

# 附图布局提供方接收解析后的体例

[English](guide.md) | 中文

## 变更

`FigureLayoutRequest` 新增必填字段 `style: ResolvedStyle`。`FigureLayoutProvider.layout(request)` 调用现在会收到解析后的附图体例，提供方应从 `request.style.style` 读取线宽、字号、剖面线与引线放置，而不是渲染模块常量。该类型仍从 `@deepseek-ai/dsh-patent-tools/figure` 导出；新代码应从 `@deepseek-ai/dsh-patent-tools/figure/engine` 导入。

受影响的库消费方包括：自行构造 `FigureLayoutRequest`、实现 `FigureLayoutProvider`，或用自建请求调用 `solveFigure` 的代码。`solveGraphvizFigure` 的 `style` 参数仍可省略，省略时解析内置基线。

## 迁移

1. 为每个自建的 `FigureLayoutRequest` 补上 `style`。没有所级或案级文件时用 `resolveDrawingStyle({ office, typeId })`。
2. 把提供方里的线宽、字号、剖面线与引线常量改为从 `request.style.style` 读取。
3. 重跑 TypeScript 构建。编译器会逐处报出缺失的 `style` 字段；忽略该字段的提供方仍可编译，并保持原有几何。
