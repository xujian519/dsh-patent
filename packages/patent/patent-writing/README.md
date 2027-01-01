---
description: "Managed patent-writing Typert Remote host service: committed document and material reads, deterministic text analysis, and staged document candidates over the public patent-case contract."
kind: "package-reference"
---

# @deepseek-ai/dsh-patent-writing

English | [中文](README.zh.md)

## Summary

The managed patent-writing Host service reads committed writing documents and PDF materials from public patent-case packages, analyzes plain-text documents deterministically, and stages document create or save candidates without publishing commits. It registers the `patentWriting` Typert Remote service, which reaches case data only through `ctx.patentCase` and the host-only case writer.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Mount the plugin with a non-empty `workspaceRoot` and an available `ctx.patentCase`. `materialListLimit` bounds `listMaterials` results and defaults to 200 with a minimum of 1; `materialReadMaxBytes` bounds `openMaterial` reads and defaults to 33554432 bytes with a minimum of 1024; `documentReadMaxBytes` bounds `readDocument`, `analyzeDocument`, `exportDocument`, `restoreDocumentCandidate`, snapshot restores, and recovery drafts and defaults to 16777216 bytes with a minimum of 1024; `docxArchiveEntryLimit` and `docxUncompressedByteLimit` bound DOCX extraction from the `docx-kit` defaults when omitted and must be positive integers. An empty workspace, an out-of-range limit, or a missing `ctx.patentCase` fails with `INVALID_CONFIG` at load or with `writing/service-unavailable` on the first case call; there is no legacy filesystem fallback.

The service exposes the `patentWriting` Remote namespace through `@Remote` on its public methods, and its package manifest publishes generated `./typert` and `./remote` entries. Each Remote call reads caller identity only from the Gateway invocation context; no request field supplies a principal, and case reads and writes stay checked per case through `ctx.patentCase`. Non-owner callers need a `remoteAccess` policy grant matching the call resources: `listAuthorizedMatters` touches `global`, while every other method names the `patent-matter` resource read from its `matterId` argument. Every matter-scoped call also evaluates active case restrictions through the public projection with stable writing actions: `writing.case.read` for case and material listings plus local index reads, `writing.document.read` for document access, `writing.document.analyze` for analysis, `writing.material.read` for material bytes, `writing.index.rebuild` for index rebuilds, `writing.document.{create,save,rename,adopt,snapshot.create,export}` for document mutations, and `writing.recovery.{read,write,clear}` for recovery drafts; denied or unevaluable actions fail with `writing/operation-not-allowed` and `details.patentCaseCode: POLICY_DENIED`. Export, recovery draft writes and clears, and local index rebuilds require case write access through `ctx.patentCase.assertCaseAccess` before local side effects, while reads require read access, and authorization is rechecked on every call and durable write. Case protocol failures map onto stable Remote codes: `writing/operation-not-allowed`, `writing/case-not-adopted`, `writing/restriction-changed`, `writing/revision-stale`, `writing/content-waiting`, `writing/document-conflict`, `writing/operation-outcome-unknown`, `writing/service-unavailable`, and `writing/case-unreadable`, with the original protocol category in `details.patentCaseCode`; local validation and storage refusals use `writing/invalid-input`, `writing/project-not-found`, `writing/document-not-found`, `writing/document-unreadable`, `writing/document-too-large`, `writing/material-not-found`, `writing/material-unreadable`, and `writing/material-too-large`. Cancellation surfaces as `gateway/cancelled`.

The `patentWriting` service exposes committed case state. `listAuthorizedMatters` returns sorted case identities authorized for the configured workspace; visibility is filtered by per-case read authorization only, while case restriction rules govern matter-scoped actions rather than case discovery. `openCase` groups committed documents by project and includes project identities from valid `patent.adoption.project` records and project-scoped resources, with titles from those project records. `listDocuments` filters one project, `readDocument` checks the declared revision byte length against `documentReadMaxBytes` before loading and reads one exact revision or the unique committed head as strict UTF-8 text, and `analyzeDocument` binds deterministic sections, claims, and numbering issues to that exact revision. Unresolved multi-head resources, unavailable content states, invalid metadata, duplicate revision records, and unsupported writing resources fail closed with a stable `writing/*` Remote failure code.

`listMaterials` returns committed `patent.adoption.file` resources that look like PDFs by `.pdf` path suffix or `application/pdf` media type, sorted by case-relative path and resource identity, with `total` and `truncated` reporting application of `materialListLimit`. `openMaterial` checks the declared revision length against `materialReadMaxBytes` before loading, rejects larger revisions with `writing/material-too-large`, reads one exact revision or unique head through `readCaseRevision`, verifies the surfaced digest and metadata identity, and returns base64-encoded PDF bytes without parsing them.

