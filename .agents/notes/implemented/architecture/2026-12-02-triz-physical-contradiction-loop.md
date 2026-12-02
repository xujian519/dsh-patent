# Agent Note: Physical contradictions resolve through separation principles

Status: implemented

English | [中文](2026-12-02-triz-physical-contradiction-loop.zh.md)

## Problem

The TRIZ chain recognized only technical contradictions: one parameter improved while another worsens. `triz_contradiction_analysis` asked the model for that shape alone. A physical contradiction — one parameter required in two opposite directions at the same time — had no entry point, although `@deepseek-ai/dsh-methodology` ships the five separation principles that classical TRIZ uses to resolve it. A diagonal technical contradiction was labelled `physical` and carried no principles, so `buildTrizCandidateUnits` filed every direction under `candidate_skips`; the separation data was reachable only through a manual `triz(i, i)` call.

## Decision

The extraction call now also recognizes `physical_contradictions`: one parameter 1-39, two opposite `demand_a`/`demand_b`, a verbatim `evidence`, and directions that select one of the five shipped separation ids. `buildTrizAnalysis` validates the parameter, both demands, and the evidence with the same rules as a technical contradiction, resolves every parameter and separation name from the shipped assets, and accepts a direction's `separation_id` only when it names one of the five. The model selects among the fixed ids; it does not invent a principle. Direction selection runs in the later second call ([two-stage directions](2026-12-02-triz-two-stage-directions.md)).

`TrizContradictionAnalysis` carries `physicalContradictions`; a technical diagonal cell keeps `matrixStatus: 'physical'` and now carries the five separation principles for display. `buildTrizCandidateUnits(contradictions, physicalContradictions)` folds a physical direction into a candidate only when it selected a valid separation; the unit's `principles` and `separations` are parallel fields with exactly one non-empty. A direction with no valid selection stays visible in `physicalContradictions.solutionDirections` and contributes a `TrizCandidateSkip` (`matrixStatus: 'physical'`, one per unsupported direction). The extraction call itself stays one call; direction generation was later split into a second call after the matrix lookup ([two-stage directions](2026-12-02-triz-two-stage-directions.md)).

The tool output adds `physical_contradictions` and `candidate_units[].separations`, renders a physical section with a single separation legend, and counts principle-backed, separation-backed, and unsupported directions separately. The statutory boundary is unchanged: a physical contradiction, like a technical one, never becomes the three-step step-2 problem statement.

## Alternatives considered

**Fall back to all five separation principles when a direction names none.** Rejected: it claims five supports where the model selected none, which is the same "guess under a new name" the candidate rule prohibits. The direction stays visible and the skip count keeps it honest.

**Translate the separation asset to Chinese.** Rejected for this change: `methodology` is a published, general-purpose package; replacing its English fields would penalize non-Chinese consumers. The product keeps the shipped English names until a bilingual asset or locale resource is designed.

**Let the model choose freely among separation names.** Rejected: the model would name a principle the package does not ship. It chooses among five ids, and code validates membership and supplies the text.

**Fold physical candidates into the technical list with a discriminant.** Rejected: the fields differ (one parameter and two demands versus a parameter pair), and every consumer would branch. A separate array keeps both shapes explicit.

**Add a second model call to generate directions after lookup.** Deferred, not rejected: a physical contradiction's separations are known before extraction, so the current call can request the selection. The technical side still generates directions before the matrix lookup; that reordering remains a separate change.

## Consequences

The extraction prompt gained the physical-contradiction contract; the five separation ids and direction generation were later moved to a second call ([two-stage directions](2026-12-02-triz-two-stage-directions.md)). The physical section prints the separation legend once per result rather than once per contradiction. A direction that selects no valid separation produces no candidate and appears in `candidate_skips`; the summary now separates matrix-gap skips from unselected-separation skips.

`candidate_units[].principles` and `[].separations` are parallel arrays, so old candidate values without `separations` render exactly as before. The public `TrizCandidateUnit` and `TrizContradictionAnalysis` types gain required fields; every consumer in the repository is updated. No Session event, workflow stage, or stage budget changes.

## Testing

`packages/patent/patent-core/tests/triz/extract.spec.ts` pins the identification-only prompt and schema. `analysis.spec.ts` covers accepted physical contradictions, equal or missing demands, invalid parameters, evidence drops, non-array input, the diagonal technical path, and unmapped ordering; directions are attached separately. `candidates.spec.ts` covers principle-backed and separation-backed units, partial selection with a skip, the legacy diagonal, name fallbacks, the exactly-one-support invariant, and determinism. `packages/patent/patent-tools/tests/triz-contradiction-analysis.spec.ts` covers the two-stage tool path ([two-stage directions](2026-12-02-triz-two-stage-directions.md)), the physical and diagonal skip paths, the gap path, the single legend, candidate support rendering, old values without `separations`, and malformed-entry rendering.
