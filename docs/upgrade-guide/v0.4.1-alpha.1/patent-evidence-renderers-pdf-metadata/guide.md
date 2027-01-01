---
kind: upgrade-guide
description: "patent_metadata and patent_pdf_download render priority dates, citation triples, retrieval times, and exact retry diagnostics, with dynamic values escaped to one line."
---

# Metadata and PDF download render legal evidence fields

English | [中文](guide.zh.md)

## Change

Previously `patent_metadata` rendered only counts of backward and forward citations and omitted the priority date and several bibliographic fields, while `patent_pdf_download` omitted each item’s `retrievedAt` and reduced failed-item retry diagnostics to prose. Now `patent_metadata` renders the priority date, application number, original and current assignees, IFI status, expiration date, and each backward/forward citation’s patent number, publication date, and priority date (at most ten rows per direction with an explicit total and truncation note); missing optional fields show `N/A`, and CNIPR answers without citation metadata say not provided instead of claiming zero citations. `patent_pdf_download` renders `取数：<ISO>` for each success or resumed item with `retrievedAt`, and exact `networkErrorCode` and `retryAfterMs` values (`网络错误：…`, `建议等待：…ms`) for failed items when present, preserving the readable error text. Dynamic values added to both renderers, together with output directory, recorded path, item fields, and warnings, are escaped to a single line so line breaks cannot create extra headings or result rows; structured result values stay unchanged.

## Migration

1. Update text assertions and consumers that expected the old metadata summary or PDF download summary lines; structured `data`, `results`, and `retrievedAt` fields are unchanged.
2. If a consumer parses dynamic values from rendered text, unescape the single-line representations (newlines appear as escaped sequences) or read the structured value instead.
3. Confirm that existing priority dates and both citation directions appear with their triples, long citation lists report their total and shown limit, CNIPR omissions say not provided, resumed and fresh downloads show the correct per-item retrieval time, and failed items expose exact retry fields only when present.
