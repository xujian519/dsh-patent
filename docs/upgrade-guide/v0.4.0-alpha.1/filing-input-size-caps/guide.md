---
kind: upgrade-guide
description: "Electronic filing reads now enforce 64 MiB regular-file caps and count actual decompressed ZIP bytes, adding the verification-view-too-large issue."
---

# Filing inputs enforce bounded file and decompression caps

English | [中文](guide.zh.md)

## Change

The electronic-filing package, DOCX, PDF digest, and official verification-view paths now read regular files through one bounded descriptor with a 64 MiB file cap checked from `fstat` and enforced again while chunks are read. `unzipBounded` extracts ZIP entries through a streaming reader that counts actual decompressed bytes, so a header declaring a smaller uncompressed size can no longer truncate or bypass the entry and total limits.

An official verification view above 64 MiB now fails the electronic check with the blocking issue code `verification-view-too-large`; an oversized formal DOCX reports `docx-unreadable` with a size-limit message; an oversized delivered PDF reports `filing_pdf_unreadable`; an oversized package archive reports `filing_electronic_package_too_large`. Cancellation signals passed to these APIs interrupt reads. Previously the DOCX, PDF, and verification view had no file-size cap, and ZIP extraction trusted header sizes enough to accept a forged-entry archive as truncated data.

## Migration

1. Keep converted package zips, formal DOCX files, delivered PDFs, and verification views at or below 64 MiB; split or re-export larger deliverables before verification.
2. Handle `verification-view-too-large` alongside the existing DOCX, PDF, and package size error codes in callers that branch on issue codes.
3. Re-run electronic delivery checks for documents produced with a forged or unusually compressed ZIP; actual decompressed bytes are now enforced.
