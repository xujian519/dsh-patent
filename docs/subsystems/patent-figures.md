# Patent figures

English | [中文](patent-figures.zh.md)

The figure subsystem turns a controlled figure input into a filing-ready drawing: geometry or Graphviz rendering, layout on the target office's sheet, render review, text-to-path conversion, and a raster for the document channels. [dsh-patent-tools](../../packages/patent/patent-tools/README.md) owns generation and review; [dsh-patent-document](../../packages/patent/patent-document/README.md) owns the claims-spec HTML/PDF, and [dsh-patent-filing](../../packages/patent/patent-filing/README.md) owns the DOCX filing. The [figure page-number upgrade guide](../upgrade-guide/v0.2.3-alpha.2/figure-page-numbers/guide.md) lists the user-visible changes.

## Chinese filing rules

| Rule | Where it is enforced |
| --- | --- |
| A4 sheet, 25/25/15/15 mm margins, drawing number directly below the drawing | `figure/office-profile` + `figure/submission-page` |
| Every figure numbered when the application has two or more; CNIPA single-figure output also numbered | `figureCaption` and the caption gate |
| Black ink unless colour carries technical content | `style` policy in `drawingComplianceChecks` |
| Legible when reduced to two thirds | character-height proxy; optional stroke-width proxy |
| Utility-model drawings show shape and construction; photos and bitmaps are rejected | `build_patent_filing` draft `patentType` |
| Figure marks use parentheses in the claims; bare marks are flagged | `claim-lint` `mark-parentheses` |
| A mark names one component and a component uses one mark | `validate_specification` term/mark consistency |

## Seven pipeline layers

1. **Input** — structured blocks, vector geometry, or raw DOT. `panels` renders several panels sharing one numeral series.
2. **Render** — Graphviz through the bundled WASM engine or the `dot` subprocess; vector figure types build SVG fragments directly.
3. **Layout** — `buildSubmissionPage` places the drawing on the office sheet, draws the caption, and returns `pageScale`, placed size, and character height.
4. **Render review** — `checkFigureRendering` measures text crossings, clearance, overlaps, hatch collisions, canvas overflow, font height, leader crossings, and the optional stroke-width proxy. Both generation tools record each reviewed laid-out SVG in `checkedSvgs` as `{ path, checkedSvgSha256 }`, hashed after layout and before text-to-path; a skipped or unexecuted review adds no entry, so a missing or empty `checkedSvgs` is never a pass.
5. **Text-to-path** — Inkscape converts `<text>` to outlines when `figureTextToPath` is enabled; the caption metadata is carried across.
6. **Export** — Inkscape exports png/pdf from the laid-out SVG when the host provides the port.
7. **Document** — the filing rasterizes the SVG and embeds it in the DOCX; page numbers come from the document layer.

## Page numbers belong to the document

No figure image carries a page number. The DOCX template footer writes a `PAGE` field per page; `render_patent_document` stamps `N/M` on every PDF page; the HTML preview shows the total page count and hides that line when printed. `sheet_number`, `sheet_index`, `sheet_total`, and `sheet_font_mm` are deprecated no-ops and disappear in the next release.

## Caption evidence

The visible caption is a `<text data-dsh-role="caption">` below the drawing. A laid-out page also writes `<metadata data-dsh-caption="图N"/>`, and `outlineSvgText` restores that metadata when Inkscape drops it, so the filing gate can still see the caption after text-to-path. `build_patent_filing` checks every `.svg` for either form; `captionInImage` declares per figure that a caption exists. Bitmaps cannot be inspected and only produce a hint. `verify_patent_filing` cannot see captions inside the embedded images.

## Drawing style

A drawing style is data, not a per-render argument. Resolution runs through four layers: the built-in office baseline (`cnipa-base`, `pct-base`, `uspto-base`), the drawing-type defaults (for example 0.5 mm outline and 3.5 mm text for a mechanical section, 0.35 mm for a circuit), an optional office file, and an optional case file. `resolveDrawingStyle` merges them and returns the effective `DrawingStyle` with the inheritance `chain`, a canonical SHA-256 `digest`, and the case `overrides`.

