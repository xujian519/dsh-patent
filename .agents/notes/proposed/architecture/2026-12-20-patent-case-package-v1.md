# Agent Note: Versioned portable patent case packages

Status: proposed

English | [中文](2026-12-20-patent-case-package-v1.zh.md)

## Problem

Patent cases currently survive as directories interpreted differently by drawing, writing, document generation, and workflow tools. Their files can be copied, modified, renamed, or synchronized independently, while no common format identifies a case, binds a resource version to exact bytes, or distinguishes an unfinished sync from a complete submission. A shared store must preserve ordinary readable files without making a database or mutable current pointer the authority.

## Proposal

Define format version 1 as immutable, content-addressed files inside one independent case package. The package contains exact committed content and the records that relate it; readable working files remain outside the package and are linked to exact versions on each device.

### Package layout

~~~text
<authorized workspace>/
  _patent-case/
    packages/<matter-id>/
      bootstrap/<record-id>.json
      objects/sha256/<first-two>/<digest>
      records/<kind>/<record-id>.json
      commits/<commit-id>.json
~~~

A workspace may contain several packages. One package belongs to one matter and may be anchored in only one workspace; other workspaces are device-local bindings. The package has no mutable manifest, current pointer, shared index, or SQLite database. Multiple bootstrap records are preserved until the user selects one local binding.

### Identifiers and bytes

Matter, project, and resource identifiers are random 128-bit identifiers generated without deriving identity from path, title, case number, or content digest. An operation identifier is random and never reused. Content is addressed by SHA-256 of its exact bytes and written once without replacement. A record identifier and commit identifier are the SHA-256 digest of their canonical JSON bytes; they are not stored inside the object they name.

Canonical JSON follows RFC 8785 and is UTF-8 without a byte-order mark. Object keys are sorted by UTF-16 code units, insignificant whitespace is omitted, arrays retain their order, and duplicate keys, non-finite numbers, and unsupported values are rejected. Implementations use one named canonicalization function and golden vectors; another JSON writer does not create a second encoding.

### Records

Every record has the same envelope and an immutable kind-specific body:

~~~text
{
  "schemaVersion": 1,
  "kind": "case.bootstrap",
  "createdAt": "2026-12-20T00:00:00.000Z",
  "producer": {
    "kind": "service",
    "id": "patent-case",
    "version": "0.3.0",
    "actorName": "...",
    "actorId": "actor_<32hex>",
    "deviceId": "..."
  },
  "body": {}
}
~~~

Format version 1 defines bootstrap, resource, revision, candidate, decision, validation, restriction, clearing, commit, and domain-record kinds. A domain record names its owning domain and schema version in its kind, such as patent-writing.document-analysis. The common projector reads only common kinds and references; it treats domain bodies as opaque data.

References that other devices must resolve include parent revisions, parent commits, record references, and input revisions. Operation identifiers, actor identifiers, and device identifiers are correlation and source observations stored for portability, but the receiving device does not require local operation intent, user profile, or device registration records to exist. actorName is a required display label in the immutable producer record.

A resource declares shared or project ownership and a domain type. A revision names one resource, one or more parent revisions, one exact snapshot digest, and any supporting record identifiers. Candidates list all target revisions and supporting records in one atomic group. Decisions reference the candidate or branch they resolve and their causal base. Validation records name the service, implementation, rules, exact inputs, outputs, and conclusion. Restrictions are versioned records; clearing records name the affected objects and authorization.

### Commits and arrival

A commit references parent commit identifiers, a correlation operation identifier, resource revisions created or selected by the operation, supporting records, producer identity, and applicable restriction generation. The commit file is the last immutable file written by the creating device. Writers do not replace it.

A receiving device projects a commit only after the commit record, required records, and every non-cleared snapshot are present and valid. A missing record leaves that commit pending; invalid JSON, a digest mismatch, or an invalid reference rejects it. Content states are recorded separately from commit validity, so an authorized clearing never erases the historical fact that a commit existed.

### Device state and operations

Every official host running as one operating-system user shares one device-level data root outside every case package. It stores a random device identifier, a rebuildable SQLite catalog, operation intents, staging directories, local resource-to-file bindings, caches, and short native locks. The device root is not copied with a case.

Before an operation calls a model, writes content, or requests a network resource, the host writes an operation intent with a random identifier, request digest, principal, targets, base revisions, and restriction generation using exclusive creation. Repeating the same identifier and request returns the existing result; a different request fails. The catalog is derived; deleting it must not change authoritative state.

A readable file binding records a resource revision, a local path, and the content digest last written there. A new revision creates a new readable file. The service never replaces an existing readable file; direct edits remain external candidates. A resource rename or move changes only the local binding when evidence uniquely identifies the file.

### Operation context and interfaces

The patent-case host mints an unforgeable per-call operation context containing principal, operation identifier, matter, project, base revisions, and restriction generation. Model-supplied strings never become this context. Domain services receive the context from the host and use case operations to read exact revisions, register candidates, commit accepted changes, and record decisions.

Tool adapters use the existing tools/pre-execute channel for generic file and network restrictions. Model requests use the terminal llm/request-admission serial veto. The host binds tool calls and model sessions to a verified operation context; a policy plugin cannot infer case ownership from arbitrary model text alone.

### Backup and exchange

A complete export verifies every required record and non-cleared object before writing the package and a digest manifest. Import expands into an isolated location and verifies it before the user authorizes a local case binding. Transfer to another user preserves identifiers and history and creates a local branch. Returning a modified package with the same matter identifier enters a quarantine location and never merges into an active case automatically.

## Alternatives considered

**Use one SQLite database as the portable case.** SQLite cannot be safely copied or synchronized while open, and a partial collection of database, WAL, and shared-memory files can appear valid locally without forming an atomic portable package.

**Use mutable JSON pointers.** Separate current, head, or state files make concurrent updates compete at the file-transfer layer and make the visible state depend on arrival order.

**Store records under random identifiers.** Random record names require another mutable digest index to detect corruption. Content addressing lets every reference verify the referenced bytes directly.

**Let tools receive mutable filesystem paths.** Direct paths separate authorization, version selection, and publication from the service that owns them, so tools can race with external edits or bypass policy.

## Acceptance criteria

- A valid package round-trips through export, import, and index rebuild with unchanged identifiers and digests.
- Re-encoding the same records with the canonical writer produces identical identifiers; duplicate keys and unsupported JSON values are rejected.
- A commit with a missing or corrupt required record or object remains unavailable and never partially advances projection.
- A new revision creates a new readable file; a concurrent external save preserves both the external bytes and the committed snapshot.
- Two hosts using the same operating-system user share locks and operation results; a host using another device root cannot receive managed write authority.
- Every model attempt and governed tool call passes the host-created operation context; model-supplied identity or policy assertions cannot replace it.
- Complete export fails on missing or corrupt non-cleared content and represents valid clearing without treating it as lost content.
- Existing legacy directories remain readable and can be adopted without renaming or moving their files.

## Risks

Content addressing and canonical JSON require one implementation shared by creators and verifiers; independent encoders would produce divergent identifiers. Device-level locks require a stable root shared by every official host and cannot coordinate different operating-system users. Readable files remain editable outside DSH, so the guarantee covers committed snapshots and detected candidates, not control of every external program. The format stores patent material without application-layer encryption in version 1 and therefore relies on operating-system and storage protection.
