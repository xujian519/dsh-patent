---
description: "Portable patent-case protocol for official DSH Patent entries: immutable records, deterministic projection, operation journal, case-package storage, readable-file materialization, rebuildable local indexing and complete backups."
kind: "package-reference"
---

# @deepseek-ai/dsh-patent-case

English | [中文](README.zh.md)

## Summary

This package defines what an official DSH Patent entry can safely treat as a committed case version. It parses and validates format-version-1 records, hashes exact content bytes, projects immutable observations without filesystem access, owns a device-local journal for operation intents and result references, and provides immutable case-package storage, readable-file bindings, a rebuildable SQLite query index, complete local backups, and isolated restore through host-authorized configured workspaces and OperationContext values. A case package contains immutable files transferred by an ordinary folder, such as iCloud Drive; this package does not claim that a local file is already present on another device.

## Table of Contents

- [Service surface](#service-surface)
- [Protocol behavior](#protocol-behavior)
- [Device-local operation journal](#device-local-operation-journal)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="service-surface"></a>
## Service surface

The default export is a Cordis Host service mounted at `ctx.patentCase`. The package root is the service entry; pure protocol helpers are exported from `@deepseek-ai/dsh-patent-case/protocol` (`canonicalizeJson`, `parseCaseJson`, `newEntityId`, `contentDigest`, `canonicalDigest`, `recordDigest`, `validateRecord`, `projectPatentCase`, `validateOperationIntent`, `resolveOperationIntent`, and `evaluateRestrictions`, with `PatentCaseProtocolError` and the protocol types). The host-only subpath `@deepseek-ai/dsh-patent-case/host` exports the write factory `createCaseHostWriter` and `CaseInitializationLock` for trusted confirmed-initialization flows. `projectPatentCase` accepts record filenames with JSON text, observed content bytes, and supported capability names, then returns records, content, commits, resources, candidates, decisions, and restriction state in stable order.

`Config.workspaces` explicitly lists local workspace roots allowed to contain `_patent-case/packages`; the service does not discover directories implicitly. `listAuthorizedCases(workspaceRoot)` enumerates real package directories visible to the caller after workspace-anchor checks. `readCaseProjection`, `listCaseRevisions`, and `readCaseRevision` read authority directly from package files; `readCaseRevision` returns exact committed bytes and metadata, or the stable failure category (`CONTENT_WAITING`, `CONTENT_CORRUPT`, `CONTENT_CLEARED`, `DEPENDENCY_STALE`, `FORMAT_UNSUPPORTED`, `RECORD_INVALID`, or `REFERENCE_MISSING`). `readCaseObject(workspaceRoot, matterId, digest, options?)` verifies and returns exact immutable object bytes by content digest, including objects referenced only by an uncommitted candidate or evidence record. `beginOperation` mints an instance-private `OperationContext`, and `readOperationResult` reads the stored result reference. Remote invocations derive the caller from `ctx.invocation`; local callers and the owner use configured workspaces, while non-owner principals must be granted per case by an authorizer registered through `registerAccessAuthorizer`, otherwise case operations fail with `AUTHORIZATION_DENIED`.

Arbitrary package mutation is kept off `ctx.patentCase` behind the host-only `CaseHostWriter` returned by `createCaseHostWriter(ctx.patentCase)`: `initializeCasePackage`, `putCaseObject`, `putCaseRecord`, `publishCaseCommit`, `recordOperationResult`, and `recordCaseOperationResult`. These methods require an authorized workspace and a context minted by the same service instance matching the matter and operation; `initializeCasePackage` and `putCaseRecord` reject records whose `requires` capabilities are absent from `options.capabilities`, and candidate records must match the context's request digest, restriction generation, and declared bases. Initializing a package that already contains files without a local anchor, or writing to a matter that is not anchored on this device, fails with `CASE_NOT_ADOPTED`; initializing an absent or empty package claims the workspace anchor. `rebuildCaseIndex` derives the device-local SQLite cache from the anchored package, and `readCaseIndex` returns it only when `options.capabilities` matches the indexed capability set; otherwise it returns `undefined`. `exportCasePackage`, `verifyCaseBackup`, and `restoreCasePackageBackup` copy a complete verified package, recheck its manifest and files, and restore it only into an isolated `_patent-case/restores/` directory. `materializeCaseRevision` and `captureCaseExternalChange` create local readable-file bindings; `readCaseMaterializations` reports committed heads, pending versions, and observed external file state.

<a id="protocol-behavior"></a>
## Protocol behavior

- Records use `schemaVersion: 1`, random 128-bit entity identifiers, and SHA-256 record names derived from RFC 8785 canonical JSON. Strict parsing rejects duplicate decoded keys, duplicate content identities, invalid UTF-16 scalar strings, non-finite numbers, accessors, holes, and cycles.
- Content is addressed by the SHA-256 of its exact bytes. The projection distinguishes `available`, `waiting`, `corrupt`, and `cleared`; a clearing record wins over bytes that later reappear.
- A commit becomes `ready` only when its record, declared parent commits, referenced records, resource definitions, revision lineage, and non-cleared required content are present and valid. Missing data stays `waiting`; corrupt content becomes `blocked`; unsupported required capabilities become `unsupported`.
- Authorized case-package writes store exact objects and records under `_patent-case/packages/<matter-id>` without replacement, write commit records last only after full projection reports `ready`, and rebuild state by scanning those immutable files without a shared index or SQLite catalog. Device-private staging lives under `<deviceRoot>/staging/patent-case` and never enters a package; the staging directory and workspace must share one filesystem because publication is a non-replacing hard link, and cross-filesystem publication fails with `SERVICE_UNAVAILABLE`. Package reads inspect only real directories and never follow symlinks; `publishCaseCommit` refuses packages that contain unexpected entries or non-regular paths (`RECORD_INVALID`).
- Commit publication and `recordCaseOperationResult` serialize under the same short device-local lock for one matter. Confirmed package initialization can additionally hold `CaseInitializationLock` at `locks/cases/<matterId>.init.lock` across its write-and-publish sequence; this separate lock fails closed on Windows and does not replace the short commit lock. POSIX systems use kernel file locks; contention raises `CONCURRENT_WRITE`, and the kernel releases the lock when the holding process exits. Windows write locking is not connected, so commit publication and case-result recording fail closed with `SERVICE_UNAVAILABLE`. Different devices do not share these locks; concurrent commits remain discoverable branches through their immutable parents.
- Initializing an absent or empty package anchors a matter to one workspace on this device under `bindings/workspaces/<matterId>.json`. Later writes require that local anchor (`CASE_NOT_ADOPTED` otherwise), and reads or writes through a different authorized workspace fail with `WORKSPACE_CONFLICT`. The anchor stays on the device and is not copied into the portable package.
- `initializeCasePackage` and `putCaseRecord` on the host writer accept the capabilities understood by the calling host and reject records declaring other required capabilities. Candidates must also match the operation's id, request digest, restriction generation, and declared base revisions.
- Protocol failures use stable codes that keep authentication and authorization (`AUTHENTICATION_REQUIRED`, `AUTHORIZATION_DENIED`), adoption and read-only state (`CASE_NOT_ADOPTED`, `CASE_READ_ONLY`), unadapted tools (`TOOL_NOT_ADAPTED`), stale revisions (`REVISION_STALE`, `DEPENDENCY_STALE`), waiting, corrupt, or cleared content, and policy denial (`POLICY_DENIED`) distinct.
- Materialization accepts only a revision contained in a ready commit with available, digest-matched bytes. It creates a complete file at a new workspace-relative path without replacement, rejects `_patent-case`, traversal, and symlink escapes, and records a device-local binding for the exact matter, resource, revision, path, and digest. New revisions require a new path; the previous readable file remains bound to its old revision.
- `readCaseMaterializations` reports each committed head as `pending`, `materialized`, `modified`, `missing`, or `unreadable`. A modified file retains the packaged snapshot and exposes the observed bytes digest and length. `captureCaseExternalChange` stores those bytes in the package and records one immutable candidate based on the bound revision; retrying the same operation returns the stored candidate.
- The device-local `catalog.sqlite` stores only a rebuildable query index derived from immutable packages: a source digest, the capability set used for projection, resources and heads, commits, candidates, and content states. The `sourceDigest` identifies the exact package files that produced the projection; hosts reuse an indexed row only when their capability sets match. Event writes never depend on this cache, and deleting or altering index rows cannot change `readCaseProjection` or commit validation. `rebuildCaseIndex` scans and replaces one case's rows under a separate per-matter index lock without blocking package commits; `readCaseIndex` reads an internally consistent snapshot in one read transaction and returns `undefined` when the case is unindexed or indexed for different capabilities.
- `exportCasePackage` verifies that a package has no unexpected entries, every record matches its canonical digest and path kind, every bootstrap belongs to the same matter as the package, every protocol record reference resolves, every stored non-cleared object matches its digest, every referenced content object is available, and every commit is ready before copying. It refuses destinations inside any configured case-package tree, writes package files into a new backup directory, and writes `manifest.json` last with each file's digest and length. Missing or corrupt non-cleared content fails with `BACKUP_INCOMPLETE`; valid clearing records allow the cleared object to be absent. `verifyCaseBackup` rechecks the backup root, manifest, exact file set, and package integrity. `restoreCasePackageBackup` verifies first, rejects symlinked or non-directory `_patent-case/restores` components, and writes only into a new directory under the authorized workspace; it never activates, anchors, or overwrites a case package.
- Resource heads come only from ready commits. A successor replaces its parent as the head, two heads of the same resource remain visible with `requiresResolution: true`, and unrelated resources do not conflict merely because they arrive together.
- Restrictions form immutable generation graphs. Concurrent heads are unioned, matching governed actions are denied, missing selector attributes fail closed, and a relax record must inherit current heads, replace named inherited rules, and carry an authorization reference. New candidates wait while concurrent restriction heads remain unresolved.
- Candidates are available only when target bases are current, artifact and supporting content is usable, the exact restriction generation is current, and one operation does not create two candidates. Acceptance is reported separately from technical availability, so a stale candidate can retain the history of an earlier acceptance without remaining adoptable.
- Decisions are retained as immutable causal branches. Missing dependencies stay waiting, concurrently accepted and rejected evidence reports conflict, and `merge` or `integrate` cannot reintroduce a candidate or revision rejected on another decision head without inheriting that rejection in a newer explicit decision.
- Professional integration applies all immutable case-wide requirements for the selected domain types and validation evidence referenced by the decision's candidates. A passed `independent` or `joint` validation must name the exact revision snapshots, capability, implementation version, rule version, current restriction generation, empty conditions, and outputs owned by that candidate; otherwise the decision stays waiting, stale, or invalid with the specific cause.
- Operation intents bind operation id, request digest, principal, matter, project, exact base revisions, restriction generation, and action. The same operation replays only when the whole intent matches; reusing its id for another request raises `OPERATION_ID_CONFLICT` before work starts.

<a id="device-local-operation-journal"></a>
## Device-local operation journal

`Config.deviceRoot` selects the application-private root shared by official hosts for one operating-system user; its default is `~/.dsh/patent-case/device`. The first operation exclusively creates `device.json` with a random device id, local actor id, and display name. The derived index lives at `catalog.sqlite`; intents live at `operations/intents/<operationId>.json`, result references at `operations/results/<operationId>.json`, workspace anchors at `bindings/workspaces/<matterId>.json`, readable-file bindings at `bindings/materials/<matterId>/`, and case locks at `locks/cases/<matterId>.lock`; complete temporary files are fsynced, published through a non-replacing link, and removed afterward.

`beginOperation(request)` rejects a caller-supplied principal, builds the principal from `device.json`, and returns `started` or `replayed`. `readOperationResult(context)` returns the stored `{ kind, recordId }` or `undefined`. The host-only writer exposes `recordOperationResult(context, result)` as the raw journal method: it returns `recorded` or `replayed` and refuses a different result for the same operation. `recordCaseOperationResult` first verifies that the package contains a matching valid candidate or a commit that passed integrity projection before storing the reference. `publishCaseCommit` records the same reference after publishing, so replaying an operation cannot replace an existing candidate with a commit. `OperationContext` is frozen and registered in a private per-service `WeakMap`; cloned, serialized, fabricated, or other-instance contexts fail with `AUTHORIZATION_DENIED`.

## Model Experience

### Protocol service

#### What the model sees

This package registers no tools, prompt sections, or Session events for `ctx.patentCase` and adds no model-visible text. A later domain or tool adapter owns any model-facing explanation of a projection result.

#### Token effect

None; the protocol service adds no request tokens.

#### KV Cache effect

None; it does not alter model requests or reusable prefixes.

## Known Limitations and Deferred Work

- **Case-package functions cover local immutable reads and writes only** — authoritative reads still scan the entire package, the SQLite index must be rebuilt explicitly, and backups are explicit local exports rather than automatic iCloud backups; no crash-orphan staging cleanup, reference/capacity maintenance, automatic rename/move/copy binding reconciliation, backup adoption into an active case, or macOS iCloud adapter exists, and Windows commit publication and result recording remain unavailable.
- **Integration evidence is protocol-level only** — the package verifies that an official service recorded matching requirements and evidence, but it does not execute the professional validation or prove legal correctness; the domain service owns that decision and any non-empty conditions keep integration waiting.
- **The local result journal does not prove another device has the data** — it binds a local operation to a result reference; ordinary file transfer and case-package projection determine cross-device visibility.
- **No platform synchronization guarantee** — observing a file locally does not prove upload or arrival on another device. The iCloud adapter must keep system transfer status separate from case validity.
- **No application-layer encryption** — version 1 records and content rely on operating-system and storage protection; digests detect corruption but do not prove authorship.

### Dev Note

None.
