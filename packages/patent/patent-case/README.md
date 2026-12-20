---
description: "Pure portable patent-case protocol for official DSH Patent entries: immutable records, RFC 8785 encoding, exact digests, commit integrity and deterministic state projection."
kind: "package-reference"
---

# @deepseek-ai/dsh-patent-case

English | [中文](README.zh.md)

## Summary

This package defines what an official DSH Patent entry can safely treat as a committed case version. It parses and validates format-version-1 records, hashes exact content bytes, and projects records plus observed bytes without filesystem or network access. A case package contains immutable files transferred by an ordinary folder, such as iCloud Drive; this package does not provide that storage or claim that a local file is already present on another device.

## Table of Contents

- [Service surface](#service-surface)
- [Protocol behavior](#protocol-behavior)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="service-surface"></a>
## Service surface

The default export is a Cordis Host service mounted at `ctx.patentCase`. It keeps no mutable shared state and exposes pure operations with the same behavior as the package's named exports: `canonicalizeJson`, `parseCaseJson`, `newEntityId`, `contentDigest`, `canonicalDigest`, `recordDigest`, `validateRecord`, `projectPatentCase`, `validateOperationIntent`, `resolveOperationIntent`, and `evaluateRestrictions` (with `PatentCaseProtocolError` and the protocol types). `projectPatentCase` accepts record filenames with JSON text, observed content bytes, and supported capability names, then returns records, content, commits, resources, candidates, decisions, and restriction state in stable order.

<a id="protocol-behavior"></a>
## Protocol behavior

- Records use `schemaVersion: 1`, random 128-bit entity identifiers, and SHA-256 record names derived from RFC 8785 canonical JSON. Strict parsing rejects duplicate decoded keys, duplicate content identities, invalid UTF-16 scalar strings, non-finite numbers, accessors, holes, and cycles.
- Content is addressed by the SHA-256 of its exact bytes. The projection distinguishes `available`, `waiting`, `corrupt`, and `cleared`; a clearing record wins over bytes that later reappear.
- A commit becomes `ready` only when its record, declared parent commits, referenced records, resource definitions, revision lineage, and non-cleared required content are present and valid. Missing data stays `waiting`; corrupt content becomes `blocked`; unsupported required capabilities become `unsupported`.
- Resource heads come only from ready commits. A successor replaces its parent as the head, two heads of the same resource remain visible with `requiresResolution: true`, and unrelated resources do not conflict merely because they arrive together.
- Restrictions form immutable generation graphs. Concurrent heads are unioned, matching governed actions are denied, missing selector attributes fail closed, and a relax record must inherit current heads, replace named inherited rules, and carry an authorization reference. New candidates wait while concurrent restriction heads remain unresolved.
- Candidates are available only when target bases are current, artifact and supporting content is usable, the exact restriction generation is current, and one operation does not create two candidates. Acceptance is reported separately from technical availability, so a stale candidate can retain the history of an earlier acceptance without remaining adoptable.
- Decisions are retained as immutable causal branches. Missing dependencies stay waiting, concurrently accepted and rejected evidence reports conflict, and `merge` or `integrate` cannot reintroduce a candidate or revision rejected on another decision head without inheriting that rejection in a newer explicit decision.
- Professional integration applies all immutable case-wide requirements for the selected domain types and validation evidence referenced by the decision's candidates. A passed `independent` or `joint` validation must name the exact revision snapshots, capability, implementation version, rule version, current restriction generation, empty conditions, and outputs owned by that candidate; otherwise the decision stays waiting, stale, or invalid with the specific cause.
- Operation intents bind operation id, request digest, principal, matter, project, exact base revisions, restriction generation, and action. The same operation replays only when the whole intent matches; reusing its id for another request raises `OPERATION_ID_CONFLICT` before work starts.

## Model Experience

### Protocol service

#### What the model sees

This package registers no tools, prompt sections, or Session events for `ctx.patentCase` and adds no model-visible text. A later domain or tool adapter owns any model-facing explanation of a projection result.

#### Token effect

None; the protocol service adds no request tokens.

#### KV Cache effect

None; it does not alter model requests or reusable prefixes.

## Known Limitations and Deferred Work

- **No storage implementation yet** — this package reads supplied text and bytes only. Durable exclusive creation, device data roots, SQLite indexes, materialization, export, import, and macOS iCloud coordination belong to later stages.
- **Integration evidence is protocol-level only** — the package verifies that an official service recorded matching requirements and evidence, but it does not execute the professional validation or prove legal correctness; the domain service owns that decision and any non-empty conditions keep integration waiting.
- **Operation intent storage and result replay are not implemented** — this package compares immutable intents but does not persist them, store generated results, or return an earlier candidate or commit after restart; those operations belong to the device-local store.
- **No platform synchronization guarantee** — observing a file locally does not prove upload or arrival on another device. The iCloud adapter must keep system transfer status separate from case validity.
- **No application-layer encryption** — version 1 records and content rely on operating-system and storage protection; digests detect corruption but do not prove authorship.

### Dev Note

None.
