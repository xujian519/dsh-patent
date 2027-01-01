---
description: "Patent figure workbench Host plugin: confined case reading, immutable version snapshots, SVG media, located issues, opt-in restricted annotation revisions, and typed Remote methods for the Web workbench."
kind: "package-reference"
---

# @deepseek-ai/dsh-patent-workbench

English | [中文](README.zh.md)

## Summary

The Host half of the patent figure workbench. It reads a configured case root, resolves each case inside that root, recomputes four-state figure checks from immutable artifacts, and exposes the results through the `patentWorkbench` Typert Remote namespace. When restricted editing is enabled and an approval signer is configured, it also applies bounded annotation patches through the existing bridge and Solver, publishes shadow revisions awaiting approval, and records a new `figure-semantic` receipt. It never sends filesystem paths or secrets to the browser and reports unavailable capabilities with explicit reasons.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Configure `caseRoot` with the directory holding `<caseId>/` case directories. A case directory contains `workbench-case.json` (schema version 1, `caseId`, `applicationType`, optional `title` and `abstractFigureNumber`), immutable sources under `figure-sources/`, and content-addressed artifacts under `artifacts/`. `workbench-case.json` may carry a draft and other case metadata; the reader uses only the manifest fields and the immutable sources.

Set `mode: 'managed'` with an authorized `workspaceRoot` to read managed case packages through `ctx.patentCase`; this mode never falls back to `caseRoot`. Each managed case exposes its stable `MatterId` as `caseId`. Existing caseId-only Remote methods read only the shared `scope: 'shared'` `patent.figure.workbench` compatibility projection; when a case has only committed project projections those methods return `PROJECT_REQUIRED`, and `listCases` skips the case. Project-scoped reads pass an explicit `ProjectRef { matterId, projectId }` and select exactly one `scope: 'project'` projection for that project. `listProjects` enumerates only committed project workbench resources visible to the caller, attaches committed project metadata when available, and returns an unsupported empty catalog in legacy mode. Shared compatibility and project projections never substitute for each other; multiple project projection resources or divergent project heads return `PROJECT_AMBIGUOUS`, while a missing or wrong project returns `PROJECT_NOT_FOUND`. On the shared compatibility path, divergent heads continue to fail with `ARTIFACT_UNREADABLE`. Successive committed revisions of the selected resource follow its head, and artifact and source bytes are read from exact revisions and verified against their declared digests, while remote callers are checked per case through `ctx.patentCase`'s trusted invocation context and registered authorizers. Cases without a committed shared projection are skipped by `listCases`, and ambiguous or malformed shared projections fail with `ARTIFACT_UNREADABLE`. With restricted editing enabled, `applyAnnotationPatch` stages geometry, SVG, and a shadow artifact through a call-scoped `CaseToolScope`, registers one candidate, commits immutable resource revisions, and materializes new files under `04-撰写/figure-sources/<figureId>/`; `approveRevision` signs and stores a `figure-semantic` receipt through the same scope, commits the approved artifact, and materializes it. Managed summaries report `restricted-edit` from the deployment configuration, and snapshots verify committed `figure_review` receipts through their package metadata and immutable object bytes before reporting evidence checks as approved. Managed writes never create `artifacts/` or `figure-sources/current/`; replaying the same request returns the existing result, and stale candidates or conflicting requests fail closed. A committed revision remains successful when readable-file materialization fails, and replaying the request retries materialization from the same commit. Figure ids reject colon-bearing identifiers so committed ids remain valid materialization path segments. Shared compatibility revisions continue through `applyAnnotationPatch` and `approveRevision`; these caseId-only commands never select a project projection. `applyProjectAnnotationPatch` and `approveProjectRevision` take an explicit `ProjectRef`, derive operation and queue identities from the full ProjectRef, write new figure resources with the selected project scope, and recheck the current project head and restriction generation inside the matter write transaction before committing. Project materializations live under `04-撰写/projects/<matterId>/<projectId>/figure-sources/<figureId>/`, while shared compatibility materializations keep `04-撰写/figure-sources/<figureId>/`. Managed reads, scoped writes, commits, and materializations declare the shared application-case capability set so cases containing project, compatibility, or handoff records remain readable and writable. Project projections published by figure handoffs require no `workbench-case.json`; the managed reader resolves them from their committed `patent.figure.workbench` revision and applies the same project-scoped reads, restricted edits, version history, receipt verification, and project materialization paths.

