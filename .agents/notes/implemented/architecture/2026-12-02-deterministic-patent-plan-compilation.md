# Agent Note: Deterministic plan compilation for patent workflow manifests

Status: implemented

English | [中文](2026-12-02-deterministic-patent-plan-compilation.zh.md)

## Problem

In the invalidation and reexamination manifests, both `novelty` and `inventiveness` ran as model-backed stages even when the request asserted only one of them or only a formal ground. Running an unasserted analysis wasted model calls and let its conclusion leak into the draft, `legal-gaps`, and the approval question. The run record also had no structured statement of which grounds were considered and why the others were not.

## Decision

A deterministic plan compiler selects which analysis stages a manifest run executes.

`WorkflowStage.selection` has three classes: `mandatory` (default, always runs), `analysis` (runs when one of its `requiresGrounds` is asserted), and `dependent` (runs when one of its `requiresStages` runs). Invalidation and reexamination annotate `novelty`/`inventiveness` as `analysis` and `citation-check` as `dependent`. `validateWorkflowManifest` rejects an empty ground list, a self, later, or `dependent` target, and a duplicate entry.

`compilePlan` in `@deepseek-ai/dsh-patent-core` validates the base manifest, resolves the asserted grounds against a per-ground coverage table, rewrites `consumes`, `approval-gate.review_keys`, and `citation-check.ref_text_keys` to the executed stages, and validates the result. `coverageForProgram` maps each statutory ground to an analysis stage or `draft`/deterministic handling, and `derivePlanSignal` reads the same `grounds_text`/`input` text as the `grounds` atom. A ground absent from the table, an empty signal, or an all-negated signal falls back to running every analysis stage; a compilation error fails open to the base manifest.

`Config.planCompilation` defaults to `off`; the shipped patent preset runs `enforce`. A run appends the selection as an ignorable `patent/plan-compiled` event and writes it to `data/cases/<caseId>/outputs/plan-selection.json`; the result carries `planId`, and `legal-gaps` marks a skipped ground `not-selected`. `enforce` runs the compiled manifest. `patent-plan-shadow-report` aggregates the fallback and would-skip rates of recorded selections.

## Alternatives considered

**Model-driven rule exploration.** A model maps intent to stages, as in the target project. Rejected: selection must be reproducible and auditable, and a missed stage is invisible in the run record.

**Lazy worker registration.** Rejected: the harness loads plugins up front; selective execution, not registration, is the useful part.

**A separate plan-map asset.** Rejected: a second source of truth drifts from the manifest's stage ids; annotating the stages keeps selection next to their contract.

## Consequences

The compiler runs only when a run asks for a plan and the service is present; `off` keeps the full manifest and writes no artifact. An enforced plan changes the draft prompt's upstream context, so its cache prefix differs from a full-manifest run.

Keyword-based ground identification can miss a newly phrased ground; the fallback direction is therefore to run more, not less. This deployment has a single operator and no audience for a gray release, so the shipped preset enforces directly and the report measures coverage gaps instead of gating a switch. A case whose grounds are all `unknown` is visible in the report instead of being silently trimmed.

The delivery gate still matches a run by `manifestId` and `ok: true`, so it cannot yet require that a specific analysis ran; a `requiredStages` evidence condition is deferred.

## Testing

`packages/patent/patent-core/tests/plan-compiler.spec.ts` covers selection, fallback, determinism, and the rejection cases; `misc-workflow-manifest.spec.ts` covers the stage-selection validation. `packages/patent/patent-workflow/tests/plan-signal.spec.ts` covers the coverage table and signal derivation, and `plan-event.spec.ts` covers the ignorable event and the service method. `packages/patent/patent-tools/tests/patent-workflow-run.spec.ts` covers enforce and shadow selection, `groundsText`, fallback, plan-aware run ids, and the `plan-selection.json` artifact; `patent-workflow.spec.ts` covers the artifact write and its failure path. `pnpm run verify-plan-compiler` checks coverage/annotation agreement, mandatory preservation, deterministic digests, and a negative control.
