---
kind: upgrade-guide
description: "申请文件草案声明专利类型，build_patent_filing 拒绝实用新型的位图/照片附图。"
---

# 实用新型附图不得使用照片

[English](guide.md) | 中文

## 变更

`SpecDraft` 增加可选字段 `patentType`（`invention` 或 `utility_model`）。claims-spec 草案 schema 接受它，两个文档通道读同一字段；省略时行为与之前一致。

`build_patent_filing` 在栅格化之前检查专利类型。实用新型只要含 `.png`、`.jpg` 或 `.jpeg` 附图就以 `filing_utility_model_photo` 拒绝，因为《专利审查指南》第一部分第二章 7.3(1) 要求实用新型附图表示产品的形状、构造。发明申请、或未声明 `patentType` 的草案，遇位图只给提示。

受影响：目前在实用新型申请里直接送位图或照片的调用方。未声明 `patentType` 的草案仍可成文，但会带一条「无法判断照片例外」的提示。

## 迁移

1. 实用新型申请在草案里写 `patentType: 'utility_model'`。
2. 成文前把位图/照片换成线稿（`generate_patent_figure` 或 `generate_structure_figure` 的产物）；成文门禁在 Chrome 栅格化之前就会拒绝。
3. 确实需要位图的发明申请写 `patentType: 'invention'`，让结果记录该例外已经过判断。
4. 确认：实用新型草案带 PNG 附图时以 `filing_utility_model_photo` 失败；同一草案换成 SVG 线稿后成文通过。
