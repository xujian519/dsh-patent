# Agent Note: Lightweight figure draft-preview path with Open CAD Studio rendering

Status: proposed

English | [中文](2027-01-01-figure-draft-preview-ocs-rendering.zh.md)

## Problem

The formal PDIR route for patent figures (figure plan receipt, semantic receipt, PDIR build, acceptance, version review, delivery) is slow in daily drafting: every trial of a figure walks the approval and evidence chain. The operator asked for a lighter loop — generate a draft and preview, let the user modify by conversation, then finalize or revise again — while keeping the PDIR route unchanged for formal delivery.

The figures that need the most manual drawing are two-dimensional engineering drawings: customer DWG/DXF base drawings, mechanical sections/structures/assemblies, and electrical circuits/plots. Open CAD Studio 2026.53 (installed locally, GPL-3.0) exposes an MCP stdio server (`--mcp --headless`, 22 tools) and a `--serve` automation protocol; the repository already calls it as an external process in `render_cad_base_drawing`. A 2027-01-01 probe ran `ocs_new`, `ocs_run` (`LINE`, `CIRCLE`, `TEXT`), `ocs_query` (3 entities) and `ocs_save` (DXF AC1032) over MCP, then plotted the DXF to an A4 SVG page through `--serve` (`plot`, monochrome, text-as-outlines): the SVG has no `<text>` and no `<image>` elements and can enter the existing render checks and page layout.

Decisions confirmed by the operator on 2027-01-01:

- The DWG/DXF written by Open CAD Studio is an intermediate; the final deliverable remains a filing figure page (white background, black lines, SVG/PDF/DOCX embedding).
- First drawing types: customer DWG/DXF base-drawing redraw, mechanical (`mechanical.section`, `mechanical.structure`, `mechanical.assembly`), electrical circuit and plot (`electrical.circuit`, `mechanical.plot`).
- Modification entry is conversation first: the model edits the structured input and re-renders; visual editing comes later.
- 3D work serves line-art only; FreeCAD projection stays the projection path, and SolidCraft, if connected, exports STEP for that same path.

## Proposal

Add a draft track beside the unchanged PDIR track. Drafts have no plan receipt, no semantic receipt, and no PDIR document: a draft is structured figure input plus a revision, rendered through a renderer registry into a draft SVG and a preview PNG, with fast checks reported beside the preview. The user revises by conversation; each render creates the next revision and stale revisions are rejected. Finalize freezes a revision and produces the filing page, and a finalized page can enter formal delivery directly; a later change reopens the draft into a new revision while the frozen revision stays immutable, and handoff to the formal PDIR build remains optional when delivery needs the full evidence chain.

Draft state and tools:

- `FigureDraft` records case id, figure number, drawing type id, the structured input, revision, status (`draft` or `finalized`), draft SVG digest, preview path, check findings, and the digest of every frozen revision's page. It lives in its own case-relative location and never writes PDIR documents, acceptance records, or receipts.
- `draft_patent_figure` creates a draft or renders the next revision from a changed input; it returns the preview, findings, and revision. A change requested on a finalized draft reopens it into a new revision and leaves the frozen revision and its page intact.
- `finalize_patent_figure` freezes one revision, emits the filing page through the existing submission layout, rejects a stale revision, and marks the page deliverable so the formal filing delivery consumes it directly. A finalized draft stays distinguishable from a PDIR-accepted figure.

Open CAD Studio drawing port:

- The port is a host external-tool port like the Inkscape and FreeCAD ports; the model sees only the patent tools, never `ocs_*` directly.
- Structured figure input lowers to an Open CAD Studio command sequence; the port saves the DXF (the intermediate), then plots it to SVG through the existing `--serve` defaults (A4, `monochrome.ctb`, 5% window padding, text as outlines) and applies the same staging-file checks and atomic rename as `render_cad_base_drawing`.
- Drawing roles travel on DXF layers with a fixed name prefix (ink, leader, numeral, centerline, hatch, annotation) so the plotted SVG keeps the measurable roles the render checks read. Whether the plot preserves those layer names is verified by the port's golden sample before any wiring.

P0 (read-only probe, not a PR and not merged to trunk) ran on 2027-01-01 against real case `2026-LXDS-UM-002` figure 1 on a `/tmp` copy. The formal PDIR route's computation is small: prepare ~10 ms, build ~180 ms, verify ~40 ms in SVG mode and ~120 ms in case mode with the acceptance write, assemble page layout ~37 ms — about 0.35–0.5 s per figure; the direct render (`generate_patent_figure`) takes ~31 ms. The formal single-figure route takes at least five to six tool round trips and two approvals, and the real case lost time to rework (33 same-number-different-name blocks stopped the build, the fix changed the semantic digest and invalidated the signed receipts, and the session approval policy had paused the route). The dominant cost is round trips, approvals, and rework, not computation, so the draft layer is measured by round trips: one draft iteration is one tool round trip without approval, with latency kept as a secondary regression line.

PR plan in landing order:

