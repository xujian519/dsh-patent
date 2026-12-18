---
description: "Patent filing document assembly for the DeepSeek Harness: renders a CNIPA application document (abstract, abstract drawing, claims, specification, drawings) into DOCX from a controlled draft, using a shipped template whose formatting is the single source of truth, then asserts the finished file against that template."
kind: "package-reference"
---

# @deepseek-ai/dsh-patent-filing

English | [中文](README.zh.md)

## Summary

Renders a CNIPA patent application document — abstract, abstract drawing, claims, specification, drawings — into one DOCX, and asserts the finished file against the shipped template. The template is the single source of truth for formatting: fonts, size, line spacing, first-line indent, section count, and headers are reverse-derived from it, and a `style` block that disagrees with it fails before writing. Content arrives as a controlled draft — the same SpecDraft the claims-spec HTML/PDF channel renders. Paragraph numbering follows the spec's per-section declaration: under `paragraph` the engine strips the draft's numbers and rewrites its own.

## Table of Contents

- [build_patent_filing tool](#build_patent_filing-tool)
- [Draft mapping](#draft-mapping)
- [verify_patent_filing tool](#verify_patent_filing-tool)
- [Filing assets](#filing-assets)
- [Configuration](#configuration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="build_patent_filing-tool"></a>
## build_patent_filing tool

build_patent_filing takes a controlled `draft` (the same `SpecDraft` the `render_patent_document` claims-spec template accepts, validated by `validateSpecDraft` from `dsh-patent-core`), an `outputName`, optional `deliveryProfile` (`review` by default or `formal`), and optional `caseId`/`outputDir`, and writes one five-section DOCX. `outputDir` resolves against the calling session’s working directory (the same directory `read`/`write` use), and a real path outside it is rejected before any write; a relative `caseId` resolves under the same directory and accepts the workbench’s `<case number>_<title>` name for a bare case number when the match is unique. The build writes a staged sibling file and verifies the actual DOCX, embedded media, PDF digest and content-hygiene scan before atomically replacing the target; a failed verification rejects with `filing_verification_failed` and leaves any previous filing and delivery record intact. Review filenames carry 「（待确认稿，非提交件）」, review metadata (`docProps` category/subject/comments) and the result prose carry the same non-submission mark; formal filenames carry `.formal-<draftDigest hex>` so a new draft never overwrites an earlier formal file. The v3 delivery manifest beside the DOCX records `deliveryProfile`, `draftDigest`, per-figure `evidenceGrade`, DOCX/PDF/media digests, `filingReviewRef`, `signingReceiptRef` for formal, pending bibliographic placeholders and the verification summary; v1/v2 records stay readable and are never upgraded to formal. The result also returns the written path, bitmaps, section tallies, per-figure placement metrics, paragraph numbering, reverse-derived formatting, template SHA-256, verification verdict and the two-valued `deliveryProfile`. The legacy `content` parameter is deleted: a call carrying it is rejected at the executor's argument gate with `missing required property "draft"`.

When the call supplies `draft`, the build also runs the formal-submission preflight inside the operation before engine work begins: the deployment's `patentFigureCapabilities.filingPreflight` resolves `figure_analysis` and `numeral_table` asynchronously from same-case artifacts whose reference and `artifactDigest` match the acceptance bindings, then calls the pure synchronous audit. Under `filingPreflightGate: warning` (the default), blocking violations and blocking not-assessed items are returned in `filingPreflight` and appended to `warnings` while the review copy is still written; under `error`, those items or missing figure inputs reject the build with `filing_preflight_rejected` before any DOCX is written, a missing provider reports `setup_required`, and a missing draft reports `invalid_tool_input`. The build never trusts a facade or preset verdict: it recomputes `formalBlockingPassed` from the blocking violations and blocking not-assessed items, and requires `report.draftDigest` to equal the draft's text-projection digest before trusting the report. `filingPreflight.draftDigest` is that text-projection digest, distinct from the versioned filing-projection `draftDigest` used by formal review and signing.

When the call supplies `filing_review_ref` (`filing_review@<64 hex>` from `patent_filing_review_v1`), the build re-reads the receipt from `<caseDir>/artifacts/` through `patentFigureCapabilities.filingReview`, recomputes the current versioned draft projection over the draft texts, preflight-resolved figure inputs and `acceptance_ref`, and rejects mismatched case identity, projection version, digest, shape or internal consistency before writing any DOCX. A valid receipt is reported in `filingReview` with its verdicts, counts, degraded steps, revision-ledger state and readiness; review displays failed or unassessed gates without requiring the manifest, while formal requires `completed=true`, empty `degradedSteps`, `failed=0`, `unassessed=0`, a cleared revision ledger and `readiness=checks-clear`. Formal also requires `caseId`, `draft`, `filing_review_ref`, a `signing_receipt_ref` verified through `patentFigureCapabilities.approvals` against `scope=filing-formal`, `deliveryProfile=formal` and the current draft digest, and a strict formal preflight pass. Formal builds with figures also reject an abstract drawing whose paper font size is below `Config.figureAbstractMinFontSizeMm` or cannot be measured (including raster sources, text-to-path SVGs without generation metadata, and missing placement metrics) with `filing_figure_font_rejected`, naming the actual value, threshold and measurement source; review builds add the same reason to `warnings` when placement metrics are present. Review builds do not require the manifest, but a supplied reference is always verified.

The content-hygiene policy is one versioned JSON file (`assets/spec/content-hygiene.json`) shared by TypeScript and `verify.py`; a deployment overrides categories through `Config.contentHygienePolicy`, validated at plugin load, and the build hands the resolved canonical policy and digest to `verify.py`. Formal rejects `internalTraces` and `bodyPlaceholders` found in the actual DOCX body; bibliographic placeholders such as `待补录`/`____` in `draft.meta` are allowed and listed under `pendingBibliographic`; `effectSourceHints` such as `未试制`/`估算`/`须另行核定` are reported as warnings for later review and never substring-rejected.

The five sections are the statutory ones: 说明书摘要, 摘要附图, 权利要求书, 说明书, 说明书附图. Figures enter the document in `draft.figureFiles` order — the first becomes the abstract drawing fitted proportionally inside a 40×60 mm box, while the drawing section uses the template's actual page area (page size minus margins), puts one figure per page, and caps tall figures by the available height so they do not overflow or crop. Each placement records a `layout` summary beside the legacy width/scale fields: role (`main-page` or `abstract-view`), `page_policy` (`document-one-per-page` versus the sheet path's `packed-sheet`), `rotation_deg`, `caption_role`, paper and usable-area millimetres, actual embedded size, the original figure `source_ref`, and a `layout_digest`. A figure used for both the main page and the abstract view shares `source_ref` while each placement has its own `layout_digest`; layout records that overflow the area or disagree on the original reference or digest fail with `filing_figure_layout_invalid`, and old engine reports without `layout` stay readable without fabricated defaults. A `.svg` source is rasterized through headless Chrome first; `.png`, `.jpg`, and `.jpeg` are used as they are. A laid-out A4 page or abstract-view SVG is warned because embedding it again rescales an already laid page.

Section headings, claim item numbers, figure captions, and table captions are generated from the draft structure, never authored: `contentFromDraft` maps the five specification parts to the statutory `h3` headings, prefixes claims with their item numbers, rewrites drawing-description list items as `图N为……；/。` paragraphs, and emits `表 N · 名称` caption paragraphs before each table — the same algorithm the HTML channel runs, so the two channels cannot diverge. Paragraph numbering follows the spec's per-section declaration: under `paragraph` the engine writes `[0001]`-style numbers, strips any source numbering a paragraph text still carries, and reports a number that disagrees with the paragraph order instead of overwriting it (caption paragraphs neither carry nor occupy a number); the shipped spec declares `none` for the specification section — no Patent Law, Implementing Regulations, or Examination Guidelines clause requires paragraph numbering — so the engine neither writes nor strips, and paragraphs enter as they are.

## Draft mapping

`contentFromDraft(draft)` is the deterministic `SpecDraft` → `FilingContent` bridge. Lists have no node kind in the content model, so a `list` block becomes one paragraph per item. Table captions are numbered continuously across the document (`表 N · 名称`) and the caption paragraph precedes the `table` node whose first row is the header. The consistency test in `tests/from-draft.spec.ts` pins the same draft's claim numbers, table captions, and figure captions against the HTML channel's `renderSpecDraftSections` output.

`filingTextsFromDraft(draft)` projects the same mapping into plain text for delivery-time identity checks: the specification flattened into `### ` heading and paragraph lines joined by blank lines, the numbered claims one per line, the abstract one paragraph per line, and the title. The preset's delivery gate hashes these projections to prove a prerequisite check read the text being delivered, and the build's formal-submission preflight scans the same flattening, so the checked text and the written text share one source.

A drawing-free invention (Examination Guidelines Part II Chapter 2 §2.3) passes `figureFiles: []` and an empty `drawingDescriptions` part: `contentFromDraft` omits the 附图说明 heading, the build drops both optional figure sections, and the verifier expects a three-section document and treats 附图说明 as an optional heading. A utility model still needs drawings; that requirement is enforced by `spec-check`, not by this package.

## verify_patent_filing tool

verify_patent_filing takes one `docx` path and returns `passed`, the failing assertions, and the measured summary. It asserts the formatting a reader cannot see is missing only at review time — section count, per-section headers, line spacing, first-line indent (image paragraphs and the specification-title line are checked at zero), font size (tables included), and the absence of any non-black text, which is how a heading that fell into a Word built-in style shows up — plus the content checks: the five specification parts, the specification title (when the spec declares `specification_title`: the first line equals claim 1's subject, centered, followed by a blank line), every declared section carrying content, at least one claim, paragraph numbering continuous from 1 (effective under the spec's per-section declaration — with no section declaring numbering the assertion has no subject), and content hygiene from the resolved shared policy (`info.contentHygiene`); standalone verification defaults to formal, rejecting internal traces and body placeholders as errors. Each section's effective default footer must also contain a `PAGE` field; the check follows linked footers and checks first-page and even-page footers only when the document enables them. The per-section check is what catches a section whose content never arrived: section count, headers, and numbering continuity all pass on a document missing one section's text. It also reverse-derives the template's formatting and reports a drifted template as a failure. Captions inside the embedded images are outside what a DOCX reader can measure; `build_patent_filing` checks them on the figure sources before rasterization. With `acceptance_ref` and `case_id` (plus `figure_number` when the acceptance file holds several records), it re-reads the artifact, recomputes its checks, and compares the delivery manifest, the whole DOCX digest, and every embedded media entry with the file on disk; `figureDelivery` reports the result, and `figureEvidenceGate: error` rejects a mismatch.

<a id="filing-assets"></a>
## Filing assets

Three assets ship at the package root and are resolved through `import.meta.url` in both the source and the bundled execution layout. A packaged desktop app keeps them outside `app.asar` (`asarUnpack` in `apps/desktop`): the Python child process reads the engine, template, and spec from the real filesystem, so resolution targets the sibling `app.asar.unpacked/` tree and fails when the assets are left packed instead of handing the child process a path it cannot open:

| Asset | Role |
|---|---|
| `assets/template/申请文件模板.docx` | The formatting source of truth. `assets/template/TEMPLATE-IDENTITY.md` records the file's fingerprints and the de-identification applied to its `docProps` parts. |
| `assets/spec/申请文件.json` | The document contract: section plan, numbering policy, and the assertions the verifier runs. Its `style` block is a projection of the template, and its numbering pattern is the one the builder writes and the verifier checks. |
| `assets/spec/content-hygiene.json` | Versioned shared content-hygiene policy: internal traces, body placeholders, allowed bibliographic placeholders and effect-source hints consumed by both TypeScript and `verify.py`. |
| `assets/engine/` | The Python engine: `style.py` reverse-derives formatting, `build.py` writes the DOCX, `verify.py` asserts the result, `render_figures.py` rasterizes SVG sources. |

Formatting changes go into the template. A deployment that ships its own template must review `specPath` with it: a `style` block that disagrees with the template stops the build, and that check is the point — a document silently formatted by a different template is the defect this package exists to prevent. A section whose `kind`, source key, or figure index does not match the content stops the build for the same reason: a section that comes out empty would still satisfy the section count, the headers, and the numbering.

## Configuration

Schemastery configuration, every field optional.

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| pythonPath | string | discovered | Absolute Python interpreter. Discovery order: this field, `DSH_PYTHON_PATH`, `DSH_PRIMARY_RUNTIME`, the packaged runtime under the Harness home (`DSH_HOME`, default `~/.dsh`), then `PATH`. A configured path that does not exist fails at load instead of falling back; a host where nothing is discoverable still mounts the plugin, and each tool call reports the missing interpreter. |
| chromePath | string | discovered | Absolute Chrome executable used for `.svg` rasterization; overrides `DSH_CHROME_PATH`/`CHROME_PATH` discovery. |
| templatePath | string | packaged template | Absolute template path; the formatting source of truth. |
| specPath | string | packaged spec | Absolute spec path; review it with any template change. |
| outputRoot | string | unset | Explicit directory used only when the matter directory cannot be resolved, the call omits `outputDir`, and the call does not name a case id. |
| workbenchCaseRoot | string | unset | Work root. One matter is `<root>/<case id>/`. The DOCX is written in that directory's `04-撰写/`. |
| figureScale | number | 3 | Rasterization factor applied to a drawing's own width and height. |
| figureCaptionGate | `off` \| `warning` \| `error` | warning | Figure-caption gate before the build: `warning` records a hint in the result, `error` rejects the build. The next release changes the default to `error`. |
| figureEvidenceGate | `off` \| `warning` \| `error` | error | Gate for a build or final verification carrying `acceptance_ref`: `off` skips recomputation, `warning` reports the evidence outcome and any gap, `error` also rejects a missing `patentFigureCapabilities` provider, an unassessed or failed case-level check, pending manual review, a source or DOCX hash mismatch, or an inconsistent recomputation. |
| filingPreflightGate | `warning` \| `error` | warning | Formal-submission preflight gate for a build carrying `draft`: `warning` records blocking violations and blocking not-assessed items in `warnings` and `filingPreflight` and still writes a non-submission review copy; `error` rejects those items, missing figure inputs, or a missing provider before any DOCX is written. |
| figureAbstractMinFontSizeMm | number | 1 | Minimum paper font size (mm) for the abstract drawing. Formal builds reject a measured size below this threshold or an unmeasured abstract drawing (raster, text-to-path without metadata, or missing placement metrics) with `filing_figure_font_rejected`, naming the actual value, threshold and measurement source; review builds only warn. Default 1.0; an internal deployment control, not a statutory figure. |
| contentHygienePolicy | object | packaged policy | Per-category replacement word lists for `internalTraces`, `bodyPlaceholders`, `bibliographicPlaceholders` and `effectSourceHints`; unknown categories or empty terms fail plugin load. |
| timeoutMs | number | 120000 | Timeout for one engine call; the SIGTERM→SIGKILL grace (3 s) and the per-stream output cap stay fixed. |

The engine needs `python-docx`; the packaged runtime payload supplies it, and discovery checks that an interpreter exists rather than probing its imports, so point the setting at one that carries the library — a first call against an interpreter without it names that interpreter instead of failing obscurely. `.svg` rasterization needs a discoverable Chrome, and only `figures` entries ending in `.svg` reach it.

`draft.patentType` (`invention` or `utility_model`) chooses the figure-content rule, and `draft.figureContents` (aligned with `figureFiles`) declares each figure's content, source and purpose. A raster container (`.png/.jpg/.jpeg` or an SVG with `<image>`) is not automatically a photo: without `source=line-art` a utility model is rejected with `filing_raster_container_unverified` before rasterization (Guidelines Part I Chapter 2 §7.3(1)), while an invention gets a container hint; `source=photo` is rejected for a utility model unless `photoExceptionConfirmed` is true and is advisory for an invention. Draft, content model, PDIR artifact and acceptance application types must agree; any conflict fails with `filing_application_type_conflict` instead of picking the looser type. Before rasterization, every figure is checked against its expected `图N`: a unique, visible, uncropped `<text data-dsh-role="caption">` must match; 图99 at figure 1, duplicate numbers, `图1A/1B` renumbering and non-caption text are rejected. `data-dsh-caption` metadata only aids tracing after text-to-path: metadata-only figures fail, while outlined figures pass only with a matching acceptance binding and a passed final figure review. `captionInImage` only declares that the caption is inside the image and must match `figureFiles` in length; bitmaps and declaration-only figures stay unverified and are warned or rejected by `figureCaptionGate`. When the document carries captions, `word/document.xml` is read back to verify each caption directly follows its figure, covers the full order and never duplicates an image caption. `verify_patent_filing` reads the DOCX and cannot see captions inside the embedded images; this build-time gate remains the in-image caption check.

A call carrying `acceptance_ref` (`figure_acceptance@<64 hex>`, with `figure_number` when the file holds several records) resolves the deployment's `patentFigureCapabilities` service, re-reads the acceptance file and its `drawing_artifact@…` target, recomputes the checks, and verifies the delivery approval receipt. The result's `figureEvidence` reports the recomputed four-state status, whether it matches the record, the manual-review state, and every difference. A handwritten acceptance file, a swapped figure, or changed bytes therefore surfaces here; a deployment that has not published the service reports `setup_required` under `figureEvidenceGate: error` and records the gap under `warning`. Evidence records are version 2 and carry a per-figure `evidenceGrade` and optional `reviewCriteria`: `pdir` keeps the full five-check PDIR path and requires a v2 artifact that carries `geometryContent` or `supportingEvidence`; `basic` permits a legacy v1 artifact or a v2 artifact under the reduced gate when `renderCheck` and `deliveryReview` pass, the delivery receipt verifies as `approved`, and the case, artifact, source figure, and checks remain consistent; the saved criteria let verification reproduce the write-time render and delivery-review settings. `figureEvidence`, `figureEvidenceSummaries`, and delivery verification report the grade; a v1 acceptance record is read only as pdir when it passes the full PDIR validation and is never defaulted to basic.

When `acceptance_ref` is supplied the build hashes the draft figure at the accepted figure number (an SVG source must match the artifact's delivered SVG digest; a raster must match `rasterSha256`). After staging the DOCX it reopens the actual file, compares every `word/media` entry with the prepared rasters and always writes a v3 `<output>.figure-delivery.json` beside the final DOCX as the last atomic commit point; a build without `acceptance_ref` records empty figure bindings. Under `error` (and always for formal), an unassessed check, pending manual review, source hash mismatch, media mismatch, staging failure or unreadable DOCX rejects the build without replacing the previous filing.

Under `figureEvidenceGate: error`, builds and final verification also recompute the three case-level figure checks from all accepted figures through the shared per-figure collection service; determinable conflicts among PDIR figures fail even when another figure is basic, missing structured data is reported with the specific figure number and reason, and all-basic cases leave case rules not applicable to the basic route. A `failed`, `not_assessed`, or record-mismatched case check rejects the call, and figure order follows explicit figure numbers rather than array position.

<a id="model-experience"></a>
## Model Experience

### build_patent_filing tool

#### What the model sees

One registered tool named `build_patent_filing` with a required `draft` object (the shared `SpecDraft`: `meta`, unnumbered `claims`, `abstract`, `figureFiles`, `abstractFigure` (which figure goes into the 摘要附图 section, default 1), optional `patentType`, and the five specification parts as `paragraph`/`list`/`table` blocks (the drawing-description part lists one item per figure, each carrying only the figure name and description text without a figure number prefix or terminal punctuation)), a required `outputName`, optional `deliveryProfile` (`review` default or `formal`), optional `caseId` and `outputDir`, optional `captionInImage` (one source-declaration boolean per figure), optional `acceptance_ref`/`figure_number` for the figure-evidence gate, optional `filing_review_ref` for a verified filing-review receipt, and `signing_receipt_ref` for formal signoff. `caseId` with `workbenchCaseRoot` selects the matter directory; an omitted `outputDir` writes the DOCX in that directory's `04-撰写/`. The result renders as Markdown prose: the written path, delivery profile line, draft digest, signing receipt, pending bibliographic placeholders, acceptance verdict, figure-evidence verdict when supplied, formal-submission preflight summary, filing-review receipt summary, warnings, delivery-record path and digest, reverse-derived formatting, per-section tallies, placement metrics, paragraph numbering, figure count and template fingerprint. See the [tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-patent-filing) for the schema itself.

#### Token effect

Fixed definition cost on every request while the tool is enabled; each result is about eight short lines resent only until compaction, plus one line per placed figure, per failed acceptance assertion, and per blocking preflight item.

#### KV Cache effect

Append-only; newly visible result prose follows the reusable request prefix and does not invalidate existing KV-cache entries.

### verify_patent_filing tool

#### What the model sees

One registered tool named `verify_patent_filing` with a required `docx` path, optional `acceptance_ref` and `case_id` (required together), and optional `figure_number`. The result renders as Markdown: a pass/fail head, one line per failing assertion, then the measured section count and headers, the paragraph, claim, numbering, table, and figure counts, the per-section tallies, the truncated template fingerprint, and, when an acceptance ref was supplied, the figure-delivery conclusion with one line per finding.

#### Token effect

Fixed definition cost on every request while the tool is enabled; a passing result is a few lines, and a failing one carries one line per failed assertion.

#### KV Cache effect

Append-only; newly visible result prose follows the reusable request prefix and does not invalidate existing KV-cache entries.

## Known Limitations and Deferred Work

- **Figures reach the document as bitmaps** — a `.svg` source is rasterized before inserting, so the DOCX holds images rather than vector drawings. Re-export a drawing by re-running the build; the recorded template fingerprint does not cover figure sources.
- **The HTML review draft is not an input** — the upstream `claims-spec` draft is consumed as the shared controlled draft, so whoever produces it hands the same `SpecDraft` to both channels rather than a rendered file path. An importer for the rendered HTML was deliberately left out: the four defects recorded in the porting record all came from reading element structure out of that HTML.
- **Page count is not asserted** — the verifier compares formatting parameters, section boundaries, and content, but the pagination a real Word build produces depends on font metrics; LibreOffice reports a different page count for the same file and is not an arbiter.
- **The DOCX was never opened in Word on the development host** — the porting record states the same limitation; `genoffice` was the page-count arbiter.
- **The template carries no table formatting** — the packaged template has no table, so `table_size_pt` is the one formatting value the template cannot be reverse-derived for; it is declared in the spec and asserted through `max_sizes_pt`.
- **A deployment's own template must be paired with its own spec review** — the packaged spec asserts the five statutory sections and their headers; a template with a different section plan fails the build rather than adapting.

### Dev Note

None.
