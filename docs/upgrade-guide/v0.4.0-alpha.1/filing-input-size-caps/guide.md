---
kind: upgrade-guide
description: "Electronic filing reads now enforce 64 MiB regular-file caps and count actual decompressed ZIP bytes, adding the verification-view-too-large issue."
---

# Filing inputs enforce bounded file and decompression caps

English | [中文](guide.zh.md)

## Change

Electronic-filing inputs now read regular files through bounded descriptors: the package archive, DOCX archive, delivered PDF digest, and official verification view use 64 MiB caps (directory package entries keep their existing 32 MiB per-entry and 128 MiB total limits), the delivery manifest uses a 16 MiB cap, and compared reference images use the standard 30 MiB image cap. `fstat` checks are enforced again while chunks are read. `unzipBounded` extracts ZIP entries through a streaming reader that counts actual decompressed bytes, so a header declaring a smaller uncompressed size can no longer truncate or bypass the entry and total limits.

An official verification view above 64 MiB now fails the electronic check with the blocking issue code `verification-view-too-large`; an oversized formal DOCX reports `docx-unreadable` with a size-limit message; an oversized delivered PDF reports `filing_pdf_unreadable`; an oversized package archive reports `filing_electronic_package_too_large`; an oversized delivery manifest reports `filing_delivery_manifest_unreadable` from the manifest reader and `verifyFigureDelivery`, and `delivery-manifest-unreadable` from `buildElectronicDeliveryReport`. Cancellation signals passed to these APIs interrupt reads. Previously the DOCX, PDF, verification view, manifest, and reference-image paths had weaker or no file-size caps, and ZIP extraction trusted header sizes enough to accept a forged-entry archive as truncated data.

## Migration

1. Keep converted package zips, formal DOCX files, delivered PDFs, and verification views at or below 64 MiB, delivery manifests at or below 16 MiB, and compared reference images at or below 30 MiB; split or re-export larger deliverables before verification.
2. Handle `verification-view-too-large` alongside the existing DOCX, PDF, and package size error codes, and handle both manifest codes (`filing_delivery_manifest_unreadable` and `delivery-manifest-unreadable`), in callers that branch on issue codes.
3. Re-run electronic delivery checks for documents produced with a forged or unusually compressed ZIP; actual decompressed bytes are now enforced.
