---
kind: upgrade-guide
description: "新增 assemble_patent_figures：把未落版的图形按图号拼成提交附件页，逐幅标图号并可另出 40×60 毫米摘要附图；所有产物都不画页码。"
---

# 附图集拼版不画页码

[English](guide.md) | 中文

## 变更

`assemble_patent_figures` 是新增的模型可见工具。它按图号顺序读取图形 SVG，把 `figure-sheet-1.svg`、`figure-sheet-2.svg`……写到 `output_dir`（缺省取部署的 `figureOutputDir`，再缺省为工作目录）。每页默认放一幅；`figures_per_sheet: 2` 时纵向拼两幅。图号按目标法域写法（`图1`、`Fig. 1`、`FIG. 1`）落在各自图形正下方。

工具不画页码：没有页码文字、没有 `data-dsh-role="sheet-number"`、不做分页计数。页序只体现在文件名里。分页与连续页码由成文文档的文书页脚或提交系统承载。

输入应是未落版的图形（`target_office: "none"` 的产物、直绘图型，或 `generate_structure_figure` 的视图片段）。已带图号证据或可见图号文字的输入不会被重复标注。同一页混拼竖向与横向图形报 `invalid_tool_input`；请分页，或先把图形统一到同一方向。图形需要缩小到 25% 以下时给出提示。

`abstract_figure` 给出 1 起的图号，另写 `abstract-figure.svg`：等比缩进 40×60 毫米版心，不带图号与页码。再给 `body_font_size` 时会核算缩略后的字高，低于部署的 `figureMinCharHeightMm` 时提示。

`export_pdf: true` 经宿主 Inkscape 端口为每页导出一个 PDF，需要 Inkscape 与 subprocess 服务；两者不齐时报 `setup_required`，不会先写出半成品 PDF。

`patent-illustrator` worker 契约已列入新工具，拼装附件的 worker 不再需要流程外的步骤。

影响范围：此前手工拼装附件、或依赖成文文档承载附图页码的调用方，以及钉住制图员可用工具清单的预期输出。

## 迁移

1. 准备拼版时用 `target_office: "none"` 出图（或直接用直绘图型、结构线稿产物），把路径交给 `assemble_patent_figures`。
2. 页码留在成文文档页脚或提交系统，不要加到拼版页上。
3. 竖向与横向图形分页拼，或在拼版前把图形统一到同一方向。
4. 只在有 Inkscape 与 subprocess 服务时导出 PDF；否则交付 SVG 页。
5. 把 `assemble_patent_figures` 补进 `patent-illustrator` 等钉住工具清单的预期输出。

确认：两幅图配 `figures_per_sheet: 2` 产出一张 A4 页、两个图号且没有页码元素；`abstract_figure: 1` 写出 40×60 毫米的 `abstract-figure.svg`。