Set `mode: 'device'` with the same authorized `workspaceRoot` to follow the durable device-local workspace confirmation. Before activation, reads use `caseRoot` and legacy annotation writes hold the workspace mode write barrier while rechecking that the workspace is still `legacy`. After `managed-local` is activated for that workspace, calls use managed packages even when `caseRoot` remains configured; each call reads the recorded mode before selecting its reader or writer, a legacy write racing activation either finishes before activation or fails closed, and an unavailable or unauthorized `ctx.patentCase` fails closed without falling back.

The legacy directory layout is a read/write compatibility adapter for existing cases; new capabilities target managed packages and it is scheduled for removal after 2027-06-30, aligned with the released DTO v1 expiry. Configuration selects `legacy`, `managed`, or `device`; each call resolves to the single `legacy` or `managed` effective mode. `WorkbenchCaseSource` and `WorkbenchRevisionCommands` are the shared adapter interfaces implemented by the legacy and managed readers and writers.

The Remote namespace exposes `listCases`, `readCaseSummary`, `listFigureVersions`, `readFigureSnapshot`, `readFigureVersionSnapshot`, `readFigureMedia`, `readFigureVersionMedia`, `readSpecificationParagraph`, `readCoverageMatrix`, `listCadSourceReviewThreads`, and `compareFigureVersions` for legacy or shared compatibility reads, plus project-scoped `readProjectCaseSummary`, `listProjectFigureVersions`, `readProjectFigureSnapshot`, `readProjectFigureVersionSnapshot`, `readProjectFigureMedia`, `readProjectFigureVersionMedia`, `readProjectSpecificationParagraph`, `readProjectCoverageMatrix`, `listProjectCadSourceReviewThreads`, and `compareProjectFigureVersions`. Project read methods take `ProjectRef` and return the selected `projectId`; they use the same snapshot, media, paragraph, coverage, and version-review behavior for the selected project's projection. Each snapshot is bound to one `artifactRef` and `artifactDigest`; the media payload is accepted by the browser only when its artifact ref, artifact digest, and SVG digest match the snapshot. Historical versions are read by their immutable artifact ref after a newer build advances the current pointer. `readCoverageMatrix` builds the D4 technical-feature coverage matrix from the current artifact, re-readable specification, and caller features, and reports missing plan, specification, customer regions, or confirmations as degraded with `complete: false`; `compareFigureVersions` compares two immutable versions read-only, classifies layout versus technical changes, locates original disclosure quotations, verifies claimed-original bases, and marks an old receipt stale when its bound digest no longer matches. `listCadSourceReviewThreads` and `listProjectCadSourceReviewThreads` read back each thread's current head (selected through the `parentRevisionSha256` chain, with deterministic message-time and ref tie-breaking on forks), source, mapping, state, and closure-receipt status, invalidated scopes, and per-view projections; managed mode reads only committed thread evidence records through `ctx.patentCase`, filters by `case` or explicit project scope, and never falls back to `caseRoot`.

Restricted editing is off by default, as are the deployment flags `coverageMatrix`, `mechanicalStructure`, and `mechanicalAssembly`. Capability rows mark `read-only` and the read-only `cad-source-review-threads` query available by default and report `restricted-edit`, B3/B4, D4, mechanical structure/assembly, electronic delivery, and native XML as unavailable with reasons unless their deployment flag is enabled, so read-only availability is never misreported as editability or final delivery; the capability contract test compares the Web and SDK `patent` presets' provider and signing configuration and covers the three baseline cases' read-only endpoints. Set `restrictedEdit: true` together with `approvalIssuer` and `approvalKey` to expose `applyAnnotationPatch`, `approveRevision`, `applyProjectAnnotationPatch`, and `approveProjectRevision`; enabling restricted editing without both signer fields fails at load. A patch request binds the current `artifactRef`, `artifactDigest`, and SVG SHA-256 plus its operations; the Host validates the bindings, applies only move-annotation, relabel, remove-numeral, or set-view-name operations through the shared annotation bridge and Solver, re-renders SVG from PDIR-G, writes new immutable sources and a shadow artifact, and advances the current pointer only after all checks pass. The result reports `awaiting-approval` with the new snapshot while old semantic and delivery approvals stay bound to their old digests. `approveRevision` checks the pending artifact, semantic digest, and delivery eligibility, signs a new `figure-semantic` receipt with the configured deployment key, stores the approved artifact, and publishes it; missing signer configuration returns `APPROVAL_REQUIRED` and narrow-mode revisions are rejected for delivery qualification.

