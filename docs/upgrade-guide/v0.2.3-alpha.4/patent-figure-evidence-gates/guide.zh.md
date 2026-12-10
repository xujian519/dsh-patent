---
description: "附图构建的 prepare、strict 交付门禁与验收记录把未量测的图按未通过处理。"
kind: upgrade-guide
---

# 附图证据门禁不再放行未量测的交付

[English](guide.md) | 中文

## 变更

`build_pdir_figure_artifact` 的 `prepare` 在图型没有 PDIR 求解器、或 Graphviz 图型没有宿主布局渲染器时返回 `ready: false`，由 `issues` 指明缺少的能力。此前 `prepare` 报 `ready: true`，等 `build` 才拒绝，期间审批可能已经签出。

strict 渲染门禁（`Config.figureFailOnRenderFindings`）现在同时拒绝 `failed` 与 `not_assessed`：结构无法量测的图在 strict 下不再交付，错误文案区分「未通过」与「未能评估」。`verify_patent_figure` 写出的验收记录新增可选的 `deliveryReview` 与 `compliance` 报告；缺少这两个字段按未评估理解，工具现在会写出：交付复核按 `blocking`/`advisory` 聚合，未启用交付复核时写 `not_assessed`；形式合规在拿不到色彩、图号或摘要附图证据时写 `not_assessed` 并说明缺少什么。

`build_pdir_figure_artifact` 还在 `issues` 中附带渲染复核与端子检查的警告；`buildPdirFigureArtifact` 返回本次实际执行的 `renderCheck`。`mechanical.structure` 的重复视图名与 `system.hierarchy` 的层级环分别以 `invalid_tool_input` 与 `invalid-pdir` 失败，不再编译出同 id 视图或空树。

## 迁移

1. 在申请附图审批前先读 `prepare.ready` 与 `prepare.issues`，不要再依赖 `build` 去拒绝 `prepare` 已接受的图型。
2. 开启 strict 门禁的部署：补齐体例与几何让渲染复核能量测，或有意识地关闭该门禁；`not_assessed` 输入现在会失败。
3. 验收记录的读取方把缺失的 `deliveryReview`/`compliance` 当未评估；重新运行 `verify_patent_figure` 可写入两份报告。
4. 构建前改掉重复的视图名，并打破层级环。
