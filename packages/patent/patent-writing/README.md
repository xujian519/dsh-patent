---
description: "Managed patent-writing host service: committed document and material reads, deterministic text analysis, and staged document candidates over the public patent-case contract."
kind: "package-reference"
---

# @deepseek-ai/dsh-patent-writing

English | [中文](README.zh.md)

## Summary

The managed patent-writing Host service reads committed writing documents and PDF materials from public patent-case packages, analyzes plain-text documents deterministically, and stages document create or save candidates without publishing commits. It registers the `patentWriting` service, which reaches case data only through `ctx.patentCase` and the host-only case writer.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Mount the plugin with a non-empty `workspaceRoot` and an available `ctx.patentCase`. `materialListLimit` bounds `listMaterials` results and defaults to 200 with a minimum of 1; `materialReadMaxBytes` bounds `openMaterial` reads and defaults to 33554432 bytes with a minimum of 1024. An empty workspace, an invalid limit, or a missing `ctx.patentCase` fails with `INVALID_CONFIG` at load or with `WRITING_SERVICE_UNAVAILABLE` on the first case call; there is no legacy filesystem fallback.

The `patentWriting` service exposes committed case state. `listAuthorizedMatters` returns sorted case identities authorized for the configured workspace. `openCase` groups committed documents by project and includes project identities and titles from valid `patent.adoption.project` records. `listDocuments` filters one project, `readDocument` reads one exact revision or the unique committed head as strict UTF-8 text, and `analyzeDocument` binds deterministic sections, claims, and numbering issues to that exact revision. Unresolved multi-head resources, unavailable content states, invalid metadata, duplicate revision records, and unsupported writing resources fail closed with a stable `PatentWritingError` code.

`listMaterials` returns committed `patent.adoption.file` resources that look like PDFs by `.pdf` path suffix or `application/pdf` media type, sorted by case-relative path and resource identity, with `total` and `truncated` reporting application of `materialListLimit`. `openMaterial` reads one exact revision or unique head through `readCaseRevision`, verifies the surfaced digest and metadata identity, rejects bytes over `materialReadMaxBytes` with `WRITING_MATERIAL_TOO_LARGE`, and returns base64-encoded PDF bytes without parsing them.

`createDocumentCandidate` and `saveDocumentCandidate` stage immutable candidates and never publish a commit or create readable files. Each call uses its `operationId` with `beginOperation`; retrying the same request returns `status: 'replayed'` with the existing candidate, while reusing an operation for a different derived resource, colliding with another document path in the same project, or saving against a base revision that is no longer the committed head fails with `WRITING_DOCUMENT_CONFLICT` or `WRITING_REVISION_STALE`. A created document resource identity is derived from the canonical create intent and `operationId`, and its metadata record uses the `patent.writing.document` domain kind.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Committed state indexing

`ManagedWritingSnapshot` indexes records from one `readCaseProjection` result. It resolves `patent.writing.document` resources to their exact `case.revision` record and one referenced metadata record, validates resource, project, revision, and metadata ownership, and rejects ambiguous single-head state. Document metadata holds `resourceId`, `projectId`, `relativePath`, `documentType`, and `operationId`; material metadata comes from `patent.adoption.file` and must match the resource and revision identities. Project identities and optional titles come from valid `patent.adoption.project` records, with the first title per project winning.

### Deterministic text analysis

`analyzeDocumentText` scans plain text line by line without normalization that changes source offsets. It recognizes patent headings such as `权利要求书`, `说明书`, `说明书摘要`, `说明书附图`, `技术领域`, `背景技术`, `发明内容`, `附图说明`, `具体实施方式`, and `实施例`, optionally with leading Markdown heading markers or Chinese ordinal punctuation. Sections partition the source into exact UTF-16 spans; claims inside the claims section, or in all-`other` documents, carry their spans, independent or dependent classification, and sorted referenced claim numbers. Numbering findings classify duplicate, out-of-order, gap, and malformed claim or bracketed-paragraph markers.

### Candidate staging

`ManagedDocumentWriter` binds one host call to `createCaseHostWriter` and a service producer identity. Create derives the stable resource identity from `operationId`, writes or reuses the `case.resource`, metadata, and immutable content object, then registers one candidate targeting a `null` base revision. Save resolves the target document and base metadata, checks the committed head against `baseRevisionId` when the operation has no candidate yet, writes the content object, and registers one candidate targeting the base revision with the base metadata record.

### Source map

| File | Role |
|---|---|
| [`src/types.ts`](src/types.ts) | Client-safe service payloads, analysis results, and writing error codes |
| [`src/errors.ts`](src/errors.ts) | `PatentWritingError` carrying stable domain codes |
| [`src/document-analysis.ts`](src/document-analysis.ts) | Deterministic section, claim, and numbering analysis |
| [`src/case-model.ts`](src/case-model.ts) | Committed case projection indexing for documents, projects, and PDF materials |
| [`src/managed-document-writer.ts`](src/managed-document-writer.ts) | Idempotent create and save candidate staging through the host case writer |
| [`src/service.ts`](src/service.ts) | `PatentWritingService`, configuration resolution, and public host methods |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Patent case protocol](../patent-case/README.md) — record validation, projections, operations, and host writer primitives used here.
- [Patent case adoption](../patent-case-adoption/README.md) — how legacy directories become projects and adopted files with `patent.adoption.file` metadata.

-----

<a id="model-experience"></a>
## Model Experience

### Managed writing host service

#### What the model sees

None; `patentWriting` registers no tools, prompt sections, or Session events. Its document reads, analysis results, and candidate results are returned only to direct service callers, and a later tool or workbench consumer owns any model-facing rendering.

#### Token effect

None; the service adds no request tokens.

#### KV Cache effect

None; the service neither assembles nor alters model requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Managed case packages only** — the service requires `ctx.patentCase` and a configured `workspaceRoot`; legacy directories, local SQLite state, and direct path access are not supported.
- **Candidate staging only** — create and save register immutable candidates; adopting a candidate, publishing commits, restoring draft state, and materializing readable files are not implemented here, and no commit is created by this package.
- **No Remote or client surface yet** — the host service is not exposed through Typert Remote and no writing workbench UI consumes it; callers in this increment are direct Host service users.
- **Plain UTF-8 documents and PDF bytes only** — document reads decode strict UTF-8 and analysis accepts text; DOCX extraction, export, PDF text extraction, OCR, and rendering are outside this package.
- **Single committed heads** — unresolved multiple heads, unavailable content states, and unsupported writing resources fail closed instead of selecting a version or merging branches.
- **No rename or delete operations** — document paths and identities are immutable once staged; moving, renaming, or deleting a document resource requires a later capability.

<a id="dev-note"></a>
### Dev Note

None.
