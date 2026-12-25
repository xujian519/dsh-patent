---
description: "Read-only discovery, classification, adoption preview, and confirmed immutable adoption commits for legacy patent case directories."
kind: "package-reference"
---

# @deepseek-ai/dsh-patent-case-adoption

English | [中文](README.zh.md)

## Summary

This package turns legacy patent case directories into a read-only adoption preview and commits one user-confirmed candidate into a new immutable case package. It discovers candidate case roots from matter logs, workbench manifests, run records, and artifact stores; classifies files and project hints; parses current and legacy matter-log entries; resolves reference clues against included files; and reports per-case deduplicated space, exclusions, missing references, and confirmation-required ambiguities without exposing raw paths. Scans never change source files or write a case package; only the separate explicit `adoptLegacyCandidate` call reads the matched files into a new package.

## Table of Contents

- [Public API](#public-api)
- [Discovery rules](#discovery-rules)
- [Preview and privacy](#preview-and-privacy)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="public-api"></a>
## Public API

`scanLegacyWorkspace(root, options?)` scans one legacy work root, while `scanLegacyWorkspaces(roots, options?)` accepts a list, removes duplicate resolved paths, and merges the previews. Both return an `AdoptionScanResult` containing `preview`, `unassigned`, `space`, `exclusions`, and `validation`; callers must check `validation.passed` before treating the report as adoption evidence. `parseMatterLog` and `parseLegacyArtifactIndex` expose the clue parsers used by the scanner, and `validateAdoptionScanResult` recomputes the reconciliation checks.

`AdoptionScanError` carries stable codes for invalid options, an empty or invalid root, a missing or non-directory root, an unreadable root, and cancellation. Pass an `AbortSignal` through `options.signal` to stop a large scan between filesystem reads.

`adoptLegacyCandidate(service, request, scanOptions?)` performs the explicit confirmed step. The caller supplies a new `MatterId`, a new `OperationId` used as the idempotency key, the confirmed `previewId` and `fingerprint`, an authorized workspace, and a host producer identity. The function re-scans the roots, rejects a missing or changed preview with `REVISION_STALE`, reads every confirmed file again through a no-follow descriptor, and verifies its exact digest and byte length before writing. It creates one bootstrap, one adoption summary, one `patent.adoption.project` record for each confirmed non-shared project hint, one `patent.adoption.file` snapshot plus one resource and initial revision per file, non-authoritative `patent.adoption.legacy-clue` records for `_matter-log.md` and old `artifacts/index.json`, and one initial commit. Identical bytes share one content-addressed object while every file keeps its own resource and revision. Unconfirmed project hints keep their files as shared resources; unassigned files outside every candidate are never included. Legacy files are only read, never renamed, moved, or modified. Existing-package inspection and adoption commits declare the shared application-case capability set so replay can traverse project, compatibility, and handoff records.

Retrying the same complete request with the same `operationId` and producer principal against the existing package re-scans the confirmed roots, verifies the existing summary and commit against the plan's exact record digests, and returns the existing commit with `status: 'replayed'` without rewriting records; a missing device-local operation result is recovered from the existing ready commit. A different operation, request, producer identity, or device principal against an already initialized matter, or an existing summary or commit that differs from the confirmed plan, fails with `WORKSPACE_CONFLICT` before writing any record; the existing commit stays ready and its revisions stay readable. The decision compares the complete bootstrap digest, producer, preview identity, projects, and existing commit before writes, and a resume also verifies planned resource, revision, project, and summary identities before persisting. If the package contains several initialization records, the call proceeds only after the user records a primary bootstrap with `ctx.patentCase.selectPrimaryBootstrap`; that selected record must match this adoption operation and evidence fingerprint. An unselected or mismatched primary fails closed with `WORKSPACE_CONFLICT` without adding records, and unselected bootstraps are preserved without merging. Adopting the same legacy material as a separate case requires a new `MatterId`. Confirmed initializations on one device are serialized by `CaseInitializationLock`, while the first commit still publishes through the normal case write lock.

Old `artifacts/index.json` files are only discovery clues. They never establish a current version, prove that a log reference exists, or create candidate or decision state. When adopted, their parsed entries and matter-log entries are preserved in `patent.adoption.legacy-clue` records marked `authoritative: false`.

<a id="discovery-rules"></a>
## Discovery rules

- A directory becomes a candidate root when it directly carries `_matter-log.md`, `workbench-case.json`, a `workflow-runs` directory, or an `artifacts` directory. If the scanned root is explicitly a single case directory with no marker, a standard layout directory such as `04-撰写` makes that root a candidate.
- Files inside a nested candidate belong to the nearest candidate root; `childCandidateIds` lists direct children. Files outside every candidate appear under `unassigned` and require an explicit user ownership decision.
- The default exclusion policy prunes hidden directories, backup names containing `备份`, `backup`, or `旧版`, program environments (`venv`, `node_modules`, `site-packages`), caches (`__pycache__`, `dist`, `build`, `_build`, `_索引`), temporary directories (`99-临时文件夹`, `_box_xfer`, `tmp`, `temp`), top-level `data`, and `_patent-case` package trees. Hidden files, `.DS_Store`, `Thumbs.db`, `desktop.ini`, temporary files (`*.tmp`, `*.temp`, `*.part`, `*.swp`, `*.swo`, `*.crdownload`, `~$*`, `*~`), symlinks, unreadable entries, and other non-regular entries are excluded and counted by reason.
- Symlinks inside a scanned root are never followed. Directory and file paths are visited in deterministic UTF-8 order, and a scan only opens included files read-only with no-follow protection on POSIX systems.

<a id="preview-and-privacy"></a>
## Preview and privacy

- Every candidate has an anonymous `previewId` derived from the resolved root, candidate-relative location, and a SHA-256 fingerprint over the candidate's included files. The result exposes no raw paths, file names, or case numbers. `matterId` is `null` during discovery; the caller supplies a fresh random `MatterId` when confirming adoption.
- Content roles (`received-original`, `draft`, `analysis`, `figure`, `workflow-record`, `unknown`), project hints (`application-drafting`, `office-action-response`, `reexamination-or-invalidation`, `figure-workbench`, `shared`), and area kinds are directory and filename hypotheses only. Every hint carries `requiresUserConfirmation: true`.
- `space.estimatedObjectBytes` sums per-candidate deduplicated bytes and unassigned deduplicated bytes: the object floor when each candidate is adopted as its own case without cross-case object sharing. `workspaceUniqueBytes` and `crossCaseDuplicateBytes` are informational, and records, backups, and synchronization overhead are outside the estimate.
- `exclusions` counts pruned directories, files, and bytes by reason. Matter-log artifact and supersede references count as found only when they resolve to an included regular file inside the scanned root; excluded, symlinked, missing, or outside-root targets remain unresolved.

<a id="model-experience"></a>
## Model Experience

### Adoption library

#### What the model sees

This package registers no tools, prompt sections, or Session events and adds no model-visible text; `scanLegacyWorkspace` and `adoptLegacyCandidate` are direct library calls. A later adoption tool or UI owns any model-facing explanation of preview or confirmation results.

#### Token effect

None; the library contributes no request tokens.

#### KV Cache effect

None; it does not alter model requests or reusable prefixes.

## Known Limitations and Deferred Work

- **Classification is heuristic** — content roles, project hints, and candidate area kinds come from directory and file names; the scanner does not inspect document content, PDFs, OCR, or semantic relations, and every hint requires user confirmation.
- **Adoption commit requires an explicit caller decision** — `adoptLegacyCandidate` commits only one confirmed candidate with its exact preview fingerprint. Adopting unassigned files and turning legacy clues into formal versions or decisions remain separate flows; no scanned source file is changed here.
- **References resolve only within one scanned root** — a log reference is found only when it resolves to an included regular file in the same scan; absolute paths outside the root, excluded backups or temporary content, symlinks, and missing targets stay unresolved.
- **No synchronization state** — discovery and adoption run on one local filesystem; iCloud download or upload state, multi-device concurrent adoption, and conflict reconciliation are outside this package. Repeated-initialization primary selection is owned by `@deepseek-ai/dsh-patent-case`.

### Dev Note

None.