Every renderer consumes the resolved style. Plot, circuit, sequence, section and appearance layouts, the vector SVG shell and the view-name header take line widths, font sizes, hatch and leader placement from `ResolvedStyle`. `figure/style-defaults.ts` is the single numeric baseline shared by built-in resolutions and direct library calls; `figure-style-single-source.spec.ts` rejects new module-level constants that duplicate those fields.

The office file lives at `<figureStyleDir>/<office>.yml`; `Config.figureStyleDir` defaults to `data/figure-styles` under the workspace root. `extends` selects another known `{id, version}` in the same office. The case file lives at `figure/style.yml` in the case directory and may only set `lineWidthsMm`, `fonts`, `hatch`, the five leader placement fields, and `sheet.marginsMm`; `floors`, `terminal`, the leader strategy, the paper-gap floor, and the leader requirement stay office-only. Case margins and character heights may tighten but not relax the office values.

`styleRef` carries the resolved `id`, `version`, `digest`, `chain`, and `overrides` into a `drawing_artifact`; changing a style value changes the digest and invalidates the artifact. Unknown fields, unknown or cyclic `extends`, cross-office parents, non-whitelisted case overrides, and values below the office minimum fail with `StyleError`.

## Leader crossings

Segments marked `data-dsh-role="leader"` are compared pairwise. A proper crossing or a collinear overlap reports `leader-crossing`; shared endpoints and T-junctions do not, and fewer than two leaders never report. More than 200 leaders downgrades the check to `not-measured`. Customer SVGs without the role are outside the automatic check and need manual review. Generation output carries the role and the golden fixtures assert zero crossings.

## Numeral gap

`figureLeaderLabelGapMm` sets the source-drawing gap in millimetres between a leader's non-component end and the numeral text box. It is unset by default: placement keeps the historical font-size proportion and the render check only measures. When set, placement puts the box edge at that gap and the render check reports `label-gap` outside `figureLeaderLabelGapToleranceMm` (default 0.2 mm). The check pairs a leader with its numeral through `data-annotation-id`; an SVG without that attribute is not measured. `figureLeaderClearanceMm` is a different judgment: it keeps the leader and numeral away from other drawing elements. Sheet assembly reports paper values as `sourceMm × pageScale` for both two-figures-per-sheet and the abstract figure. With the office-level `leader.paperGapMinMm` set, a main-sheet value below the floor is `blocking` and the annotation check is `failed`; the abstract figure reports the same shortfall as `advisory` and does not block. Each layout also returns its own `layoutArtifact` hash, so one figure used on a sheet and as the abstract figure has two independent products.

## Association attributes

Generated leader annotations attach identity to existing elements. A matched Graphviz node group carries `data-dsh-entity="<node id>"`; its numeral and leader carry the same `data-annotation-id` and each repeats its own id in `data-dsh-annotation`. `data-dsh-annotation` is emitted only for annotation owners and always equals `data-dsh-entity`. Direct-drawing figures receive stable ids with the identity work.

Text-to-path replaces a numeral's `<text>` with a `<path>`, so its attributes disappear with the element. `outlineSvgText` reads element attributes and any existing root `<metadata>` map before conversion; when an identity is missing afterwards, it rewrites the complete map as `<metadata data-dsh-identity="map" …/>` rows. `readSvgIdentities` merges both paths, and a field disagreement for the same entity fails the conversion instead of choosing one source.

## Panels and 图1A

Under `target_office: 'cnipa'`, `panels` output emits a warning: Chinese applications expect one integer figure number per drawing, while `FIG.1A/1B` is a US-style partial-view convention. The tool does not split panels into separate integer figures. Callers that need `图1A` numbering today keep the panel suffix and treat it as a customer-specific layout; a conversion step remains a later option. USPTO output keeps the panel suffixes without the warning.

## Four-state check status

`compare_patent_figure_analysis` and `check_patent_figure_consistency` return `status` next to the legacy `consistent` boolean. `passed` means every check ran and found no blocking defect; `failed` means at least one blocking defect; `not_assessed` means the input could not support the check (both sides have no marks, or no `claim_context` was supplied); `not_applicable` means the check does not apply. `consistent` equals `status === 'passed'` and stays for one release. A defect plus an unmeasured check is always `failed`; an empty findings array is never a pass on its own. The `figure-consistency` atom writes `figure_consistency_status`, and `legal-gaps` reads it before the legacy boolean. Tool boundaries still reject an empty `figures` or `bindings` array with `invalid_tool_input`.

