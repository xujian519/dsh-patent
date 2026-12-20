---
description: "Read-only discovery, classification, and adoption preview for legacy patent case directories, with deduplicated space estimates and path-free candidate identifiers."
kind: "package-reference"
---

# @deepseek-ai/dsh-patent-case-adoption

English | [中文](README.zh.md)

## Summary

This package turns legacy patent case directories into a read-only adoption preview. It discovers candidate case roots from matter logs, workbench manifests, run records, and artifact stores; classifies files and project hints; parses current and legacy matter-log entries; resolves reference clues against included files; and reports per-case deduplicated space, exclusions, missing references, and confirmation-required ambiguities without exposing raw paths. It never changes source files and never writes a case package; confirmed adoption is a separate, explicit step.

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

Old `artifacts/index.json` files are only discovery clues. They never establish a current version, prove that a log reference exists, or become case records; confirmed adoption assigns new random identities and creates records in a separate flow.

<a id="discovery-rules"></a>
## Discovery rules

- A directory becomes a candidate root when it directly carries `_matter-log.md`, `workbench-case.json`, a `workflow-runs` directory, or an `artifacts` directory. If the scanned root is explicitly a single case directory with no marker, a standard layout directory such as `04-撰写` makes that root a candidate.
- Files inside a nested candidate belong to the nearest candidate root; `childCandidateIds` lists direct children. Files outside every candidate appear under `unassigned` and require an explicit user ownership decision.
- The default exclusion policy prunes hidden directories, backup names containing `备份`, `backup`, or `旧版`, program environments (`venv`, `node_modules`, `site-packages`), caches (`__pycache__`, `dist`, `build`, `_build`, `_索引`), temporary directories (`99-临时文件夹`, `_box_xfer`, `tmp`, `temp`), top-level `data`, and `_patent-case` package trees. Hidden files, `.DS_Store`, `Thumbs.db`, `desktop.ini`, temporary files (`*.tmp`, `*.temp`, `*.part`, `*.swp`, `*.swo`, `*.crdownload`, `~$*`, `*~`), symlinks, unreadable entries, and other non-regular entries are excluded and counted by reason.
- Symlinks inside a scanned root are never followed. Directory and file paths are visited in deterministic UTF-8 order, and a scan only opens included files read-only with no-follow protection on POSIX systems.

<a id="preview-and-privacy"></a>
## Preview and privacy

- Every candidate has an anonymous `previewId` derived from the resolved root, candidate-relative location, and a SHA-256 fingerprint over the candidate's included files. The result exposes no raw paths, file names, or case numbers. `matterId` is `null` during discovery; adoption assigns a new random `MatterId` after user confirmation.
- Content roles (`received-original`, `draft`, `analysis`, `figure`, `workflow-record`, `unknown`), project hints (`application-drafting`, `office-action-response`, `reexamination-or-invalidation`, `figure-workbench`, `shared`), and area kinds are directory and filename hypotheses only. Every hint carries `requiresUserConfirmation: true`.
- `space.estimatedObjectBytes` sums per-candidate deduplicated bytes and unassigned deduplicated bytes: the object floor when each candidate is adopted as its own case without cross-case object sharing. `workspaceUniqueBytes` and `crossCaseDuplicateBytes` are informational, and records, backups, and synchronization overhead are outside the estimate.
- `exclusions` counts pruned directories, files, and bytes by reason. Matter-log artifact and supersede references count as found only when they resolve to an included regular file inside the scanned root; excluded, symlinked, missing, or outside-root targets remain unresolved.

<a id="model-experience"></a>
## Model Experience

### Adoption scanner library

#### What the model sees

This package registers no tools, prompt sections, or Session events and adds no model-visible text; `scanLegacyWorkspace` is a direct library call. A later adoption tool or UI owns any model-facing explanation of the preview.

#### Token effect

None; the library contributes no request tokens.

#### KV Cache effect

None; it does not alter model requests or reusable prefixes.

## Known Limitations and Deferred Work

- **Classification is heuristic** — content roles, project hints, and candidate area kinds come from directory and file names; the scanner does not inspect document content, PDFs, OCR, or semantic relations, and every hint requires user confirmation.
- **No adoption commit** — this package only previews. Creating bootstrap records, project ownership, snapshots, anchors, and adoption commits belongs to the separate adoption flow, and no file in the scanned root is changed here.
- **References resolve only within one scanned root** — a log reference is found only when it resolves to an included regular file in the same scan; absolute paths outside the root, excluded backups or temporary content, symlinks, and missing targets stay unresolved.
- **No synchronization state** — discovery runs on one local filesystem; iCloud download or upload state, multi-device concurrent adoption, and conflict reconciliation are outside this package.

### Dev Note

None.
