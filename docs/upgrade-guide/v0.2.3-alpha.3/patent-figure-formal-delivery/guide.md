---
kind: upgrade-guide
description: Formal figure delivery now requires a PDIR v2 artifact, signed semantic and delivery receipts, an acceptance store ref, recorded font files, and a delivery recorder.
---

# Formal figure delivery

English | [中文](guide.zh.md)

## Change

`generate_patent_figure` writes the normalized input next to its preview SVG and returns `figureInputPath`, `figureInputAbsolutePath`, and `figureInputSha256`. The preview SVG is not the delivery file.

`build_pdir_figure_artifact` is new. `prepare` compiles PDIR-S, attaches specification evidence by numeral and relation endpoint, and returns `semanticDigest` plus missing objects. `build` verifies a `figure-semantic` receipt, solves PDIR-G, serializes only from PDIR-G, and stores the new `drawing_artifact`.

`verify_patent_figure` now always writes acceptance to the case store and returns `acceptance.ref` (`figure_acceptance@<64 hex>`); `acceptance_out` is an optional copy. `record_figure_review` accepts `acceptance_out` or `acceptance_ref` for `figure-delivery`, stores the backfilled version, and returns its new ref.

Approval receipts can be signed. With `Config.figureApprovalKey`, receipts carry an HMAC-SHA256 signature and the verifier rejects missing or wrong signatures. The key must stay in model-unreadable configuration; `Config.figureApprovalIssuer` remains the display and allowlist identity. The formal gate also verifies the artifact's `semanticConfirmation` receipt.

The reproducibility check passes only with `geometryContent` and `Config.figureFontFiles` recording every deployed font file. Otherwise it stays `not_assessed` and the formal gate rejects it. `figureFontFiles` is optional; an unreadable path fails plugin load.

`build_patent_filing` accepts `delivery_pdf` and reports `figureDeliveryRef` and `figureDeliveryManifestSha256` after appending DOCX, manifest, and optional PDF hashes to the artifact chain. A delivered PDF must be the sibling `<outputName>.pdf`. `verify_patent_filing` requires `figure_delivery_ref` under the `error` gate and rejects a ref that the current DOCX, manifest, and PDF do not reproduce. The `error` gate also requires `patentFigureCapabilities.deliveries`.

`Config.figurePlanning` and `enforceFigureEvidence` are removed; the PDIR path is the only formal path. Raw DOT, the built-in template, and panels stay on the preview path.

## Migration

1. Set `figureApprovalIssuer` and a model-unreadable `figureApprovalKey`, add font files to `figureFontFiles`, and set `figureEvidenceGate: error`.
2. Pass `figureInputPath` to `build_pdir_figure_artifact` with `action: "prepare"`, the specification path, and `application_type: "utility_model"` for utility models.
3. Approve `semanticDigest` with `record_figure_review` (`figure-semantic`), then call `build` with `semantic_receipt_ref`.
4. Review `svgPath`, write acceptance with `verify_patent_figure` using `artifact_ref` and `case_id`, then approve delivery with `record_figure_review` (`figure-delivery`, artifact and semantic digests, delivered SVG hash, and `acceptance_ref`). Keep the returned ref.
5. Pass the final acceptance ref and optional `delivery_pdf` to `build_patent_filing`; keep `figureDeliveryRef`. Run `verify_patent_filing` with `acceptance_ref`, `case_id`, and `figure_delivery_ref`; expect `figureDelivery.status: "verified"`.

`pnpm run verify-config-catalog` and a replay confirm the migration.
