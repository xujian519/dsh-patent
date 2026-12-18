# Agent Note: Patent electronic filing conversion verification and delivery report

Status: implemented

English | [中文](2026-12-19-patent-electronic-delivery-verification.zh.md)

## Problem

From 2026-01-01 CNIPA accepts only XML electronic filing files. The filing pipeline produced a formal DOCX and a v3 delivery manifest, but had no verified way to read the official WORD-to-XML conversion output, compare it against the approved draft and figure references, or report the three electronic-delivery stages without submitting. C1 also needed a recorded standard profile, allowed differences and blockers, and a decision on native XML output.

## Decision

Keep official conversion as the supported path and add conversion readback plus an electronic delivery report. C4 native XML output stays blocked: the standard archive and converter were obtained, but this macOS host has no Windows/Word environment to run the converter and capture three official export packages with their check views, so the conditions for native generation are not met. No native serializer or switch is added.

### Confirmed standard and C1 evidence

Evidence was acquired on 2026-12-19 from the CNIPA notice dated 2025-11-12 (effective 2026-01-01; attachment `应当以XML格式上传提交的专利电子文件清单.pdf`, SHA-256 `54728d1b00ea83c6aa80ac9ad30241c37f9b188f0945755b95810305ceea9b25`, 89,984 bytes), the `专利电子申请数据规范（20240120全量）` archive (SHA-256 `feaccdfbd6c927593b2d3367439cc425f383e5303e99258ebeebfd54fe2696fd`, 1,853,315 bytes), and the WORD转XML编辑器 `V4.3_2_20261125` manual `V4.3_1_20251001` (manual SHA-256 `c0ce1fc1c0253edceed0b7367d568d98b5c93bf63c40323f6ef82369b146683e`). The converter targets Windows 10+ with Microsoft Word 2013+ or WPS Professional 2015+.

- File codes: `100001` claims, `100002` description, `100003` drawings, `100004` abstract. `100005` is retired; the abstract figure is designated in request book `110101` or `120101` at `摘要附图/图号`.
- Package layout: `<code>/<code>.xml` with images referenced relative to the XML directory; `List.xml` is validated when present and remains optional for editor packages because the editor output with `List.xml` needs an actual export package to confirm.
- Images: the DTD declares `jpg`, `tif`, `st33`, `st35`; the system prefers JPG at 300 dpi, at most 30 MiB and 165×245 mm. This pipeline writes PNG into the DOCX and treats that PNG as the reference image before official conversion.
- Field mapping is declared in `ELECTRONIC_FIELD_MAPPINGS` in [standard.ts](../../../../packages/patent/patent-filing/src/filing/electronic/standard.ts): claims to `cn-claims/claim`, title to `description/invention-title`, five sections to `technical-field`, `background-art`, `disclosure`, `description-of-drawings`, `mode-for-invention`, figures to `cn-drawings/figure`, abstract to `cn-abstract/p`, and abstract figure to `110101/120101: 摘要附图/图号`.
- Allowed differences are declared in `ELECTRONIC_ALLOWED_DIFFERENCES`: XML declaration/DOCTYPE/indentation, inline formatting elements, an optional claim-number text prefix matching `claim/@num`, paragraph `num`/`id` values, renamed images with updated references, same-pixel PNG transcodes, JPG/TIF re-encodes only with pixel-comparison evidence, and a missing `List.xml` noted rather than treated as content difference.
- Three standard-conforming test packages live under [tests/fixtures/electronic-filing](../../../../packages/patent/patent-filing/tests/fixtures/electronic-filing): `utility-model-two-figures` (four books, request `120101`, two JPGs), `invention-figureless` (no `100003`, no request book) and `invention-edited` (request `110101`, a table and one JPG). They are internal test fixtures, not official export evidence.
- Blockers are declared in `ELECTRONIC_STANDARD_BLOCKERS`: official export samples and check views (no Windows/Word host), converter platform, whether editor output includes `List.xml`, real submission receipts (tests must not submit), and native output C4.

### Readback and comparison

`verifyElectronicFilingPackage` in [filing/electronic](../../../../packages/patent/patent-filing/src/filing/electronic/package.ts) is an independent adapter: it reads a directory or zip with entry-count/size limits and path-traversal rejection, strips a shared package root, validates optional `List.xml`, detects standard version 1.0 from DOCTYPE, `dtd-version` or `DTDVersion`, rejects retired `100005`, parses `100001`–`100004` and optional `110101`/`120101`, and reports issues with file path, XML node path and line. It compares claims, invention title, all five description sections, paragraphs, tables, lists, formula/image objects, abstract paragraphs, figure labels, figure order, image format/dimensions and abstract-figure designation against the `SpecDraft` and figure references. Image content matches by byte equality, PNG pixel digest, or the packaged Pillow `compare_images.py` for JPG/TIF re-encoding with deployment tolerance `meanAbsDiff <= 2` and changed-pixel fraction `<= 0.005`; missing comparison evidence is reported as `not_assessed`, never as equal. The adapter does not modify historical artifacts and is only invoked explicitly.

### Electronic delivery report

`buildElectronicDeliveryReport` and the `verify_patent_electronic_delivery` tool bind the standard, converter tool/version, formal DOCX and v3 delivery-manifest digests, package digest, per-figure mapping, official check-view digest, manual conclusion and optional real receipt. Stages are reported separately as 「正式成文完成」 (v3 formal manifest, matching DOCX digest, passed verification, DOCX main-figure references), 「电子文件核对通过」 (adapter passed, check view present, manual review accepted and bound to the current package digest, expected package digest matching) and 「待人工提交」 (always awaiting unless an `official-system` receipt with id and received time is supplied). Re-conversion changes the package digest and makes the old manual conclusion stale; no submission is performed and no receipt is synthesized.

## Alternatives considered

**Implement native XML generation now (C4).** Rejected because three official export packages, official import verification and their check views are absent; the supported path remains official conversion plus readback and reporting.

**Trust the converted package without comparing to the approved draft.** Rejected because wrong abstract-figure designation, content changes, missing images, duplicate names and figure order would pass silently; comparison locates each difference to file, node and line.

**Accept JPG re-encoding by metadata alone.** Rejected because a same-sized replacement would look identical; Pillow pixel comparison with a deployment tolerance is required, and missing comparison stays unmeasured.

**Accept PNG as an official package image format.** Rejected because the confirmed DTD allows `jpg`, `tif`, `st33` and `st35`; our PNG is the reference produced by the filing pipeline before official conversion.

**Record submitted when the package verifies.** Rejected because only a real official-system receipt can establish submission; otherwise the report stays at 「待人工提交」.

## Consequences

- A model-visible `verify_patent_electronic_delivery` tool and library functions are added; `build_patent_filing` and `verify_patent_filing` behavior is unchanged.
- New electronic-delivery source files have 100% v8 coverage with unit counterexamples and a real Pillow comparator end-to-end test; the three fixture packages are standard-conforming internal tests.
- Official export samples, official check views, real submission receipts and C4 remain blocked and are recorded in the standard profile and package README.
