# Agent Note: Patent electronic filing conversion verification and delivery report

Status: implemented

English | [中文](2026-12-19-patent-electronic-delivery-verification.zh.md)

## Problem

From 2026-01-01 CNIPA accepts only XML electronic filing files. The filing pipeline produced a formal DOCX and a v3 delivery manifest, but had no verified way to read the official WORD-to-XML conversion output, compare it against the approved draft and figure references, or report the three electronic-delivery stages without submitting. C1 also needed a recorded standard profile, allowed differences and blockers, and a decision on native XML output.

## Decision

Keep official conversion as the supported path and add conversion readback plus an electronic delivery report. C4 native XML output stays blocked: official downloads now cover the data standard, DTD/XSD, five-book template, manuals, FAQ and editor output rules, but this macOS host has no Windows/Word environment to run the official converter, capture three official export packages with their check views, or verify official import, so the conditions for native generation are not met. No native serializer or switch is added.

### Confirmed standard and C1 evidence

Evidence was acquired on 2026-12-19 from the CNIPA notice dated 2025-11-12 (effective 2026-01-01; attachment `应当以XML格式上传提交的专利电子文件清单.pdf`, SHA-256 `54728d1b00ea83c6aa80ac9ad30241c37f9b188f0945755b95810305ceea9b25`, 89,984 bytes), the `专利电子申请数据规范（20240120全量）` archive (SHA-256 `feaccdfbd6c927593b2d3367439cc425f383e5303e99258ebeebfd54fe2696fd`, 1,853,315 bytes), the `专利电子申请批量接口（20240120全量）` archive (SHA-256 `02c2b7252b031e9d7d92ef79f0e616f080f27250e0ebecbde5b548bfe6c05a54`, 194,302 bytes), the WORD转XML编辑器 `V4.3_2_20261125` installer (SHA-256 `c4e985a5a6d2da814aa88edee5421ef535c69b91d7fc74a1104b7bada45d2935`, 406,097,789 bytes), its Windows/WORD manual `V4.3_1_20251001` (SHA-256 `c0ce1fc1c0253edceed0b7367d568d98b5c93bf63c40323f6ef82369b146683e`), Windows/WPS manual (SHA-256 `487a50887144525bdf9fbf60d451f6ce471af77cd98d377839e617e22fa7c5c4`), five-book template (SHA-256 `e52e39abec20f433c635e0586109465371ba7f5c144a01845e5dd49d04844c21`, 38,647 bytes), template guide (SHA-256 `e2cc1df6c7cfaf821662204f84eaa3549aa82ed901d659942346b323d23801a8`), format advice (SHA-256 `397595ce88c9c3fd20a6d56a9b98ea70d9a02eadf8bdd3ad13f240642fffbbff`), FAQ (SHA-256 `97fdff89e8ffebb9c674b75eeb569aff9e3e4630d64a6ce40104f8936d556aaf`), complex-object guide (SHA-256 `b5ab0bd4ae2490ddfcd38ca4f1b64ad81242efed8af92dc18d5bae39386d9d41`), and the 2023-06-02 `关于规范提交专利电子申请的指引`. The converter targets Windows 10+ with Microsoft Word 2013+ or WPS Professional 2015+.

- File codes: `100001` claims, `100002` description, `100003` drawings, `100004` abstract. `100005` is retired; the abstract figure is designated in request book `110101` or `120101` at `摘要附图/图号`.
- Package layout: flat `<code>/<code>.xml` with images referenced relative to the XML directory. Static inspection of the official `V4.3_2_20261125` `PatentTool.dll` and `WordToolKit.dll` shows the ribbon 制作压缩包、预览 and 一键提交 actions call `MakeZip_Click`, which zips the output folder without `List.xml`; `List.xml` belongs to client/system packages and is validated when present (declared count, entries, DTDVersion, `WENJIANBZ` basename matching `XIANGDUILJ`, and every XML file declared).
- Editor output rules from the same official binary inspection: XML declaration, DOCTYPE `/dtdandxsl/cn-application-body-20080416.dtd`, `xml-stylesheet` processing instruction `/dtdandxsl/showxml.xsl`, root `lang="zh" country="CN"`, `p` attributes `id`/`num`/`Italic`, `img` attributes `file`/`wi`/`he`/`top`/`left`/`img-content`/`img-format`/`orientation`/`inline`, images emitted as JPG named `<code>_<n>.jpg`, with `wi`/`he` floored to millimetres. This is static evidence from the official installer, not an actual Windows export run.
- Images: the DTD declares `jpg`, `tif`, `st33`, `st35`; the 2023 guidance states drawings use JPEG/TIF, 72–300 DPI, at most 30 MiB and 165×245 mm, TIF compression Group 4, pixel range 467.7×694.4 to 1948.8×2893.7, figure numbers as text outside the image, and GB18030-2022/2005 character support. This pipeline writes PNG into the DOCX and treats that PNG as the reference image before official conversion; the editor converts objects to JPG at 300 dpi.
- Field mapping is declared in `ELECTRONIC_FIELD_MAPPINGS` in [standard.ts](../../../../packages/patent/patent-filing/src/filing/electronic/standard.ts): claims to `cn-claims/claim`, title to `description/invention-title`, five sections to `technical-field`, `background-art`, `disclosure`, `description-of-drawings`, `mode-for-invention`, figures to `cn-drawings/figure`, abstract to `cn-abstract/p`, and abstract figure to `110101/120101: 摘要附图/图号`.
- Allowed differences are declared in `ELECTRONIC_ALLOWED_DIFFERENCES`: XML declaration/DOCTYPE/official stylesheet PI/indentation, inline formatting elements, an optional claim-number text prefix matching `claim/@num`, paragraph `num`/`id` values, official `img` attributes and `<code>_<n>.jpg` naming with updated references, same-pixel PNG transcodes, JPG/TIF re-encodes only with pixel-comparison evidence, and a missing `List.xml` in editor archives noted rather than treated as content difference.
- Three standard-conforming test packages live under [tests/fixtures/electronic-filing](../../../../packages/patent/patent-filing/tests/fixtures/electronic-filing): `utility-model-two-figures` (four books, request `120101`, two JPGs), `invention-figureless` (no `100003`, no request book) and `invention-edited` (request `110101`, a table and one JPG). They are internal test fixtures, not official export evidence; tests also construct an editor-format archive matching the official binary output rules.
- Blockers are declared in `ELECTRONIC_STANDARD_BLOCKERS`: official export samples and check views (no Windows/Word host), converter platform, real submission receipts (tests must not submit), and native output C4.

