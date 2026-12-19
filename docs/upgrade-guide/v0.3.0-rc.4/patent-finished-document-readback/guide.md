---
kind: upgrade-guide
description: "Finished DOCX readback now verifies image relationships, drawing order, abstract designation, displayed dimensions, crop and content consistency, records engine version and unmeasured items, and marks legacy manifests without placement expectations as not assessed."
---

# Finished-document readback

English | [中文](guide.zh.md)

## Change

Before, delivery verification compared the manifest's media names and byte digests as a set, so swapping two figures or pointing a relationship at another figure could pass when the total count and media bytes matched; `verify.py` did not resolve drawing relationships, compare actual display sizes or detect crops and duplicates; and the manifest recorded no engine version, abstract designation, placement order or image identity.

Now `docx-media.ts`, `delivery-verification.ts` and `verify.py` resolve each drawing in `word/document.xml` through `word/_rels/document.xml.rels` to actual `word/media` bytes, check the order, abstract designation, `wp:extent` dimensions, `a:srcRect` crops, missing or duplicate figures and image content (PNG RGBA pixel digest allows pixel-identical re-encoding; byte digests only prove identical bytes). `readDocxFigurePreviews` returns review previews built from finished DOCX bytes. The v3 manifest records `engineVersion`, `abstractFigureNumber`, `placements` and per-figure `preparedImage`; verify results report `info.engineVersion` and `info.unmeasured`. A build whose finished DOCX disagrees with its placement expectations rejects with `filing_docx_figures_invalid` before publishing the DOCX or manifest. Delivery records without abstract designation or placements now report the document-level check as `not_assessed` instead of `verified`. Old manifests remain readable.

## Migration

1. Rebuild filings with the current engine so the v3 manifest carries `engineVersion`, `abstractFigureNumber` and `placements`; treat a `not_assessed` document-level result on older records as requiring rebuild, not a pass.
2. Update callers that inspect embedded media to read `readDocxFigurePreviews` or `readDocxDelivery().drawings` and to handle `filing_docx_figures_invalid` alongside `filing_docx_media_mismatch`.
3. Do not rely on byte digests alone for figure identity; preserve PNG pixel identity when re-encoding or accept the reported `figure-content-mismatch`/`figure-order-mismatch` findings.
4. Confirm by verifying a finished DOCX with two figures, checking previews reflect the actual embedded bytes after changing the source file, and mutating drawing order, relationship ID, extent, crop or embedded bytes to see each failure located.