`createDocumentCandidate` and `saveDocumentCandidate` stage immutable candidates and never publish a commit or create readable files. Each call uses its `operationId` with `beginOperation`; retrying the same request returns `status: 'replayed'` with the existing candidate. A create requires an existing project and a path that no committed or staged document in that project uses, while a save rejects a base revision that is no longer the committed head; failures use `writing/project-not-found`, `writing/document-conflict`, or `writing/revision-stale`. Staging calls for one case are serialized by the service, recheck the case restriction generation before writing, and observe cancellation before every durable write. A restriction generation advance makes existing candidates stale with the recorded restriction reason, and retries cannot revive them; candidate registration and commit publication recheck the generation under the case write lock and reject late results with `writing/restriction-changed`. A created document resource identity is derived from the canonical create intent and `operationId`, and its metadata record uses the `patent.writing.document` domain kind.

`createDocumentCandidate`, `saveDocumentCandidate`, `renameDocumentCandidate`, `restoreDocumentCandidate`, and `restoreDocumentSnapshotCandidate` stage immutable candidates without publishing commits. `renameDocumentCandidate` keeps the document resource identity and writes a new metadata record, so earlier revisions keep their old path metadata; it rejects a conflicting project path or a stale base. `restoreDocumentCandidate` copies text from an exact older revision into a new candidate based on the caller's current base revision, and `restoreDocumentSnapshotCandidate` does the same from an immutable named snapshot record.

`adoptDocumentCandidate` verifies that the candidate is ready and current, writes the `case.revision`, and publishes one `case.commit` referencing the candidate through the host writer. If the commit or materialization fails partway through, replaying the same `operationId` and request reuses the recorded commit and retries materialization. Successful adoption materializes a readable workspace file: explicit `materializeRelativePath` wins, a new document defaults to its project-relative path, and a later revision defaults to a version-suffixed sibling such as `docs/spec.<short-revision>.md`. Materialization never replaces a bound file and reports conflicts as `writing/document-conflict`.

`listDocumentVersions` returns committed revisions ordered oldest first by creation time and revision identity. `createDocumentSnapshot` records a named immutable `patent.writing.snapshot` record and commit bound to one exact revision; `listDocumentSnapshots` returns committed snapshots for one document, and snapshot creation replays through its commit operation. `exportDocument` writes exact committed UTF-8 text for a `txt` or `markdown` request to an exclusive workspace path, rejects overwriting existing files, package-internal paths, and symlink escapes, and preserves a leading UTF-8 BOM with the exact revision digest; before writing it rechecks case write access and active restrictions. `extractDocxDocument` projects a committed writing document or adopted file DOCX through `docx-kit`, applying the configured archive budgets and returning recoverable archive, XML, and empty-text problems. `writeRecoveryDraft`, `readRecoveryDraft`, and `clearRecoveryDraft` keep local editor recovery text under `patentCase.config.deviceRoot/writing-recovery`, isolated by trusted principal, profile, matter, project, document, editor instance, and base revision; writes with an edit sequence not newer than the stored draft return `status: 'ignored'` and leave the newer draft intact, and queued writes or clears recheck case write access and active restrictions immediately before the local file side effect. `readLocalIndex` and `rebuildLocalIndex` expose the rebuildable case catalog summaries backed by `ctx.patentCase`; `readLocalIndex` reads the current case projection to evaluate active restrictions before returning the cached summary, and `rebuildLocalIndex` requires case write access through `ctx.patentCase.assertCaseAccess` before rebuilding.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Committed state indexing

`ManagedWritingSnapshot` reads one case projection with the shared application capability set and queries it through `indexCaseProjection` from `@deepseek-ai/dsh-patent-case` instead of indexing raw records itself. It resolves `patent.writing.document` resources to their exact `case.revision` record and one referenced metadata record, validates resource, project, revision, and metadata ownership, and rejects ambiguous single-head state. Document metadata holds `resourceId`, `projectId`, `relativePath`, `documentType`, and `operationId`; material metadata comes from `patent.adoption.file` and must match the resource and revision identities. Project identities come from project records and project-scoped resources, and optional titles come from valid `patent.adoption.project` records with the first title per project winning.

### Deterministic text analysis