### Readback and comparison

`verifyElectronicFilingPackage` in [filing/electronic](../../../../packages/patent/patent-filing/src/filing/electronic/package.ts) is an independent adapter: it reads a directory or zip with entry-count/size limits and path-traversal rejection, strips a shared package root, validates optional `List.xml` including declared XML completeness and `WENJIANBZ`/`XIANGDUILJ` agreement, detects standard version 1.0 from DOCTYPE, `dtd-version` or `DTDVersion`, rejects retired `100005`, parses `100001`–`100004` and optional `110101`/`120101`, and reports issues with file path, XML node path and line. It compares claims, invention title, all five description sections, paragraphs, tables, lists, formula/image objects, abstract paragraphs, figure labels, figure order, image format/dimensions and abstract-figure designation against the `SpecDraft` and figure references. Same image basenames across folders are rejected regardless of bytes, per official FAQ Q28, because the preview can mix images. Image content matches by byte equality, PNG pixel digest, or the packaged Pillow `compare_images.py` for JPG/TIF re-encoding with deployment tolerance `meanAbsDiff <= 2` and changed-pixel fraction `<= 0.005`; missing comparison evidence is reported as `not_assessed`, never as equal. The adapter does not modify historical artifacts and is only invoked explicitly.

### Electronic delivery report

`buildElectronicDeliveryReport` and the `verify_patent_electronic_delivery` tool bind the standard, converter tool/version, formal DOCX and v3 delivery-manifest digests, package digest, per-figure mapping, official check-view digest, manual conclusion and optional real receipt. Stages are reported separately as 「正式成文完成」 (v3 formal manifest, matching DOCX digest, passed verification, DOCX main-figure references), 「电子文件核对通过」 (adapter passed, check view present, manual review accepted and bound to the current package digest, expected package digest matching) and 「待人工提交」 (always awaiting unless an `official-system` receipt with id and received time is supplied). Because editor archives omit request books, an accepted manual review bound to the current package digest may carry `abstractFigureNumber`; when it matches the draft it resolves only the `abstract-figure-designation-unmeasured` evidence gap from a missing request book and never clears a definite mismatch. Re-conversion changes the package digest and makes the old manual conclusion stale; no submission is performed and no receipt is synthesized.

## Alternatives considered

**Implement native XML generation now (C4).** Rejected because three official export packages, official import verification and their check views are absent; the supported path remains official conversion plus readback and reporting.

**Trust the converted package without comparing to the approved draft.** Rejected because wrong abstract-figure designation, content changes, missing images, duplicate names and figure order would pass silently; comparison locates each difference to file, node and line.

**Accept JPG re-encoding by metadata alone.** Rejected because a same-sized replacement would look identical; Pillow pixel comparison with a deployment tolerance is required, and missing comparison stays unmeasured.

**Accept PNG as an official package image format.** Rejected because the confirmed DTD allows `jpg`, `tif`, `st33` and `st35`; our PNG is the reference produced by the filing pipeline before official conversion.

**Record submitted when the package verifies.** Rejected because only a real official-system receipt can establish submission; otherwise the report stays at 「待人工提交」.

**Allow same image basenames across folders when bytes match.** Rejected because official FAQ Q28 says image names must stay unique across folders in one case package; the preview can mix images even when another folder holds matching bytes.

**Let a generic manual acceptance clear an unmeasured abstract-figure designation.** Rejected because that would be a blanket sign-off; the accepted manual review must carry `abstractFigureNumber` matching the draft and bound to the current package digest.

## Consequences

- A model-visible `verify_patent_electronic_delivery` tool and library functions are added; `build_patent_filing` and `verify_patent_filing` behavior is unchanged. The tool schema gains optional `review_abstract_figure_number`.
- New electronic-delivery source files have 100% v8 coverage with unit counterexamples and a real Pillow comparator end-to-end test; the three fixture packages are standard-conforming internal tests, and an editor-format package test covers the official archive layout without `List.xml`.
- Duplicate image basenames across folders now block, List.xml entries are checked for declared XML completeness and filename agreement, and an accepted manual conclusion can resolve only the missing-request-book abstract-figure gap.
- Official export samples, official check views, real submission receipts and C4 remain blocked and are recorded in the standard profile and package README.
