---
description: "Per-call managed patent-case adapters: scoped workflow artifact storage, candidate registration, exact object reads, and per-case authorization integration."
kind: "package-reference"
---

# @deepseek-ai/dsh-patent-case-tools

English | [中文](README.zh.md)

## Summary

This package connects professional patent workflow code to the managed patent-case layer. It supplies a per-call `CaseToolScope`, a path-free `ScopedArtifactStore` backed by immutable case objects and domain metadata records, host-controlled raw object writes, professional validation records with input-bound joint-validation and gate-validation helpers, candidate registration tied to an unforgeable `OperationContext`, and exact object reads through `ctx.patentCase`. It is a pure library and registers no Cordis service, tool, or model-visible text.

## Table of Contents

- [Package surface](#package-surface)
- [Managed artifact storage](#managed-artifact-storage)
- [Joint validation](#joint-validation)
- [Gate validation](#gate-validation)
- [Candidate registration](#candidate-registration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="package-surface"></a>
## Package surface

`createCaseToolScope(service, options)` is the main entry point. `service` is `ctx.patentCase` accessed at the host call site so the captured caller identity applies. `options` requires either an `operation` (`OperationStartRequest`, passed to `beginOperation`) or an already-minted `context` (`OperationContext`, validated through `readOperationResult`), plus the authorized `workspaceRoot` and host `producer` identity (`id`, `version`, `actorName`). It returns a per-call `CaseToolScope` with the operation context, matter/project metadata, a `ScopedArtifactStore`, `artifactRefs`, `readObject(digest)`, `readRevision(resourceId, revisionId)`, `putObject(content)`, `putValidation(write)`, `readValidations()`, `readGateValidations()`, `putOperationEvidence(name, text)`, and `registerCandidate(options?)`. `putObject` stores exact immutable bytes and returns their `sha256:` digest and byte length without exposing record-writing methods. `putValidation` records a `case.validation` bound to the operation's restriction generation and returns its immutable record identity, validation id, and restriction generation. `readRevision` returns exact committed revision bytes and metadata only for a revision declared in the operation's base revisions; undeclared pairs fail with `RECORD_INVALID` before reading. `readValidations()` returns valid `case.validation` records owned by ready candidates in the matter projection, while `readGateValidations()` returns every valid `case.validation` record for input-bound gate checks; both fail with `RESTRICTION_CHANGED` when the restriction generation moved. No current case is stored in process-global state; concurrent cases use independent scopes.

Scope creation rejects empty workspace or producer fields with `RECORD_INVALID`, rejects non-operation context values or contexts minted by another service instance with `AUTHORIZATION_DENIED`, and inherits the case service's trusted `ctx.invocation` authorization for every read and write. `capabilities` are passed through to projection and record reads.

Every scope read, raw object write, artifact write, validation write, and candidate registration compares the current case restriction generation with the operation context. A changed generation fails with `RESTRICTION_CHANGED` before the operation becomes visible; callers create a new scope from current state instead of reusing an old one.

<a id="managed-artifact-storage"></a>
## Managed artifact storage

`ManagedScopedArtifactStore` implements the `ScopedArtifactStore` port from `@deepseek-ai/dsh-patent-workflow/artifacts`. `putArtifact` writes UTF-8 bytes as an immutable case object through the host writer and records validated metadata under the domain record kind `patent.tools.artifact`; it never writes `<caseDir>/artifacts/` or `index.json`. `putContentAddressed` stores evidence-only content without workflow source fields and reuses an existing matching evidence registration when another operation already stored identical bytes; `CaseToolScope.putOperationEvidence` instead publishes evidence metadata owned by the current operation so revision replay remains bound to its own record. Reads locate the exact ref in case projections, read the object through `readCaseObject`, verify both content and artifact digests, and never fall back to a latest pointer. Missing, waiting, cleared, corrupt, and conflicting metadata map to stable `ArtifactError` codes.

Raw `putObject(content)` writes are used for geometry, SVG, and other revision sources whose content digest is referenced by a managed artifact. Workflow artifact metadata preserves `name`, `<name>@<digest>` ref, artifact digest, full object digest, byte length, media type, stage id, manifest id, run id, optional recovery source, operation id, and creation time. Evidence-only records expose no `ArtifactMeta` in `getArtifact` and do not appear in `listArtifacts`; a later `putArtifact` for the same content upgrades the ref with workflow metadata. Duplicate refs keep the earliest metadata, and malformed or unsupported artifact records fail closed as `index-unreadable`.

`putManagedCadResource` validates a CAD resource name and UTF-8 JSON text, writes only through `CaseToolScope.putObject`, and returns the exact `sha256:` object digest; `registerManagedCadResources` adds those digests to the candidate commit explicitly. `readManagedCadResource` decodes strict UTF-8 and checks the full digest again instead of trusting the caller-provided ref. These helpers never create legacy run-index entries.

`readRevision` exposes exact input bytes for professional adapters without giving them raw case paths or selecting a head implicitly. The requested resource and revision must both appear in the operation context's base revisions, and the read still rechecks the current restriction generation and passes through the case service's trusted caller authorization.

A validation write accepts a capability, implementation and rule versions, input refs, output digests, outcome, conditions, and optional integration revision refs. Omitting `validationId` derives it from the operation and validation content; the case writer checks the id under the matter write lock, so repeating the same id with identical content returns the recorded result while a different record under the same id fails with `RECORD_INVALID`. Integration revision refs must match declared operation base revisions and their committed snapshot digests; missing or mismatched bindings fail with `RECORD_INVALID` before writing.


<a id="joint-validation"></a>
## Joint validation

`createJointValidationBody`, `createJointValidationWrite`, `putJointValidation`, `jointValidationStaleReasons`, and `queryJointValidations` bind one `joint` validation to exact input refs, resource revision refs with committed snapshot digests, capability implementation and rule versions, restriction generation, output digests, outcome, and conditions. A passed validation cannot retain conditions; bindings require at least one input ref and one resource revision, with duplicate or malformed refs, digests, versions, or restriction generations rejected as `RECORD_INVALID`. `putJointValidation` rejects a binding whose restriction generation differs from the active scope with `RESTRICTION_CHANGED` and records the result through `putValidation`; `queryJointValidations` reads valid case validations owned by ready candidates from the current projection and classifies matching-capability records into current and stale results. Any capability, implementation version, rule version, input ref, revision ref, integration mode, restriction generation, expected output digest, outcome, or condition change makes the stored record stale; unrelated capabilities are ignored.

<a id="gate-validation"></a>
## Gate validation

`textGateInputRef(label, text)` and `canonicalGateInputRef(label, value)` build input tokens from exact text or canonical JSON; blank labels fail with `RECORD_INVALID`. `createGateValidationWrite(scope, input)` and `putGateValidation(scope, input)` record a passed, failed, or not-assessed check with capability, implementation version, rule version, sorted input refs, optional output digests, and conditions; a passed result with conditions, duplicate digests, blank fields, or an empty input list is rejected. `checkGateValidations(scope, requirements)` reads gate validation history through `readGateValidations()` and marks a requirement satisfied only by a passed, unconditional validation from the current restriction generation whose input refs include every required token and whose capability, implementation version, and rule version match. Each unsatisfied requirement reports its recorded failures with stale reasons (`implementation-version`, `rule-version`, `input-refs`, `restriction-generation`, `outcome`, `conditions`), or no failures when no matching capability was recorded. Gate checks intentionally do not require candidate ownership because they run before a delivery candidate exists; the delivery tool must require the current records when it registers its candidate.

<a id="candidate-registration"></a>
## Candidate registration

`registerCandidate(options?)` asks the host writer to publish or recover the one immutable `case.candidate` record for the scope's operation, then records its result reference, all under the case matter lock. Targets default to the operation context's declared base revisions; explicit targets must also be declared there. The candidate references every artifact content digest and metadata record written in the scope, every validation record identified by id, deduplicated, plus caller-supplied artifact digests, domain record ids, and input refs. Every pending validation's output digests must be owned by the candidate artifacts, and each requirement in `requiredValidations` must match a passed, unconditional validation with the exact capability, implementation version, and rule version, the current restriction generation, outputs owned by the candidate artifacts, and input versions bound to the candidate targets: a validation may omit `integration` only when the candidate has at most one existing target revision, any integration refs must match candidate target revisions and their committed snapshot digests, and a candidate with two or more existing target revisions requires integration refs covering every target exactly. These checks run before any new candidate is written and are re-evaluated against a replayed candidate's own targets and artifacts; a missing or unbound requirement fails with `POLICY_DENIED`, while a validation output outside the candidate fails with `RECORD_INVALID`. Replaying the same operation verifies that every artifact and option written by the replay is covered by the existing candidate and returns it; a retry after candidate publication but before result recording recovers the same record by operation id. Conflicting candidate ids, new pending artifacts, changed targets or options, existing commits, missing records, or candidates from another operation are rejected, and concurrent same-matter attempts contend on the case lock instead of creating duplicate candidates.

## Model Experience

None, as this package is a host adapter library that registers no tools, prompt sections, or model-visible text; a later tool adapter owns what the model sees.

#### KV Cache effect

Independent; the package changes no model request or reusable prefix.

## Known Limitations and Deferred Work

- **Per-call adapter, not a complete tool layer** — this package provides scoped storage, object writes, and candidate registration; remaining drafting, filing, workflow-run, and non-figure receipt call sites still need their own scoped or fail-closed adapters.
- **No process-global context** — callers must create a new scope for each invocation and must not cache one across matters or concurrent calls.
- **Candidate registration is the commit boundary** — this package records candidates; user decisions, professional acceptance, and commit publication remain owned by the case service and host workflow.
- **Exact reads scan the case projection** — `getArtifact` and `listArtifacts` derive metadata from package records on each call; using the rebuildable SQLite catalog is a later optimization.

### Dev Note

None.
