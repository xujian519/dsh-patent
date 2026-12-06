---
kind: upgrade-guide
description: Formal figure delivery now requires a PDIR v2 artifact, a figure-semantic receipt, recorded font files, and a delivery recorder.
---

# Formal figure delivery

English | [中文](guide.zh.md)

## Change

`generate_patent_figure` now writes the normalized input next to its preview SVG and returns `figureInputPath`, `figureInputAbsolutePath`, and `figureInputSha256`. The preview SVG is not the formal delivery file.

`build_pdir_figure_artifact` is a new model-facing tool. `action: "prepare"` compiles PDIR-S, attaches specification evidence by numeral and relation endpoint, and returns `semanticDigest` plus every object still missing evidence. `action: "build"` verifies a `figure-semantic` receipt for that digest, solves PDIR-G, serializes a delivered SVG only from PDIR-G, and writes the new `drawing_artifact` to the case store.

The reproducibility check now passes only when the artifact has `geometryContent` and `Config.figureFontFiles` records every deployed font file. Without either, it stays `not_assessed` and the formal filing gate rejects the artifact. `Config.figureFontFiles` is an optional array of font-file paths; an unreadable path fails plugin load.

`build_patent_filing` accepts `delivery_pdf` and reports `figureDeliveryRef` and `figureDeliveryManifestSha256` after appending the DOCX, delivery-manifest, and optional PDF hashes to the artifact chain. `verify_patent_filing` reports `deliveryArtifactRef`, `deliveryManifestSha256`, and the PDF hash, and rejects a sibling PDF whose bytes differ. The `error` gate now requires `patentFigureCapabilities.deliveries`; a missing recorder is `setup_required`.

Raw DOT, the built-in template, and panels stay on the preview path. Build panels one at a time.

## Migration

1. Add the deployed font files to `cordis.yml` under `figureFontFiles`.
2. Keep `generate_patent_figure` for preview, and pass its `figureInputPath` to `build_pdir_figure_artifact` with `action: "prepare"`, the specification path, and `application_type: "utility_model"` when the case is a utility model.
3. Approve the returned `semanticDigest` through `record_figure_review` with `scope: "figure-semantic"`, then call `build_pdir_figure_artifact` with `action: "build"` and `semantic_receipt_ref`.
4. Review the returned `svgPath`, approve it through `record_figure_review` with `scope: "figure-delivery"`, and write acceptance with `verify_patent_figure`.
5. Pass the acceptance reference and, when delivered, `delivery_pdf` to `build_patent_filing`. Confirm the result has `figureDeliveryRef`, and that `verify_patent_filing` reports `figureDelivery.status: "verified"`.

`pnpm run verify-config-catalog` and a replay of a formal figure case confirm the migration.