One evaluator owns every consistency predicate. `figure/figure-consistency.ts` turns figures, specification, claims, numeral table and declared drawing count into one finding list; `check_patent_figure_consistency`, `validate_specification` and the `figure-consistency` atom shape inputs and project those findings. The adjudication of former differences is explicit: cross-figure name conflicts are blocking in the cross-figure report, because the specification and atom have no per-figure name origin; figure-number continuity uses distinct codes (`figure-number-gap` for supplied figure numbers, `drawing-figure-number-gap` for 图N entries); reference checks keep their original sources (`claimContext` for cross-figure marks, `claims` for bracketed marks, the specification body for numeral-table registration). No consumer adds a second predicate; a rule change lands in the shared evaluator.

The render gate uses the same projection. A blocking finding makes the render check `failed`, an advisory finding leaves the status unchanged, and any `not-measured` entry becomes an assessment issue and makes the check `not_assessed`; `manual` findings are never a pass. Callers read the gate's `status` as the conclusion, and the raw findings and assessment issues explain it.

## Figure evidence

A figure acceptance file (`figure-acceptance.json`) binds one or more figures to content-addressed `drawing_artifact@…` references. `verify_patent_figure` writes it to the case content-addressed store and returns `acceptance.ref` (`figure_acceptance@…`); `acceptance_out` only writes an optional human-readable copy. `record_figure_review` adds the host approval receipt and accepts either `acceptance_out` or `acceptance_ref`, returning the new store ref. The record is not authoritative: a build that receives `acceptance_ref` asks the deployment's `patentFigureCapabilities` service to re-read the acceptance file and artifact, recompute the checks, verify the semantic confirmation receipt, and verify the delivery receipt. A deployment that has not published the service reports `setup_required` when `figureEvidenceGate` is `error`; `warning` records the gap instead.

The acceptance file and artifact are versioned. `drawing_artifact` v1 is the legacy form: case-bound, with a re-readable `inputContent` and `legacySemanticDigest`, and no PDIR; v2 adds PDIR-S/G and a case digest. `figure-acceptance.json` v1 stores one record per figure, five four-state checks, and `manualReview`. `recordDigest` covers each record without itself, the file digest also covers `parentRecordDigest`, and readers reject unknown versions, short refs, and digest mismatches. `generatedBy` and `approvalSource` are display-only.

The acceptance chain is append-only. `appendArtifactChain` adds a delivery-stage hash to a copy of the artifact; `artifactDigest` stays the same and the new `artifactRef` changes with the content. A new acceptance version points at the new artifact and stores `parentRecordDigest` on both the file and the rewritten figure record. `assertFigureAcceptanceChain` validates one adjacent pair at a time, so a multi-version chain is walked link by link; records carried forward unchanged keep their earlier parent. The old artifact and the old acceptance bytes are never rewritten.

`record_figure_review` is the only model-facing entry that issues an approval receipt. It asks the host `approval` service and signs only on `allowed-once`. For `figure-plan` it takes the canonical `FigurePlan`, validates purposes, rationales and exclusion reasons, and computes `plan_digest` itself; plan approval binds only the plan and is not semantic approval. Only `figure-delivery` accepts `acceptance_out` or `acceptance_ref`. The other scopes bind `semantic_digest` for `figure-semantic`, `artifact_digest` plus `semantic_digest` and `delivered_svg_sha256` for `figure-delivery`, and `evidence_digest` for `evidence-confirmation`. The issuer comes from `Config.figureApprovalIssuer`; a missing issuer or approval service reports `setup_required`. When `Config.figureApprovalKey` is set, the tool signs the canonical receipt with HMAC-SHA256 and the verifier rejects a missing or wrong signature; the key must live in configuration the model cannot read.

