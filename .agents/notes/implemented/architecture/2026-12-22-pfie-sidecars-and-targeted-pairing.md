# Agent Note: Versioned PFIE sidecars and targeted pairing

Status: implemented

English | [中文](2026-12-22-pfie-sidecars-and-targeted-pairing.zh.md)

## Problem

`pfe_triples` records problems, insight, features, and effects but does not bind a semantic review to the source and PFIE version that produced it. Index pairing also cannot explain which target node a feature or effect belongs to when extraction returns facts out of order. Adding model-generated reviews directly to the fact layer would let unsupported interpretation change later claim and specification stages.

## Decision

PFIE relation review, per-root core summaries, and exploration candidates are versioned sidecars. Each records `pfeDigest` and `sourceDigest`; changing either input makes the result stale. No sidecar writes back to `pfe_triples` or triggers workflow rewind.

`pfie_relation_review` judges insight-to-solution, solution-to-problem, and solution-to-effect with `supported`, `gap`, or `uncertain`. A program validates the enums, node ids, and verbatim source excerpts. Missing relations become `uncertain`, and a positive or gap finding whose support cannot be located is downgraded to `uncertain`. Coverage records requested and fully answered units so partial review cannot read as global pass.

`pfie_core_summary` creates one derived summary per top-level root. The program computes the root and subtree ids; multiple roots remain separate and no global `T0` is synthesized. Each core field is independently `supported` or `uncertain`: a supported field names nodes in the same subtree and carries at least one verified excerpt, while an ungrounded suggestion remains explicitly uncertain.

Optional `targeted_features` and `targeted_effects` extraction modes attach each fact to a target node id resolved from `problem_insight`, and the extraction prompt includes the target problem, insight, and parent so the id is not an opaque label. `merge` requires both targeted arrays, assigns by id, and rejects missing or mismatched targets; inputs without target ids retain index pairing.

Exploration uses the same isolation rule as TRIZ candidates: model output becomes `pending-inventor-confirmation` candidates with program-assigned ids, and no default workflow consumes it. The optional `pfie_explore` tool remains unregistered unless `pfieExplorationEnabled` is true; deployments enable it only after the planned quality thresholds are met.

The model-facing review and summary tools are registered only when `pfieRelationReviewEnabled` or `pfieCoreSummaryEnabled` is true. Their defaults are false; exploration has the separate `pfieExplorationEnabled` flag, also false.

Pilot evaluation compares reviews with human labels and computes coverage, supported precision, gap recall, dangerous false-supported findings, invalid support, and label completeness. Each pilot case carries its original text and PFIE facts so parsing can recompute digests, reject stale or internally inconsistent reviews, verify source excerpts for supported and gap findings, and reject labels outside the PFIE. Thresholds come from the explicit pilot input file. The read-only `evaluate:pfie-pilot` script aggregates cases outside the repository and returns a nonzero exit status when the supplied thresholds are not met. `prepare:pfie-pilot` reads only the original text and PFIE facts and renders a blind review sheet without model verdicts.

## Alternatives considered

**Store review verdicts inside `pfe_triples`.** Rejected because model interpretation would become indistinguishable from extracted disclosure facts and could enter claim strategy and specification checks without confirmation.

**Synthesize one global root.** Rejected because a disclosure can contain independent inventions or independent protection subjects; one root would hide that structure and distort unity analysis.

**Expose exploration immediately.** Rejected because unanchored candidates need pilot evidence for retention and misclassification before users see them as recommendations.

## Consequences

- Existing `pfe_triples`, manifest stages, model budgets, and rewind paths are unchanged by default.
- Reviews and summaries can be retained and compared with their exact inputs without mutating historical runs.
- Invalid source quotations and stale results remain visible as such instead of becoming authoritative claims.
- Strict pairing is available to custom plans without changing the built-in extraction sequence.
- User-facing exploration remains gated on pilot evidence.

## Verification

Core tests cover digest and expiry, verbatim and normalized quote checks, partial coverage, downgraded invalid support, one summary per root, isolated candidates, strict id-based merging, pilot input integrity, blind review sheets, and pilot scoring. Tool tests cover the opt-in configuration, model requests, structured output, and invalid PFIE rejection before any model call. Existing extract, merge, consistency, workflow rewind, manifest, and registration tests remain passing.
