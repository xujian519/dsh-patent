---
kind: upgrade-guide
description: "PDIR-G 版本 2 记录类型化的填充、线型、可见性与文字锚点/方向；历史几何保持可读且不补默认样式，新构建使用引擎版本 2。"
---

# PDIR-G 记录类型化呈现属性

[English](guide.md) | 中文

## 变更

此前 PDIR-G 只保留形状、归属、角色与体例指针，由它序列化出的 SVG 总把非文字图元画成空心、实线，文字不带锚点或旋转，Graphviz 轮廓也会丢失填充与线型；持久化的几何正文无法区分样式变化与几何变化。

现在 `solveFigure` 写出 PDIR-G `version: 2`，每个非 `raw` 图元带 `fill`、`lineStyle` 与 `visibility`，文字图元另带 `textAnchor` 与 `textDirection`，`raw` 片段只带可见性。直绘与 Graphviz 提供方从同一份布局属性推导这些字段，锚点遮挡也使用同一份填充与可见性依据。`renderPdirGeometry` 序列化实心/空心填充、实线/虚线/点线/点划线/不描边、文字锚点与竖排旋转，并跳过隐藏图元。缺版本或版本 1 的几何仍可读取，字段保持缺省且不写回默认值；正式构建把 `PDIR_ARTIFACT_ENGINE_VERSION = '2'` 记录为引擎与规则版本。受影响：解析或生成 `geometryContent`/`PdirGeometry`、比较几何或制品摘要、以及锁定引擎或规则版本的消费方。

## 迁移

1. 更新 `PdirGeometry` 或 `geometryContent` 的读写方以接受版本 1 或 2；字段存在时读取 `fill`、`lineStyle`、`visibility`、`textAnchor` 与 `textDirection`，历史记录保持缺省。
2. 需要记录样式时用 `build_pdir_figure_artifact` 重建正式制品；旧制品仍可读取，旧语义与交付审批仍绑定旧摘要。
3. 把新构建中锁定 `engine.version`、`digests.ruleVersion` 或工作台 `ruleSource.version` 的期望更新为 `2`。
4. 重新解析一份旧几何文件确认字段保持缺省，再构建一张图，确认 `geometry.json` 带 `version: 2`，且渲染的 SVG 保留实心/空心、虚线、文字锚点与旋转属性。