The service bundles four providers: `FigureVerification` from `dsh-patent-tools`, plus `AcceptanceArtifactReader`, `ApprovalReceiptVerifier`, and the delivery recorder from `dsh-patent-workflow`. `FigureVerification` verifies the artifact's `semanticConfirmation` receipt against `caseSemanticDigest` before it marks evidence as approved; without an approval provider the evidence check stays `not_assessed`. `Config.provideFigureCapabilities` (default `false`) publishes the service, and the shipped `patent` preset mounts `patent-tools` and `patent-filing` in one isolate realm so the consumer resolves the provider. Build output reports the recomputed status and any differences in `figureEvidence`.

With `acceptance_ref`, the build also hashes the draft figure at the accepted figure number. An SVG source must match the artifact's delivered SVG digest; a raster must match `rasterSha256`. Under `figureEvidenceGate: error` (default `warning`), an unassessed check, pending or rejected manual review, recompute difference, either file hash mismatch, an approval the verifier rejects, or a missing provider rejects the build with `figure_evidence_rejected`.

After the DOCX is written, the build reopens it and compares every `word/media` entry with the prepared rasters, then writes `<stem>.figure-delivery.json` beside the DOCX. A delivered PDF must be the sibling `<outputName>.pdf`; the build rejects any other path because verification reads only that location. `verify_patent_filing` accepts `acceptance_ref`, `case_id`, optional `figure_number`, and `figure_delivery_ref`, re-reads the artifact and its checks, and compares the manifest, the whole DOCX digest, and every media entry with the file on disk. Under the `error` gate it requires `figure_delivery_ref` and rejects a ref that the current DOCX, manifest, and PDF combination does not reproduce, so a coherent replacement cannot pass; `figureDelivery` reports `verified`, `mismatch`, or `not_assessed`.

The PDIR path is the only formal path. The former `Config.figurePlanning` switch and `enforceFigureEvidence` helper are removed; preview rendering keeps its existing behavior, and formal generation always requires per-object evidence and a semantic receipt.

## PDIR shadow stage

The figure package compiles controlled input into a case-level PDIR-S (`compilePdir`), projects it back to the legacy tool input (`projectPdirInput`), and lists what a figure must show (`projectExpectation`). `buildDrawingArtifactV2` records that PDIR with the resolved style, engine, config, rule version, and delivery chain. The three digests derive from PDIR content, so repeated compilation is stable and index timestamps, figure ids, and output paths stay out of them.

A v2 artifact is a shadow record until the PDIR carries a `semanticConfirmation`. `buildApprovedDrawingArtifactV2` verifies a `figure-semantic` receipt against `caseSemanticDigest` before it writes that field, and both builders reject a stale or malformed confirmation. `assertSemanticApproved` is the render-time check, and delivery still needs its own receipt. The formal filing gate accepts only v2 and rejects a legacy v1 artifact; a v2 artifact must carry `geometryContent` or `supportingEvidence`. The acceptance reader parses both versions, and `createFigureVerification` recomputes the v2 case digests, the render check from a chain-matching SVG, annotation geometry and mark comparison from PDIR-G, and per-object evidence source integrity. The annotation check verifies rendered text, declared anchors and leader endpoints; the mark comparison matches the PDIR-S expectation against rendered text. Without `geometryContent` both stay `not_assessed`. `build_pdir_figure_artifact` now produces the formal v2 path: `prepare` compiles PDIR-S and attaches specification evidence, and `build` verifies a `figure-semantic` receipt, solves PDIR-G, serializes only from PDIR-G, and writes the content-addressed artifact. `figure-acceptance.json` stays version 1. See the [formal-delivery upgrade guide](../upgrade-guide/v0.2.3-alpha.3/patent-figure-formal-delivery/guide.md).

`drawingRuleSet` keeps the invention/utility-model differences in the drawing-type registry. A photo (`figure-photo`) is `advisory` for an invention and `blocking` for a utility model; a plot-only set (`figure-plot-only`) is `allowed` for an invention and `blocking` for a utility model; a missing shape/structure drawing (`figure-shape-structure`) is `advisory` versus `blocking`. Delivery review reads `figure-photo` through `figureRuleVerdict`. The registry is version 2, and that version enters `typeRef`, so v2 artifacts built before the rule sets no longer share the same type digest. `PatentType` remains `invention | utility_model`; appearance designs are a separate product line.

