---
kind: upgrade-guide
description: "具备 Inkscape 与 subprocess 时附图文字转路径默认开启；引线标号的 text 声明 font-family。"
---

# 附图文字转路径默认开启

[English](guide.md) | 中文

## 变更

`Config.figureTextToPath` 的缺省值由 `false` 改为 `true`。配置省略该字段时，附图生成工具只在本机同时具备 Inkscape 可执行文件与 subprocess 服务时接上文字转路径步骤，产出的 SVG 以轮廓路径代替 `<text>`。没有 Inkscape 的主机保留 `<text>` 并照常出图，缺一个可选工具不会让生成失败。

显式 `figureTextToPath: true` 保持原来的 fail-loud 约定：缺 Inkscape 或 subprocess 服务时返回 `setup_required` 与安装引导。显式 `false` 保留 `<text>` 并跳过该步骤。

引线标号的 `<text>` 现在还会声明 `font-family`，取部署解析出的 DOT 字体（Config.dotFont 或平台 CJK 候选字体）。不声明字体时输出与历史一致。

影响面：省略 `figureTextToPath` 且依赖 SVG 里保留 `<text>` 的部署；在装有 Inkscape 的主机上做过的逐字节比较或渲染哈希；同一主机上经 SVG 全链导出的非 SVG 产物。

## 迁移

1. 需要保留 `<text>`、不调用 Inkscape 时，显式设 `figureTextToPath: false`。
2. 希望输出不随主机变化时，装好 Inkscape 并保持字段省略，或在部署配置里固定该值。
3. 重录在「默认已把文字转成轮廓」的主机上生成的 SVG 期望字节或渲染哈希。

验收：字段省略且本机有 Inkscape 时，生成的 SVG 不含 `<text>`；`figureTextToPath: false` 时保留 `<text font-family="…">`；显式 `true` 且缺 Inkscape 时生成以 `setup_required` 失败。
