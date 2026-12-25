---
kind: upgrade-guide
description: "The `mechanical.section` typeRef advances to version 2 for opt-in `solid` hatch and even-odd hole protection; older v1 section artifacts remain readable."
---

# Mechanical section typeRef version 2 and solid hatch

English | [中文](guide.zh.md)

## Change

The `mechanical.section` plugin version and generated `typeRef.version` advance from `1` to `2`. `SectionHatch` in the current schema now accepts the explicit `'solid'` variant in addition to the existing hatch object and `'none'`; both manual `generate_patent_figure` sections and `sections.source` CAD cuts accept it, and the source path skips hatch-segment generation. A solid part renders a black filled path with `fill-rule="evenodd"` so its `holes` stay open; `Geometry` carries the optional `fillRule: 'evenodd'` field. Existing hatch objects and `'none'` keep their old SVG bytes.

Historical `mechanical.section` v1 artifacts remain readable: `assertDrawingArtifactV2` resolves the typeRef and payload schema for the artifact's declared version, so a retained v1 fixture still passes while a tampered payload, digest, typeRef version, or v2-only solid hatch under v1 is rejected. `figurePayloadSchemaForVersion` exposes the retained schema to other validators. New `mechanical.section` builds carry typeRef version 2 even when the hatch is unchanged.

An opt-in `structureEdgePolicy` is available on the structure projection/build APIs, and `build_pdir_figure_artifact` exposes it as `structure_edge_policy.drop_edge_kinds`. It annotates model edges as `outline`, `curve`, or `seam` and permits dropping only the non-technical `seam` kind; the default without that option keeps the previous SVG and geometry output byte-for-byte. When enabled, each affected view stores original and processed SVG as content-addressed `SourceContentRef` entries in `supportingEvidence`, and the build returns them with removal counts in `projectionSvgs`.

The shipped patent preset now enables `cadSourcesEnabled`, exposing `import_cad_source`, `register_cad_component`, `save_cad_binding_table`, and `resolve_cad_mapping` so the documented CAD source workflow is callable from the model. Deployments that do not set the switch keep the previous tool set. Import, registration, and binding-table tools work without a bridge; mapping resolution reports `setup_required` until a `patentCadSources` provider is mounted. Existing manual `model_path` builds keep working.

## Migration

1. Update code that asserts `mechanical.section` `typeRef.version === 1` or a fixed typeRef digest to accept `2` for new builds. Use `figureTypeRefForVersion` / `figurePayloadSchemaForVersion` when validating retained artifacts rather than replacing the historical check with the current schema alone.
2. Adopt blackening only where the jurisdiction and drawing style permit it by passing `hatch: 'solid'`; omit it (or keep the hatch object/`'none'`) for the old appearance.
3. For line-art contour cleanup in the programmatic API, pass `structureEdgePolicy: { dropEdgeKinds: ['seam'] }`; in `build_pdir_figure_artifact`, pass `structure_edge_policy: { drop_edge_kinds: ['seam'] }`. Omit the option to preserve the old projection exactly.
4. To keep the previous patent tool surface, set `cadSourcesEnabled: false`; otherwise mount the CAD provider bridge before calling `resolve_cad_mapping`.
5. Run `pnpm run typecheck` and the `figure-artifact-v2`, `figure-section-solid`, `figure-pdir-electrical-mechanical`, `figure-freecad-pdir`, and real FreeCAD projection tests. Confirm v1 section fixtures still validate and the solid hatch renders `fill-rule="evenodd"` with a hole center outside the fill.
