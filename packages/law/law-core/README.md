---
description: "Statute-citation machinery shared by the legal and patent domains: citation text normalization, reference extraction, proposition-overlap scoring, the per-article citation decision, and the citation-verify tool scaffolding."
kind: "package-reference"
---

# @deepseek-ai/dsh-law-core

English | [中文](README.zh.md)

## Summary

Statute-citation machinery shared by the legal and patent domains: citation text normalization, reference extraction, proposition-overlap scoring, the per-article citation decision, and the citation-verify tool scaffolding.

## Table of Contents

- [Why it exists](#why-it-exists)
- [Citation text](#citation-text)
- [Reference extraction](#reference-extraction)
- [Proposition overlap](#proposition-overlap)
- [Article decision](#article-decision)
- [Tool scaffolding](#tool-scaffolding)
- [Consumers](#consumers)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="why-it-exists"></a>
## Why it exists

A legal-domain citation of 《民法典》第 143 条 and a patent-domain citation of 《专利法》第 26 条 run through the same decision rule: look the article up, distinguish an article that exists from one that does not and a transcribed article from an unverified one, then test whether the entry carries the proposition. When that rule lived in the patent domain's core library, the legal domain inherited a dependency on patent naming and patent release mechanics, and every rule change risked drifting between the two domains. This package is the domain-neutral home: the rule lives here exactly once, and each domain keeps only its own reference grammar, indexes, tool names, and messages.

<a id="citation-text"></a>
## Citation text

`normalizeCitationText`, `stripBookMarks`, `trimPunctuation`, `compactCitation`, and `narrowed` normalize a cited string before parsing; `ARTICLE_NUMBER_SOURCE` is the numeral token grammar both domains use for citations, continuations, and unrecognized scans; `parseCnNumber` reads a Chinese numeral (`一百一十二` → `112`, accepting `〇` and `千`, returning null for a malformed numeral such as `一百零十` or `十零`) and `formatCnNumber`/`formatCitationNumber`/`formatArticleCitation` render the canonical forms a finding prints, including a correction-article suffix such as `第一百三十三条之一` and a fourth-level 目 suffix; `articleReferenceIdentity` is the dedupe key one cited article carries per law, distinguishing a base article from each of its amendments and each 目. `narrowed` returns null when a named 款, 项, or 目 is not a positive integer, so the caller rejects the citation instead of dropping the field.

<a id="reference-extraction"></a>
## Reference extraction

`readArticleContinuations` reads continuation lines (`第九十九条至一百零一条`) and coordinated continuations into per-article references, including multi-character coordinators and 目 narrowing; `collectReferences` runs a domain grammar over a text and returns the resolved references plus the unresolved candidates; `collectReferenceCandidates`, `expandReferenceCandidates`, and `readStatuteArticleCandidates` expose the exact occurrence spans and range/list expansion a scanner needs; `readStatuteArticleCandidate` parses one bare `第N条…` mention for the unrecognized-reference scan. `statute-grammar.ts` exports the shared article suffix, range and list connectors, right boundary, malformed-tail detector, and unrecognized token source that both domains build their grammars from. `scanUnrecognizedReferenceSummary` returns a capped display list beside distinct-token and occurrence totals; `scanUnrecognizedReferenceCandidates` maps retained candidates to exact recognized spans before that scan; `scanUnrecognizedReferences` returns the display list alone, dropping fragments only when each lies inside an exact recognized span. `StatuteGroups` is the named-group shape a statute citation pattern captures, including the law name; `dedupeReferenceCandidates(expanded, identity)` returns the unique references of expanded candidates in first-occurrence order.

<a id="proposition-overlap"></a>
## Proposition overlap

`textOverlap` scores the share of a proposition's weighted character pairs an entry's transcribed text carries, and `topicOverlap` matches a proposition against an entry's topic keywords; both signals are deliberately lexical, so a reworded proposition reports as undecided rather than as a contradiction. Topic containment folds Unicode compatibility widths and Latin case through `normalizeTopic` and ignores whitespace and punctuation, so a full-width `ＰＣＴ` proposition matches an ASCII `PCT` topic. The article decision excludes a law's own name from topic matching: it names every article of that law and supports none of them. Topic support is lenient toward the cited entry and strict toward a competing home: `findCompetingEntries` counts an entry's transcribed text, or a topic that names a substantial part of the proposition or whose entry's text is at least twice as close as the cited entry's; a shared subject word inside a longer claim is not enough by itself. `createOverlapIndex` builds the per-baseline frequencies once, and `PROPOSITION_SUPPORT_DEFAULT` is the default support threshold.

<a id="article-decision"></a>
## Article decision

`decideArticleCitation` resolves one citation against a law's baseline to `valid`, `mismatch`, `unmatched`, `out-of-range`, `not-indexed`, or `unverified`, with a reason line in the model's language; `articleCitationFocus` narrows a citation naming a 款 or 项 to that text: a cited 款 must be listed in `paragraphs` as 1..N and line up with the text's paragraph spans, and a cited 项 must match an item marker (`（一）…` or `1.` at line start, or `（一）…` after punctuation inside a paragraph); a citation to a 目 is parsed and reported `unverified` because the index records no 目 structure, and no narrow citation falls back to the whole article; a citation whose 款 or 项 cannot be located is `unverified` or `mismatch`; `articleParagraphNumbers` reports the paragraph numbers the same split yields so generators can record `paragraphs`; `articleComparableEntries`, `findCompetingEntries`, `PropositionCarrier`, `supportMismatchReason`, `transcribedText`, `truncateProposition`, and `formatPercent` are the helpers a domain verify path assembles around it. `truncateProposition` counts grapheme clusters so surrogate pairs and combining marks stay whole; `formatPercent` rejects non-finite or out-of-range values; `resolveSupportThreshold` validates a caller's support threshold against `SUPPORT_THRESHOLD_MIN` and `SUPPORT_THRESHOLD_MAX` and throws `RangeError` outside that range. A mismatch reason names the carrying entries and quotes the text or topic that carries the proposition.

<a id="tool-scaffolding"></a>
## Tool scaffolding

`citationVerifyToolOptions`, `citationVerifyParameters`, `citationVerifyExecute`, `citationVerifyOutputSchema`, `citationVerifyRender`, `citationVerifyReport`, `citationReportLines`, `citationFindingSchema`, `citationInputProblem`, `CITATION_FINDING_DECISION_PROPERTIES`, and `CITATION_REPORT_PROPERTIES` build the framework-shaped pieces of a citation-verify tool as plain values. `citationVerifyReport`, `citationVerifyOutputSchema`, and `citationVerifyRender` carry `unrecognizedSummary` beside the capped list, and `citationReportLines` reports distinct and occurrence totals instead of the capped length. `renderCitationDecisionRows`, `resolveCitationDecisionPolicy`, `countCitationDecisions`, and `missingIndexReason` are the decision table, treatment lookup, decision counts, and missing-index reason both tools share; the table escapes pipes, backslashes, and line breaks inside cells so dynamic reasons cannot split a row. Each domain package registers the tool under its own name and description and owns the notes that follow the table.

<a id="consumers"></a>
## Consumers

`@deepseek-ai/dsh-legal-law` imports this machinery directly. `@deepseek-ai/dsh-patent-core` re-exports it so the patent domain keeps one import surface, and `@deepseek-ai/dsh-patent-law` consumes it through that re-export. A new statute-citation domain imports this package and never the patent one.

## Known Limitations and Deferred Work

- **No statute data ships here.** Baselines, article entries, and law names are domain data owned by each domain's index packages; this package only computes over the entries a caller hands it.
- **The overlap signals are lexical.** A proposition reworded around a synonym neither the topics nor the transcribed text lists reaches no signal and is reported `unmatched` by design, so a deployment that needs semantic matching must add it in its own verify path rather than here.
- **Paragraph, item, and subitem narrowing fail closed.** `articleCitationFocus` isolates a cited 款 only when the entry's `paragraphs` list is 1..N and matches the paragraph breaks in its transcribed text, and a cited 项 only when the cited paragraph's text carries a matching item marker. Missing or misaligned `paragraphs`, an item marker that cannot be parsed or cannot be located, a repeated item number across paragraphs, and any cited 目 report `unverified` or `mismatch`; only a citation naming neither a 款, 项, nor 目 matches the whole article.
- **Domain grammars stay per domain.** The legal-law and patent-law reference files keep their own domain citation grammars, indexes, tool names, and the notes after the decision table, built from the shared `statute-grammar.ts` tokens. The article decision, the decision table, and the conformance samples in `tests/fixtures/citation-samples.ts` are shared; `CONFORMANCE_POLICIES` records the two default policy sets, which differ on `not-indexed` and `unverified`.

### Dev Note

None.
