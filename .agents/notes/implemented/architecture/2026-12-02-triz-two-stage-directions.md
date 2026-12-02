# Agent Note: TRIZ directions are generated after the matrix lookup

Status: implemented

English | [中文](2026-12-02-triz-two-stage-directions.zh.md)

## Problem

The extraction call recognized contradictions and wrote their solution directions in the same model response. The matrix lookup and the separation-principle attachment happened afterwards, in `buildTrizAnalysis`. A direction could therefore not be guided by the principles it was supposed to rest on: the model wrote it before any principle was known, and the candidate builder only pasted the principle names into the insight template. The recommended principles and separations were decoration on a direction that had already been chosen.

## Decision

The TRIZ pipeline is split into two model calls.

`extractTrizContradictions` is stage one and now only identifies technical contradictions, physical contradictions, and parameter gaps. Its schema and prompt carry no `solution_directions`; `buildTrizAnalysis` attaches empty direction lists.

`extractTrizDirections(port, analysis, sourceText, { focus })` is stage two. It runs only when at least one contradiction survived assembly. The prompt includes the verified contradictions with their matrix principles or separation principles, the full disclosure for technical context, and the five separation descriptions; the model returns one to three directions per contradiction. A technical direction is text; a physical direction also selects one of that contradiction's separation ids. `applyTrizDirections(analysis, extraction)` attaches them deterministically: unknown contradiction ids, malformed entries, and duplicate texts are dropped and counted; an invalid or missing physical separation id leaves the direction visible but unsupported. `buildTrizCandidateUnits` is unchanged.

The tool reports `direction_generation` as `ok`, `skipped` (no contradictions), or `failed`. A failed second call keeps the verified contradictions and gaps, returns no directions and no candidates, and says so in the rendered text; it does not fail the whole analysis. The tool makes two model calls when contradictions exist and one when none do.

Technical directions still do not name a single matrix principle: the model sees the cell's principles and is asked to use them, but the candidate carries the cell's full recommendation. Selecting one principle per direction would need a new direction type and schema field; it is deferred until the evaluation set can measure whether the selection helps.

## Alternatives considered

**Keep directions in the extraction call.** Rejected: it preserves the causal inversion this change removes. The model cannot use a principle it has not been shown.

**Call the model once per contradiction in stage two.** Rejected: it multiplies latency and prompt overhead by the contradiction count. One batched call keeps the cost predictable and lets the model see the contradictions together.

**Send only the contradiction statements and evidence to stage two.** Rejected: the disclosure's mechanism is what makes a direction technically plausible; the evidence snippet alone often names the trade-off without the surrounding solution. The full text is sent again and the extra input cost is accepted.

**Fail the whole tool when stage two fails.** Rejected: stage one's verified contradictions and gap checklist are still useful to the inventor. A visible `failed` status and an empty candidate list preserve that value.

**Add one matrix principle per technical direction now.** Deferred, not rejected: it would make each candidate's support as precise as a physical direction's separation id. It needs a technical direction object, a schema field, and validation, and should follow the evaluation set that can show whether it improves directions.

## Consequences

A disclosure with contradictions now costs two model calls; one with none still costs one. Stage two re-sends the full disclosure, so its input cost is comparable to stage one's. The tool output gains `direction_generation`, and the rendered text adds a failure or dropped-direction line only when needed. The skills tell the model that a failed direction stage leaves contradictions and gaps usable but candidates empty.

The stage-one prompt and schema are smaller (no direction instructions or separation catalog); the stage-two prompt carries the separation descriptions and the verified contradiction context. No Session event, workflow stage, or stage budget changes.

## Testing

`packages/patent/patent-core/tests/triz/extract.spec.ts` pins the stage-one prompt and schema as identification-only. `directions.spec.ts` covers the stage-two prompt, schema, empty-analysis shortcut, success, model failure, direction attachment, invalid separation ids, unknown ids, malformed entries, duplicate texts, and input immutability. `analysis.spec.ts` covers stage one leaving directions empty. `packages/patent/patent-tools/tests/triz-contradiction-analysis.spec.ts` covers the two-call success path, the one-call no-contradiction path, stage-two failure degradation, stage-two cancellation, and the unchanged candidate and render paths.
