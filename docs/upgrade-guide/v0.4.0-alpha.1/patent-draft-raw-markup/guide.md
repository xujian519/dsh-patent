---
kind: upgrade-guide
description: "Controlled patent drafts and validate_specification now reject raw LaTeX, Markdown, and HTML markup in filing text."
---

# Patent filing drafts reject raw formula markup

English | [中文](guide.zh.md)

## Change

`validateSpecDraft` now rejects LaTeX (`$…$`, `$$…$$`, `\(…\)`, `\frac`, `_`/`^` script notation), Markdown (`**`, backticks, `~~`, `#` headings), and HTML tags in `claims`, `abstract`, specification block text and `meta.title`. `validate_specification` reports the same checks as the blocking `raw_markup` error; its Markdown specification input still allows Markdown syntax, while claims, abstract and title reject it. A draft that previously passed with these markers (for example `T_i`, `Q10^((T_i−T_ref)/10)`, `$E=\sum_i x_i$`) now fails validation before rendering or building, with a message naming the matched fragment. Both HTML review renders and DOCX filing builds previously wrote the raw markers verbatim into the body.

## Migration

1. Rewrite formulas in the controlled draft (`claims`, `abstract`, section paragraphs/list items/table cells, `meta.title`) as plain text: use Unicode symbols (`Σ`, `Δ`, `×`, `≤`, `₀`, `ᵢ`, `²`) and ordinary words, for example `R=R₀−E` or `第i次观测的温度Ti`; remove `$…$`, backslash commands, `_`/`^` subscripts, Markdown markers, and HTML tags.
2. Save the corrected draft as a new revision with `save_patent_filing_draft` (or pass it to `render_patent_document` / `build_patent_filing`), then re-run `validate_specification`, `rule_check`, and `law_verify` over the corrected draft before building.
3. Confirm `validateSpecDraft` succeeds and `validate_specification` reports no `raw_markup` violation; the rebuilt HTML/DOCX must contain the symbols in the body without the raw markup.
