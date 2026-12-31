---
description: "Markdown to DOCX rendering and DOCX to text projection over Node's standard library only: six heading levels, paragraphs, unordered lists, tables, fenced code blocks, and inline bold and code, with recoverable parse failures returned as structured problems."
kind: "package-reference"
---

# @deepseek-ai/dsh-docx-kit

English | [中文](README.zh.md)

## Summary

`@deepseek-ai/dsh-docx-kit` renders Markdown into a DOCX package and projects a DOCX package back to visible text. `renderDocx` accepts six heading levels, paragraphs, list items, pipe tables, code fences, and inline bold and code spans; `extractDocxText` returns visible body, header, footer, and referenced note text with heading levels, resolving namespaces, accepted revisions, hidden runs, symbols, Office Math, table grids, numbering, and supported altChunk content under caller read budgets. Both directions use ZIP and XML readers over `node:zlib`, reporting malformed input as `problems`; the package registers nothing into a Cordis composition.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### When to use it

[`@deepseek-ai/dsh-doc-template`](../doc-template/README.md) consumes it to render DOCX, and [`@deepseek-ai/dsh-document-deliver`](../document-deliver/README.md) consumes it to extract DOCX text. It is the TypeScript rewrite of the author's Go DOCX renderer and reader, and a consumer reaches for it when it must produce DOCX bytes or read DOCX text without an Office library and without an external process.

### Entry point

```ts
import { extractDocxText, renderDocx } from '@deepseek-ai/dsh-docx-kit'

const bytes = renderDocx('# 标题\n\n正文**加粗**', { title: '交付件' })
const { text, problems } = extractDocxText(bytes, { maxArchiveEntries: 10_000, maxUncompressedBytes: 64 * 1024 * 1024 })
```

`renderDocx` returns the package bytes and throws only for a part name that cannot be stored. `extractDocxText` always returns: `text` holds every projected line joined by a blank line, `sections` lists the same lines with their heading levels, and `problems` names every archive or part failure, from `not-a-zip` through `too-large`, `malformed-xml`, `invalid-encoding`, `invalid-reference`, `invalid-structure`, `unsupported-content`, and `no-text`. The optional third argument `{ includeHidden: true }` includes runs formatted as hidden (`w:vanish`); the default is the visible view.

The read budgets are a required argument rather than a default: one deflate stream can expand a small file thousands of times, so a reader that bounds nothing turns a bounded input into an arbitrary allocation. An archive over either budget is reported as `too-large` and left out, never truncated.

`renderDocx` drops characters XML 1.0 forbids — the C0 controls other than tab, line feed, and carriage return, plus U+FFFE and U+FFFF — and escapes the five predefined entities. A run whose text contains Han, kana, or Hangul names `Noto Sans CJK SC` as `w:eastAsia`. A part whose name is not exactly `word/document.xml` is not the document body. The XML scanner's reader side reports malformed attribute syntax, duplicate attributes, unclosed quotes, and numeric character references outside XML 1.0 as `malformed-xml`, while allowing a quoted `>` inside an attribute value.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

Both directions share the ZIP container and the XML scanner, so each line of the table below is reachable from either entry point.

| Module | Responsibility |
| --- | --- |
| `src/types.ts` | The shared vocabulary: the block model, the text projection, the problem codes, and the part names. |
| `src/xml.ts` | The XML scanner, the element tree, and entity escaping and decoding. |
| `src/zip.ts` | The ZIP reader and writer over `node:zlib`, with CRC-32 checksums, per-entry problems, and the caller's read budgets. |
| `src/markdown.ts` | `parseMarkdown` and `parseInline`: source lines to the block model. |
| `src/ooxml.ts` | The `word/document.xml` fragments and the two package parts. |
| `src/docx-write.ts` | `renderDocx`: the block model to fragments to a complete package. |
| `src/docx-read.ts` | `extractDocxText`: a package to lines, sections, and problems. |
| `src/docx-xml.ts` | Namespace constants, strict part parsing, and Markup Compatibility branch selection. |
| `src/docx-styles.ts` | Style chains for hidden-run inheritance and paragraph numbering. |
| `src/docx-numbering.ts` | Numbering definitions, counters, overrides, and prefix rendering. |
| `src/docx-relationships.ts` | OPC relationship parsing and package target resolution. |
| `src/docx-symbols.ts` | Symbol and Wingdings glyph mapping for `w:sym`. |
| `src/docx-math.ts` | Iterative Office Math linearization. |
| `src/docx-altchunk.ts` | Visible-text extraction for altChunk HTML, RTF, and plain text. |

