---
kind: upgrade-guide
description: "受控专利申请文件草案与 validate_specification 现在拒绝正文中的 LaTeX、Markdown 与 HTML 原始标记。"
---

# 专利申请文件草案拒绝公式原始标记

[English](guide.md) | 中文

## 变更

`validateSpecDraft` 现在拒绝 `claims`、`abstract`、说明书块文本与 `meta.title` 中的 LaTeX（`$…$`、`$$…$$`、`\(…\)`、`\frac`、`_`/`^` 上下标写法）、Markdown（`**`、反引号、`~~`、`#` 标题）与 HTML 标签。`validate_specification` 以阻断的 `raw_markup` error 报告同一组检查；其说明书正文输入是 Markdown，仍放行 Markdown 语法，但权利要求书、摘要与发明名称拒绝 Markdown 标记。此前带这些标记也能通过的草案（例如 `T_i`、`Q10^((T_i−T_ref)/10)`、`$E=\sum_i x_i$`）现在会在渲染或成文前校验失败，报错消息给出命中的原始片段。此前 HTML 审阅稿与 DOCX 申请文件都会把这些原始标记逐字写入正文。

## 迁移

1. 把受控草案（`claims`、`abstract`、说明书段落/列表项/表格单元格、`meta.title`）中的公式改写为纯文本：用 Unicode 符号（`Σ`、`Δ`、`×`、`≤`、`₀`、`ᵢ`、`²`）与普通文字，例如 `R=R₀−E` 或「第i次观测的温度Ti」；删除 `$…$`、反斜杠命令、`_`/`^` 上下标、Markdown 标记与 HTML 标签。
2. 用 `save_patent_filing_draft` 把修正后的草案保存为新版本（或直接传给 `render_patent_document` / `build_patent_filing`），然后在成文前对修正后的草案重新运行 `validate_specification`、`rule_check` 与 `law_verify`。
3. 确认 `validateSpecDraft` 通过且 `validate_specification` 不再报告 `raw_markup` 违规；重新生成的 HTML/DOCX 正文应包含符号而不含原始标记。