Security failures use stable `WorkbenchError` codes inside the `workbench/request-failed` Remote failure: path-like case ids return `INVALID_CASE_ID`, path-like figure ids or artifact refs return `PATH_NOT_ALLOWED`, cross-case pointers or artifacts return `CROSS_CASE_REFERENCE`, a missing or wrong project returns `PROJECT_NOT_FOUND`, ambiguous project projections return `PROJECT_AMBIGUOUS`, and caseId-only reads of a project-only case return `PROJECT_REQUIRED`. Missing or corrupted artifacts return `ARTIFACT_UNREADABLE`, and SVG digest mismatches return `SVG_HASH_MISMATCH`. Command results return `stale`, `conflict`, or `rejected` with the exact code for stale digests, concurrent writers, invalid anchors, invisible anchors, empty names, and disabled editing. Missing artifacts and missing SVG sources are reported explicitly; the reader never substitutes another version or invents a passing check.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Case reader

`WorkbenchCaseReader` confines every filesystem path inside the configured root, validates pointer filenames against figure identity, reads artifacts through the case artifact store, and verifies artifact, geometry, SVG, and specification digests. It recomputes checks through the shared `buildPdirFigureChecks` implementation and passes the configured approval verifier so a current semantic confirmation can be checked instead of assumed; without signer configuration, semantic evidence support stays `not_assessed`. It also builds the D4 coverage matrix from the current immutable artifact and verified sources and compares two immutable artifacts for E2 review without writing to the case. `readCurrentRevisionContext` returns the verified current artifact, PDIR-G, and SVG text only to the same-package writer. `ManagedWorkbenchCaseReader` extends the reader with managed storage hooks: it reads committed projections and exact revisions through `ctx.patentCase`, supplies verified in-memory sources to `buildPdirFigureChecks`, and reuses the same PDIR, SVG, issue, coverage, and version-review logic. Both readers load `cad_review_thread` records from legacy `artifacts/` or committed managed evidence records and share head selection and projection logic. `WorkbenchCaseSource` is the read-only contract shared by both implementations, and both revision writers implement `WorkbenchRevisionCommands`. Both sides compute highlight regions through the pure `shapePoints`, `boundsRegion`, and `componentRegion` helpers in `src/figure-geometry.ts`, re-exported by `src/types.ts`.

### Restricted revisions

`WorkbenchRevisionWriter` serializes patch and approval commands per case figure, rechecks the request bindings against the current pointer, maps bridge and Solver failures onto stable `WorkbenchError` codes, and writes content-addressed geometry and SVG sources before storing the shadow artifact. It runs the render review on the new SVG, rebuilds the artifact without semantic confirmation, and publishes the new pointer with `deliveryEligible: false` for narrow mode. Approval verifies the pending artifact and semantic digest, signs a `figure-semantic` receipt in memory before any write, persists the receipt and approved artifact, and publishes the approved pointer; cancellation before publication leaves the previous version current. Re-submitting the same base gets `stale`, while a retry after a failed write is idempotent because sources and artifacts are content-addressed.

### Issues and locations

`buildFigureIssues` turns check findings, assessment gaps, and PDIR figure issues into `FigureIssue` rows with measured values, rule sources, and locations. Part and annotation issues derive a millimetre region from PDIR-G elements and anchors; specification references are emitted only when the source text resolves the cited paragraph. Duplicate figure numbers, deleted components, and missing specification text produce explicit non-locatable or unquoted outcomes.

### Source map