`analyzeDocumentText` scans plain text line by line without normalization that changes source offsets. It recognizes patent headings such as `权利要求书`, `说明书`, `说明书摘要`, `说明书附图`, `技术领域`, `背景技术`, `发明内容`, `附图说明`, `具体实施方式`, and `实施例`, optionally with leading Markdown heading markers or Chinese ordinal punctuation. Sections partition the source into exact UTF-16 spans; claims inside the claims section, or in all-`other` documents, carry their spans, independent or dependent classification, and sorted referenced claim numbers. A claim that declares a dependent reference stays `dependent` even when its claimed numbers cannot be resolved; top-level headings use the shared `matchClaimHeading` rule, so decimal subitems such as `2.1` stay in the parent claim and `1）` list items do not start claims. Reference expressions parse ranges and list connectors such as `、`, `或`, `或者`, `和`, and `及`; a reversed or wider-than-100 range keeps its endpoints in `references` and adds a `referenceIssues` entry (`reversed-range` or `range-too-wide`), while unresolved, self, later, or missing references add `unresolved-reference` entries carrying the source offset, raw fragment, and parsed numbers. Numbering findings classify duplicate, out-of-order, gap, and malformed claim or bracketed-paragraph markers. Full-width claim numbers, references, and paragraph markers (`１．`, `权利要求１`, `[０００１]`, `［０００１］`) yield the same claims, references, types, and numbering findings as their half-width forms, while section text, claim text, and offsets keep the source.

### Candidate staging

`ManagedDocumentWriter` binds one host call to `createCaseHostWriter` and a service producer identity, and the service serializes staging calls per case. Create validates the project, derives the stable resource identity from `operationId`, checks committed and staged document paths, writes or reuses the `case.resource`, metadata, and immutable content object, then registers one candidate targeting a `null` base revision. Save resolves the target document and base metadata, checks the committed head from a fresh snapshot against `baseRevisionId` when the operation has no candidate yet, writes the content object, and registers one candidate targeting the base revision with the base metadata record. Both paths compare the fresh restriction generation with the operation intent before writing and check the call signal before every durable write.

### Document lifecycle, snapshots, export, and recovery

Candidate adoption publishes a new revision whose parent is the candidate target base and uses a revision identity derived from the commit `operationId`. The commit record references the ready candidate; candidate acceptance is not encoded as a separate decision record because committed candidates become stale against their old base. Mutating operations serialize per matter in the host service, derive deterministic identities from operation ids, and compare the fresh restriction generation with the operation intent before durable writes. Snapshot records and commits hold immutable revision metadata and content digests for listing and restore, while recovery drafts remain device-local temporary state outside the case package. Export paths are checked lexically and after `realpath` before exclusive creation, and DOCX extraction reads committed bytes only through `readCaseRevision` with configured extraction budgets.

### Source map

| File | Role |
|---|---|
| [`src/types.ts`](src/types.ts) | Client-safe service payloads, analysis results, and writing error codes |
| [`src/errors.ts`](src/errors.ts) | Remote failure construction and `PatentCaseProtocolError` classification onto `writing/*` codes |
| [`src/document-analysis.ts`](src/document-analysis.ts) | Deterministic section, claim, and numbering analysis |
| [`src/case-model.ts`](src/case-model.ts) | Committed case projection indexing for documents, projects, and PDF materials |
| [`src/managed-document-writer.ts`](src/managed-document-writer.ts) | Idempotent candidate staging, rename, adoption, commit publication, and materialization |
| [`src/document-snapshots.ts`](src/document-snapshots.ts) | Immutable named snapshot records, listing, and commit creation |
| [`src/document-export.ts`](src/document-export.ts) | Exclusive workspace export for exact committed text |
| [`src/recovery-drafts.ts`](src/recovery-drafts.ts) | Device-local recovery drafts isolated by principal, profile, editor, and base revision |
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

None; `patentWriting` registers no tools, prompt sections, or Session events. Its document reads, analysis results, and candidate results are returned only to direct service callers and Remote clients, and a later tool or workbench consumer owns any model-facing rendering.

#### Token effect

None; the service adds no request tokens.

#### KV Cache effect

None; the service neither assembles nor alters model requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Managed case packages only** — the service requires `ctx.patentCase` and a configured `workspaceRoot`; legacy directories, local SQLite state, and direct path access are not supported.
- **Client view is opt-in** — the writing view lives in `@deepseek-ai/dsh-client-ui-patent-writing` and reads this service through the `patentWriting` Remote namespace; the shipped Web composition keeps that row disabled and does not mount this Host service, so a deployment mounts the service and enables the row in a profile patch.
- **Plain UTF-8 documents and PDF bytes** — document reads decode strict UTF-8 and analysis accepts text; DOCX extraction is limited to committed writing documents and adopted files, while PDF text extraction, OCR, rendering, and DOCX editing are outside this package.
- **Single committed heads** — unresolved multiple heads, unavailable content states, and unsupported writing resources fail closed instead of selecting a version or merging branches; a commit refuses to publish across multiple case commit heads.
- **Snapshots and recovery drafts are not backups** — named snapshots bind exact revisions in the case package and recovery drafts stay in device-local temporary storage; neither replaces full case-package backups.
- **No delete operation** — deleting a document resource or clearing case objects remains outside the writing service.

<a id="dev-note"></a>
### Dev Note

None.