## Layout solver and PDIR-G

`solveFigure(pdir, figureId, provider)` is the only constructor of PDIR-G. A drawing-family provider returns a candidate layout in millimetres: the canvas size, `Geometry` elements carrying one of the five owner kinds, and per-view `GeometryAnchor` records. The solver requires the PDIR's semantic confirmation before it runs the provider, then rejects a non-positive canvas, an empty element list, duplicate element ids or anchor triples, non-finite coordinates, an owner id not registered on that figure, a view-scoped element without its view, a figure-level element carrying one, and an annotation element whose view or target figure disagrees with its annotation. The result is the renderer's only input; it carries structured shapes and appearance references, so the renderer only serializes them. The core module makes no figure-specific layout decision. `scripts/verify-patent-figure-renderers.ts` enforces that boundary on the adapters: a renderer fails the gate when it imports a layout or solver module, declares a margin, font, page, or scale constant, computes over a primitive's position fields, or writes a numeric coordinate pair inline; reading a solved value into `fmt()` or a template stays legal.

The five direct-draw types implement that contract: `electrical.circuit`, `mechanical.plot`, `mechanical.section`, `software.sequence`, and `appearance.view`, resolved by `layoutProviderFor(typeId)`. Their layout modules and the shared geometry, unit, style, terminal, SVG-fragment and DOT builders live under `figure/primitives/`; the old root paths re-export them for one release, and `figure-primitives-layering.spec.ts` rejects a provider that imports a root renderer or a primitive that imports the solver. Circuit symbols and wires carry component and relation owners; section outlines and hatching carry component owners while figure-level labels carry annotation owners; sequence participants and messages map to components and relations; plot axes, ticks, and series are figure-level; appearance cells and captions belong to their view, while each view body stays opaque: PDIR-G carries it as a `raw` shape with its placed millimetre coordinates, and the renderer embeds it instead of redrawing it. A provider and the legacy SVG builder consume the same millimetre layout, so each migrated type has one coordinate implementation. Equivalence tests compare every legacy SVG primitive with the PDIR-G element set at zero tolerance.

The four Graphviz node-and-edge types (`software.flow`, `software.state`, `system.block`, `system.hierarchy`) leave coordinates to Graphviz. Each layout source rebuilds the same DOT from PDIR-S, and `solveGraphvizFigure(pdir, figureId, options, render)` passes it to an injected `json` renderer. The returned draw instructions become PDIR-G: node polygons, ellipses, rounded-box and cylinder beziers, arrowheads, and text baselines are converted from points to millimetres with the y axis flipped; nodes own component elements, edges own relation elements, and node centres become per-view anchors. Filled initial-state dots and arrowheads keep their outline geometry; PDIR-G carries no fill attribute, so fill stays a renderer concern. A graph type declares no component semantics for templates or raw DOT, so those two stay on the opaque path. All nine types can now reach PDIR-G rendering through `build_pdir_figure_artifact`; panels, raw DOT, and the built-in template stay on the preview path.

The leader solver is the single implementation of numeral placement. `figure/solver/leader` resolves outline anchors, builds diagonal and orthogonal candidates in the configured order, applies push-out and clearance, and selects the first free position. A target carries a caller-supplied `groupId`; the solver rejects an empty or duplicate id, and a placement returns that id for both the numeral and its leader. `figure/leader-line` is now an adapter: it parses node groups and edge obstacles, calls `solveLeaderPlacements`, and serializes the placements, so no second candidate-order or anchor implementation remains. The solver uses the caller's length unit — millimetres for PDIR-G and SVG user units for the legacy adapter.

## Annotation bridge

`bridgeAnnotationHints` turns external annotator pixels into a bound `AnnotationPatch`. `createCoordinateSpace` converts surface pixels to SVG user units and then to millimetres, keeping zoom, pan, and quarter-turn rotation reversible. A patch carries the exact `artifactRef` and `artifactDigest`, a required `unresolved` array, and only four operations: `move-annotation`, `relabel`, `remove-numeral`, and `set-view-name`. A move keeps the target component and view unchanged; an anchor from another view, another component, or an occluded anchor is rejected. New figures, added or removed components, and changed ownership stay outside the patch and return to planning and semantic approval.

