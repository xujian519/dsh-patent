---
kind: upgrade-guide
description: "The claims-spec review template now uses the formal DOCX filing layout: a separate cover page, paged application sections including embedded figures, and paragraph-style reference numerals."
---

# Adopt the formal filing layout for claims-spec review documents

English | [中文](guide.zh.md)

## Change

The `claims-spec` template rendered by `render_patent_document` now follows the formal DOCX application layout while remaining a fixed review document marked 「审阅稿·非提交件」. The cover (masthead and bibliographic table) breaks to its own page; the body runs 权利要求书, 说明书, 说明书附图, and 说明书摘要 as separate pages with centered black headings and formal body typography, and the abstract heading is 「说明书摘要」.

`draft.figureFiles` is now rendered into the 说明书附图 section with one page per figure. Readable png, jpg/jpeg, svg, webp, and gif files are embedded as data URIs; unreadable or unsupported files stay as paths and add a warning. A draft with an empty `figureFiles` array hides the section. The template example and conventions present reference numerals as a paragraph (「附图标记说明：1—杯体；2—杯盖……」) instead of a table.

## Migration

1. Update checks or styles that relied on the old abstract `<h3>摘要</h3>` heading or the `.abstract-box` border to the new `<h2>说明书摘要</h2>` heading and formal plain block.
2. Ensure `figureFiles` paths resolve against the rendering working directory so the figures embed; inspect warnings for files kept as paths.
3. Rewrite reference-numeral tables in drafts as body paragraphs, and update any template tooling that expected the combined 摘要 placement before 说明书附图.
4. Keep using `build_patent_filing` with `deliveryProfile: formal` for formal submission files; `claims-spec` output remains a review document only.

Confirm by rendering a claims-spec draft with images: the cover stands alone, the four application sections page separately, figures appear in 说明书附图, and reference numerals are paragraph text.
