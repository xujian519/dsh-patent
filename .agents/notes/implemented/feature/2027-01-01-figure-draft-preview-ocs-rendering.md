# Agent Note: Lightweight figure draft-preview path with Open CAD Studio rendering

Status: implemented

English | [中文](2027-01-01-figure-draft-preview-ocs-rendering.zh.md)

## Problem

The formal PDIR route for patent figures (figure plan receipt, semantic receipt, PDIR build, acceptance, version review, delivery) is slow in daily drafting: every trial of a figure walks the approval and evidence chain. The operator asked for a lighter loop — generate a draft and preview, let the user modify by conversation, then finalize or revise again — while keeping the PDIR route unchanged for formal delivery.

The figures that need the most manual drawing are two-dimensional engineering drawings: customer DWG/DXF base drawings, mechanical sections/structures/assemblies, and electrical circuits/plots. Open CAD Studio 2026.53 exposes both an MCP stdio server and a `--serve` JSONL automation protocol; the repository already calls the binary as an external process for `render_cad_base_drawing`. A 2027-01-01 probe measured the formal single-figure route at roughly 0.35–0.5 s of computation but at least five to six tool round trips and two approvals, with most lost time coming from approvals and rework.

Operator decisions confirmed on 2027-01-01:

- The DWG/DXF written by Open CAD Studio is an intermediate; the final deliverable remains a filing figure page (white background, black lines, SVG/PDF/DOCX embedding).
- First-scope drawing types: customer DWG/DXF base-drawing redraw, `mechanical.section`, `electrical.circuit`, and `mechanical.plot`; `mechanical.structure` and `mechanical.assembly` stay on the FreeCAD projection path.
- Modification entry is conversation first: the model edits the structured input and re-renders; visual editing comes later.
- 3D work serves line-art only; FreeCAD projection stays the projection path, and SolidCraft, if connected, exports STEP for that same path.

## Decision

The repository ships a draft track beside the unchanged PDIR track. Drafts have no plan receipt, no semantic receipt, and no PDIR document.

**State and storage.** `FigureDraft` in `figure/draft.ts` records case id, figure number, canonical drawing type id, structured input, revision, status (`draft` or `finalized`), draft SVG digest, preview path, check findings, frozen revision digests, and an optional render context (figure count, caption presence, layout metrics, render-check criteria). It lives at `<caseDir>/figure-drafts/fig-<N>.json`; publishing compares the on-disk revision under a file lock and writes canonical JSON atomically. Every render advances the revision and rejects a stale baseline; finalizing freezes the current page digest, and a later render reopens the next revision while frozen records stay immutable.

**Tools.** `draft_patent_figure` renders vector drawing types through the direct-SVG renderer and `mechanical.section` / `electrical.circuit` / `mechanical.plot` through the Open CAD Studio renderer (selected by input shape), lays vector output on the filing page, maps `checkFigureRendering` and `drawingComplianceChecks` results into draft findings, exports a preview PNG through the Inkscape port, and stores the draft with its revision guard. It accepts an optional `figure_count` so multi-figure cases number and caption figure pages correctly. `finalize_patent_figure` recomputes render review, delivery review, and formal compliance from the frozen page and saved context, freezes the page under `figure-drafts/frozen/`, writes a legacy v1 `drawing_artifact` plus a version 2 acceptance record with `evidenceGrade: 'draft'` to content-addressed storage, and marks the draft finalized. Agent finalization proceeds only when blocking findings are zero; blocking findings require a host `approval` `allowed-once` decision (`approved_with_errors: true`). Cancellation maps to `permission_cancelled`, an unavailable approval service to `setup_required`, and stale revisions, finalized drafts, tampered pages, and malformed parent acceptance references are rejected with structured tool errors. `record_figure_review(scope=figure-delivery)` signs the delivery receipt and returns the acceptance reference that `build_patent_filing` consumes directly, without a PDIR upgrade; `parent_acceptance_ref` merges a figure into a case-level acceptance file. Managed case scopes do not enable the finalize tool yet.

