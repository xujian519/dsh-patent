---
kind: upgrade-guide
description: "The figure package can now build PDIR-S and v2 drawing artifacts; v2 stays a shadow record that delivery must not use."
---

# PDIR v2 artifacts stay in the shadow stage

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-patent-tools/figure` now exports `compilePdir`, `projectPdirInput`, `projectExpectation`, and `buildDrawingArtifactV2`. The compiler turns controlled figure input into a case-level PDIR-S; the projection rebuilds the legacy tool input; the expectation manifest lists components, relations, captions, and assessment issues; the v2 builder records PDIR, the drawing type/style/environment refs, and three case and figure digests. The same input compiles to the same digests; index timestamps and output paths stay out of them.

A v2 artifact is a shadow record until the PDIR carries a `semanticConfirmation`. `isShadowDrawingArtifact` returns true when that field is absent; the field alone is not approval. `buildApprovedDrawingArtifactV2` verifies a `figure-semantic` receipt against `caseSemanticDigest` before attaching the confirmation; both builders reject a stale or malformed one, and `assertSemanticApproved` is the render-time check. `generate_patent_figure` and `generate_structure_figure` still write preview files; the formal v2 path is `build_pdir_figure_artifact` (see the [formal-delivery guide](../patent-figure-formal-delivery/guide.md)). `verify_patent_figure` accepts v2 and writes version-1 acceptance records; formal `build_patent_filing` requires v2 with `geometryContent` or `supportingEvidence`. Review-only records stay shadow; drafts and migration stay on v1.

`enforceFigureEvidence` applied evidence rules by input pathway. `Config.figurePlanning` defaulted to `legacy`, where missing evidence, failed source integrity, and unapproved semantics were `advisory` and objects still rendered; `ir` turned the same gaps into `blocking`, excluded the affected objects, and rendered nothing without a semantic confirmation and a per-object evidence report. Both the switch and the helper are removed by the [formal-delivery guide](../patent-figure-formal-delivery/guide.md); the PDIR path is now the only formal path. The drawing-type registry is version 2 and also carries application-type rules (`drawingRuleSet`); `typeRef` digests change with that version, so rebuild v2 records instead of comparing them with version-1 digests.

Affected: library callers that construct or persist drawing artifacts, and tooling that copies case `artifacts/` directories.

## Migration

1. Keep v2 records out of delivery. Do not store one under `<caseDir>/artifacts/`, pass it as `artifact_ref`, or cite it from `figure-acceptance.json`.
2. Build v2 only for review: pass the full PDIR snapshot and the resolved `styleRef`, `engine`, `configDigest`, and `ruleVersion` to `buildDrawingArtifactV2`, then read `artifactRef` and `artifactDigest` for comparison. When a trusted receipt exists, use `buildApprovedDrawingArtifactV2` instead; it verifies the receipt, attaches the semantic confirmation, and returns a non-shadow artifact.
3. Treat `isShadowDrawingArtifact === true` as "not approved". A PDIR with `semanticConfirmation` still needs the `figure-semantic` receipt before any delivery gate accepts it.
4. For formal delivery, switch to `build_pdir_figure_artifact` and keep v1 for drafts and migration. Review-only v2 records must not be cited from `figure-acceptance.json`.
5. Confirm: `verify_patent_figure` writes a version-1 acceptance record for a v2 artifact; the formal gate requires `geometryContent` or `supportingEvidence`; compiling the same input twice yields the same `artifactDigest`.
6. The `figurePlanning` switch no longer exists; the PDIR path is the only formal path. Confirm: a PDIR with a missing semantic confirmation or per-object evidence is rejected instead of rendering.
