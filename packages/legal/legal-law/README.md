---
description: "Shipped Chinese legal-law index for the DeepSeek Harness: law-article reference parsing, a per-law index recording each entry's source and verification date, citation verification that never silently passes an unverified article, and the legal_law_verify tool."
kind: "package-reference"
---

# @deepseek-ai/dsh-legal-law

English | [中文](README.zh.md)

## Summary

Shipped Chinese legal-law index for the DeepSeek Harness: law-article reference parsing, a per-law index recording each entry's source and verification date, citation verification that never silently passes an unverified article, and the legal_law_verify tool.

## Table of Contents

- [Why it exists](#why-it-exists)
- [Shipped index](#shipped-index)
- [Citation decision](#citation-decision)
- [Tool](#tool)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="why-it-exists"></a>
## Why it exists

A legal conclusion that cites 《民法典》第 143 条 is only as good as the text behind that number. The index ships with the deployment so the citation can be checked offline: the reference is parsed, the article is looked up, and the decision distinguishes an article that exists from one that does not, and a transcribed article from one nobody has verified. The reference parser, the entry reader, and the proposition test share their mechanics with `@deepseek-ai/dsh-patent-law` through `@deepseek-ai/dsh-law-core` and `@deepseek-ai/dsh-index-asset`; this package owns the legal-domain grammar, assets, and messages.

<a id="shipped-index"></a>
## Shipped index

Each law is one YAML file under `assets/legal-law`, and `manifest.json` lists every one as `[law, document, file]`. A file declares `law`, `document`, `revision`, `maxArticle`, `maxVerifiedOn`, `maxSource`, and an `articles` list; each entry carries `article`, optional `amendment` (the correction-article ordinal, so `第 133 条之一` has article 133 and amendment 1), optional `paragraphs`, `topics`, `text`, `sourceDoc`, and `verifiedOn`. The transcription record is all-or-nothing: a `text` requires a `sourceDoc` and a `verifiedOn`, and a source without text is a load error, so a hand-edited index cannot create the fail-open state the verifier avoids. The law root and every article entry are closed schemas: an unknown or misspelled key fails the load with its field path (`paragraph` for `paragraphs`, for example), and an entry whose `text` is transcribed must record `paragraphs`, the 1..N paragraph numbers its own text breaks into.

Plugin load checks that the directory is readable, non-empty, and carries a regular-file manifest, and fails the deployment otherwise. A file whose `maxArticle` falls below an indexed article, or whose `maxVerifiedOn` predates an entry's `verifiedOn`, is rejected as well, so the header and the body cannot describe two different versions of the index. The manifest parser rejects duplicate law names or files and any duplicate formal title or normalized alias (after NFKC, trim, case folding, and removing a trailing parenthetical annotation), so two laws cannot share a full-name citation. The first verification reads the manifest through `createLegalLawIndex().loadNames`, which teaches that index's own reference parser every law name and document title, and then parses only the laws the citations name; each law is cached, and a failed read leaves the next call free to retry. Each `createLegalLawIndex` instance owns an isolated parser, so loading another index cannot reset names, aliases, or compiled patterns of an earlier instance, and a verification tool uses the parser bound to its own index. Both steps take an `AbortSignal`; an abort ends that caller's wait and leaves a read shared with another caller running, and an abort that arrives during any event-loop yield, including after the last file, prevents the load from committing names. `loadLegalLawBaselinesAsync` remains for callers that need the whole corpus and yields the event loop between files; `loadLegalLawBaselines` is its synchronous variant; file-read failures wrap the underlying filesystem error in `LegalLawBaselineError` with its cause for both whole-corpus loaders and on-demand manifest reads; `parseLegalLawBaseline` parses one file; `findLegalArticle` looks up one article, optionally by its amendment ordinal. The whole-corpus loaders publish names and aliases to the process-wide parser used by `parseLegalLawReference` and the module-level helpers; a subsequent whole-corpus load replaces the previous names, and `legalLawNames` snapshots that process-wide set, while per-index instances keep their own name tables. A `baselineDir` override replaces the packaged directory, so it must carry `manifest.json` next to its YAML files.

<a id="citation-decision"></a>
## Citation decision

`parseLegalLawReference` parses one reference standing alone, `extractLegalLawReferences` extracts every reference in a text, `formatLegalLawReference` renders the formal form, and `scanUnrecognizedLegalCitations` lists citation-like fragments the parser could not resolve. Continuations include `第 143 条、第 144 条`, `第 2 款、第 3 款`, and multi-character coordinators such as `第 143 条或者第 144 条、第 145 条`; complete ranges such as `第 143 条至第 145 条`, `第 143—145 条`, and `第 143~145 条` expand to every article, and compressed lists such as `第 143、144 条`, `第 143、144、145 条`, or `第 143 和 144 条` expand to the same article identities. A citation's right edge must end at a lexical boundary: an ASCII letter, digit, underscore, decimal digit chain, or malformed narrowing token rejects the whole citation rather than truncating it to a broader article, and a malformed continuation is rejected without hiding the preceding valid reference. A dangling, descending, or overlong range and a malformed or unterminated compressed list fall through to the unrecognized scan. A correction article written as `第 133 条之一` is a separate reference with an `amendment` ordinal; it resolves only to an entry carrying that ordinal, and formatting renders the suffix (`《刑法》第一百三十三条之一`). A dangling or structurally interrupted `之` suffix (for example `第 133 条之` or `第 133 条之第 2 款`) never folds into the base article; it is left to `scanUnrecognizedLegalCitations`, while a possessive phrase such as `第 133 条之规定` still resolves to the base article. A fourth-level `第 X 目` reference is parsed into `subitem` and preserved in references, findings, and formatted output; because the index does not transcribe 目 metadata, a subitem citation reports `unverified` and never validates the broader article or item. `scanUnrecognizedLegalCitationsSummary` returns the capped display items beside the distinct-token and occurrence totals, and the verification report prints those totals instead of treating the capped length as the text's occurrence count. `verifyLegalCitation` decides one reference as `valid`, `mismatch`, `unmatched`, `out-of-range`, `not-indexed`, or `unverified`; a proposition is matched by topic keywords and by weighted character-pair overlap against the enrolled texts. Another article becomes the proposition's home on its transcribed text, or on a topic that names a substantial part of the proposition or whose article text is at least twice as close as the cited article's, and a mismatch reason names that article and quotes the evidence; a topic word that merely appears inside a longer proposition cannot accuse a correct citation. Topic and proposition comparison folds Unicode compatibility widths and Latin case, so a full-width `ＰＣＴ` matches an ASCII `PCT` topic. A `supportThreshold` must be a finite number in `[0.0001, 1]`; `verifyLegalCitation`, `verifyLegalCitations`, and `decideArticleCitation` reject other values with `RangeError`, and tool construction rejects them with `LegalLawVerifyToolError` code `invalid_support_threshold`. Give each citation its own proposition in the cited text's wording: an overview-style paraphrase or one compound sentence shared by several citations is reported as `unmatched`. `resolveLegalCitationPolicy` maps a decision through the deployment's policy set, and `renderLegalCitationRows` renders the decision table the tool returns, escaping pipes, backslashes, and line breaks inside cells so dynamic reasons cannot split a row. The shipped default blocks `not-indexed` and `unverified`, and the patent-law default warns on those two. The law-core fixture `CONFORMANCE_POLICIES` records both defaults.

<a id="tool"></a>
## Tool

`legal_law_verify` accepts optional `text` (whose citations are extracted), optional `references` (exact references), and optional `proposition` (what the citations support); at least one of `text` or `references` is required, and a blank `text` without references is an input error. The result carries the findings, a `blocked` flag, per-decision counts, the `unrecognized` display list, and `unrecognizedSummary` with distinct and occurrence totals plus truncation state.

<a id="model-experience"></a>
## Model Experience

### legal_law_verify tool

#### What the model sees

One registered tool named `legal_law_verify` with the `text`, `references`, and `proposition` parameters above; input that names neither text nor references is an error rather than an empty check. Each finding carries the raw reference, law, article, optional amendment ordinal, paragraph, item, or subitem, decision, policy, and reason; the result also carries `blocked`, decision counts, `unrecognized`, and `unrecognizedSummary`. The tool description states the six decisions, that an unverified article is never reported as checked, and that a reference which is not exactly one reference is an input error.

#### Token effect

Fixed definition cost on every request while the tool is enabled; each result is one short table plus notes, resent only until compaction.

#### KV Cache effect

Append-only; newly visible result prose follows the reusable request prefix and does not invalidate existing KV-cache entries.

## Known Limitations and Deferred Work

- **Only seventeen core statutes are transcribed.** 民法典, 刑法, 公司法, 劳动法, 劳动合同法, 民事诉讼法, 刑事诉讼法, 行政诉讼法, 专利法, 商标法, 著作权法, 反不正当竞争法, 个人信息保护法, 行政处罚法, 行政许可法, 行政复议法, and 仲裁法 carry article text, the source file it was copied from, and a transcription date. Every other generated file still carries `text: null`, so a citation to it returns `unverified`. A transcription date records a mechanical copy from that source, not that a qualified person read the text back. The default policy blocks `unverified` and `not-indexed` citations; a deployment with a narrower corpus relaxes that through `Config`.
- **Coverage is a generated corpus, not a reviewed outline.** `assets/legal-law` holds thousands of per-law files whose topics were derived automatically; a law or article the generator missed reports `not-indexed` even though the provision exists. One known source gap affects the transcribed set: the corpus omits 刑事诉讼法 article 128. Correction articles written as `第 N 条之一` are separate entries carrying their `amendment` ordinal (53 in 刑法), not folded into the base article. An `unverified` or `not-indexed` result therefore says what this index holds, not what Chinese law contains.
- **Proposition matching is lexical.** Topic keywords and weighted character pairs compare characters only; a proposition reworded around synonyms is reported as `unmatched` and must be read by a person, and boilerplate shared across many articles lowers but does not remove a false match. A paraphrase that only shares a subject word with the cited article does not become a mismatch: only transcribed text, or a topic naming a substantial part of the proposition, can name another article as its home. One citation should carry one proposition in the article's own wording.
- **款, 项, and 目 narrowing is fail-closed.** Every transcribed article records its `paragraphs` list, derived from its own paragraph breaks (a leaked markdown or chapter heading is not a paragraph). A citation to a 款 outside that list is `mismatch`; a citation whose entry lacks `paragraphs` or whose metadata does not line up with the text's paragraph breaks is `unverified` rather than falling back to the whole article. A citation to a 项 is narrowed only when its paragraph text carries a matching item marker (`（一）…`, or `1.` at the start of a line); an item marker that cannot be parsed or an item with no structure to locate is `unverified`, and an item absent from a paragraph that does carry items is `mismatch`; an item number repeated across paragraphs requires a 款 number and is `unverified`. Inline item markers are read after punctuation, so a cross-reference such as `第（四）项` inside a sentence is not an item marker. A `第 X 目` subitem is parsed and rendered but reported `unverified` because the index does not record 目 structure; it never falls back to a broader article or item.
- **An unresolved fragment is a warning, not a block.** `unrecognized` lists fragments that were not checked and does not set `blocked` by itself, while `unrecognizedSummary` reports distinct and occurrence totals with the display list capped at ten. Malformed suffixes, continuations, ranges, and compressed lists are reported there rather than truncated into broader citations. A 款 or 项 the parser cannot read (`第十十款`, `第十十项`, `第（十十）项`) rejects the whole citation: `text` lists the fragments here, and `references` returns an input error instead. A fragment is dropped from the list only when its span lies inside a resolved citation.
- **Baseline correctness is content-owned.** No runtime observation can prove that an article's text is the current official text; only a recorded source and date can, and the gate checks references and index membership, not legal correctness.

### Dev Note

None.
