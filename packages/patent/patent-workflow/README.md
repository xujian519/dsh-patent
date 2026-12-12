---
description: "Service Definition for the patent execution pipeline (`ctx.patentWorkflow`): the declarative workflow executor, the flexible-plan layer, the plantask human-in-the-loop state machine, and the case-docket issue schema, ported from Sati. The package appends durable `patent/plantask`, `patent/workflow-run`, `patent/evidence-ledger`, `patent/legal-gaps`, and `patent/model-call` events to the calling agent's session log and resolves plantask approval through the optional `ctx.approval` seam."
kind: "package-reference"
---

# @deepseek-ai/dsh-patent-workflow

English | [中文](README.zh.md)

## Summary

Service Definition for the patent execution pipeline (`ctx.patentWorkflow`): the declarative workflow executor, the flexible-plan layer, the plantask human-in-the-loop state machine, and the case-docket issue schema, ported from Sati. The package appends durable `patent/plantask`, `patent/workflow-run`, `patent/evidence-ledger`, `patent/legal-gaps`, and `patent/model-call` events to the calling agent's session log and resolves plantask approval through the optional `ctx.approval` seam.

## Table of Contents

- [Service](#service)
- [Artifacts](#artifacts)
- [Case-docket issues](#case-docket-issues)
- [Approval wiring](#approval-wiring)
- [Configuration](#configuration)
- [Plan compilation](#plan-compilation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

## Service

The `PatentWorkflow` service exposes the pipeline entry points and re-exports the pure pipeline API (workflow, workflow-dag, workflow-store, flexible-plan, flexible-plan-store, plantask, worker-contract, role-contracts, docket-issue) from this package's root export. That surface includes the manifest graph helpers `manifestToFlowGraph` and `validateWorkflowManifestDag`, the flexible-plan compiler `toCompiledGraph`, and the role display helper `workerTools`.

### runWorkflow(manifest, ctx, executor?, options?, agent?)

Runs a workflow manifest through the ported executor and appends a `patent/workflow-run` event to `agent.session` when an agent is given. Stages declare an atom or fall back to `executor`; a stage listing upstream stage ids in `consumes` hands those outputs to the executor (each executed stage stores its output under its own id, in both the manifest and graph paths), an atom stage reads the shared state directly, and an approval-gate `InterruptStageError` pauses the run and returns `interrupted` instead of failing, with the host resuming by supplying the stage id in `options.approvalGrants`. The interrupted result carries a `recovery` point with the next stage index, pipeline state, rewind counts, pending revisions, and the initial material digests. Passing that result as `options.resumeFrom` restores the completed stage outputs and continues at that index; the caller context never overwrites a completed stage's output, even when the stage id matches a material key such as `input`, and the digests stay those of the first run, so a resumed run can tell its own material from the initial one. A missing or inconsistent point, or a different manifest or case type, fails before another stage executes. Without `resumeFrom`, approval grants retain the full-rerun behavior. Approval gates never enter a parallel window, so one human decision is collected at a time, and `options.approvalGrants` accepts only this manifest's approval-gate stage ids — any other id fails before execution. A gate handler that obtains the decision itself returns `APPROVAL_GRANTED_KEY`; the executor consumes that marker exactly like a pre-approved gate, writes the same `APPROVED` placeholder, and never merges the marker into shared state, so an in-run approval needs no rerun. A gate stage's `params.review_keys` names the state keys whose bounded previews a handler that asks the user quotes in its approval question; the paused path still reports the full stage outputs. Cancellation is typed: a signal already aborted at a stage boundary rejects with `WorkflowError`, while an abort that reaches a handler or the stage executor mid-stage rejects with `StageCancelledError`; the executor receives the stage's cancellation signal, and neither path retries or writes a degraded stage output. When the run's final state carries evidence sources, the result also includes `evidenceLedger` and the call appends a `patent/evidence-ledger` event with one receipt per source; a run that executed a `legal-gaps` stage appends its report as a `patent/legal-gaps` event. A retry may be triggered by the stage output text (`whenOutputMatches`) or by structured `RetrySignal`s the stage returns under `_revision_signals`; `retry.routes` maps a `RetrySignal.gapId` to its own rewind target and falls back to `retry.rewindTo`; when one evaluation requests several targets, the earliest target is re-executed and every later one reruns as its downstream stage, with each signal recording its own `rewindTo`. every rewind appends a `RevisionRecord` (gap id, rewind target, before/after digests, rationale, outcome) to the run result's `revisions`, capped at 64 records with `revisionsTruncated` marking overflow.

`patent_disclosure_v1` and `patent_patentability_v1` run `figure_analysis` (sub-agent, one `analyze_patent_figure` call per file in `figure_files`) and `figure_analysis_parse` (the deterministic `figure-analysis` atom) before drafting; the parse stage validates the sub-agent's JSON array against a declared schema, and a mismatch degrades the stage so a default `requireAllSteps` run reports incomplete instead of using unvalidated analysis. The stage writes `figure_analysis_skipped` when there are no drawings, no vision capability, or no result, so the specification gate can distinguish "not checked" from "checked and consistent". After `spec_check`, both chains run `figure_consistency` (the deterministic `figure-consistency` atom), which reads `Config.figureNumeralsFile` and checks the table against the specification in both directions and the drawing description's figure numbers for gaps, order, duplicates, and the declared count. `patent_disclosure_v1` has 30 stages; the repository default `workflowStageBudget` stays 29, so a deployment running the chain raises it to 32 (the shipped preset does).

`patent_disclosure_v1` runs `draft_review` (atom `draft-review`) between `slop_clean` and `legal_gaps`. The examiner pass reads only `specification`, `claims_draft`, `pfe_triples`/`features`, and `prior_art`; it returns structured disputes for A26.3, A26.4 (support and clarity), A31.1 unity, and A33 amendments, re-checks every quoted anchor against the specification or claims, and writes `draft_review_report`, `draft_review_disputes`, and `draft_review_passed`. Executable disputes emit per-category `RetrySignal`s: enablement, support, and amendment rewind to `draft_specification`, clarity to `draft_claims`, and unity to `claim_strategy`. Three rewinds are allowed; a fourth failing review keeps its output and advances through `legal_gaps` to `review_gate`. `legal_gaps` reports `draft_review_passed` as a warn-level checkpoint and routes a `search-coverage` retry signal to `search` (its `rewindTo` stays `extract_problem` for every other gap), so a missing coverage report re-runs the search stage rather than the extraction chain. The same profile reports `amendment_reserve_passed` at warn level under 专利法第33条 and does not rewind when an independent claim lacks a disclosure-grounded 结构等同, 步骤替换, or 数值上下界 alternative. `review_gate` includes `amendment_reserve_report` in `review_keys`. `draft_specification` copies those labeled disclosure sentences into an embodiment index and does not write a sentence the disclosure lacks. `slop_clean` passes `embodiment_char_budget` from `EMBODIMENT_FEATURE_BLOCK_CHAR_BUDGET` (1500 visible characters per feature-cited embodiment block, not yet calibrated on a disclosure corpus); exceeding it marks the slop report 需修订 without changing `slop_score`.

`patent_disclosure_v1` runs `claim_strategy` (atom `claim-strategy`) between `report` and `draft_claims`. The stage fixes feature attribution before any claim text exists: every essential/optional feature carries a verbatim disclosure excerpt checked by the anchor verifier, the dependent tree records the model's layering and numbers dependents contiguously from 2, and `prior_art_ref` must already occur in the novelty conclusion or the filtered prior art. A missing anchor or fabricated document id fails the stage, so `draft_claims` never receives an empty strategy table. `draft_claims` then renders the independent claim and the dependent tree deterministically, lets a dependent-claim specialist only reorder or supplement dependents that name an optional-feature id, and vetoes the round on any `claim_lint` error. The review gate reads the feature table and tree from `review_context`, which `draft_claims` writes.

`builtinPatentManifests` is the data catalog of the eight built-in manifests: patent_novelty_v1, patent_disclosure_v1, patent_inventiveness_v1, patent_patentability_v1, patent_oa_response_v1, patent_invalidation_v1, patent_reexamination_v1, patent_infringement_v1. The invalidation and reexamination manifests share one stage builder and differ only in how their deterministic stages are wired: the invalidation manifest reads the invalidation grounds table and the `invalidity` chart mode, the reexamination manifest the reexamination table (one extra utility-model subject-matter ground under 专利法第2条第3款, with the patent subject reported separately) and the `reexamination` chart mode, which also keeps the two cases' persisted charts apart. Both run `admissibility` (period, ground citation, res judicata, party standing) before the request text, then a model-backed `draft` stage that writes the request body and a `slop_gate` that scores it without a retry. Neither chain runs `amendment_basis`: that atom extracts amended claims from the text it reads, and a request body carries the grounds and the amendment table together, so measured on the reexamination chain it read the procedural line 「权利要求 3 删除」 as a new technical feature and reported a defect that did not exist. A33 checking needs amended claims as their own input.

The manifests declare 44 distinct atoms. `registerBuiltinAtoms()` — called by the `PatentWorkflow` constructor and by dsh-patent-tools — provides 33 of them from patent-core; the eleven that depend on patent-tools' slop engine, specification checker, figure analysis, deadline arithmetic, and rule assets (`admissibility`, `draft-specification`, `eligibility`, `figure-analysis`, `figure-consistency`, `legal-gaps`, `response-check`, `response-ledger`, `slop-gate`, `spec-check`, `tighten`) are registered by `@deepseek-ai/dsh-patent-tools` in its plugin effect. Mounting this package alone therefore rejects a manifest that declares one of the eleven before executing any stage; mount dsh-patent-tools, or inject that atom's contract and handler through `options.atoms` and `options.handlers`.

### runPlantask(agent, caseId, planSteps, options?)

Drives a plantask plan through planning → awaiting_approval → executing. The awaiting_approval gate resolves through `ctx.get('approval')`; without an approval service the plan fails closed (replanning) rather than auto-approving. `options.autoApprove: false` parks the plan at awaiting_approval for an out-of-band decision. An empty plan-step list is rejected before the approval request, so a case never parks without tasks.

### approve(caseId) / reject(caseId, feedback?)

Decision entries for a plantask parked at awaiting_approval: `approve` resumes to executing, `reject` rolls back to replanning with feedback. They key on `caseId` and throw when no pending plantask matches.

### loggedPatentModel(port, agent, context)

Wraps a patent model port so every call it serves appends one `patent/model-call` event to `agent.session`, recording the call site, the manifest, the provider route, the token usage, and the visible output text. The agent loop logs its own calls as `request/*` + `assistant/*`; a model call a patent tool makes inside its body has neither, which leaves the request invisible to the log and the keyless replay unable to rebuild the call order. The request side stays reconstructable without a record of its own: the tool call's arguments are logged, and the manifest plus the run's stage outputs make up the prompt. A stream that fails mid-flight, or a consumer that stops early, still appends the text yielded so far and sets `truncated: true`. A stream that runs to completion omits `truncated`. Keyless replay serves a truncated record as a thrown call after that text, so the prefix is not replayed as a normal stop. Without an agent (direct library use, unit tests) the port is returned unchanged. When the port supports `withRoute` and the Agent names a model, the wrapper routes each call through that selection first: the tool runs on the model the Session uses instead of a deployment default that may have moved, and the event records the route the call actually resolves.

<a id="artifacts"></a>
## Artifacts

A manifest run with a `caseId` collects named intermediate products under `<caseDir>/artifacts/`, a sibling of `workflow-runs/`: `<name>@<12-hex sha256>.md` holds the text and `index.json` holds the metadata. The store is case-level because a later run references a previous product as `name@digest` without knowing the producing run id, and the run id is deterministic per case and manifest. The six input names are `claims_draft`, `spec_draft`, `claim_strategy`, `feature_table`, `search_summary`, and `response_plan`; the store also accepts `oa_previous_claims` and `oa_previous_claim_strategy` for the response chain's write-back. `spec_draft` reads the `specification` state key. Writes are atomic, identical content is idempotent, and an empty stage value produces no file.

`runWorkflow` accepts the read-only `options.onStageOutput(stageId, state)` callback after a stage output merges into shared state. A callback error is captured in the result's `warnings` and does not change stage success or completion. On a resume, stages skipped before the recovery point are backfilled from the recorded `stages[].output` and marked `recoveredFromRun`; structured keys that cannot be reconstructed from the main output remain partial. A run without a `caseId` writes no artifacts.

A completed `oa_response` run writes the round's claims back as `oa_previous_claims` and its claim strategy as `oa_previous_claim_strategy`, so the next response round can reference them by digest. The closeout prefers `claims_draft` and falls back to `claims` (the claims under review when the response chain has no separate claims stage); the strategy falls back from `claim_strategy` to `claim_strategy_report` to an injected `previous_claim_strategy`. A caller whose response amends the claims should pass the amended claims as `claims`, because the response body carries no structured claims output to copy. A run that paused at an approval gate writes neither.

`patent_workflow_run` exposes the read path as `artifacts: [{ name, ref }]`. It requires `caseId`, rejects duplicate names and two names mapping to the same state key, and is refused together with `approveStageIds` only when the run actually resumes from a saved recovery point; a fresh run accepts both. An artifact fully overridden by an explicit `claims` writes no state key and does not block a resume. In an `oa_response` manifest, `oa_previous_claims` requires an explicit `claims` argument. An artifact-injecting run also writes `<runsDir>/receipts/<runId>.json` beside the run record; the receipt records the resolved refs and is absent when no artifact is injected. `claims_draft` injects `claims`; outside an `oa_response` manifest, `oa_previous_claims` injects `previous_claims` and, without an explicit `claims` argument, also `claims`. An explicit `claims` argument wins for `claims`, and a fully skipped `claims_draft` is reported in `artifactsOverridden`. `spec_draft` injects `previous_specification`, `claim_strategy`/`oa_previous_claim_strategy` inject `previous_claim_strategy`, `feature_table` injects `previous_feature_table`, `search_summary` injects `previous_search_summary`, and `response_plan` injects `previous_response_plan`. The result reports `artifactsResolved` and, when explicit claims won, `artifactsOverridden`.

## Case-docket issues

`DocketIssue` is one case problem as a machine-readable record: `id`, `summary`, `kind`, `disposition`, `status`, `blocking`, `round_opened`, plus an optional `anchor` (claim, paragraph, or file path). `kind` is a closed vocabulary of six (machine format, amendable substantive defect, evidence gap, scope/strategy choice, defect no amendment can cure, noise). The package ships `assets/issue-dispositions.json`, the kind → default table; `loadIssueDispositions()` validates it on load (every kind present exactly once, in-vocabulary values, non-empty criteria) and throws `IssueDispositionError` otherwise. `resolveDocketIssue(draft, round, dispositions)` fills an omitted `disposition`/`blocking` from the kind's row, sets `status: 'open'`, and stamps `round_opened`; a value on the item overrides the row.

`blocking` is three grades because a binary one stalls the pipeline on every question asked: `none` does not hold up dispatch, `blocking` holds it up until the item closes, and `terminal` lets the round end only in a terminal state. The shipped defaults follow what closing actually costs — an amendable substantive defect is `none`, since dispatching the next round is how it gets closed, while an evidence gap is `blocking` and a defect no amendment can cure is `terminal`.

`patent_plan_task` is the production entry for these entries: a transition may carry `issues` drafts plus the `round` that opens them, the tool resolves each draft against the shipped table, passes the resolved entries to the state-machine guards, and returns them in its result. A caller carrying entries from an earlier call passes `status` and `round_opened` back, so a closed item stays closed instead of reopening on the next call.

Two pure predicates express the invariants: `openBlockingIssues` (open and not `none`) and `openTerminalIssues` (open and `terminal`). The plantask machine runs them in its transition guards — entering `executing` is refused while a blocking item is open, entering `replanning` while a terminal item is open — and `finished` has no outgoing transition, so a finished plan cannot dispatch again. The machine reads the case's items from `PlanTaskTransitionContext.issues`; omitting them means the case has no registered items, and the guards do not refuse on that basis. `roundCapReached(rounds, maxRounds)` is the third predicate, guarding the round cap described under Configuration.

## Approval wiring

Sati's `approval_pending` event plus `approvalDecide` command maps to the `approval/request` waterfall (`ctx.approval.request(req)`). The plantask awaiting_approval state is one outstanding approval request; `allowed-once` is approve (resume), and `rejected`/`cancelled`/`unavailable` are reject (replanning and roll back). Approval is an optional seam read via `ctx.get('approval')`, so the package holds no compile-time dependency on dsh-user-approval.

## Configuration

| Field | Default | Meaning |
| --- | --- | --- |
| `maxRounds` | `3` | Planning rounds one case may spend on replanning. At the cap, rejection feedback can no longer drive `replanning`: the plan goes to `finished` and the result carries `roundCapExhausted: true`. `0` allows no replanning at all. |
| `planCompilation` | `'off'` | `off` runs the base manifest; `shadow` compiles and records a plan without applying it; `enforce` runs the compiled manifest. |

Rounds count per `caseId`, and the registration clears once a plan reaches `finished`, so a case can be planned again from scratch. The counter lives in the service and is not persisted, so a process restart starts the count over.

| Method | Key | Default | Meaning |
| --- | --- | --- | --- |
| `runPlantask` | `autoApprove` | `true` | When false, leave the plan pending for out-of-band `approve`/`reject`. |
| `runPlantask` | `approvalReason` | (none) | Human-readable reason given to the approval answerer. |

## Plan compilation

`Config.planCompilation` selects whether a manifest run may compile a deterministic plan before executing. The invalidation and reexamination manifests annotate `novelty` and `inventiveness` as `analysis` stages and `citation-check` as a `dependent` stage; every unannotated stage is mandatory and cannot be removed. `@deepseek-ai/dsh-patent-core`'s `coverageForProgram` maps each statutory ground to an analysis stage or to `draft`/deterministic handling, so a ground without a dedicated stage never triggers a full fallback.

A run compiles from the text the `grounds` atom reads (`grounds_text`, else `input`), so the compiler and the stage agree. An empty signal, an all-negated signal, or an unregistered ground falls back to running every analysis stage; a compilation error also falls back to the base manifest. `shadow` records the selection without applying it; `enforce` runs the compiled manifest. The selection is appended before the run as the ignorable `patent/plan-compiled` event, the run result carries `planId`, and `legal-gaps` reports a skipped ground as `not-selected` instead of `not-assessed`.

## Model Experience

None, as the pipeline executes work for the tool layer; tool schemas, results, and approval prompts are owned by dsh-patent-tools and the interaction seam. A manifest run renders one plan line when a plan was compiled, and an enforced plan removes the skipped analysis stages from the draft's upstream context.

#### KV Cache effect

Independent for the service; an enforced plan changes the draft prompt's upstream context, so its prefix differs from a full-manifest run, and the plan note adds one line.

## Known Limitations and Deferred Work

- **Storage optional via `ctx.get('storage')`** — file products (workflow-run and flexible-plan stores) use the caller-provided `JsonFileStore` backends; the service does not wire the storage-domain seam, so ctx.storage integration is deferred.
- **Persisted run records are validated, not versioned** — `JsonFileWorkflowRunStore` rejects a record whose fields do not match `WorkflowRunResult` (including nested stage, interrupt, evidence-ledger, and revision fields) with a `StoredRecordError` naming the file; `listRuns` only lists file names and never parses. The format carries no version field, so an incompatible older shape is rejected as invalid rather than migrated. `JsonFileFlexiblePlanStore` likewise rejects a plan whose `caseId` differs from its file name.
- **Approval fails closed without an answerer** — with no approval service mounted (or no answerer composed), `runPlantask` rejects the plan to replanning instead of auto-approving.
- **Recovery is explicit for library callers** — `runWorkflow` resumes only when `options.resumeFrom` supplies an interrupted result whose `recovery` point matches the manifest, case type, stage prefix, and interrupted stage. `approvalGrants` alone still starts at the first stage; the tool layer owns automatic recovery and continuation run ids.
- **Pending plantask decisions are in memory** — the parked plan and the round counter live in the service; a restart loses both, and `patent/plantask` session events are not replayed into the service.
- **The round counter is per process** — `maxRounds` is counted in the service, not in the session log: a restart clears it, and a plan that reaches `finished` clears its registration.

### Dev Note

None.