`solveAnnotationPatch` reuses every non-annotation element and only translates or removes the patched annotation group; it revalidates the result through `assertFigureLayout`. `renderAnnotatedFigure` serializes the new PDIR-G, clears the old semantic confirmation, and reports `deliveryReceiptEligible: false` in narrow mode, which accepts only `relabel` and `set-view-name` and makes no geometry-stability promise. `buildPatchedDrawingArtifact` produces a new `artifactRef` and new checked/delivered SVG hashes; `buildApprovedPatchedArtifact` reissues semantic approval. A previous delivery receipt fails because its artifact digest, semantic digest, and SVG hash all changed.

`findSpecLinkFindings` compares the figure's numerals and component names with specification paragraphs. It reports missing numerals, extra numerals, name mismatches at `章节#段落`, and a missing figure reference. It returns findings only and never rewrites the specification.

## Formal delivery

`generate_patent_figure` writes the normalized input next to its preview SVG and returns `figureInputPath`. `build_pdir_figure_artifact` reads that file and runs two phases. `prepare` compiles PDIR-S, extracts components and relations from the specification, attaches their `EvidenceRef` by numeral and relation endpoints, propagates evidence to views and annotations, and returns `semanticDigest` plus every object still lacking evidence. After `record_figure_review` issues a `figure-semantic` receipt for that digest, `build` compiles the same PDIR-S, requires complete evidence, verifies the receipt, solves PDIR-G through the registered provider or the injected Graphviz JSON renderer, and serializes the delivered SVG only from PDIR-G. The input, PDIR-G, and SVG land in `figure-sources/`; the new artifact is written to the case `artifacts/` store.

The reproducibility check passes only when the artifact carries `geometryContent` and `Config.figureFontFiles` records every deployed font file. The check does not rerun Graphviz layout; it confirms that the geometry and environment are content-addressed and sufficient for replay. Without either, the check stays `not_assessed` and the formal filing gate rejects the artifact. Panels, raw DOT, and the built-in template have no formal builder yet and stay on the preview path.

`build_patent_filing` appends the DOCX hash, delivery-manifest hash, and optional PDF hash to the artifact chain through `patentFigureCapabilities.deliveries`, writes the new `drawing_artifact`, and reports `figureDeliveryRef`. `verify_patent_filing` recomputes the same reference and checks a delivered PDF against the sibling file. A missing recorder under the `error` gate is a setup failure, not a silent skip.

## Per-view anchor visibility

A structure figure's manifest anchors carry `view`, the 3D source point, the projected 2D point, and `visibility`. The FreeCAD renderer accepts an injected HLR evidence probe; with no probe every anchor stays `not_assessed`, and the view carries a warning. An anchor the probe marks `occluded` keeps its leader and is named in that view's warning, so a point hidden in the second view is never reported as visible. The same 3D point may be visible in one view and occluded in another.

`figure/solver/anchors` owns anchor identity and selection. An id combines the view, the component and the candidate ordinal, so the same component in two views gets distinct ids and keeps its own visibility. `buildViewAnchors` preserves every candidate and turns a missing observation into `not_assessed`. `selectVisibleAnchor` returns the first visible anchor in that view and component, and otherwise reports `not_assessed` instead of reusing an occluded point. `figure/solver/providers/freecad` maps manifest view names and model indices to PDIR ids and fails loud when a needed mapping is missing; it does not read visibility from another view.

## Line terminals

`figure/primitives/terminal` owns terminal selection. Blackened material takes the type's `blackened` rule, local material thickness at or below `thinWallMaxMm` takes `thinWall`, and everything else takes `default`; a type without a rule uses `DrawingStyle.terminal.fallback`. The thin-wall threshold is frozen at 3.0 mm. Thickness is measured from the anchor to the nearest material boundary; a boundary point casts a ray along the inward normal to the opposite side. A dot must sit on material and outside cavities; an arrow tip must touch material and its tail must leave it; both must avoid other parts' outlines and label boxes. The direct SVG path (`figure/section-diagram`) emits a filled circle or triangle with `data-dsh-role="terminal"`, and the FreeCAD structure script draws the same terminal in millimetres. The four Graphviz types resolve to `none`, so a future Graphviz type that needs terminals must bind to the SVG emitter. Render review treats terminal marks as symbols rather than lines.