**Draft evidence grade.** `FigureEvidenceGrade` adds `draft`. Verification requires a legacy v1 artifact whose re-readable input carries the frozen page SVG and `draftFacts` (figure number, type id, application type, numerals, components, compliance inputs). It checks `draftFacts` against the artifact and record, recomputes `renderCheck` with the saved render criteria, `deliveryReview`, and `compliance`, and requires the recorded checks to match. `renderCheck` keeps its honest four-state report: a report that is `not_assessed` only because of `not-measured` stays `not_assessed` and is accepted explicitly by the draft policy, while blocking findings fail. Compliance uses the saved layout metrics (including char height) and figure count/caption facts, and reports an unmeasured char height as `not_assessed` when a minimum applies instead of silently passing. Filing preflight projects `draftFacts` into figure analysis and the numeral table.

**Open CAD Studio drawing port.** `figure/ocs-drawing-port.ts` lowers structured drawing entities (`line`, `polyline`, `circle`, `arc`, `text`, `hatch`) into `entities_create` requests on `DSH-` role layers (`DSH-INK`, `DSH-LEADER`, `DSH-NUMERAL`, `DSH-CENTERLINE`, `DSH-HATCH`, `DSH-ANNOTATION`, `DSH-CAPTION`). `figure/cad-base-drawing-adapter-runtime.ts` drives `--serve` over stdin/stdout, saves the intermediate DXF, plots a portrait A4 SVG with `monochrome.ctb`, text as outlines, and `layer_attributes` (`data-layer` groups), pins version `2026.53`, and accepts the page only when the base plot checks and every used role layer pass. Customer base drawings are opened in place without rewriting their bytes or layers; a DWG that fails to open falls back to a temporary DXF export. The port is the host external-tool boundary; the model never sees `ocs_*` tools directly.

The delivery review's full-sheet frame check counts only stroked closed contours, so Open CAD Studio's white page background and clip rectangles are not mistaken for a figure frame.

## Alternatives considered

- **Expose Open CAD Studio's MCP tools to the model directly.** The fastest setup and usable for exploration, but it bypasses structured input, revision guards, role markers, and the check pipeline; every run would be non-reproducible. Rejected for the draft path.
- **Trim or replace the PDIR route.** Rejected by the operator: PDIR stays as the formal delivery and evidence route.
- **Add Open CAD Studio as a renderer inside PDIR without a draft layer.** Keeps the approval loop the draft path exists to avoid; rejected.
- **Edit the DXF in CAD instead of conversation.** The operator chose conversation first; direct CAD editing stays deferred.
- **Use the MCP stdio client instead of `--serve` for drafting.** `--serve` provides line-oriented JSONL requests, `entities_create` with per-entity layers, DXF save, and SVG plot in one session without an MCP client; chosen and pinned to version 2026.53.
- **Keep `text_as_outlines` off.** Outlined text is the Open CAD Studio default and keeps draft pages font-independent; render checks report unmeasured contour comparisons honestly and the draft evidence policy accepts `not-measured` without treating it as a blocking defect.

## Consequences

- One draft iteration is one tool round trip without approval or PDIR documents; finalizing adds one recomputation plus the optional human approval when blocking findings exist.
- Frozen pages remain immutable across later revisions, and a finalized draft stays distinguishable from a PDIR-accepted figure through its `draft` evidence grade.
- The draft evidence grade admits a legacy v1 artifact without PDIR; formal filings that need full five-check PDIR evidence still hand off to `build_pdir_figure_artifact`.
- The shared `--serve` session bootstrap and draft tool helpers keep the base-drawing adapter and draft port on one protocol implementation; `cad-base-drawing-adapter-runtime.ts` exceeds 800 lines and is recorded as accepted in `docs/TECH_DEBT.md`.
- Text-to-outline Open CAD Studio pages exceed the contour comparison limit and produce a `not-measured` render report; the four-state report remains `not_assessed` and only the draft evidence policy accepts it.
- The GPL-3.0 Open CAD Studio binary stays an external process: no linking, bundling, or desktop packaging; the port fails with installation guidance when the pinned version is absent or mismatched.
- Draft state and frozen pages are case-directory files; managed case scopes keep the finalize tool denied until the managed artifact store is wired.
- Test coverage includes fake Open CAD Studio port tests, real-OpenCADStudio end-to-end tests skipped when the binary is absent, unit tests for freeze/reopen/stale/tamper/approval/cancellation/render-criteria/caption-count/not-measured/char-height, and snapshot updates for the recorded tool schema.
