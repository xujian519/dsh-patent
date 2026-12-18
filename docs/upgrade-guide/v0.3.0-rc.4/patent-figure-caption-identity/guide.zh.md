---
kind: upgrade-guide
description: "图号按期望图号核验，隐藏、裁切、重复与改号都不放行；metadata 与 captionInImage 退为线索；文档承载图号核对位置并禁止重复绘制。"
---

# 图号身份与图序

[English](guide.md) | 中文

## 变更

图号核验现在接受期望图号与对应证据。`checkSvgCaptionEvidence` 与 `checkDeclaredCaptionEvidence` 取代了原先只看布尔值的 metadata 捷径，`svgHasCaptionEvidence(svg, options?)` 只在核验通过时返回 true。`build_patent_filing` 按图序期望「图N」，拒绝可见图号与期望不一致、重复图号、隐藏或裁切图号、非 caption 的类图号文字以及 `图1A/1B` 静默改号。`captionInImage` 只表达图号在图内的来源声明；位图与仅声明来源的图记 `not_assessed`，按 `figureCaptionGate` 提示或拒绝。`data-dsh-caption` metadata 只辅助文字转路径后的追踪：纯 metadata 没有图形证据时失败；带轮廓证据的图只有在验收绑定图号与期望一致且最终图面复核通过时才放行。

落版与拼版结果现在报告可见图号范围（页面、拼版页与逐图结果上的 `visibleCaptions` 与 `visibleFigureNumbers`；layout 输出与拼版页输出的 `visibleFigureNumbers`）。`assemble_patent_figures` 拒绝源图自带可见图号与期望图号不一致或无法唯一识别的输入；仅 metadata 不再阻止补画图号，摘要附图会剥离源图可见图号。

文档承载图号时，`readDocxDelivery` 暴露 `figureCaptions` 与 `invalidFigureCaptions`，`validateDocxFigureCaptions` 核对每段图号紧随对应附图、覆盖完整图序、没有重复，且不与图内图号重复绘制。`verify.py` 对 DOCX 说明书附图节应用同一套位置与顺序检查。新增错误码 `filing_figure_caption_invalid`、`filing_figure_caption_unverified` 与 `filing_figure_caption_duplicate`。

受影响：`svgHasCaptionEvidence` 的消费方、`build_patent_filing` 的图号提示与错误码、`assemble_patent_figures` 的输入校验与输出字段，以及 DOCX 交付读回方。

## 迁移

1. 把仅含 metadata 的图号测试夹具改为带期望「图N」的可见 `data-dsh-role="caption"` 元素，或为文字转路径轮廓补充验收绑定与最终图面复核证据。
2. 调整 `captionInImage` 调用方：它只是来源声明，位图要通过 `error` 档核验需最终图面复核或验收绑定；不要再指望它跳过 SVG 核验。
3. 在运行 `assemble_patent_figures` 之前修正源图自带的 `图1A/1B`、重复图号、隐藏/裁切图号或与位置不符的图号；审计输出时读取新的 `visibleFigureNumbers` 字段。
4. 如果模板或流水线由文档承载图号，把每个 `图N` 段落紧放在对应附图段之后，按图序各留一段，并移除同一幅图的图内可见图号或 `data-dsh-caption` metadata。
5. 在映射 `build_patent_filing` 失败的调用方处理新增错误码 `filing_figure_caption_invalid`、`filing_figure_caption_unverified` 与 `filing_figure_caption_duplicate`。