| File | Role |
|---|---|
| [`src/case-reader.ts`](src/case-reader.ts) | Confined case, pointer, artifact, media, version, and paragraph reading |
| [`src/case-source.ts`](src/case-source.ts) | Read-only case-source and revision-command interfaces shared by legacy and managed adapters |
| [`src/storage-mode.ts`](src/storage-mode.ts) | Configuration vocabulary and effective legacy/managed mode resolution |
| [`src/managed-case-source.ts`](src/managed-case-source.ts) | Managed compatibility projection, exact-revision loading, and per-case access checks |
| [`src/managed-revision-writer.ts`](src/managed-revision-writer.ts) | Scoped patch, semantic approval, commit, materialization, and replay for managed cases |
| [`src/managed-revision-support.ts`](src/managed-revision-support.ts) | Deterministic operation ids, projection lookups, record validation, and error mapping |
| [`src/revision-plan.ts`](src/revision-plan.ts) | Pure annotation planning, artifact construction, and legacy-compatible error mapping |
| [`src/revision-writer.ts`](src/revision-writer.ts) | Restricted patch application, immutable shadow publication, and semantic re-approval |
| [`src/validation.ts`](src/validation.ts) | Shared case, figure, artifact, digest, and path validation |
| [`src/figure-issues.ts`](src/figure-issues.ts) | Issue construction, measurement extraction, and issue location |
| [`src/rpc.ts`](src/rpc.ts) | `PatentWorkbenchService` Remote methods and error mapping |
| [`src/figure-geometry.ts`](src/figure-geometry.ts) | Shared pure millimetre highlight-region helpers for Host issues and the browser model |
| [`src/types.ts`](src/types.ts) | Client-safe payloads and the `workbench/request-failed` failure declaration |

Typert generates the Host and Client Remote artifacts exposed by `./typert` and `./remote`.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Patent figures subsystem](../../../docs/subsystems/patent-figures.md) — immutable sources, figure checks, and workbench DTO contracts.
- [Remote assembly](../../api/remotes/README.md) — how the generated `patentWorkbench` contribution reaches clients.
- [Workbench view](../../client/ui-patent-workbench/README.md) — the browser half that renders these snapshots and edit controls.

-----

<a id="model-experience"></a>
## Model Experience

None, as this workbench service reads and revises case artifacts for the browser and registers nothing model-facing.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Edits require opt-in and signer config** — `restrictedEdit`, `approvalIssuer`, and `approvalKey` must be configured explicitly; defaults keep the service read-only. A single-sided, empty-within-pair, or whitespace-only signer configuration is rejected when constructing the service, reader, or writer instead of trusting an unsigned issuer.
- **No delivery approval or CAD editing** — the workbench issues only `figure-semantic` re-approval; it never writes delivery receipts, edits SVG paths directly, or offers CAD geometry editing.
- **Narrow revisions stay ineligible** — narrow-mode edits create a shadow revision that cannot be approved for delivery qualification.
- **Required manifest** — directories without `workbench-case.json` are ignored, and the reader does not guess a legacy case layout.
- **Figure workbench scope** — managed mode adapts figure revisions and semantic re-approval here; figure acceptance, review receipts, and delivery records use the same `CaseToolScope` through `patent-tools`, while non-figure write surfaces remain outside this service.
- **Preview-only capabilities** — B3 reduced-copy review, B4 finished-document review, electronic delivery, and native XML delivery report unavailable with reasons; the reduced preview is a visual aid.
- **D4 and mechanical capabilities stay opt-in** — the coverage-matrix and mechanical structure/assembly capability rows become available only when `coverageMatrix`, `mechanicalStructure`, or `mechanicalAssembly` is configured; the coverage matrix stays degraded when the plan, specification, customer regions, or confirmations are missing.
- **Version review is read-only** — `compareFigureVersions` never writes to the case; claimed original quotations must locate verbatim in the original disclosure, and an old receipt cannot approve a version whose bound digest differs.
- **Browser panels for D4/E2 and review threads are not wired yet** — the Host Remote methods are available to API clients; the browser workbench view does not render coverage-matrix, version-review, or CAD review-thread panels.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
