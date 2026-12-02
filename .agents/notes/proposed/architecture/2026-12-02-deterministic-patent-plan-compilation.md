# Agent Note: Deterministic plan compilation for patent workflow manifests

Status: proposed

English | [中文](2026-12-02-deterministic-patent-plan-compilation.zh.md)

## Problem

In the invalidation and reexamination manifests, both `novelty` and `inventiveness` run as model-backed stages even when the request asserts only one of them or only a formal ground. Running an unasserted analysis wastes model calls and lets its conclusion leak into the draft, `legal-gaps`, and the approval question. The run record also has no structured statement of which grounds were considered and why the others were not.

## Proposal

Compile a deterministic plan before a manifest run. `WorkflowStage.selection` gains three classes: `mandatory` (default, always runs), `analysis` (runs when one of its `requiresGrounds` is asserted), and `dependent` (runs when one of its `requiresStages` runs). Invalidation and reexamination annotate `novelty`/`inventiveness` as `analysis` and `citation-check` as `dependent`.

`coverageForProgram` maps every statutory ground to either an analysis stage or `draft`/deterministic handling; a ground absent from the table, an empty signal, or an all-negated signal falls back to running every analysis stage. `derivePlanSignal` reads the same `grounds_text`/`input` text as the `grounds` atom, so compilation and execution agree.

`Config.planCompilation` defaults to `off`. `shadow` records a selection without applying it; `enforce` runs the compiled manifest. The selection is appended before the run as an ignorable `patent/plan-compiled` event, the run result carries `planId`, and `legal-gaps` marks a skipped ground `not-selected`. Compilation errors fail open to the base manifest.

## Acceptance criteria

- The three stage classes validate; a `dependent` stage cannot target itself, a later stage, or another `dependent` stage.
- An unasserted analysis stage is skipped with a recorded reason; mandatory stages are never removed.
- Empty, all-negated, and unregistered-ground signals fall back to every analysis stage.
- The same signal and stage set yield the same plan id.
- The built-in grounds manifests pass `verify-plan-compiler`.

## Risks

- Keyword-based ground identification can under-select a newly phrased ground. The fallback direction is therefore to run more, not less, and the shadow metrics decide whether enforcement is safe.
- The delivery gate still matches a run by `manifestId` and `ok: true`, so it cannot yet require that a specific analysis ran; a `requiredStages` evidence condition is deferred.
- An enforced plan changes the draft prompt's upstream context, so its cache prefix differs from a full-manifest run.

## Alternatives considered

**Model-driven rule exploration.** A model maps intent to stages, as in the target project. Rejected: selection must be reproducible and auditable, and a missed stage is invisible in the run record.

**Lazy worker registration.** Rejected: the harness loads plugins up front; selective execution, not registration, is the useful part.

**A separate plan-map asset.** Rejected: a second source of truth drifts from the manifest's stage ids; annotating the stages keeps selection next to their contract.