## Numerical tolerances (P0-6)

`tests/fixtures/figure-baseline/manifest.json` records the M3 comparison tolerances, and `figure-tolerances.spec.ts` checks them against the code constants; changing a value changes the acceptance basis and needs review. The five direct-draw types compare canvas and primitives at 1e-9 mm, the floating-point rounding of one shared layout function. The four Graphviz types compare point coordinates at 0.01 pt (0.0035 mm) after conversion. A structure numeral anchor must stay within 0.5 mm of its part, and a section-source replay compares recorded geometry at 0 mm. Terminals are a 1.0 mm dot, a 3.0 × 1.0 mm arrow, and a 3.0 mm thin-wall threshold. The leader-label tolerance is 0.2 mm; per-type clearance starts at 1.5 mm for section, structure and embedded-label Graphviz, 0.5 mm for leader-labelled Graphviz and raw DOT, 0.7 mm for circuit and sequence, 0.9 mm for plot, and 0 for appearance.

## Not assessed

- Per-view anchor visibility: without HLR evidence every anchor stays `not_assessed` and the view warns.
- Terminal geometry on customer SVGs: only generated SVGs mark `data-dsh-role="terminal"`; unmarked dots and arrows are measured as ordinary ink.
- Blackened section fill: the section input carries no fill state, so generated sections pass `blackened: false`; the solver's `blackened` rule is tested directly and waits for a fill input.
- Panels and escape hatches in the formal path: `build_pdir_figure_artifact` builds one figure from one normalized input. Panels must be built per panel, and raw DOT or the built-in template has no PDIR solver, so both stay on the preview path.
- Font digests in the formal path: without `Config.figureFontFiles`, the reproducibility check stays `not_assessed` and the formal gate rejects the artifact.
- Label-gap on external SVGs without `data-annotation-id`: the check does not guess a pairing, so those leaders stay unmeasured.
- Stroke width in the review path: the review consumes evidence and has no source SVG, so the 2/3 proxy stays unassessed there.
- Captions inside embedded DOCX images: the verifier reads the DOCX, not the picture bytes.
- Customer SVGs without `data-dsh-role`: crossings, clearance, and roles are only measurable on generated output.
- Whether a drawing is technically clear: the rules measure geometry and typography; the examiner judges content.

## Related pages

- [Patent subsystem](patent.md) — services, tools, and workflow manifests.
- [dsh-patent-tools README](../../packages/patent/patent-tools/README.md) — configuration, figure tools, and review output.
- [Formal-delivery upgrade guide](../upgrade-guide/v0.2.3-alpha.3/patent-figure-formal-delivery/guide.md) — PDIR v2 builder, semantic receipt, font digests, and delivery reference.
- [Figure page-number upgrade guide](../upgrade-guide/v0.2.3-alpha.2/figure-page-numbers/guide.md) — migration for page numbers, captions, and the caption gate.
- [Utility-model photo gate](../upgrade-guide/v0.2.3-alpha.2/utility-model-figure-photos/guide.md) — bitmap rejection and `patentType`.
- [Drawing style upgrade guide](../upgrade-guide/v0.2.3-alpha.3/patent-figure-drawing-style/guide.md) — office and case style files, whitelisted overrides, and rollback.
- [Shadow-artifact upgrade guide](../upgrade-guide/v0.2.3-alpha.3/patent-figure-shadow-artifact/guide.md) — PDIR v2 records stay review-only and outside delivery.
- [Figure-evidence upgrade guide](../upgrade-guide/v0.2.3-alpha.3/patent-figure-evidence/guide.md) — acceptance refs, approval receipts, and the formal v2 gate.
- [Annotation-bridge upgrade guide](../upgrade-guide/v0.2.3-alpha.3/patent-figure-annotation-bridge/guide.md) — coordinate conversion, restricted patches, and reapproval.
