# Agent Note: FreeCAD PDIR projection, specialist checks, coverage matrix, and version review

Status: implemented

English | [中文](2026-12-19-patent-freecad-projection-and-version-review.zh.md)

## Problem

Formal figure builds still rejected `mechanical.structure` and `mechanical.assembly`, deterministic review had no per-type specialist checks for software, circuit, and plot diagrams, a claim feature had no consolidated view of specification support and figure evidence, and a figure revision had no read-only way to classify layout versus technical changes or verify claimed original disclosure. Appearance design (E3) remained intentionally outside this batch.

## Decision

Connect the existing FreeCAD structure renderer to the formal PDIR solver through an injected projection port. `solveFreeCadProjection` maps projected view SVGs and their manifest into PDIR-G version 2: each path carries its model owner, each view keeps its anchors with `visible`, `occluded`, or `not_assessed` visibility, and exploded part ownership, detail base/window/scale, centerlines, and hidden-line style survive into geometry. Model file digests are recorded in `PdirDocument.sources` and `figureSourceDigest`; renderer failures map to `FigureSolverError`. Deployment switches `mechanicalStructureEnabled` and `mechanicalAssemblyEnabled` default to `false` and remain independent of the direct `generate_structure_figure` gate; the tool's `capabilities` and `prepare` actions report FreeCAD readiness separately from Graphviz readiness.

Add D3 deterministic specialist checks as a public review-face API rather than changing the figure solvers or invoking a model. `checkDiagramSpecialty` and `DIAGRAM_SPECIALTY_PROFILES` cover `software.flow`, `software.state`, `system.block`, `software.sequence`, `electrical.circuit`, and `mechanical.plot` with type-specific checks and explicit limits. Findings keep advisory engineering questions separate from deterministic contradictions; caller-acknowledged exceptions are recorded without blocking, and profiles prevent one supported type from implying another.

Add D4 `buildFeatureCoverageMatrix` with five row statuses (`no_figure_needed`, `shown`, `text_only`, `pending_verification`, `contradiction`) and evidence rows linking claim features to specification paragraphs, figures/views, components/relations, and evidence. Missing `FigurePlan`, specification, customer original regions, or confirmations produce explicit `degraded` reasons and `complete: false`; `figureNeeded: false` features are never forced onto drawings. Expose it through the workbench Remote method `readCoverageMatrix` with opt-in capability configuration.

Add E2 `reviewFigureVersion` as a pure comparison of two immutable snapshots. Differences distinguish layout-only coordinate or presentation changes, numeral changes, component and relation additions/removals/changes, and geometry changes; only technical changes set `technicalChanged`. Claimed original quotations must locate verbatim in the original disclosure, and a previous receipt is reported stale when its bound semantic or artifact digest no longer matches the current version. Expose it read-only through `compareFigureVersions`; liveshare classifies both new workbench methods as owner-only.

## Alternatives considered

**Let `generate_structure_figure` act as the formal mechanical solver.** Rejected because its preview output lacks PDIR-G ownership, typed geometry, and model source digests; formal builds require a solver-specific port and explicit deployment switches.

**Fold specialist checks into the shared solver or block on every advisory finding.** Rejected because the checks are domain review hints and acknowledged exceptions; solvers must stay layout-only and engineering doubts must not become false technical contradictions.

**Require every feature to map to a figure.** Rejected because some claim features need only textual support; forcing drawings or claiming complete coverage when plan/specification/customer confirmations are absent would fabricate evidence.

**Treat any geometry or layout change as a technical change, or trust claimed original text.** Rejected because pure re-layout must stay distinguishable from technical edits, and claimed original material cannot be accepted without a verbatim original-disclosure location.

**Add appearance-design support in the same batch.** Deferred: E3 needs its own application type, drawing rules, and acceptance basis; `appearance.view` remains a layout-only preview and the system makes no design-patent filing claim.

## Consequences

- `mechanical.structure` and `mechanical.assembly` formal builds use FreeCAD through `mechanicalStructureEnabled` and `mechanicalAssemblyEnabled`, both defaulting to `false`; missing FreeCAD or switches fail loud, and model digests invalidate stale approvals when the model file changes.
- `./figure/checks` exports the D3 specialist checks, D4 coverage matrix, and E2 version review; workbench adds `readCoverageMatrix` and `compareFigureVersions` with `coverageMatrix`, `mechanicalStructure`, and `mechanicalAssembly` capability options.
- D3/D4/E2 behavior is deterministic and read-only; missing evidence, missing plan/specification, unconfirmed customer regions, and stale receipts stay explicit instead of being reported as passed.
- Appearance design (E3) and native XML output (C4) remain unsupported/deferred.
