---
description: "Managed patent-case Session binding, model and network admission, and tool execution guards."
kind: "package-reference"
---

# @deepseek-ai/dsh-patent-case-policy

English | [中文](README.zh.md)

## Summary

This package enforces managed patent-case restrictions for Session-bound model requests, tool-issued model and network actions, and ordinary file tools. It records one durable case binding per Session, evaluates current restriction records on every request, rejects unadapted tools in managed Sessions, and records ordinary workspace-file writes as external changes without creating public case commits.

## Table of Contents

- [Configuration and Session binding](#configuration-and-session-binding)
- [Model and network admission](#model-and-network-admission)
- [Tool execution policy](#tool-execution-policy)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="configuration-and-session-binding"></a>
## Configuration and Session binding

Config.workspaces is an optional list of absolute managed workspace roots. When it is empty, the service uses the mounted ctx.patentCase workspaces, so one workspace configuration serves both services. Configured workspaces must not overlap. Config.localProviders names model provider routes whose recipients are local; every other provider is classified as remote.

After a configured workspace enters durable `managed-local` mode, an unbound Session there cannot use unadapted tools, an adapted tool must name an adopted MatterId so its managed resolver can bind the Session, and ordinary file writes fail with `CASE_NOT_ADOPTED` until the target case is adopted or its readable file binding is available. An unresolved adapted call never falls back to the legacy case store from that workspace. Reads remain available for legacy inspection, and a workspace without activation keeps its previous legacy behavior.

ctx.patentCasePolicy.bindSession(agent, { workspaceRoot, matterId }) binds an Agent Session to one anchored matter. Binding is idempotent for the same matter and refuses conflicting rebinding. The binding is a durable patent-case/session-binding event; forked Sessions inherit it, and malformed, conflicting, or no-longer-configured bindings fail closed.

An unbound Session that distinguishes one currently present materialized case file, or that operates in a workspace with exactly one anchored matter, is bound automatically before the file tool proceeds. Missing or unreadable historical bindings do not participate in that match. Ambiguous multi-matter targets return CASE_NOT_ADOPTED and require an explicit case selection.

`ctx.patentCasePolicy.resolveManagedToolOperation(exec, request)` builds one deterministic operation for an adapted tool call from the Session's durable binding, stable matter id, call id, action, current restriction generation, and the single current resource head of the requested domain type among resources that have an effective head. A Matter-shaped case id in an unbound Session binds that Session when the case is uniquely adopted in a configured workspace; a legacy case id keeps the old path only while its workspace remains `legacy`, and an unbound call in `managed-local` without a valid adopted MatterId fails with `CASE_NOT_ADOPTED`. Missing, duplicate, or branched target resources and conflicting case ids fail closed. A request may instead name explicit committed resource revisions; a non-null revision requires a resource on the bound matter that matches the requested domain type when one is supplied, resolves to one committed revision, and has available content, while an earlier committed revision remains selectable after a branch. An explicit null revision declares the initial revision of an existing or newly derived resource, so its resource record may not exist yet; when it does exist it must match the requested domain type. `newResources` declares resource domain types whose deterministic resource ids the policy derives from the Session, tool call, matter, and operation key; the derived ids join the operation bases and restriction dimensions. `operationKey` separates multiple bound operations performed by one tool call. `caseLevel` declares a case-level operation without resource bases; it rejects simultaneous base revisions, target domain type, or new resources and omits `resourceIds` from restriction admission so active restrictions evaluate the whole case.

<a id="model-and-network-admission"></a>
## Model and network admission

The service listens to the terminal llm/request-admission event after routing and provider selection are final. Agent requests, compaction, session-title generation, direct callers with a live bound Session, and provider retries evaluate the current case projection. A bound Session is conservatively treated as carrying the whole matter: evaluation supplies all current resource ids and revision media types. model.call matches the conversation or declared auxiliary purpose against conversation, the exact purpose string, local or remote classification, provider id, and provider/model route.

A denial returns non-retryable REQUEST_BLOCKED before adapter dispatch. Delegated subagent Sessions whose live parent chain resolves to a bound Session inherit that binding for model, network, and tool admission. Missing case services, invalid bindings, restriction security issues, and changed or unreadable case state fail closed. The DeepSeek adapter invokes the same admission callback before request-level file-upload retries and stale-file retries; adapters without internal retries need no additional check.

Adapted patent tools call assertOperationAllowed({ context, workspaceRoot, request }) before their own model or network action. The method verifies the host-minted OperationContext through ctx.patentCase.readOperationResult, requires the current restriction generation to equal the context generation, and evaluates the exact supplied dimensions or whole-case defaults. registerManagedTool(name) declares one trusted adapted tool; its disposer removes the declaration.

`resolveManagedToolBinding(exec, caseId?)` applies the same Session and workspace binding rules without starting an operation, so a host can reject an unadapted managed call before side effects. For a managed artifact tool, `resolveManagedToolOperation` supplies the `OperationStartRequest` and exact restriction dimensions consumed by `patent-case-tools`; case-only adapted tools select the shared `patent.figure.workbench` projection and report `REFERENCE_MISSING` when only project projections exist. The tool adapter rechecks the live policy and Session binding before each delegated read or write and fails with `POLICY_DENIED`, `RESTRICTION_CHANGED`, or `SERVICE_UNAVAILABLE` when authorization, state, or composition becomes unusable. Binding checks, managed-operation resolution, and model admission read projections with `APPLICATION_CASE_CAPABILITIES`, so project, compatibility, and handoff commits remain traversable.

`registerManagedCoordinationTool(name)` and `registerManagedPureComputeTool(name)` declare audited tools that may run in a bound or managed Session without a `CaseToolScope`. Coordination declarations cover tools that touch only device-local orchestration state; pure-compute declarations cover deterministic tools with no case or model I/O. Both reject built-in file, network, and interactive tools and duplicate names across all three managed categories, return disposers, and still pass the same request admission and tool execution chain. `registerManagedTool(name)` remains the declaration for tools that read or write case content through a case scope.

<a id="tool-execution-policy"></a>
## Tool execution policy

tools/pre-execute, a monotonic ctx.tools.guard(), and tools/execute form one execution chain. Tool access classes come from each registered tool's `access` metadata (`file`, `network`, or `interactive`) rather than hardcoded tool names, so renamed or newly registered built-in tools keep their classification. File-system resolution, patch parsing, Agent lookup, and model-request admission reach the host through narrow ports in `src/ports.ts`, bound to Cordis services in `src/adapters.ts`; the policy service itself depends only on those port contracts. Targets of file-access tools such as read, read_image, write, edit, and apply_patch are resolved through the file-system port (backed by ctx.fs); symlinks are followed before containment is checked. Reading or writing _patent-case inside a managed workspace is refused with TOOL_NOT_ADAPTED. apply_patch parses and checks every add, update, delete, and move target before the tool body runs. An unbound legacy file write or adapted-tool call holds the workspace mode write barrier for the whole dispatch, and the runtime rechecks the mode after acquiring it; mode activation either completes first and denies the legacy write with CASE_NOT_ADOPTED, or fails with CONCURRENT_WRITE while the legacy write remains in progress.

Writes to readable files in the bound workspace are admitted only as external changes. The Session records patent-case/external-change with call id, tool, and backend display paths whenever a dispatched tool body may have changed an admitted target: a successful result (including a structured partial apply_patch outcome), a post-dispatch cancellation whose result is `ABORTED` or whose filesystem operation failed with `FS_ABORTED`, and those outcomes when a downstream tools/post-execute listener blocks the result or throws. Recording completes before a downstream listener error propagates, so the marker is still written when the final tool result is an error. Calls refused before dispatch (policy denial, unavailable, rejected, or cancelled approval, pre-dispatch cancellation) and tool-body failures that changed nothing (edit mismatch, patch preflight refusal, write error) record nothing. This marker is an audit record and never a public candidate or commit. A write to another configured workspace returns WORKSPACE_CONFLICT. Unadapted tools in a bound Session, or in a Session whose working directory lies in a workspace with an anchored case, return TOOL_NOT_ADAPTED; ask_user_question remains available.

web_fetch and web_search evaluate network.fetch restrictions in bound Sessions, using the target hostname and purpose labels where available. Missing URLs, invalid targets, or unreadable case state fail closed. Unbound legacy directories retain their existing tool behavior.

## Model Experience

None, as this package registers no tools, prompt sections, or model-visible text; it changes admission outcomes and returns stable error categories with actionable next steps.

#### KV Cache effect

None; the package changes admission outcomes and durable log-only records without changing tool declarations or prompts.

## Known Limitations and Deferred Work

- **Session-level attribution** — a bound Session is treated as carrying the whole matter because ordinary conversation can quote any case resource; resource-specific restrictions can therefore over-block until adapted tools record exact material references.
- **Manual paste is not detectable** — arbitrary text pasted into an unbound Session cannot be identified as case material from its bytes alone. Use a bound Session for managed work and a clean Session for external work.
- **Unadapted tools fail closed** — shell, search, and other case-touching tools remain unavailable in governed Sessions until their adapters register and enforce OperationContext checks; generic file tools are handled directly.
- **Inherited bindings are conservative** — a forked Session inherits the binding and cannot clear it; after a workspace moves beyond the configured roots, use a new clean Session.
- **Local provider classification is configured** — an unfamiliar provider is remote unless deployment configuration names it in localProviders.

### Dev Note

None.