The projection rules of the read direction are stated in full on the module JSDoc of `src/docx-read.ts`: a paragraph becomes one line of visible run content, a heading line carries a `#` prefix per level, a table row maps cells onto grid columns with ` | ` separators, numbered paragraphs carry their rendered prefix, and header, body, referenced notes, and footer project in that order behind their label lines (`[页眉]`, `[脚注]`, `[尾注]`, `[页脚]`).

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Document group](../README.md) — the sibling packages of this group.
- [Office conversion](../../../docs/subsystems/office-kit.md) — the Host-side conversion path for Office files.
- [Package groups](../../README.md) — what each group owns.

-----

<a id="model-experience"></a>
## Model Experience

### Consumer-rendered document text

#### What the model sees

The package registers no prompt section, tool schema, or session event. A consumer that exposes either direction owns the model-visible text, whether that is a rendered `.docx` path or the `extractDocxText` projection, and this package contributes the text plus the `problems` a consumer can report.

#### Token effect

None by itself: the library adds no definition, prompt section, or result text to a request. Only a consuming tool's own schema and result carry tokens.

#### KV Cache effect

None: the package sends nothing to a provider and mutates no request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The Markdown subset is deliberately narrow** — ordered lists, block quotes, thematic breaks, links, and images are not recognized: their lines stay paragraph text, so a document using them renders without those structures instead of failing.
- **A pipe table splits on unescaped pipes** — `\|` is a literal pipe inside a cell. Only the delimiter row immediately after the header is dropped; a later row of hyphens stays data.
- **Fenced code keeps its text, not its fence** — a fenced block's lines are rendered verbatim as monospace paragraphs, so `#`, `|`, and `**` inside a sample stay text; the info string and the fence markers themselves are not rendered, and the text projection does not restore them.
- **The text projection is not a Markdown round trip** — bold and code are run properties rather than text, so their markers are not restored; a list item projects as its bullet character, and table rows project as separate lines separated by a blank line, which a re-render reads as one single-row table per row.
- **Heading levels come from two properties** — `w:pStyle` naming `HeadingN` or the localized numeric form, otherwise an inline `w:outlineLvl` counting from zero; a paragraph carrying neither is a body paragraph, and a style that names a level wins over an outline level.
- **XML parts are strictly UTF-8** — invalid bytes report `invalid-encoding`; ZIP names declaring the UTF-8 flag are decoded strictly and legacy names use CP437, while a UTF-16 document part is rejected.
- **ZIP64 archives report `unsupported-archive`** — entry data and archives beyond the 32-bit size and offset fields are out of scope.
- **The read budgets bound memory, not the work** — an archive that fits its budgets is still inflated synchronously, so the caller's process blocks for the duration and no cancellation reaches it.
- **A table nested in a cell contributes only text** — its paragraphs join the cell text, so its row and cell separators are not projected.
- **Headers and footers are selected by name prefix** — any `word/header*.xml` or `word/footer*.xml` part is projected in archive order, including a part such as `word/headerStyles.xml`.
- **Comments, images, fields, and custom footnote marks are not projected** — referenced footnotes and endnotes use sequential first-reference numbering; accepted-revision view excludes deleted and moved-from content, and `w:vanish` hidden runs are excluded by default.
- **Symbol mapping is a fixed table** — common Symbol and Wingdings glyphs map to Unicode; other fonts or codes report `unsupported-content` instead of disappearing silently.
- **Office Math uses linear text** — OMML fractions, scripts, radicals, delimiters, n-ary operators, functions, limits, and matrices become readable linear notation; complex structures degrade to child text.
- **altChunk supports HTML, RTF, and plain text** — unsupported embedded formats, external targets, and broken relationships report problems; embedded content is never executed or fetched.
- **Markup Compatibility understands core WordprocessingML and Math** — `mc:Choice` requiring unsupported extension namespaces falls back to `mc:Fallback`; a missing usable branch is skipped.
- **The consuming plugins own file paths and authorization** — [`@deepseek-ai/dsh-doc-template`](../doc-template/README.md) passes a byte limit and owns the output path; [`@deepseek-ai/dsh-document-deliver`](../document-deliver/README.md) passes read budgets and owns the extracted text.

<a id="dev-note"></a>
### Dev Note

The package is a rewrite of two files of the MIT-licensed Go project Mady: `domains/doctmpl/renderer_docx.go` for the write direction and `knowledge/fileindex/reader_docx.go` for the read direction. The deliberate differences are recorded in the module JSDoc of the modules they touch: the writer emits sizes in the local file header instead of a data descriptor and uses a fixed DOS timestamp, so equal input bytes produce equal output, and the reader reports structured problems where the Go reader returned empty text and a `Confidence` field.
