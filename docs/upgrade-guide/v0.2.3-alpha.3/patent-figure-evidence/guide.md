---
kind: upgrade-guide
description: "Figure filing gains content-addressed acceptance files, host-issued approval receipts, and a rejecting evidence gate."
---

# Figure evidence gates

English | [中文](guide.zh.md)

## Change

`verify_patent_figure` now accepts `acceptance_out`, `artifact_ref`, and `case_id` together. It reads `drawing_artifact@<64-hex>`, recomputes ref and SVG hash, and writes a version-1 `figure-acceptance.json`. Each record carries an artifact ref, five checks, and `manualReview`; unassessed checks stay `not_assessed`; v2 annotation and mark checks use PDIR-G. `recordDigest` excludes itself; the file digest covers `parentRecordDigest`.

`record_figure_review` signs `figure_review@<64-hex>` only on `allowed-once`. `figure-plan` takes the canonical `FigurePlan` and returns `plan_digest`; blank fields, a bare digest, and non-delivery `acceptance_out` are rejected. Other scopes bind `semantic_digest`, `artifact_digest` plus `semantic_digest` and `delivered_svg_sha256`, or `evidence_digest`. Issuer: `Config.figureApprovalIssuer`; missing issuer or service returns `setup_required`.

`build_patent_filing` accepts `acceptance_ref` (`figure_acceptance@<64-hex>`) and optional `figure_number`. It asks `patentFigureCapabilities` to re-read the artifact, recompute checks, verify the receipt, and hash the draft figure. `figureEvidence` reports the recomputed status and differences. `Config.provideFigureCapabilities` (default `false`) publishes it; the `patent` preset mounts both plugins in one realm.

The gate defaults to `warning`. `error` rejects with `figure_evidence_rejected` on a missing provider, a `not_assessed` check, pending or rejected manual review, a recompute difference, an unverifiable approval, or a source hash mismatch; final verification also rejects a missing delivery manifest or a DOCX hash mismatch.

After writing the DOCX, the build reopens it, compares every `word/media` entry with prepared rasters, and writes `<stem>.figure-delivery.json` beside the output. `verify_patent_filing` accepts `acceptance_ref`, `case_id`, and optional `figure_number`, then reports `figureDelivery` as `verified`, `mismatch`, or `not_assessed`.

The artifact is legacy v1: case-bound, with re-readable `inputContent` and `legacySemanticDigest`, no PDIR. v2 adds PDIR-S/G and a case digest; readers dispatch on `version`. No tool writes one yet.

Formal delivery requires v2. Under `figureEvidenceGate: error`, `build_patent_filing` rejects a v1 artifact with `figure_evidence_rejected`, and rejects a v2 artifact without `geometryContent` or `supportingEvidence`. The reader parses both versions; `createFigureVerification` recomputes v2 case digests, the chain-matching render check, annotation geometry and mark comparison from PDIR-G, and evidence source integrity. `verify_patent_figure` writes the same v2 checks; without `geometryContent` both stay `not_assessed`.

## Migration

1. Existing builds keep working: the gate defaults to `warning`, and builds without `acceptance_ref` read and write no evidence.
2. To enforce evidence, set `figureEvidenceGate: error` on `patent-filing`, `provideFigureCapabilities: true` on `patent-tools`, and an issuer in `figureApprovalIssuer`; keep both plugins in one realm.
3. Include `figure-acceptance.json` and `<stem>.figure-delivery.json` in case-directory copy and clean tooling. Both are rebuilt from inputs.
4. Pass full refs. `drawing_artifact@…` and `figure_acceptance@…` require 64 lowercase hex characters; 12-character refs remain for the six workflow artifacts.
5. Do not hand-edit acceptance files or approval envelopes. Any changed byte, a receipt for another case, scope, or SVG hash, or an untrusted issuer is rejected.
6. Formal deliveries need a v2 artifact with `geometryContent` or `supportingEvidence`. Keep `warning` for drafts and migration; v1 remains readable but cannot pass `error`.

Confirm: under `error`, a build with `acceptance_ref` and no provider returns `setup_required`; a matching record writes the manifest and `verify_patent_filing` reports `verified`; changing one byte of the draft figure or acceptance file fails.
