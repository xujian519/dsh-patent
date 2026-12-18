---
description: "Read-only patent figure workbench Host plugin: confined case reading, immutable version snapshots, SVG media, located issues, and typed Remote methods for the Web workbench."
kind: "package-reference"
---

# @deepseek-ai/dsh-patent-workbench

English | [中文](README.zh.md)

## Summary

The Host half of the read-only patent figure workbench. It reads a configured case root, resolves each case inside that root, recomputes four-state figure checks from immutable artifacts without any approval shortcut, and exposes the results through the `patentWorkbench` Typert Remote namespace. It never writes to a case directory, never sends filesystem paths or secrets to the browser, and reports unavailable capabilities with explicit reasons.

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

The Remote namespace exposes `listCases`, `readCaseSummary`, `listFigureVersions`, `readFigureSnapshot`, `readFigureVersionSnapshot`, `readFigureMedia`, `readFigureVersionMedia`, and `readSpecificationParagraph`. Each snapshot is bound to one `artifactRef` and `artifactDigest`; the media payload is accepted by the browser only when its artifact ref, artifact digest, and SVG digest match the snapshot. Historical versions are read by their immutable artifact ref after a newer build advances the current pointer.

Security failures use stable `WorkbenchError` codes inside the `workbench/request-failed` Remote failure: path-like case ids return `INVALID_CASE_ID`, path-like figure ids or artifact refs return `PATH_NOT_ALLOWED`, cross-case pointers or artifacts return `CROSS_CASE_REFERENCE`, missing or corrupted artifacts return `ARTIFACT_UNREADABLE`, and SVG digest mismatches return `SVG_HASH_MISMATCH`. Missing artifacts and missing SVG sources are reported explicitly; the reader never substitutes another version or invents a passing check.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Case reader

`WorkbenchCaseReader` confines every filesystem path inside the configured root, validates pointer filenames against figure identity, reads artifacts through the case artifact store, and verifies artifact, geometry, SVG, and specification digests. It recomputes checks through the shared `buildPdirFigureChecks` implementation. No approval verifier is wired in W1, so semantic evidence support remains `not_assessed` instead of being assumed approved.

### Issues and locations

`buildFigureIssues` turns check findings, assessment gaps, and PDIR figure issues into `FigureIssue` rows with measured values, rule sources, and locations. Part and annotation issues derive a millimetre region from PDIR-G elements and anchors; specification references are emitted only when the source text resolves the cited paragraph. Duplicate figure numbers, deleted components, and missing specification text produce explicit non-locatable or unquoted outcomes.

### Source map

| File | Role |
|---|---|
| [`src/case-reader.ts`](src/case-reader.ts) | Confined case, pointer, artifact, media, version, and paragraph reading |
| [`src/figure-issues.ts`](src/figure-issues.ts) | Issue construction, measurement extraction, and issue location |
| [`src/rpc.ts`](src/rpc.ts) | `PatentWorkbenchService` Remote methods and error mapping |
| [`src/types.ts`](src/types.ts) | Client-safe payloads and the `workbench/request-failed` failure declaration |

Typert generates the Host and Client Remote artifacts exposed by `./typert` and `./remote`.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Patent figures subsystem](../../../docs/subsystems/patent-figures.md) — immutable sources, figure checks, and workbench DTO contracts.
- [Remote assembly](../../api/remotes/README.md) — how the generated `patentWorkbench` contribution reaches clients.
- [Workbench view](../../client/ui-patent-workbench/README.md) — the browser half that renders these snapshots.

-----

<a id="model-experience"></a>
## Model Experience

None, as this read-only workbench service reads case artifacts for the browser and registers nothing model-facing.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Read-only scope** — no edit, patch, or approval command is exposed; restricted annotation editing belongs to W2.
- **No approval verifier** — semantic evidence confirmation stays `not_assessed` because W1 supplies no approval key or issuer.
- **Required manifest** — directories without `workbench-case.json` are ignored, and the reader does not guess a legacy case layout.
- **Preview-only capabilities** — B3 reduced-copy review, B4 finished-document review, D4 coverage matrix, electronic delivery, and native XML delivery report unavailable with reasons; the reduced preview is a visual aid.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