- **P1 — Draft model and store.** Draft state including reopen from finalized, revision guard, persistence under the case directory. Touches `packages/patent/patent-tools/src/figure/draft*.ts` and the case storage helpers. Depends on nothing. Branch from trunk.
- **P2 — Draft render tool.** `draft_patent_figure` over the existing renderers: registry lookup, render, `checkFigureRendering` and `compliance` findings, preview PNG through the existing preview port, revision guard. Touches the tool registration and wiring files. Depends on P1.
- **P3 — Open CAD Studio drawing port.** Protocol driver, command lowering, layer-role convention, typed failures, pinned version 2026.53, golden-sample tests against the real binary. The PR records its protocol choice between reusing the repository's `packages/mcp/mcp-client` over MCP stdio and a `--serve`/`--batch` script, and fixes the `DSH-` layer prefix (for example `DSH-INK`, `DSH-LEADER`) that never rewrites a customer base drawing's own layers. Own modules only; wires in at P4. Independent of P1 and P2; branch from trunk.
- **P4 — First drawing types on the draft tool.** Wire P3 into the draft renderer registry for `mechanical.section`, `electrical.circuit`, `mechanical.plot`, and the customer base-drawing redraw source (DWG/DXF opened by the port, edited input drawn over it). Depends on P2 and P3.
- **P5 — Finalize, reopen, and handoff.** `finalize_patent_figure`: freeze revision, emit the filing page through the submission layout, mark the page deliverable for the formal filing delivery, reopen on a later change, reject stale revisions, and offer the optional handoff into the formal PDIR build. Depends on P4.

Dependency graph: P1 → P2 → P4 → P5; P3 branches from trunk and joins at P4. P1/P2 and P3 touch disjoint files and can proceed in parallel once started.

Every PR that adds or changes a model-facing tool also carries the repository's gate items in its file list: the managed admission declaration in `@deepseek-ai/dsh-patent-case-policy`, the recorded tool schema, the tool-catalog documentation, the README bilingual pair, and their checks. SolidCraft stays deferred: it is not in P1–P5; if connected, it exports STEP for the existing FreeCAD projection path as a separate change.

### Verification

- **P1** unit: revision guard, state transitions, reopen from finalized, finalize rejection. live: n/a, storage-only change. perf: n/a, no render path.
- **P2** unit: render and findings on a fixture input; stale-revision rejection. live: one real case specification produces a draft preview PNG with findings through `draft_patent_figure`. perf: one draft iteration is one tool round trip with no approval, against the measured formal route of at least five to six round trips and two approvals; as the secondary line, draft create-to-preview tool time fails above 150 ms (one third of the measured PDIR computation baseline of 0.35–0.5 s; reference direct render ~31 ms plus render check ~40 ms, preview export measured separately).
- **P3** unit: lowering, layer-role mapping, error classification, golden DXF and SVG fixtures. live: real Open CAD Studio 2026.53 draws the golden input, saves DXF, plots SVG, and the SVG keeps trailing ink inside the page with positive margins, no `<text>`, and every `DSH-` role layer. perf: one draw-save-plot run fails above 30 s on the development host.
- **P4** unit: per-type lowering and check findings. live: one real figure per type draws, saves DXF, plots an A4 SVG page, and passes `checkFigureRendering` and `compliance` with no error findings; a `not_assessed` result on a role counts as a failure until the P3 golden sample proves that role layer survives the plot. perf: shares the P2 draft latency budget per type.
- **P5** unit: freeze, reopen, stale rejection, frozen page digests. live: a conversation revise then finalize produces a frozen page; a change requested after finalize reopens a new revision while the frozen page stays intact; a stale revision is rejected; the finalized page enters the formal filing delivery; the optional PDIR handoff reaches the build tool. perf: finalize does not exceed twice the P2 draft latency.

## Alternatives considered

- **Expose Open CAD Studio's MCP tools to the model directly.** The fastest setup, and it works for exploration, but the drawing would bypass structured input, revision, role markers, and the check pipeline; every run would be non-reproducible and the model would drive raw CAD commands. Rejected for the draft path; remains usable as an optional exploration tool.
- **Trim or replace the PDIR route.** Rejected by the operator: PDIR stays as the formal delivery and evidence route.
- **Add Open CAD Studio as a renderer inside PDIR without a draft layer.** Keeps the heavy approval loop the draft path is meant to avoid; rejected.
- **Edit the DXF in CAD instead of conversation.** The operator chose conversation first; direct CAD editing stays deferred.

## Acceptance criteria

- `draft_patent_figure` returns a preview PNG, a draft SVG, and findings for a figure input in one tool round trip with no approval receipt or PDIR document, within the latency budget.
- A conversational revise produces a new revision; rendering a stale revision is rejected.
- The four first-scope drawing types render through Open CAD Studio into a saved DXF and an A4 SVG page that carries the role layers and passes the render checks and compliance checks with no error findings.
- `finalize_patent_figure` freezes a revision, emits the filing page, and marks it deliverable for the formal filing delivery; a later change reopens the draft into a new revision while the frozen page stays intact; the frozen draft remains distinguishable from a PDIR-accepted figure.
- The render checks measure every role on Open CAD Studio pages; a `not_assessed` role fails until the P3 golden sample confirms the role layer survives the plot.
- Existing PDIR tools and tests are unchanged.

## Risks

- **GPL-3.0 of Open CAD Studio.** The repository relies on the external-process boundary; do not link, bundle, or ship the binary inside the app. Re-check before any desktop packaging.
- **Role data lost in the plot.** If the SVG plot does not keep layer names, the render checks lose the roles they measure on generated SVGs; the P3 golden sample must confirm the mapping, and a fallback measures roles on the DXF before plotting.
- **Check blind spots on externally drawn output.** The documented limits already say customer SVGs without `data-dsh-role` stay unmeasured for crossings and clearance; Open CAD Studio output stays under the same limit until the layer-role convention lands and is verified.
- **Headless behavior.** `ocs_sessions` can start the desktop editor when none runs; the port always passes `--headless` and sets `OCS_MCP_HEADLESS`, pins 2026.53, and fails with setup guidance on version mismatch.
- **Style drift between renderers.** Draft output must take line widths, fonts, and terminals from the single `style-defaults.ts` source so the Open CAD Studio drawings match the office style.
- **A draft read as a delivered figure.** Finalized pages enter formal delivery without a PDIR receipt; state and the frozen revision digest keep a finalized draft distinguishable from a PDIR-accepted figure, and the formal build remains the route when full evidence is required.
